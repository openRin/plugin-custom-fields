import type { RinD1Database } from "@openrin/contracts";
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

async function runEnsure(db: RinD1Database): Promise<void> {
  if (typeof db.batch === "function") {
    await db.batch(INIT_STATEMENTS.map((sql) => db.prepare(sql)));
  } else {
    for (const sql of INIT_STATEMENTS) {
      await db.prepare(sql).run();
    }
  }
  ensuredDbs.add(db);
  presentDbs.add(db);
}

export async function ensureCustomFieldsTables(db: RinD1Database): Promise<void> {
  if (ensuredDbs.has(db)) return;
  const existing = inFlightEnsures.get(db);
  if (existing) return existing;
  const task = runEnsure(db).finally(() => {
    inFlightEnsures.delete(db);
  });
  inFlightEnsures.set(db, task);
  return task;
}

async function checkCustomFieldsTable(db: RinD1Database): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entry_custom_fields' LIMIT 1",
    )
    .first();
  if (row) {
    presentDbs.add(db);
    return true;
  }
  return false;
}

/**
 * Checks whether `entry_custom_fields` exists using a read-only `sqlite_master`
 * query with positive `WeakSet` caching and single-flight coalescing.
 */
export async function hasCustomFieldsTable(db: RinD1Database): Promise<boolean> {
  if (presentDbs.has(db) || ensuredDbs.has(db)) return true;
  const existing = inFlightTableChecks.get(db);
  if (existing) return existing;
  const task = checkCustomFieldsTable(db).finally(() => {
    inFlightTableChecks.delete(db);
  });
  inFlightTableChecks.set(db, task);
  return task;
}

export function isMissingCustomFieldsSchemaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /no such (?:table|column)/i.test(msg);
}

export async function withCustomFieldsSchema<T>(
  db: RinD1Database,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isMissingCustomFieldsSchemaError(err)) throw err;
    await ensureCustomFieldsTables(db);
    return fn();
  }
}

export default CUSTOM_FIELDS_MIGRATIONS;
