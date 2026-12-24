import type { AssertExactDictionary, FlattenDictionaryKeys } from "@openrin/i18n";
import { customFieldsAdmin as enAdmin } from "./dictionaries/en.ts";
import { customFieldsAdmin as jaAdmin } from "./dictionaries/ja.ts";
import { customFieldsAdmin as zhCNAdmin } from "./dictionaries/zh-CN.ts";
import { customFieldsAdmin as zhTWAdmin } from "./dictionaries/zh-TW.ts";

type _ExactZhCN = AssertExactDictionary<typeof enAdmin, typeof zhCNAdmin>;
type _ExactZhTW = AssertExactDictionary<typeof enAdmin, typeof zhTWAdmin>;
type _ExactJa = AssertExactDictionary<typeof enAdmin, typeof jaAdmin>;

export type _CustomFieldsAdminParityChecked = [_ExactZhCN, _ExactZhTW, _ExactJa];
export type CustomFieldsTranslationKey = FlattenDictionaryKeys<typeof enAdmin>;

type CustomFieldsKeyMap = {
  readonly [K in CustomFieldsTranslationKey]: true;
};

declare module "@openrin/i18n" {
  interface I18nKeyRegistry extends CustomFieldsKeyMap {}
}

export const CUSTOM_FIELDS_ADMIN_DICTIONARIES = {
  en: enAdmin,
  "zh-CN": zhCNAdmin,
  "zh-TW": zhTWAdmin,
  ja: jaAdmin,
} as const;
