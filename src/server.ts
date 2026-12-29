import { isStoredJsonUnchanged } from "@openrin/core";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import {
  CUSTOM_FIELDS_PLUGIN_ID,
  CUSTOM_FIELDS_SETTING_KEY,
  CUSTOM_FIELDS_TABLE_PROVENANCE,
  type CustomFieldsConfig,
  DEFAULT_CUSTOM_FIELDS_CONFIG,
  isEntryCustomFieldsEmpty,
  normalizeEntryCustomFields,
  parseCustomFieldsConfigJson,
} from "./lib/types.ts";
import {
  CUSTOM_FIELDS_MIGRATIONS,
  CUSTOM_FIELDS_OWNED_TABLES,
  ensureCustomFieldsTables,
  hasCustomFieldsTable,
  isMissingCustomFieldsTableError,
  markCustomFieldsTablePresent,
} from "./migrations.ts";
import {
  attachAdminHydratePlan,
  createPublicEntriesCustomFieldsContributor,
  createPublicEntryCustomFieldsContributor,
} from "./server/contributors.ts";
import { registerCustomFieldsServerErrors } from "./server/errors.ts";
import { isMissingSiteSettingsTableError, readCustomFieldsConfig } from "./server/storage.ts";

registerCustomFieldsServerErrors();

export { CUSTOM_FIELDS_MIGRATIONS };

function hasCandidateCustomFields(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const src = raw as { values?: unknown; adHoc?: unknown };
  if (src.values && typeof src.values === "object" && !Array.isArray(src.values)) {
    for (const val of Object.values(src.values)) {
      if (val !== undefined && val !== null) return true;
    }
  }
  if (Array.isArray(src.adHoc) && src.adHoc.length > 0) return true;
  return false;
}

function defaultCustomFieldsConfig(): CustomFieldsConfig {
  return { ...DEFAULT_CUSTOM_FIELDS_CONFIG, fields: [] };
}

export const customFieldsServerPlugin = defineServerPlugin({
  id: CUSTOM_FIELDS_PLUGIN_ID,
  name: "Entry Custom Fields",
  version: "1.0.0",
  description: "Structured global schema and optional ad-hoc key-value custom fields for articles",
  defaultEnabled: true,
  ownedTables: CUSTOM_FIELDS_OWNED_TABLES,
  migrations: CUSTOM_FIELDS_MIGRATIONS,
  inject: { required: ["db", "router"], optional: ["cache"] },
  apply(ctx) {
    registerCustomFieldsServerErrors();
    const dbService = ctx.require("db");
    const router = ctx.require("router");
    // Scope table-existence caching to the mounted plugin instance (isolate) so
    // per-request D1 session wrappers do not trigger repeated sqlite_master or DDL RTTs.
    const isolateCacheKey = {};

    ctx.onDispose(
      router.lazy("/v1/admin/custom-fields", () =>
        import("./server/routes.ts").then((m) => m.createCustomFieldsRoutes()),
      ),
    );

    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      if (cache.registerTableProvenance) {
        cacheCtx.onDispose(cache.registerTableProvenance(CUSTOM_FIELDS_TABLE_PROVENANCE));
      }
    });

    ctx.on("entry:write-batch", async (payload) => {
      const meta =
        payload.pluginMeta ??
        (payload.body.pluginMeta && typeof payload.body.pluginMeta === "object"
          ? (payload.body.pluginMeta as Record<string, unknown>)
          : undefined);
      if (!meta || !Object.hasOwn(meta, CUSTOM_FIELDS_PLUGIN_ID)) return;

      const targetDb = payload.db ?? dbService.raw;
      const incoming = meta[CUSTOM_FIELDS_PLUGIN_ID];

      const pushDeleteIfPresent = async () => {
        if (payload.isNew || payload.entryId <= 0) return;
        let existing: { values_json?: string } | null;
        try {
          existing = await targetDb
            .prepare("SELECT values_json FROM entry_custom_fields WHERE entry_id = ? LIMIT 1")
            .bind(payload.entryId)
            .first<{ values_json?: string }>();
        } catch (err) {
          if (isMissingCustomFieldsTableError(err)) return;
          throw err;
        }
        markCustomFieldsTablePresent(isolateCacheKey);
        if (!existing) return;
        payload.statements.push(
          targetDb
            .prepare("DELETE FROM entry_custom_fields WHERE entry_id = ?")
            .bind(payload.entryId),
        );
      };

      if (incoming === null || !hasCandidateCustomFields(incoming)) {
        await pushDeleteIfPresent();
        return;
      }

      const canInsertBySlug = payload.isNew && Boolean(payload.entrySlug);
      const canWriteById = !canInsertBySlug && payload.entryId > 0;
      if (!canInsertBySlug && !canWriteById) return;

      if (canInsertBySlug) {
        const config = await readCustomFieldsConfig(targetDb);
        const normalized = normalizeEntryCustomFields(incoming, config);
        if (isEntryCustomFieldsEmpty(normalized)) return;
        await ensureCustomFieldsTables(targetDb, isolateCacheKey);
        const json = JSON.stringify(normalized);
        payload.statements.push(
          targetDb
            .prepare(
              "INSERT INTO entry_custom_fields (entry_id, values_json, updated_at) SELECT id, ?, ? FROM entries WHERE slug = ? LIMIT 1 ON CONFLICT(entry_id) DO UPDATE SET values_json = excluded.values_json, updated_at = excluded.updated_at",
            )
            .bind(json, payload.nowIso, payload.entrySlug),
        );
        return;
      }

      let config: CustomFieldsConfig;
      let existing: { values_json?: string } | null = null;
      let tableKnownPresent = false;
      let loadedViaBatch = false;

      if (typeof targetDb.batch === "function") {
        try {
          const results = await targetDb.batch([
            targetDb
              .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
              .bind(CUSTOM_FIELDS_SETTING_KEY),
            targetDb
              .prepare("SELECT values_json FROM entry_custom_fields WHERE entry_id = ? LIMIT 1")
              .bind(payload.entryId),
          ]);
          markCustomFieldsTablePresent(isolateCacheKey);
          const cfgRow = results[0]?.results?.[0] as { value_json?: string } | undefined;
          const existingRow = results[1]?.results?.[0] as { values_json?: string } | undefined;
          config = cfgRow
            ? parseCustomFieldsConfigJson(cfgRow.value_json)
            : defaultCustomFieldsConfig();
          existing = existingRow ?? null;
          tableKnownPresent = true;
          loadedViaBatch = true;
        } catch (err) {
          if (isMissingCustomFieldsTableError(err)) {
            config = await readCustomFieldsConfig(targetDb);
            loadedViaBatch = true;
          } else if (!isMissingSiteSettingsTableError(err)) {
            throw err;
          } else {
            config = defaultCustomFieldsConfig();
          }
        }
      } else {
        config = await readCustomFieldsConfig(targetDb);
      }

      if (!loadedViaBatch) {
        try {
          const row = await targetDb
            .prepare("SELECT values_json FROM entry_custom_fields WHERE entry_id = ? LIMIT 1")
            .bind(payload.entryId)
            .first<{ values_json?: string }>();
          markCustomFieldsTablePresent(isolateCacheKey);
          existing = row ?? null;
          tableKnownPresent = true;
        } catch (err) {
          if (!isMissingCustomFieldsTableError(err)) throw err;
        }
      }

      const normalized = normalizeEntryCustomFields(incoming, config);
      if (isEntryCustomFieldsEmpty(normalized)) {
        if (!payload.isNew && existing) {
          payload.statements.push(
            targetDb
              .prepare("DELETE FROM entry_custom_fields WHERE entry_id = ?")
              .bind(payload.entryId),
          );
        }
        return;
      }

      if (existing && isStoredJsonUnchanged(existing.values_json, normalized)) return;
      if (!tableKnownPresent) {
        await ensureCustomFieldsTables(targetDb, isolateCacheKey);
      }
      const json = JSON.stringify(normalized);
      payload.statements.push(
        targetDb
          .prepare(
            "INSERT INTO entry_custom_fields (entry_id, values_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(entry_id) DO UPDATE SET values_json = excluded.values_json, updated_at = excluded.updated_at",
          )
          .bind(payload.entryId, json, payload.nowIso),
      );
    });

    ctx.on("entry:hydrate-batch-plan", async (payload) => {
      if (!(await hasCustomFieldsTable(payload.db ?? dbService.raw, isolateCacheKey))) return;
      attachAdminHydratePlan(payload);
    });

    ctx.on("public:entry-contributors", (contributors) => [
      ...contributors,
      createPublicEntryCustomFieldsContributor(),
    ]);

    ctx.on("public:entries-contributors", (contributors) => [
      ...contributors,
      createPublicEntriesCustomFieldsContributor(),
    ]);
  },
});

export default customFieldsServerPlugin;
