import type { TranslationSections } from "@openrin/i18n/async";
import type {} from "./index.ts";

export async function loadCustomFieldsAdminLocale(locale: string): Promise<TranslationSections> {
  switch (locale) {
    case "zh-TW":
      return (await import("./dictionaries/zh-TW.ts")).customFieldsAdmin;
    case "en":
      return (await import("./dictionaries/en.ts")).customFieldsAdmin;
    case "ja":
      return (await import("./dictionaries/ja.ts")).customFieldsAdmin;
    default:
      return (await import("./dictionaries/zh-CN.ts")).customFieldsAdmin;
  }
}
