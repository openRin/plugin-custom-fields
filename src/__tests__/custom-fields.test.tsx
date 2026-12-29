/** @jsxImportSource @openrin/jsx */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import { renderNode } from "@openrin/jsx";
import { createKernel } from "@openrin/plugin-kernel";
import { handleAppError } from "@openrin/server/errors";
import { findTablesForEntityTag, wrapD1ForReadTrace } from "@openrin/server/input-provenance";
import {
  buildCardCustomFieldItems,
  CUSTOM_FIELDS_EXTRAS_KEY,
  CUSTOM_FIELDS_PLUGIN_ID,
  CUSTOM_FIELDS_SETTING_KEY,
  type CustomFieldsConfig,
  DEFAULT_CUSTOM_FIELDS_CONFIG,
  filterPublicCustomFields,
  isValidFieldKey,
  normalizeCustomFieldsConfig,
  normalizeEntryCustomFields,
  resolveFieldLabel,
} from "../lib/types.ts";
import { ensureCustomFieldsTables, hasCustomFieldsTable } from "../migrations.ts";
import {
  attachAdminHydratePlan,
  createPublicEntriesCustomFieldsContributor,
  createPublicEntryCustomFieldsContributor,
} from "../server/contributors.ts";
import { createCustomFieldsRoutes } from "../server/routes.ts";
import { writeCustomFieldsConfig } from "../server/storage.ts";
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

  test("hasCustomFieldsTable caches positively, coalesces concurrent checks, and guards hydrate-batch-plan with zero DDL", async () => {
    const { sqlite, d1 } = setupDb();
    const executedSql: string[] = [];
    const trackedDb = {
      prepare(sql: string) {
        executedSql.push(sql);
        return d1.prepare(sql);
      },
      batch: d1.batch,
    };

    // Unmigrated DB: returns false and executes no DDL
    expect(await hasCustomFieldsTable(trackedDb as never)).toBe(false);
    expect(executedSql.some((s) => /CREATE|INSERT|UPDATE|DELETE/i.test(s))).toBe(false);

    // hydrate-batch-plan skips safely when table does not exist
    const kernel = createKernel();
    kernel.provide("db", { raw: trackedDb } as never);
    kernel.provide("router", {
      route: () => () => {},
      use: () => () => {},
      lazy: () => () => {},
    } as never);
    await kernel.mount(CUSTOM_FIELDS_PLUGIN_ID, customFieldsServerPlugin);

    const hydrateStmts: unknown[] = [];
    const applyResults: unknown[] = [];
    await kernel.events.serial(
      "entry:hydrate-batch-plan" as never,
      {
        db: trackedDb,
        entryIds: [1, 2],
        statements: hydrateStmts,
        applyResults,
      } as never,
    );
    expect(hydrateStmts.length).toBe(0);
    expect(applyResults.length).toBe(0);
    expect(executedSql.some((s) => /CREATE TABLE/i.test(s))).toBe(false);

    // Create table via sqlite directly so WeakSet is not pre-populated by ensureCustomFieldsTables
    sqlite.exec(
      "CREATE TABLE entry_custom_fields (entry_id INTEGER PRIMARY KEY NOT NULL, values_json TEXT NOT NULL, updated_at TEXT NOT NULL)",
    );
    executedSql.length = 0;

    // Concurrent calls coalesce to a single sqlite_master lookup
    const [r1, r2, r3] = await Promise.all([
      hasCustomFieldsTable(trackedDb as never),
      hasCustomFieldsTable(trackedDb as never),
      hasCustomFieldsTable(trackedDb as never),
    ]);
    expect([r1, r2, r3]).toEqual([true, true, true]);
    expect(executedSql.filter((s) => s.includes("sqlite_master")).length).toBe(1);

    // Subsequent call uses positive WeakSet cache (0 queries)
    executedSql.length = 0;
    expect(await hasCustomFieldsTable(trackedDb as never)).toBe(true);
    expect(executedSql.length).toBe(0);

    // Now hydrate-batch-plan attaches statement with zero DDL
    const nextStmts: unknown[] = [];
    await kernel.events.serial(
      "entry:hydrate-batch-plan" as never,
      {
        db: trackedDb,
        entryIds: [1, 2],
        statements: nextStmts,
        applyResults: [],
      } as never,
    );
    expect(nextStmts.length).toBe(1);
    expect(executedSql.some((s) => /CREATE|INSERT|UPDATE|DELETE/i.test(s))).toBe(false);
  });

  test("writeCustomFieldsConfig skips D1 write and cache.epoch bump when unchanged", async () => {
    const { sqlite, d1 } = setupDb();
    const writes: string[] = [];
    const trackedDb = {
      prepare(sql: string) {
        if (/INSERT|UPDATE|DELETE/i.test(sql)) writes.push(sql);
        return d1.prepare(sql);
      },
      batch: async (stmts: Array<{ all: () => Promise<{ results: unknown[] }> }>) =>
        d1.batch(stmts),
    };

    // Initial write inserts config + bumps epoch
    await writeCustomFieldsConfig(trackedDb as never, SAMPLE_CONFIG);
    expect(writes.length).toBeGreaterThan(0);

    const epochBefore = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string } | null;

    // Identical write (even with differently ordered field keys) is a no-op
    writes.length = 0;
    const reorderedConfig: CustomFieldsConfig = {
      fields: SAMPLE_CONFIG.fields.map((f) => ({ ...f })),
      allowAdHoc: SAMPLE_CONFIG.allowAdHoc,
      displayPosition: SAMPLE_CONFIG.displayPosition,
    };
    await writeCustomFieldsConfig(trackedDb as never, reorderedConfig);
    expect(writes.length).toBe(0);

    const epochAfterNoop = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string } | null;
    expect(epochAfterNoop?.value_json).toBe(epochBefore?.value_json);

    // Changed write persists and bumps epoch
    writes.length = 0;
    await writeCustomFieldsConfig(trackedDb as never, {
      ...SAMPLE_CONFIG,
      allowAdHoc: false,
    });
    expect(writes.length).toBeGreaterThan(0);
    const epochAfterChange = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string } | null;
    expect(epochAfterChange?.value_json).not.toBe(epochBefore?.value_json);
  });

  test("entry:write-batch skips unchanged UPDATE and redundant DELETE on existing entries", async () => {
    const { sqlite, d1 } = setupDb();
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 0)")
      .run(CUSTOM_FIELDS_SETTING_KEY, JSON.stringify(SAMPLE_CONFIG));
    sqlite.prepare("INSERT INTO entries (id, slug) VALUES (1, 'post-1'), (2, 'post-2')").run();

    const kernel = createKernel();
    kernel.provide("db", { raw: d1 } as never);
    kernel.provide("router", {
      route: () => () => {},
      use: () => () => {},
      lazy: () => () => {},
    } as never);
    await kernel.mount(CUSTOM_FIELDS_PLUGIN_ID, customFieldsServerPlugin);

    // Clearing absent row on unmigrated DB emits 0 statements and 0 DDL
    const unmigratedClear: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: d1,
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: null },
        nowIso: "2026-12-24T00:00:00.000Z",
        statements: unmigratedClear,
      } as never,
    );
    expect(unmigratedClear.length).toBe(0);
    const tableExists = sqlite
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entry_custom_fields'")
      .get();
    expect(tableExists).toBeNull();

    // Seed row for entry 1
    await ensureCustomFieldsTables(d1 as never);
    const initialValue = {
      values: { rating: 5 },
      adHoc: [{ key: "edition", label: "Edition", value: "v1", public: true }],
    };
    sqlite
      .prepare(
        "INSERT INTO entry_custom_fields (entry_id, values_json, updated_at) VALUES (?, ?, ?)",
      )
      .run(1, JSON.stringify(initialValue), "2026-12-24T00:00:00.000Z");

    // Unchanged update skips pushing UPDATE statement
    const noopUpdate: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: d1,
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: {
          [CUSTOM_FIELDS_PLUGIN_ID]: {
            adHoc: [{ public: true, value: "v1", label: "Edition", key: "edition" }],
            values: { rating: 5 },
          },
        },
        nowIso: "2026-12-24T01:00:00.000Z",
        statements: noopUpdate,
      } as never,
    );
    expect(noopUpdate.length).toBe(0);

    // Changed update pushes UPDATE statement
    const changedUpdate: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: d1,
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: {
          [CUSTOM_FIELDS_PLUGIN_ID]: { values: { rating: 4 }, adHoc: [] },
        },
        nowIso: "2026-12-24T02:00:00.000Z",
        statements: changedUpdate,
      } as never,
    );
    expect(changedUpdate.length).toBe(1);

    // Clearing absent entry 2 skips DELETE
    const absentDelete: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: d1,
        entryId: 2,
        isNew: false,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: null },
        nowIso: "2026-12-24T02:00:00.000Z",
        statements: absentDelete,
      } as never,
    );
    expect(absentDelete.length).toBe(0);

    // Clearing present entry 1 pushes DELETE
    const presentDelete: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: d1,
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: null },
        nowIso: "2026-12-24T02:00:00.000Z",
        statements: presentDelete,
      } as never,
    );
    expect(presentDelete.length).toBe(1);
  });

  test("PUT /config returns 503 with X-Rin-Degraded on D1 read-only or quota errors", async () => {
    const errorCases = [
      new Error("D1_ERROR: daily row write limit exceeded"),
      new Error("SQLITE_READONLY: attempt to write a readonly database"),
      new Error("database is read-only"),
    ];

    const mountWithDb = (db: unknown) => {
      const host = new Router();
      host.onError((err, c) => handleAppError(err, c as never));
      host.use("*", async (c, next) => {
        c.set("user", { id: 1, role: "admin" } as never);
        c.set("rawDb", db as never);
        await next();
      });
      host.route("/", createCustomFieldsRoutes() as never);
      return host;
    };

    for (const err of errorCases) {
      const failingDb = {
        prepare: () => ({
          bind: () => ({
            first: async () => null,
            all: async () => {
              throw err;
            },
            run: async () => {
              throw err;
            },
          }),
        }),
        batch: async () => {
          throw err;
        },
      };
      const host = mountWithDb(failingDb);
      const req = new Request("http://localhost/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json", "Accept-Language": "en" },
        body: JSON.stringify(SAMPLE_CONFIG),
      });
      const res = await host.fetch(req);
      expect(res.status).toBe(503);
      expect(res.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
      expect(res.headers.get("X-Rin-Skip-D1-Bookmark")).toBe("1");
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      const json = (await res.json()) as { error?: { code?: string; messageKey?: string } };
      expect(json.error?.code).toBe("SERVICE_UNAVAILABLE");
      expect(json.error?.messageKey).toBe("customFields.writeUnavailable");
    }

    // Unexpected errors propagate instead of turning into 503 quota degradation
    const unexpectedErr = new Error("unexpected boom");
    const brokenDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            throw unexpectedErr;
          },
        }),
      }),
      batch: async () => {
        throw unexpectedErr;
      },
    };
    const host = mountWithDb(brokenDb);
    const req = new Request("http://localhost/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(SAMPLE_CONFIG),
    });
    const unexpectedRes = await host.fetch(req);
    expect(unexpectedRes.status).toBe(500);
    expect(unexpectedRes.headers.get("X-Rin-Degraded")).toBeNull();
  });

  test("server and SSR register entry provenance and SSR traces custom_fields.config fields", async () => {
    const serverKernel = createKernel();
    const registeredRules: unknown[] = [];
    serverKernel.provide("db", { raw: {} } as never);
    serverKernel.provide("router", {
      route: () => () => {},
      use: () => () => {},
      lazy: () => () => {},
    } as never);
    serverKernel.provide("cache", {
      invalidateIsolate: () => {},
      registerTableProvenance: (rule: unknown) => {
        registeredRules.push(rule);
        return () => {};
      },
    } as never);
    await serverKernel.mount(CUSTOM_FIELDS_PLUGIN_ID, customFieldsServerPlugin);
    expect(registeredRules).toEqual([
      {
        table: "entry_custom_fields",
        entityIdColumns: ["entry_id"],
        entityTagPrefix: "entry",
        listTag: "entries:list",
      },
    ]);

    let batchContributor:
      | ((ctx: { db: unknown; params: Record<string, unknown> }) => {
          statements?: unknown[];
          parse?: (
            results: ReadonlyArray<{ results?: unknown[] }>,
            state: Record<string, unknown>,
          ) => void;
        })
      | undefined;
    const ssrKernel = createKernel();
    ssrKernel.provide("ssr", {
      extendPageBatch: (_kind: string, fn: typeof batchContributor) => {
        batchContributor = fn;
        return () => {};
      },
      addSlot: () => () => {},
    } as never);
    await ssrKernel.mount(CUSTOM_FIELDS_PLUGIN_ID, customFieldsSsrPlugin);
    expect(findTablesForEntityTag("entry:42")).toContain("entry_custom_fields");

    // Field-level trace proxy replaces coarse setting:custom_fields.config tag
    const { sqlite, d1 } = setupDb();
    await ensureCustomFieldsTables(d1 as never);
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 0)")
      .run(
        CUSTOM_FIELDS_SETTING_KEY,
        JSON.stringify({ ...SAMPLE_CONFIG, displayPosition: "none" }),
      );
    const deps = new Set<string>();
    const tracedDb = wrapD1ForReadTrace(d1 as never, deps);
    const contribution = batchContributor!({ db: tracedDb, params: {} });
    const results = await tracedDb.batch(contribution.statements as never);
    contribution.parse?.(results as never, {});
    expect(deps.has(`setting:${CUSTOM_FIELDS_SETTING_KEY}`)).toBe(false);
    expect(deps.has(`setting:${CUSTOM_FIELDS_SETTING_KEY}.displayPosition`)).toBe(true);
    expect(deps.has(`setting:${CUSTOM_FIELDS_SETTING_KEY}.fields`)).toBe(false);
  });

  test("GET /schema and GET /config return default config when site_settings is missing and propagate other errors", async () => {
    const mountWithDb = (db: unknown) => {
      const host = new Router();
      host.onError((err, c) => handleAppError(err, c as never));
      host.use("*", async (c, next) => {
        c.set("user", { id: 1, role: "admin" } as never);
        c.set("rawDb", db as never);
        await next();
      });
      host.route("/", createCustomFieldsRoutes() as never);
      return host;
    };

    // Real SQLite DB without site_settings table
    const sqlite = new Database(":memory:");
    const emptyDb = createD1FromSqlite(sqlite);
    const emptyHost = mountWithDb(emptyDb);
    for (const path of ["/schema", "/config"]) {
      const res = await emptyHost.fetch(new Request(`http://localhost${path}`));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(DEFAULT_CUSTOM_FIELDS_CONFIG);
    }

    // Cause-wrapped missing site_settings error (including main.site_settings)
    const wrappedDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            throw new Error("D1 wrapper error", {
              cause: new Error("D1_ERROR: no such table: main.site_settings"),
            });
          },
        }),
      }),
    };
    const wrappedHost = mountWithDb(wrappedDb);
    for (const path of ["/schema", "/config"]) {
      const res = await wrappedHost.fetch(new Request(`http://localhost${path}`));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(DEFAULT_CUSTOM_FIELDS_CONFIG);
    }

    // Non-missing-site_settings errors still propagate as 500
    const brokenDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            throw new Error("D1_ERROR: no such column: value_json");
          },
        }),
      }),
    };
    const brokenHost = mountWithDb(brokenDb);
    for (const path of ["/schema", "/config"]) {
      const res = await brokenHost.fetch(new Request(`http://localhost${path}`));
      expect(res.status).toBe(500);
    }
  });

  test("entry:hydrate-batch-plan avoids per-request sqlite_master RTTs across fresh D1 session wrappers", async () => {
    const { sqlite, d1 } = setupDb();
    let sqliteMasterCount = 0;
    let ddlCount = 0;
    let rttCount = 0;

    const wrapSession = () => ({
      prepare(sql: string) {
        const stmt = d1.prepare(sql);
        const wrapStmt = (s: typeof stmt): typeof stmt => ({
          bind: (...args: unknown[]) => wrapStmt(s.bind(...args)),
          first: async () => {
            rttCount += 1;
            if (sql.includes("sqlite_master")) sqliteMasterCount += 1;
            if (/CREATE|ALTER|DROP/i.test(sql)) ddlCount += 1;
            return s.first();
          },
          all: async () => {
            rttCount += 1;
            if (sql.includes("sqlite_master")) sqliteMasterCount += 1;
            if (/CREATE|ALTER|DROP/i.test(sql)) ddlCount += 1;
            return s.all();
          },
          run: async () => {
            rttCount += 1;
            if (sql.includes("sqlite_master")) sqliteMasterCount += 1;
            if (/CREATE|ALTER|DROP/i.test(sql)) ddlCount += 1;
            return s.run();
          },
        });
        return wrapStmt(stmt);
      },
      batch: async (stmts: Array<{ all: () => Promise<{ results: unknown[] }> }>) => {
        rttCount += 1;
        return d1.batch(stmts);
      },
    });

    const kernel = createKernel();
    kernel.provide("db", { raw: wrapSession() } as never);
    kernel.provide("router", {
      route: () => () => {},
      use: () => () => {},
      lazy: () => () => {},
    } as never);
    await kernel.mount(CUSTOM_FIELDS_PLUGIN_ID, customFieldsServerPlugin);

    // Unmigrated DB: returns 0 statements and 0 DDL
    const unmigratedStmts: unknown[] = [];
    await kernel.events.serial(
      "entry:hydrate-batch-plan" as never,
      { db: wrapSession(), entryIds: [1], statements: unmigratedStmts, applyResults: [] } as never,
    );
    expect(unmigratedStmts.length).toBe(0);
    expect(sqliteMasterCount).toBe(1);
    expect(ddlCount).toBe(0);

    // Create table directly; concurrent wrapped sessions coalesce to 1 sqlite_master RTT
    sqlite.exec(
      "CREATE TABLE entry_custom_fields (entry_id INTEGER PRIMARY KEY NOT NULL, values_json TEXT NOT NULL, updated_at TEXT NOT NULL)",
    );
    sqliteMasterCount = 0;
    rttCount = 0;

    const plans = [[], [], []] as unknown[][];
    await Promise.all(
      plans.map((statements) =>
        kernel.events.serial(
          "entry:hydrate-batch-plan" as never,
          { db: wrapSession(), entryIds: [1, 2], statements, applyResults: [] } as never,
        ),
      ),
    );
    expect(plans.map((p) => p.length)).toEqual([1, 1, 1]);
    expect(sqliteMasterCount).toBe(1);
    expect(rttCount).toBe(1);
    expect(ddlCount).toBe(0);

    // Subsequent requests with brand-new session wrappers execute 0 sqlite_master RTTs
    sqliteMasterCount = 0;
    rttCount = 0;
    for (let i = 0; i < 5; i += 1) {
      const statements: unknown[] = [];
      await kernel.events.serial(
        "entry:hydrate-batch-plan" as never,
        { db: wrapSession(), entryIds: [1, 2], statements, applyResults: [] } as never,
      );
      expect(statements.length).toBe(1);
    }
    expect(sqliteMasterCount).toBe(0);
    expect(rttCount).toBe(0);
    expect(ddlCount).toBe(0);
  });

  test("entry:write-batch batches pre-reads and skips unnecessary queries and DDL", async () => {
    const { sqlite, d1 } = setupDb();
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 0)")
      .run(CUSTOM_FIELDS_SETTING_KEY, JSON.stringify(SAMPLE_CONFIG));
    sqlite.prepare("INSERT INTO entries (id, slug) VALUES (1, 'post-1'), (2, 'post-2')").run();

    const ops: string[] = [];
    const wrapSession = () => {
      let inBatch = false;
      return {
        prepare(sql: string) {
          const stmt = d1.prepare(sql);
          const wrapStmt = (s: typeof stmt): typeof stmt => ({
            bind: (...args: unknown[]) => wrapStmt(s.bind(...args)),
            first: async () => {
              if (!inBatch) ops.push(`FIRST:${sql}`);
              return s.first();
            },
            all: async () => {
              if (!inBatch) ops.push(`ALL:${sql}`);
              return s.all();
            },
            run: async () => {
              if (!inBatch) ops.push(`RUN:${sql}`);
              return s.run();
            },
          });
          return wrapStmt(stmt);
        },
        batch: async (stmts: Array<{ all: () => Promise<{ results: unknown[] }> }>) => {
          ops.push(`BATCH:${stmts.length}`);
          inBatch = true;
          try {
            return await d1.batch(stmts);
          } finally {
            inBatch = false;
          }
        },
      };
    };

    const kernel = createKernel();
    kernel.provide("db", { raw: wrapSession() } as never);
    kernel.provide("router", {
      route: () => () => {},
      use: () => () => {},
      lazy: () => () => {},
    } as never);
    await kernel.mount(CUSTOM_FIELDS_PLUGIN_ID, customFieldsServerPlugin);

    // 1. Payload without custom-fields key: 0 RTTs
    ops.length = 0;
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: wrapSession(),
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: { other: { a: 1 } },
        nowIso: "2026-12-29T00:00:00.000Z",
        statements: [],
      } as never,
    );
    expect(ops).toEqual([]);

    // 2. Empty payload on new entry: 0 RTTs (skips site_settings read)
    ops.length = 0;
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: wrapSession(),
        entryId: 0,
        entrySlug: "post-new",
        isNew: true,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: { values: { rating: null }, adHoc: [] } },
        nowIso: "2026-12-29T00:00:00.000Z",
        statements: [],
      } as never,
    );
    expect(ops).toEqual([]);

    // 3. New entry without slug and entryId 0: 0 RTTs
    ops.length = 0;
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: wrapSession(),
        entryId: 0,
        isNew: true,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: { values: { rating: 5 }, adHoc: [] } },
        nowIso: "2026-12-29T00:00:00.000Z",
        statements: [],
      } as never,
    );
    expect(ops).toEqual([]);

    // 4. Null clear on unmigrated DB: 1 SELECT RTT, 0 sqlite_master, 0 DDL, 0 statements
    ops.length = 0;
    const unmigratedClear: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: wrapSession(),
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: null },
        nowIso: "2026-12-29T00:00:00.000Z",
        statements: unmigratedClear,
      } as never,
    );
    expect(unmigratedClear.length).toBe(0);
    expect(ops.length).toBe(1);
    expect(ops[0]).toContain("entry_custom_fields");
    expect(ops.some((o) => o.includes("sqlite_master") || o.includes("CREATE TABLE"))).toBe(false);

    // 5. Update on unmigrated DB with only invalid URL (normalizes empty): 0 DDL, 0 statements
    const invalidOnlyStmts: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: wrapSession(),
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: {
          [CUSTOM_FIELDS_PLUGIN_ID]: { values: { sourceUrl: "javascript:alert(1)" }, adHoc: [] },
        },
        nowIso: "2026-12-29T00:00:00.000Z",
        statements: invalidOnlyStmts,
      } as never,
    );
    expect(invalidOnlyStmts.length).toBe(0);
    expect(
      sqlite
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entry_custom_fields'",
        )
        .get(),
    ).toBeNull();

    // 6. Update on unmigrated DB with valid value creates table and emits INSERT
    const firstWriteStmts: Array<{ run: () => Promise<unknown> }> = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: wrapSession(),
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: { values: { rating: 5 }, adHoc: [] } },
        nowIso: "2026-12-29T00:00:00.000Z",
        statements: firstWriteStmts,
      } as never,
    );
    expect(firstWriteStmts.length).toBe(1);
    for (const s of firstWriteStmts) await s.run();

    // 7. Subsequent update with fresh session wrapper uses 1 BATCH RTT (no DDL, no sqlite_master)
    ops.length = 0;
    const noopStmts: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: wrapSession(),
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: { values: { rating: 5 }, adHoc: [] } },
        nowIso: "2026-12-29T01:00:00.000Z",
        statements: noopStmts,
      } as never,
    );
    expect(noopStmts.length).toBe(0);
    expect(ops).toEqual(["BATCH:2"]);

    ops.length = 0;
    const updateStmts: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: wrapSession(),
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: { values: { rating: 4 }, adHoc: [] } },
        nowIso: "2026-12-29T02:00:00.000Z",
        statements: updateStmts,
      } as never,
    );
    expect(updateStmts.length).toBe(1);
    expect(ops).toEqual(["BATCH:2"]);

    // 8. Empty payload on existing entry uses 1 SELECT RTT (skips site_settings & sqlite_master)
    ops.length = 0;
    const emptyClearStmts: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: wrapSession(),
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: { values: {}, adHoc: [] } },
        nowIso: "2026-12-29T03:00:00.000Z",
        statements: emptyClearStmts,
      } as never,
    );
    expect(emptyClearStmts.length).toBe(1);
    expect(ops.length).toBe(1);
    expect(ops[0]).toContain("entry_custom_fields");

    // 9. Warm create by slug skips CREATE TABLE IF NOT EXISTS (only 1 site_settings RTT)
    ops.length = 0;
    const createStmts: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: wrapSession(),
        entryId: 0,
        entrySlug: "post-2",
        isNew: true,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: { values: { rating: 3 }, adHoc: [] } },
        nowIso: "2026-12-29T04:00:00.000Z",
        statements: createStmts,
      } as never,
    );
    expect(createStmts.length).toBe(1);
    expect(ops.length).toBe(1);
    expect(ops[0]).toContain("site_settings");

    // 10. Warm hydrate-batch-plan skips sqlite_master (0 RTTs)
    ops.length = 0;
    const hydrateStmts: unknown[] = [];
    await kernel.events.serial(
      "entry:hydrate-batch-plan" as never,
      { db: wrapSession(), entryIds: [1, 2], statements: hydrateStmts, applyResults: [] } as never,
    );
    expect(hydrateStmts.length).toBe(1);
    expect(ops).toEqual([]);

    // 11. Unexpected DB errors propagate from entry:write-batch
    const failingDb = {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            throw new Error("D1_ERROR: no such column: value_json");
          },
        }),
      }),
      batch: async () => {
        throw new Error("D1_ERROR: no such column: value_json");
      },
    };
    await expect(
      kernel.events.serial(
        "entry:write-batch" as never,
        {
          db: failingDb,
          entryId: 1,
          isNew: false,
          body: {},
          pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: { values: { rating: 2 }, adHoc: [] } },
          nowIso: "2026-12-29T05:00:00.000Z",
          statements: [],
        } as never,
      ),
    ).rejects.toThrow("no such column: value_json");

    // 12. Missing site_settings falls back cleanly to default config while still reading entry_custom_fields
    const noSiteSettingsSqlite = new Database(":memory:");
    noSiteSettingsSqlite.exec(
      "CREATE TABLE entry_custom_fields (entry_id INTEGER PRIMARY KEY NOT NULL, values_json TEXT NOT NULL, updated_at TEXT NOT NULL)",
    );
    noSiteSettingsSqlite
      .prepare(
        "INSERT INTO entry_custom_fields (entry_id, values_json, updated_at) VALUES (?, ?, ?)",
      )
      .run(1, JSON.stringify({ values: { rating: 5 }, adHoc: [] }), "2026-12-29T00:00:00.000Z");
    const noSiteSettingsDb = createD1FromSqlite(noSiteSettingsSqlite);
    const fallbackNoopStmts: unknown[] = [];
    await kernel.events.serial(
      "entry:write-batch" as never,
      {
        db: noSiteSettingsDb,
        entryId: 1,
        isNew: false,
        body: {},
        pluginMeta: { [CUSTOM_FIELDS_PLUGIN_ID]: { values: { rating: 5 }, adHoc: [] } },
        nowIso: "2026-12-29T06:00:00.000Z",
        statements: fallbackNoopStmts,
      } as never,
    );
    expect(fallbackNoopStmts.length).toBe(0);
  });
});
