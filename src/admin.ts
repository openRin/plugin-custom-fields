import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { defineAsyncComponent } from "vue";
import { loadCustomFieldsAdminLocale } from "./i18n/admin-async.ts";

const CustomFieldsSettingsSection = defineAsyncComponent(
  () => import("./admin/CustomFieldsSettingsSection.vue"),
);
const EntryCustomFieldsEditor = defineAsyncComponent(
  () => import("./admin/EntryCustomFieldsEditor.vue"),
);

export const customFieldsAdminPlugin = defineAdminPlugin({
  id: "custom-fields",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadCustomFieldsAdminLocale));
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "custom-fields-settings",
        component: CustomFieldsSettingsSection,
        order: 35,
        titleKey: "customFields.title",
        group: "content",
        keywords: ["custom fields", "metadata", "schema", "ad-hoc", "自定义字段", "元数据"],
      }),
    );
    ctx.onDispose(
      admin.addSlot("editor:meta", {
        id: "custom-fields-editor",
        component: EntryCustomFieldsEditor,
        order: 20,
      }),
    );
  },
});

export default customFieldsAdminPlugin;
