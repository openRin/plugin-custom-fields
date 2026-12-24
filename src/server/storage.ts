import type { RinD1Database } from "@openrin/contracts";
import { isStoredJsonUnchanged, upsertSiteSettingsWithEpochBump } from "@openrin/core";
import {
  CUSTOM_FIELDS_SETTING_KEY,
  type CustomFieldsConfig,
  DEFAULT_CUSTOM_FIELDS_CONFIG,
  normalizeCustomFieldsConfig,
  parseCustomFieldsConfigJson,
} from "../lib/types.ts";

export async function readCustomFieldsConfig(db: RinD1Database): Promise<CustomFieldsConfig> {
  const row = await db
    .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
    .bind(CUSTOM_FIELDS_SETTING_KEY)
    .first<{ value_json?: string }>();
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
