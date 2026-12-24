import * as v from "@openrin/contracts/validate";

export const CUSTOM_FIELDS_PLUGIN_ID = "custom-fields" as const;
export const CUSTOM_FIELDS_SETTING_KEY = "custom_fields.config" as const;
export const CUSTOM_FIELDS_EXTRAS_KEY = "customFields" as const;

export const CUSTOM_FIELDS_TABLE_PROVENANCE = {
  table: "entry_custom_fields",
  entityIdColumns: ["entry_id"],
  entityTagPrefix: "entry",
  listTag: "entries:list",
} as const;

export const CUSTOM_FIELD_TYPES = [
  "text",
  "textarea",
  "number",
  "boolean",
  "date",
  "url",
  "select",
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const CUSTOM_FIELD_PLACEMENTS = [
  "none",
  "entry:before-content",
  "entry:after-prose",
] as const;
export type CustomFieldPlacement = (typeof CUSTOM_FIELD_PLACEMENTS)[number];

export const MAX_SCHEMA_FIELDS = 50;
export const MAX_ADHOC_FIELDS = 30;
export const MAX_SELECT_OPTIONS = 50;
export const MAX_VALUE_LENGTH = 4000;
export const MAX_KEY_LENGTH = 64;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const FIELD_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

export interface CustomFieldDefinition {
  key: string;
  label: string;
  i18nLabels?: Record<string, string>;
  type: CustomFieldType;
  options?: string[];
  defaultValue?: string | number | boolean;
  public: boolean;
  showInCard: boolean;
}

export interface CustomFieldsConfig {
  displayPosition: CustomFieldPlacement;
  allowAdHoc: boolean;
  fields: CustomFieldDefinition[];
}

export interface AdHocFieldItem {
  key: string;
  label: string;
  value: string;
  public: boolean;
}

export interface EntryCustomFieldsPayload {
  values: Record<string, string | number | boolean | null>;
  adHoc: AdHocFieldItem[];
}

export interface RenderedCustomFieldItem {
  key: string;
  label: string;
  type: CustomFieldType;
  value: string | number | boolean;
  isSafeUrl?: boolean;
}

export const DEFAULT_CUSTOM_FIELDS_CONFIG: CustomFieldsConfig = {
  displayPosition: "entry:before-content",
  allowAdHoc: true,
  fields: [],
};

export function isValidFieldKey(key: string): boolean {
  return Boolean(key && !FORBIDDEN_KEYS.has(key) && FIELD_KEY_RE.test(key));
}

export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function resolveFieldLabel(
  def: Pick<CustomFieldDefinition, "key" | "label" | "i18nLabels">,
  locale?: string,
): string {
  if (locale && def.i18nLabels && Object.hasOwn(def.i18nLabels, locale)) {
    const localized = def.i18nLabels[locale]?.trim();
    if (localized) return localized;
  }
  return def.label.trim() || def.key;
}

export function normalizeCustomFieldsConfig(raw: unknown): CustomFieldsConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_CUSTOM_FIELDS_CONFIG, fields: [] };
  }
  const src = raw as Partial<CustomFieldsConfig>;
  const displayPosition: CustomFieldPlacement =
    src.displayPosition &&
    (CUSTOM_FIELD_PLACEMENTS as readonly string[]).includes(src.displayPosition)
      ? src.displayPosition
      : "entry:before-content";
  const allowAdHoc = typeof src.allowAdHoc === "boolean" ? src.allowAdHoc : true;

  const seen = new Set<string>();
  const fields: CustomFieldDefinition[] = [];
  if (Array.isArray(src.fields)) {
    for (const item of src.fields) {
      if (!item || typeof item !== "object") continue;
      const key = typeof item.key === "string" ? item.key.trim().slice(0, MAX_KEY_LENGTH) : "";
      if (!isValidFieldKey(key) || seen.has(key)) continue;
      seen.add(key);

      const type: CustomFieldType =
        typeof item.type === "string" &&
        (CUSTOM_FIELD_TYPES as readonly string[]).includes(item.type)
          ? (item.type as CustomFieldType)
          : "text";
      const label =
        typeof item.label === "string" && item.label.trim() ? item.label.trim().slice(0, 80) : key;

      let i18nLabels: Record<string, string> | undefined;
      if (
        item.i18nLabels &&
        typeof item.i18nLabels === "object" &&
        !Array.isArray(item.i18nLabels)
      ) {
        const cleanLabels: Record<string, string> = {};
        for (const [loc, val] of Object.entries(item.i18nLabels)) {
          if (FORBIDDEN_KEYS.has(loc) || typeof val !== "string") continue;
          const trimmed = val.trim().slice(0, 80);
          if (trimmed) cleanLabels[loc] = trimmed;
        }
        if (Object.keys(cleanLabels).length > 0) i18nLabels = cleanLabels;
      }

      let options: string[] | undefined;
      if (type === "select" && Array.isArray(item.options)) {
        const optSet = new Set<string>();
        const cleanOpts: string[] = [];
        for (const opt of item.options) {
          if (typeof opt !== "string") continue;
          const trimmed = opt.trim().slice(0, 80);
          if (!trimmed || optSet.has(trimmed)) continue;
          optSet.add(trimmed);
          cleanOpts.push(trimmed);
          if (cleanOpts.length >= MAX_SELECT_OPTIONS) break;
        }
        options = cleanOpts;
      }

      let defaultValue: string | number | boolean | undefined;
      if (type === "boolean" && typeof item.defaultValue === "boolean") {
        defaultValue = item.defaultValue;
      } else if (
        type === "number" &&
        typeof item.defaultValue === "number" &&
        Number.isFinite(item.defaultValue)
      ) {
        defaultValue = item.defaultValue;
      } else if (typeof item.defaultValue === "string") {
        const trimmed = item.defaultValue.trim().slice(0, MAX_VALUE_LENGTH);
        if (trimmed && (type !== "url" || isSafeHttpUrl(trimmed))) defaultValue = trimmed;
      }

      fields.push({
        key,
        label,
        ...(i18nLabels ? { i18nLabels } : {}),
        type,
        ...(options ? { options } : {}),
        ...(defaultValue !== undefined ? { defaultValue } : {}),
        public: item.public !== false,
        showInCard: item.showInCard !== false,
      });
      if (fields.length >= MAX_SCHEMA_FIELDS) break;
    }
  }

  return { displayPosition, allowAdHoc, fields };
}

export function parseCustomFieldsConfigJson(raw: string | null | undefined): CustomFieldsConfig {
  if (!raw) return { ...DEFAULT_CUSTOM_FIELDS_CONFIG, fields: [] };
  try {
    return normalizeCustomFieldsConfig(JSON.parse(raw));
  } catch (err) {
    console.warn("[custom-fields] corrupt config JSON:", err);
    return { ...DEFAULT_CUSTOM_FIELDS_CONFIG, fields: [] };
  }
}

export function normalizeEntryCustomFields(
  raw: unknown,
  config?: CustomFieldsConfig,
): EntryCustomFieldsPayload {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { values: {}, adHoc: [] };
  }
  const src = raw as { values?: unknown; adHoc?: unknown };
  const schemaByKey = new Map((config?.fields ?? []).map((f) => [f.key, f]));
  const values: Record<string, string | number | boolean | null> = {};

  if (src.values && typeof src.values === "object" && !Array.isArray(src.values)) {
    let count = 0;
    for (const [key, val] of Object.entries(src.values)) {
      if (count >= MAX_SCHEMA_FIELDS) break;
      if (!isValidFieldKey(key) || val === undefined || val === null) continue;
      const def = schemaByKey.get(key);
      if (def) {
        if (def.type === "boolean") {
          if (typeof val === "boolean") values[key] = val;
          else if (val === "true") values[key] = true;
          else if (val === "false") values[key] = false;
          else continue;
        } else if (def.type === "number") {
          if (typeof val === "boolean") continue;
          if (typeof val === "string" && val.trim() === "") continue;
          const num = typeof val === "number" ? val : Number(val);
          if (!Number.isFinite(num)) continue;
          values[key] = num;
        } else if (def.type === "url") {
          const str = String(val).trim().slice(0, MAX_VALUE_LENGTH);
          if (!str || !isSafeHttpUrl(str)) continue;
          values[key] = str;
        } else if (def.type === "select") {
          const str = String(val).trim().slice(0, 80);
          if (!str) continue;
          if (def.options && def.options.length > 0 && !def.options.includes(str)) continue;
          values[key] = str;
        } else {
          const str = String(val).trim().slice(0, MAX_VALUE_LENGTH);
          if (!str) continue;
          values[key] = str;
        }
      } else if (typeof val === "string") {
        const str = val.trim().slice(0, MAX_VALUE_LENGTH);
        if (!str) continue;
        values[key] = str;
      } else if (typeof val === "number" && Number.isFinite(val)) {
        values[key] = val;
      } else if (typeof val === "boolean") {
        values[key] = val;
      } else {
        continue;
      }
      count += 1;
    }
  }

  const adHoc: AdHocFieldItem[] = [];
  if (config?.allowAdHoc !== false && Array.isArray(src.adHoc)) {
    const seen = new Set<string>();
    for (const item of src.adHoc) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Partial<AdHocFieldItem>;
      const key = typeof rec.key === "string" ? rec.key.trim().slice(0, MAX_KEY_LENGTH) : "";
      if (!key || FORBIDDEN_KEYS.has(key) || seen.has(key)) continue;
      const value =
        typeof rec.value === "string" ? rec.value.trim().slice(0, MAX_VALUE_LENGTH) : "";
      if (!value) continue;
      seen.add(key);
      const label =
        typeof rec.label === "string" && rec.label.trim() ? rec.label.trim().slice(0, 80) : key;
      adHoc.push({ key, label, value, public: rec.public === true });
      if (adHoc.length >= MAX_ADHOC_FIELDS) break;
    }
  }

  return { values, adHoc };
}

export function parseEntryCustomFieldsJson(
  raw: string | null | undefined,
  config?: CustomFieldsConfig,
): EntryCustomFieldsPayload {
  if (!raw) return { values: {}, adHoc: [] };
  try {
    return normalizeEntryCustomFields(JSON.parse(raw), config);
  } catch (err) {
    console.warn("[custom-fields] corrupt entry custom fields JSON:", err);
    return { values: {}, adHoc: [] };
  }
}

export function isEntryCustomFieldsEmpty(payload: EntryCustomFieldsPayload): boolean {
  return Object.keys(payload.values).length === 0 && payload.adHoc.length === 0;
}

export function filterPublicCustomFields(
  payload: EntryCustomFieldsPayload,
  config: CustomFieldsConfig,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  const schemaByKey = new Map(config.fields.map((f) => [f.key, f]));

  for (const [key, val] of Object.entries(payload.values)) {
    if (val === null || val === undefined || val === "" || FORBIDDEN_KEYS.has(key)) continue;
    const def = schemaByKey.get(key);
    if (def && !def.public) continue;
    if (!def) continue;
    out[key] = val;
  }

  if (config.allowAdHoc) {
    for (const item of payload.adHoc) {
      if (!item.public || FORBIDDEN_KEYS.has(item.key)) continue;
      if (!Object.hasOwn(out, item.key)) {
        out[item.key] = item.value;
      }
    }
  }

  return out;
}

export function buildCardCustomFieldItems(
  payload: EntryCustomFieldsPayload,
  config: CustomFieldsConfig,
  locale?: string,
): RenderedCustomFieldItem[] {
  const items: RenderedCustomFieldItem[] = [];

  for (const def of config.fields) {
    if (!def.public || !def.showInCard) continue;
    const val = Object.hasOwn(payload.values, def.key) ? payload.values[def.key] : undefined;
    if (val === undefined || val === null || val === "") continue;
    items.push({
      key: def.key,
      label: resolveFieldLabel(def, locale),
      type: def.type,
      value: val,
      ...(def.type === "url" && typeof val === "string" && isSafeHttpUrl(val)
        ? { isSafeUrl: true }
        : {}),
    });
  }

  if (config.allowAdHoc) {
    for (const item of payload.adHoc) {
      if (!item.public || !item.value.trim()) continue;
      const url = isSafeHttpUrl(item.value);
      items.push({
        key: item.key,
        label: item.label || item.key,
        type: url ? "url" : "text",
        value: item.value,
        ...(url ? { isSafeUrl: true } : {}),
      });
    }
  }

  return items;
}

export const CustomFieldDefinitionSchema = v.object({
  key: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1),
    v.maxLength(MAX_KEY_LENGTH),
    v.check(isValidFieldKey, "Invalid field key"),
  ),
  label: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  i18nLabels: v.optional(
    v.record(v.pipe(v.string(), v.maxLength(16)), v.pipe(v.string(), v.maxLength(80))),
  ),
  type: v.picklist(CUSTOM_FIELD_TYPES),
  options: v.optional(
    v.pipe(v.array(v.pipe(v.string(), v.maxLength(80))), v.maxLength(MAX_SELECT_OPTIONS)),
  ),
  defaultValue: v.optional(v.union([v.string(), v.number(), v.boolean()])),
  public: v.optional(v.boolean(), true),
  showInCard: v.optional(v.boolean(), true),
});

export const CustomFieldsConfigSchema = v.object({
  displayPosition: v.picklist(CUSTOM_FIELD_PLACEMENTS),
  allowAdHoc: v.optional(v.boolean(), true),
  fields: v.pipe(v.array(CustomFieldDefinitionSchema), v.maxLength(MAX_SCHEMA_FIELDS)),
});
