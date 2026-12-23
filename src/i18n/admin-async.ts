import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadCustomFieldsAdminLocale(locale: string): Promise<TranslationSections> {
  let dict: Record<string, string>;
  switch (locale) {
    case "zh-TW":
      dict = (await import("./dictionaries/zh-TW.ts")).customFieldsAdmin;
      break;
    case "en":
      dict = (await import("./dictionaries/en.ts")).customFieldsAdmin;
      break;
    case "ja":
      dict = (await import("./dictionaries/ja.ts")).customFieldsAdmin;
      break;
    default:
      dict = (await import("./dictionaries/zh-CN.ts")).customFieldsAdmin;
      break;
  }
  return { customFields: dict };
}
