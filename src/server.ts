import { isStoredJsonUnchanged } from "@openrin/core";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import {
  CUSTOM_FIELDS_PLUGIN_ID,
  CUSTOM_FIELDS_TABLE_PROVENANCE,
  isEntryCustomFieldsEmpty,
  normalizeEntryCustomFields,
} from "./lib/types.ts";
import {
  CUSTOM_FIELDS_MIGRATIONS,
  CUSTOM_FIELDS_OWNED_TABLES,
  ensureCustomFieldsTables,
  hasCustomFieldsTable,
} from "./migrations.ts";
import {
  attachAdminHydratePlan,
  createPublicEntriesCustomFieldsContributor,
  createPublicEntryCustomFieldsContributor,
} from "./server/contributors.ts";
import { registerCustomFieldsServerErrors } from "./server/errors.ts";
import { readCustomFieldsConfig } from "./server/storage.ts";

registerCustomFieldsServerErrors();

export { CUSTOM_FIELDS_MIGRATIONS };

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
        if (!(await hasCustomFieldsTable(targetDb))) return;
        const existing = await targetDb
          .prepare("SELECT values_json FROM entry_custom_fields WHERE entry_id = ? LIMIT 1")
          .bind(payload.entryId)
          .first<{ values_json?: string }>();
        if (!existing) return;
        payload.statements.push(
          targetDb
            .prepare("DELETE FROM entry_custom_fields WHERE entry_id = ?")
            .bind(payload.entryId),
        );
      };

      if (incoming === null) {
        await pushDeleteIfPresent();
        return;
      }

      const config = await readCustomFieldsConfig(targetDb);
      const normalized = normalizeEntryCustomFields(incoming, config);
      if (isEntryCustomFieldsEmpty(normalized)) {
        await pushDeleteIfPresent();
        return;
      }

      await ensureCustomFieldsTables(targetDb);
      const json = JSON.stringify(normalized);
      if (payload.isNew && payload.entrySlug) {
        payload.statements.push(
          targetDb
            .prepare(
              "INSERT INTO entry_custom_fields (entry_id, values_json, updated_at) SELECT id, ?, ? FROM entries WHERE slug = ? LIMIT 1 ON CONFLICT(entry_id) DO UPDATE SET values_json = excluded.values_json, updated_at = excluded.updated_at",
            )
            .bind(json, payload.nowIso, payload.entrySlug),
        );
      } else if (payload.entryId > 0) {
        const existing = await targetDb
          .prepare("SELECT values_json FROM entry_custom_fields WHERE entry_id = ? LIMIT 1")
          .bind(payload.entryId)
          .first<{ values_json?: string }>();
        if (existing && isStoredJsonUnchanged(existing.values_json, normalized)) return;
        payload.statements.push(
          targetDb
            .prepare(
              "INSERT INTO entry_custom_fields (entry_id, values_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(entry_id) DO UPDATE SET values_json = excluded.values_json, updated_at = excluded.updated_at",
            )
            .bind(payload.entryId, json, payload.nowIso),
        );
      }
    });

    ctx.on("entry:hydrate-batch-plan", async (payload) => {
      if (!(await hasCustomFieldsTable(payload.db ?? dbService.raw))) return;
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
