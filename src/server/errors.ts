import type { SupportedLocale } from "@openrin/contracts/lite";
import type { AssertExactFlatKeys } from "@openrin/i18n";
import { registerServerErrors } from "@openrin/i18n/errors";

const CUSTOM_FIELDS_ERRORS_EN = {
  "customFields.invalidConfig": "Invalid custom fields schema configuration",
  "customFields.forbiddenSchema": "Insufficient permission to read custom fields schema",
  "customFields.writeUnavailable": "Custom fields settings are temporarily unavailable",
} as const;

export type CustomFieldsServerErrorKey = keyof typeof CUSTOM_FIELDS_ERRORS_EN;

const CUSTOM_FIELDS_ERRORS_ZH_CN = {
  "customFields.invalidConfig": "自定义字段 Schema 配置无效",
  "customFields.forbiddenSchema": "无权读取自定义字段 Schema",
  "customFields.writeUnavailable": "自定义字段配置写入暂时不可用",
} as const;

const CUSTOM_FIELDS_ERRORS_ZH_TW = {
  "customFields.invalidConfig": "自訂欄位 Schema 設定無效",
  "customFields.forbiddenSchema": "無權讀取自訂欄位 Schema",
  "customFields.writeUnavailable": "自訂欄位設定寫入暫時不可用",
} as const;

const CUSTOM_FIELDS_ERRORS_JA = {
  "customFields.invalidConfig": "カスタムフィールドのスキーマ設定が無効です",
  "customFields.forbiddenSchema": "カスタムフィールドのスキーマを読み取る権限がありません",
  "customFields.writeUnavailable": "カスタムフィールド設定の書き込みは一時的に利用できません",
} as const;

type _AssertZhCn = AssertExactFlatKeys<
  typeof CUSTOM_FIELDS_ERRORS_EN,
  typeof CUSTOM_FIELDS_ERRORS_ZH_CN
>;
type _AssertZhTw = AssertExactFlatKeys<
  typeof CUSTOM_FIELDS_ERRORS_EN,
  typeof CUSTOM_FIELDS_ERRORS_ZH_TW
>;
type _AssertJa = AssertExactFlatKeys<
  typeof CUSTOM_FIELDS_ERRORS_EN,
  typeof CUSTOM_FIELDS_ERRORS_JA
>;

export type _CustomFieldsServerErrorParityChecked = [_AssertZhCn, _AssertZhTw, _AssertJa];

declare module "@openrin/i18n" {
  interface ServerErrorKeyRegistry extends Record<CustomFieldsServerErrorKey, true> {}
}

export const CUSTOM_FIELDS_SERVER_ERRORS: Record<
  SupportedLocale,
  Record<CustomFieldsServerErrorKey, string>
> = {
  en: CUSTOM_FIELDS_ERRORS_EN,
  "zh-CN": CUSTOM_FIELDS_ERRORS_ZH_CN,
  "zh-TW": CUSTOM_FIELDS_ERRORS_ZH_TW,
  ja: CUSTOM_FIELDS_ERRORS_JA,
};

let registered = false;

export function registerCustomFieldsServerErrors(): void {
  if (registered) return;
  registered = true;
  registerServerErrors("en", CUSTOM_FIELDS_ERRORS_EN);
  registerServerErrors("zh-CN", CUSTOM_FIELDS_ERRORS_ZH_CN);
  registerServerErrors("zh-TW", CUSTOM_FIELDS_ERRORS_ZH_TW);
  registerServerErrors("ja", CUSTOM_FIELDS_ERRORS_JA);
}
