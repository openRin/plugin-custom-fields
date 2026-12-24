/** @jsxImportSource @openrin/jsx */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { renderNode } from "@openrin/jsx";
import { createKernel } from "@openrin/plugin-kernel";
import {
  buildCardCustomFieldItems,
  CUSTOM_FIELDS_EXTRAS_KEY,
  CUSTOM_FIELDS_PLUGIN_ID,
  CUSTOM_FIELDS_SETTING_KEY,
  type CustomFieldsConfig,
  filterPublicCustomFields,
  isValidFieldKey,
  normalizeCustomFieldsConfig,
  normalizeEntryCustomFields,
  resolveFieldLabel,
} from "../lib/types.ts";
import { ensureCustomFieldsTables } from "../migrations.ts";
import {
  attachAdminHydratePlan,
  createPublicEntriesCustomFieldsContributor,
  createPublicEntryCustomFieldsContributor,
} from "../server/contributors.ts";
import customFieldsServerPlugin from "../server.ts";
import customFieldsSsrPlugin from "../ssr.tsx";

function createD1FromSqlite(sqlite: Database) {
  const wrap = (sql: string, args: unknown[] = []) => ({
    bind: (...next: unknown[]) => wrap(sql, next),
    all: async () => ({ results: sqlite.prepare(sql).all(...(args as never[])) }),
    first: async () => sqlite.prepare(sql).get(...(args as never[])) ?? null,
    run: async () => sqlite.prepare(sql).run(...(args as never[])),
  });
  return {
    prepare: (sql: string) => wrap(sql),
    batch: async (stmts: Array<{ all: () => Promise<{ results: unknown[] }> }>) => {
      const out = [];
      for (const s of stmts) out.push(await s.all());
      return out;
    },
  };
}

function setupDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE entries (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL);
    CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, is_public INTEGER NOT NULL DEFAULT 0, updated_at TEXT);
  `);
  const d1 = createD1FromSqlite(sqlite);
  return { sqlite, d1 };
}

const SAMPLE_CONFIG: CustomFieldsConfig = {
  displayPosition: "entry:before-content",
  allowAdHoc: true,
  fields: [
    {
      key: "sourceUrl",
      label: "Source URL",
      i18nLabels: { "zh-CN": "原文出处" },
      type: "url",
      public: true,
      showInCard: true,
    },
    {
      key: "rating",
      label: "Rating",
      type: "number",
      public: true,
      showInCard: true,
    },
    {
      key: "internalNote",
      label: "Internal Note",
      type: "text",
      public: false,
      showInCard: true,
    },
    {
      key: "apiOnly",
      label: "API Only",
      type: "boolean",
      public: true,
      showInCard: false,
    },
  ],
};

describe("plugin-custom-fields", () => {
  test("validates keys, blocks prototype pollution, and sanitizes URLs", () => {
    expect(isValidFieldKey("sourceUrl")).toBe(true);
    expect(isValidFieldKey("__proto__")).toBe(false);
    expect(isValidFieldKey("constructor")).toBe(false);
    expect(isValidFieldKey("1invalid")).toBe(false);

    const cfg = normalizeCustomFieldsConfig({
      displayPosition: "entry:after-prose",
      allowAdHoc: false,
      fields: [
        { key: "__proto__", label: "Bad", type: "text" },
        { key: "link", label: "Link", type: "url", defaultValue: "javascript:alert(1)" },
        { key: "okLink", label: "OK", type: "url", defaultValue: "https://example.com" },
        { key: "okLink", label: "Dup", type: "text" },
      ],
    });
    expect(cfg.fields.length).toBe(2);
    expect(cfg.fields[0]?.defaultValue).toBeUndefined();
    expect(cfg.fields[1]?.defaultValue).toBe("https://example.com");

    const parsed = normalizeEntryCustomFields(
      {
        values: {
          sourceUrl: "javascript:alert(1)",
          rating: "4.5",
          internalNote: "secret",
          apiOnly: true,
        },
        adHoc: [
          { key: "priv", label: "Private", value: "keep hidden", public: false },
          { key: "pub", label: "License", value: "MIT", public: true },
        ],
      },
      SAMPLE_CONFIG,
    );
    expect(parsed.values.sourceUrl).toBeUndefined();
    expect(parsed.values.rating).toBe(4.5);
    expect(filterPublicCustomFields(parsed, SAMPLE_CONFIG)).toEqual({
      rating: 4.5,
      apiOnly: true,
      pub: "MIT",
    });
    expect(resolveFieldLabel(SAMPLE_CONFIG.fields[0]!, "zh-CN")).toBe("原文出处");
    expect(resolveFieldLabel(SAMPLE_CONFIG.fields[0]!, "en")).toBe("Source URL");

    // allowAdHoc: false drops ad-hoc items both on normalize and public filter
    const noAdHocCfg: CustomFieldsConfig = { ...SAMPLE_CONFIG, allowAdHoc: false };
    const noAdHocParsed = normalizeEntryCustomFields(
      {
        values: { apiOnly: "false", rating: "" },
        adHoc: [{ key: "pub", label: "License", value: "MIT", public: true }],
      },
      noAdHocCfg,
    );
    expect(noAdHocParsed.values.apiOnly).toBe(false);
    expect(noAdHocParsed.values.rating).toBeUndefined();
    expect(noAdHocParsed.adHoc).toEqual([]);
    expect(filterPublicCustomFields(noAdHocParsed, noAdHocCfg)).toEqual({ apiOnly: false });
  });

  test("server hooks handle write-batch create/update/clear, chunked hydrate, and public contributor filtering", async () => {
    const { sqlite, d1 } = setupDb();
    await ensureCustomFieldsTables(d1 as never);
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 0)")
      .run(CUSTOM_FIELDS_SETTING_KEY, JSON.stringify(SAMPLE_CONFIG));
    sqlite.prepare("INSERT INTO entries (id, slug) VALUES (1, 'post-1'), (2, 'post-2')").run();

    const kernel = createKernel();
    const routes: unknown[] = [];
    kernel.provide("db", { raw: d1 } as never);
    kernel.provide("router", {
      route: () => () => {},
      use: () => () => {},
      lazy: (path: string) => {
        routes.push(path);
        return () => {};
      },
    } as never);
    await kernel.mount(CUSTOM_FIELDS_PLUGIN_ID, customFieldsServerPlugin);
    expect(routes).toContain("/v1/admin/custom-fields");

    // 1. Write-batch on create (by slug)
    const createStmts: Array<{ run: () => Promise<unknown> }> = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: d1,
        entryId: 0,
        entrySlug: "post-1",
        isNew: true,
        body: {},
        pluginMeta: {
          [CUSTOM_FIELDS_PLUGIN_ID]: {
            values: {
              sourceUrl: "https://example.com/a",
              rating: 5,
              internalNote: "admin-only",
              apiOnly: true,
            },
            adHoc: [{ key: "pubKey", label: "Edition", value: "v2", public: true }],
          },
        },
        nowIso: "2026-12-23T00:00:00.000Z",
        statements: createStmts,
      } as never,
    );
    for (const s of createStmts) await s.run();

    // 2. Admin hydrate plan with >80 IDs chunks queries safely
    const manyIds = Array.from({ length: 120 }, (_, i) => i + 1);
    const hydrateStmts: unknown[] = [];
    const applyResults: Array<
      (
        results: ReadonlyArray<{ results?: unknown[] }>,
        offset: number,
        entries: Array<Record<string, unknown>>,
      ) => number
    > = [];
    attachAdminHydratePlan({
      db: d1 as never,
      entryIds: manyIds,
      statements: hydrateStmts,
      applyResults,
    });
    expect(hydrateStmts.length).toBe(2);
    const res = await d1.batch(hydrateStmts as never);
    const items: Array<Record<string, unknown>> = [{ id: 1 }, { id: 2 }];
    applyResults[0]!(res, 0, items);
    const firstMeta = items[0]?.pluginMeta as Record<string, unknown> | undefined;
    const firstCf = firstMeta?.[CUSTOM_FIELDS_PLUGIN_ID] as
      | { values: Record<string, unknown> }
      | undefined;
    expect(firstCf?.values.internalNote).toBe("admin-only");

    // 3. Public entry contributor omits private fields
    const detailContrib = createPublicEntryCustomFieldsContributor();
    const dStmts = detailContrib.buildStatements(d1 as never, {
      subQuery: "(SELECT id FROM entries WHERE slug = ? LIMIT 1)",
      bindArgs: ["post-1"],
    });
    const dRes = await d1.batch(dStmts as never);
    const dState: { entryPluginMeta?: Record<string, unknown> } = {};
    detailContrib.parseResults(dRes as never, 0, dState, undefined, dStmts.length);
    expect(dState.entryPluginMeta?.[CUSTOM_FIELDS_PLUGIN_ID]).toEqual({
      sourceUrl: "https://example.com/a",
      rating: 5,
      apiOnly: true,
      pubKey: "v2",
    });

    // 4. Public entries list contributor (entryIds fallback)
    const listContrib = createPublicEntriesCustomFieldsContributor();
    const lStmts = listContrib.buildStatements(d1 as never, { entryIds: [1, 2] });
    const lRes = await d1.batch(lStmts as never);
    const lState: { pluginMetaByEntry?: Map<number, Record<string, unknown>> } = {};
    listContrib.parseResults(lRes as never, 0, lState, undefined, lStmts.length);
    expect(lState.pluginMetaByEntry?.get(1)?.[CUSTOM_FIELDS_PLUGIN_ID]).toEqual({
      sourceUrl: "https://example.com/a",
      rating: 5,
      apiOnly: true,
      pubKey: "v2",
    });
    expect(lState.pluginMetaByEntry?.get(2)).toBeUndefined();

    // 5. Clearing via null deletes row
    const clearStmts: Array<{ run: () => Promise<unknown> }> = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: d1,
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: null },
        nowIso: "2026-12-23T01:00:00.000Z",
        statements: clearStmts,
      } as never,
    );
    for (const s of clearStmts) await s.run();
    const countRow = sqlite.prepare("SELECT COUNT(*) AS c FROM entry_custom_fields").get() as {
      c: number;
    };
    expect(countRow.c).toBe(0);
  });

  test("SSR renders safe card in matching slot, hides on protected entries, and escapes XSS", async () => {
    const slots = new Map<string, (ctx: Record<string, unknown>) => unknown>();
    const kernel = createKernel();
    kernel.provide("ssr", {
      extendPageBatch: () => () => {},
      addSlot: (name: string, fn: unknown) => {
        slots.set(name, fn as (ctx: Record<string, unknown>) => unknown);
        return () => {};
      },
    } as never);
    await kernel.mount(CUSTOM_FIELDS_PLUGIN_ID, customFieldsSsrPlugin);

    const values = {
      values: {
        sourceUrl: "https://example.com",
        rating: 5,
        internalNote: "secret",
        apiOnly: true,
      },
      adHoc: [{ key: "note", label: "Note", value: "<script>alert(1)</script>", public: true }],
    };
    expect(buildCardCustomFieldItems(values, SAMPLE_CONFIG, "zh-CN").length).toBe(3);

    const beforeSlot = slots.get("entry:before-content")!;
    const afterSlot = slots.get("entry:after-prose")!;

    const model = {
      entry: { isProtected: false },
      extras: {
        [CUSTOM_FIELDS_EXTRAS_KEY]: {
          displayPosition: SAMPLE_CONFIG.displayPosition,
          items: buildCardCustomFieldItems(values, SAMPLE_CONFIG, "zh-CN"),
        },
      },
    };
    const html = renderNode(
      beforeSlot({ mode: "entry", model, site: { locale: "zh-CN" } }) as never,
    );
    expect(html).toContain("data-rin-custom-fields");
    expect(html).toContain("原文出处");
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("internalNote");
    expect(html).not.toContain("secret");
    expect(html).not.toContain("API Only");
    expect(afterSlot({ mode: "entry", model, site: { locale: "zh-CN" } })).toBeNull();

    // Protected entry must render null
    expect(
      beforeSlot({
        mode: "entry",
        model: { ...model, entry: { isProtected: true } },
        site: { locale: "zh-CN" },
      }),
    ).toBeNull();
  });

  test("public entries contributor hydrates via pageSubQuery + pageBindArgs and entryIds fallback", async () => {
    const { sqlite, d1 } = setupDb();
    await ensureCustomFieldsTables(d1 as never);
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 0)")
      .run(CUSTOM_FIELDS_SETTING_KEY, JSON.stringify(SAMPLE_CONFIG));
    sqlite
      .prepare("INSERT INTO entries (id, slug) VALUES (1, 'post-1'), (2, 'post-2'), (3, 'post-3')")
      .run();
    sqlite
      .prepare(
        "INSERT INTO entry_custom_fields (entry_id, values_json, updated_at) VALUES (?, ?, ?)",
      )
      .run(
        1,
        JSON.stringify({
          values: {
            sourceUrl: "https://example.com/one",
            rating: 4,
            internalNote: "secret-one",
            apiOnly: false,
          },
          adHoc: [
            { key: "license", label: "License", value: "MIT", public: true },
            { key: "hiddenAdHoc", label: "Hidden", value: "nope", public: false },
          ],
        }),
        "2026-12-24T00:00:00.000Z",
      );
    sqlite
      .prepare(
        "INSERT INTO entry_custom_fields (entry_id, values_json, updated_at) VALUES (?, ?, ?)",
      )
      .run(
        2,
        JSON.stringify({
          values: { internalNote: "only-private" },
          adHoc: [{ key: "privAdHoc", label: "Priv", value: "hidden", public: false }],
        }),
        "2026-12-24T00:00:00.000Z",
      );
    sqlite
      .prepare(
        "INSERT INTO entry_custom_fields (entry_id, values_json, updated_at) VALUES (?, ?, ?)",
      )
      .run(
        3,
        JSON.stringify({
          values: { rating: 1 },
          adHoc: [],
        }),
        "2026-12-24T00:00:00.000Z",
      );

    const contributor = createPublicEntriesCustomFieldsContributor();

    // 1. RTT1 pageSubQuery + pageBindArgs path (stmtCount === 2)
    const pageStmts = contributor.buildStatements(d1 as never, {
      pageSubQuery: "SELECT id FROM entries WHERE slug != ? ORDER BY id ASC LIMIT ?",
      pageBindArgs: ["post-3", 2],
    });
    expect(pageStmts.length).toBe(2);
    const pageResults = await d1.batch(pageStmts as never);
    const pageState: { pluginMetaByEntry?: Map<number, Record<string, unknown>> } = {};
    const consumedPage = contributor.parseResults(
      pageResults as never,
      0,
      pageState,
      undefined,
      pageStmts.length,
    );
    expect(consumedPage).toBe(2);
    expect(pageState.pluginMetaByEntry?.get(1)?.[CUSTOM_FIELDS_PLUGIN_ID]).toEqual({
      sourceUrl: "https://example.com/one",
      rating: 4,
      apiOnly: false,
      license: "MIT",
    });
    expect(pageState.pluginMetaByEntry?.get(2)).toBeUndefined();
    expect(pageState.pluginMetaByEntry?.get(3)).toBeUndefined();

    // 2. Empty / missing entryIds returns [] and parseResults(stmtCount=0) is a no-op
    expect(contributor.buildStatements(d1 as never, {})).toEqual([]);
    expect(contributor.buildStatements(d1 as never, { entryIds: [] })).toEqual([]);
    const emptyState: { pluginMetaByEntry?: Map<number, Record<string, unknown>> } = {};
    expect(contributor.parseResults([], 0, emptyState, undefined, 0)).toBe(0);
    expect(emptyState.pluginMetaByEntry).toBeUndefined();

    // 3. entryIds fallback deduplicates and chunks at 80 IDs per statement
    const manyIds = [...Array.from({ length: 85 }, (_, idx) => idx + 1), 1, 3];
    const fallbackStmts = contributor.buildStatements(d1 as never, { entryIds: manyIds });
    expect(fallbackStmts.length).toBe(3); // 1 site_settings + 2 entry_custom_fields chunks (80 + 5)
    const fallbackResults = await d1.batch(fallbackStmts as never);
    const fallbackState: { pluginMetaByEntry?: Map<number, Record<string, unknown>> } = {};
    const consumedFallback = contributor.parseResults(
      fallbackResults as never,
      0,
      fallbackState,
      undefined,
      fallbackStmts.length,
    );
    expect(consumedFallback).toBe(3);
    expect(fallbackState.pluginMetaByEntry?.get(1)?.[CUSTOM_FIELDS_PLUGIN_ID]).toEqual({
      sourceUrl: "https://example.com/one",
      rating: 4,
      apiOnly: false,
      license: "MIT",
    });
    expect(fallbackState.pluginMetaByEntry?.get(2)).toBeUndefined();
    expect(fallbackState.pluginMetaByEntry?.get(3)?.[CUSTOM_FIELDS_PLUGIN_ID]).toEqual({
      rating: 1,
    });
  });
});
