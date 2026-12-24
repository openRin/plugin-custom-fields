import type { RinD1Database, RinD1PreparedStatement, RinD1Result } from "@openrin/contracts";
import { chunkArray } from "@openrin/db";
import {
  CUSTOM_FIELDS_PLUGIN_ID,
  CUSTOM_FIELDS_SETTING_KEY,
  filterPublicCustomFields,
  parseCustomFieldsConfigJson,
  parseEntryCustomFieldsJson,
} from "../lib/types.ts";

interface ContributorCtx {
  entryIds?: readonly number[];
  subQuery?: string;
  bindArgs?: readonly (string | number)[];
  pageSubQuery?: string;
  pageBindArgs?: readonly (string | number)[];
}

interface ContributorState {
  entryPluginMeta?: Record<string, unknown>;
  pluginMetaByEntry?: Map<number, Record<string, unknown>>;
}

interface ContributorSession {
  prepare(sql: string): RinD1PreparedStatement;
}

export interface CustomFieldsFastContributor {
  buildStatements(session: ContributorSession, ctx: ContributorCtx): RinD1PreparedStatement[];
  parseResults(
    results: ReadonlyArray<RinD1Result<unknown>>,
    offset: number,
    state: ContributorState,
    _variantsByUrl?: unknown,
    stmtCount?: number,
  ): number;
}

export function createPublicEntryCustomFieldsContributor(): CustomFieldsFastContributor {
  return {
    buildStatements(session, ctx) {
      if (!ctx.subQuery || !ctx.bindArgs) return [];
      return [
        session
          .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
          .bind(CUSTOM_FIELDS_SETTING_KEY),
        session
          .prepare(
            `SELECT entry_id, values_json FROM entry_custom_fields WHERE entry_id = ${ctx.subQuery} LIMIT 1`,
          )
          .bind(...ctx.bindArgs),
      ];
    },
    parseResults(results, offset, state, _variants, stmtCount = 0) {
      if (stmtCount < 2) return stmtCount;
      const cfgRow = results[offset]?.results?.[0] as { value_json?: string } | undefined;
      const cfRow = results[offset + 1]?.results?.[0] as { values_json?: string } | undefined;
      if (!cfRow?.values_json) return stmtCount;

      const config = parseCustomFieldsConfigJson(cfgRow?.value_json);
      const parsed = parseEntryCustomFieldsJson(cfRow.values_json, config);
      const pub = filterPublicCustomFields(parsed, config);
      if (Object.keys(pub).length === 0) return stmtCount;

      state.entryPluginMeta = {
        ...(state.entryPluginMeta ?? {}),
        [CUSTOM_FIELDS_PLUGIN_ID]: pub,
      };
      return stmtCount;
    },
  };
}

export function createPublicEntriesCustomFieldsContributor(): CustomFieldsFastContributor {
  return {
    buildStatements(session, ctx) {
      const configStmt = () =>
        session
          .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
          .bind(CUSTOM_FIELDS_SETTING_KEY);

      if (ctx.pageSubQuery && ctx.pageBindArgs) {
        return [
          configStmt(),
          session
            .prepare(
              `SELECT entry_id, values_json FROM entry_custom_fields WHERE entry_id IN (${ctx.pageSubQuery})`,
            )
            .bind(...ctx.pageBindArgs),
        ];
      }

      const ids = ctx.entryIds ? [...new Set(ctx.entryIds)] : [];
      if (ids.length === 0) return [];
      const stmts: RinD1PreparedStatement[] = [configStmt()];
      for (const chunk of chunkArray(ids, 80)) {
        const placeholders = chunk.map(() => "?").join(", ");
        stmts.push(
          session
            .prepare(
              `SELECT entry_id, values_json FROM entry_custom_fields WHERE entry_id IN (${placeholders})`,
            )
            .bind(...chunk),
        );
      }
      return stmts;
    },
    parseResults(results, offset, state, _variants, stmtCount = 0) {
      if (stmtCount < 2) return stmtCount;
      const cfgRow = results[offset]?.results?.[0] as { value_json?: string } | undefined;
      const config = parseCustomFieldsConfigJson(cfgRow?.value_json);

      for (let i = 1; i < stmtCount; i++) {
        const rows = (results[offset + i]?.results ?? []) as Array<{
          entry_id: number;
          values_json: string;
        }>;
        for (const row of rows) {
          const parsed = parseEntryCustomFieldsJson(row.values_json, config);
          const pub = filterPublicCustomFields(parsed, config);
          if (Object.keys(pub).length === 0) continue;
          if (!state.pluginMetaByEntry) state.pluginMetaByEntry = new Map();
          const prev = state.pluginMetaByEntry.get(row.entry_id) ?? {};
          state.pluginMetaByEntry.set(row.entry_id, {
            ...prev,
            [CUSTOM_FIELDS_PLUGIN_ID]: pub,
          });
        }
      }
      return stmtCount;
    },
  };
}

export function attachAdminHydratePlan(payload: {
  readonly db: RinD1Database;
  readonly entryIds?: readonly number[];
  readonly whereClause?: string;
  readonly whereArgs?: readonly unknown[];
  readonly statements: unknown[];
  readonly applyResults: Array<
    (
      results: ReadonlyArray<{ results?: unknown[] }>,
      offset: number,
      entries: Array<Record<string, unknown>>,
    ) => number
  >;
}): void {
  const { db, entryIds, whereClause, whereArgs, statements, applyResults } = payload;
  let stmtCount = 0;

  if (entryIds && entryIds.length > 0) {
    const chunks = chunkArray([...new Set(entryIds)], 80);
    for (const chunk of chunks) {
      const placeholders = chunk.map(() => "?").join(", ");
      statements.push(
        db
          .prepare(
            `SELECT entry_id, values_json FROM entry_custom_fields WHERE entry_id IN (${placeholders})`,
          )
          .bind(...chunk),
      );
      stmtCount += 1;
    }
  } else if (whereClause !== undefined) {
    statements.push(
      db
        .prepare(
          `SELECT cf.entry_id, cf.values_json FROM entry_custom_fields cf INNER JOIN entries e ON e.id = cf.entry_id ${whereClause}`,
        )
        .bind(...(whereArgs ?? [])),
    );
    stmtCount = 1;
  } else {
    return;
  }

  applyResults.push((results, offset, entries) => {
    const map = new Map<number, Record<string, unknown>>();
    for (let i = 0; i < stmtCount; i++) {
      const rows = (results[offset + i]?.results ?? []) as Array<{
        entry_id: number;
        values_json: string;
      }>;
      for (const row of rows) {
        const parsed = parseEntryCustomFieldsJson(row.values_json);
        map.set(Number(row.entry_id), parsed as unknown as Record<string, unknown>);
      }
    }
    for (const entry of entries) {
      const id = Number(entry.id);
      const cf = map.get(id);
      if (!cf) continue;
      const existingMeta =
        entry.pluginMeta && typeof entry.pluginMeta === "object"
          ? (entry.pluginMeta as Record<string, unknown>)
          : {};
      entry.pluginMeta = { ...existingMeta, [CUSTOM_FIELDS_PLUGIN_ID]: cf };
    }
    return stmtCount;
  });
}
