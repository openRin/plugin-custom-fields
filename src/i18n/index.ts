import type { AssertExactDictionary, FlattenDictionaryKeys } from "@openrin/i18n";
import { customFieldsAdmin as enRaw } from "./dictionaries/en.ts";
import { customFieldsAdmin as jaRaw } from "./dictionaries/ja.ts";
import { customFieldsAdmin as zhCNRaw } from "./dictionaries/zh-CN.ts";
import { customFieldsAdmin as zhTWRaw } from "./dictionaries/zh-TW.ts";

const enAdmin = { customFields: enRaw } as const;
const zhCNAdmin = { customFields: zhCNRaw } as const;
const zhTWAdmin = { customFields: zhTWRaw } as const;
const jaAdmin = { customFields: jaRaw } as const;

type _ExactZhCN = AssertExactDictionary<typeof enAdmin, typeof zhCNAdmin>;
type _ExactZhTW = AssertExactDictionary<typeof enAdmin, typeof zhTWAdmin>;
type _ExactJa = AssertExactDictionary<typeof enAdmin, typeof jaAdmin>;

export type _CustomFieldsAdminParityChecked = [_ExactZhCN, _ExactZhTW, _ExactJa];
export type CustomFieldsTranslationKey = FlattenDictionaryKeys<typeof enAdmin>;

export const CUSTOM_FIELDS_ADMIN_DICTIONARIES = {
  en: enAdmin,
  "zh-CN": zhCNAdmin,
  "zh-TW": zhTWAdmin,
  ja: jaAdmin,
} as const;
