import type { RinD1Database } from "@openrin/contracts";
import { isMissingTableError } from "@openrin/core";
import type { PluginMigration } from "@openrin/plugin-kernel/server";

const INIT_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS entry_custom_fields (
  entry_id INTEGER PRIMARY KEY NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  values_json TEXT NOT NULL DEFAULT '{"values":{},"adHoc":[]}',
  updated_at TEXT NOT NULL
)`,
] as const;

export const CUSTOM_FIELDS_OWNED_TABLES = ["entry_custom_fields"] as const;

export const CUSTOM_FIELDS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_custom_fields",
    ownedTables: CUSTOM_FIELDS_OWNED_TABLES,
    sql: `${INIT_STATEMENTS.join(";\n")};`,
  },
];

const ensuredDbs = new WeakSet<object>();
const inFlightEnsures = new WeakMap<object, Promise<void>>();
const presentDbs = new WeakSet<object>();
const inFlightTableChecks = new WeakMap<object, Promise<boolean>>();

const MISSING_CUSTOM_FIELDS_TABLE_RE = /no such table:\s*(?:main\.)?entry_custom_fields\b/i;
const MAX_ERROR_CAUSE_DEPTH = 5;

export function isMissingCustomFieldsTableError(err: unknown): boolean {
  let current: unknown = err;
  const seen = new Set<object>();
  for (let depth = 0; current != null && depth <= MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    if (typeof current === "object") {
      if (seen.has(current)) break;
      seen.add(current);
    }
    if (isMissingTableError(current)) {
      const msg = current instanceof Error ? current.message : String(current);
      if (MISSING_CUSTOM_FIELDS_TABLE_RE.test(msg)) return true;
    }
    current =
      typeof current === "object" && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

export function markCustomFieldsTablePresent(cacheKey: object): void {
  presentDbs.add(cacheKey);
}

async function runEnsure(db: RinD1Database, cacheKey: object): Promise<void> {
  if (typeof db.batch === "function") {
    await db.batch(INIT_STATEMENTS.map((sql) => db.prepare(sql)));
  } else {
    for (const sql of INIT_STATEMENTS) {
      await db.prepare(sql).run();
    }
  }
  ensuredDbs.add(cacheKey);
  presentDbs.add(cacheKey);
}

export async function ensureCustomFieldsTables(
  db: RinD1Database,
  cacheKey: object = db,
): Promise<void> {
  if (ensuredDbs.has(cacheKey)) return;
  const existing = inFlightEnsures.get(cacheKey);
  if (existing) return existing;
  const task = runEnsure(db, cacheKey).finally(() => {
    inFlightEnsures.delete(cacheKey);
  });
  inFlightEnsures.set(cacheKey, task);
  return task;
}

async function checkCustomFieldsTable(db: RinD1Database, cacheKey: object): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entry_custom_fields' LIMIT 1",
    )
    .first();
  if (row) {
    presentDbs.add(cacheKey);
    return true;
  }
  return false;
}

/**
 * Checks whether `entry_custom_fields` exists using a read-only `sqlite_master`
 * query with positive `WeakSet` caching and single-flight coalescing.
 * Pass a stable `cacheKey` (e.g. per mounted plugin instance) when callers wrap
 * the underlying D1 binding in fresh per-request session objects.
 */
export async function hasCustomFieldsTable(
  db: RinD1Database,
  cacheKey: object = db,
): Promise<boolean> {
  if (presentDbs.has(cacheKey) || ensuredDbs.has(cacheKey)) return true;
  const existing = inFlightTableChecks.get(cacheKey);
  if (existing) return existing;
  const task = checkCustomFieldsTable(db, cacheKey).finally(() => {
    inFlightTableChecks.delete(cacheKey);
  });
  inFlightTableChecks.set(cacheKey, task);
  return task;
}

export default CUSTOM_FIELDS_MIGRATIONS;
