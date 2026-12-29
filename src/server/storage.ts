import type { RinD1Database } from "@openrin/contracts";
import { isStoredJsonUnchanged, upsertSiteSettingsWithEpochBump } from "@openrin/core";
import {
  CUSTOM_FIELDS_SETTING_KEY,
  type CustomFieldsConfig,
  DEFAULT_CUSTOM_FIELDS_CONFIG,
  normalizeCustomFieldsConfig,
  parseCustomFieldsConfigJson,
} from "../lib/types.ts";

const MISSING_SITE_SETTINGS_RE = /no such table:\s*(?:main\.)?site_settings\b/i;
const MAX_ERROR_CAUSE_DEPTH = 5;

export function isMissingSiteSettingsTableError(err: unknown): boolean {
  let current: unknown = err;
  const seen = new Set<object>();
  for (let depth = 0; current != null && depth <= MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    if (typeof current === "object") {
      if (seen.has(current)) break;
      seen.add(current);
    }
    const msg = current instanceof Error ? current.message : String(current);
    if (MISSING_SITE_SETTINGS_RE.test(msg)) return true;
    current =
      typeof current === "object" && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

export async function readCustomFieldsConfig(db: RinD1Database): Promise<CustomFieldsConfig> {
  let row: { value_json?: string } | null;
  try {
    row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(CUSTOM_FIELDS_SETTING_KEY)
      .first<{ value_json?: string }>();
  } catch (err) {
    if (isMissingSiteSettingsTableError(err)) {
      return { ...DEFAULT_CUSTOM_FIELDS_CONFIG, fields: [] };
    }
    throw err;
  }
  if (!row) {
    return { ...DEFAULT_CUSTOM_FIELDS_CONFIG, fields: [] };
  }
  return parseCustomFieldsConfigJson(row.value_json);
}

export async function writeCustomFieldsConfig(
  db: RinD1Database,
  input: CustomFieldsConfig,
): Promise<CustomFieldsConfig> {
  const normalized = normalizeCustomFieldsConfig(input);
  const existing = await db
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(CUSTOM_FIELDS_SETTING_KEY)
    .first<{ value_json?: string }>();
  if (isStoredJsonUnchanged(existing?.value_json, normalized)) {
    return normalized;
  }
  await upsertSiteSettingsWithEpochBump(db as unknown as D1Database, [
    {
      key: CUSTOM_FIELDS_SETTING_KEY,
      value: normalized,
      isPublic: false,
    },
  ]);
  return normalized;
}
