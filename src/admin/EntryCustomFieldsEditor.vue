<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import {
  RinButton,
  RinCheckbox,
  RinColumn,
  RinGrid,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
  RinTextarea,
} from "@openrin/ui";
import { Plus, SlidersHorizontal, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import {
  type AdHocFieldItem,
  CUSTOM_FIELDS_PLUGIN_ID,
  type CustomFieldDefinition,
  DEFAULT_CUSTOM_FIELDS_CONFIG,
  type EntryCustomFieldsPayload,
  isEntryCustomFieldsEmpty,
  normalizeEntryCustomFields,
  resolveFieldLabel,
} from "../lib/types.ts";
import { customFieldsApi } from "./api.ts";

const props = defineProps<{
  entryId?: number | null;
  pluginMeta?: Record<string, unknown>;
  setPluginMeta?: (key: string, value: unknown) => void;
  currentTranslation?: { locale?: string } | null;
}>();

const { t } = useAdminI18n();

const schema = ref({ ...DEFAULT_CUSTOM_FIELDS_CONFIG, fields: [] as CustomFieldDefinition[] });
const loading = ref(true);

const currentPayload = computed<EntryCustomFieldsPayload>(() =>
  normalizeEntryCustomFields(props.pluginMeta?.[CUSTOM_FIELDS_PLUGIN_ID], schema.value),
);

function emitPayload(next: EntryCustomFieldsPayload) {
  if (!props.setPluginMeta) return;
  if (isEntryCustomFieldsEmpty(next)) {
    props.setPluginMeta(CUSTOM_FIELDS_PLUGIN_ID, null);
    return;
  }
  props.setPluginMeta(CUSTOM_FIELDS_PLUGIN_ID, next);
}

function getFieldValue(def: CustomFieldDefinition): string | number | boolean {
  const val = currentPayload.value.values[def.key];
  if (val !== undefined && val !== null) return val;
  if (def.type === "boolean") return false;
  return "";
}

function setFieldValue(def: CustomFieldDefinition, raw: unknown) {
  const values: Record<string, string | number | boolean | null> = {
    ...currentPayload.value.values,
  };
  if (def.type === "boolean") {
    values[def.key] = Boolean(raw);
  } else if (def.type === "number") {
    const str = String(raw ?? "").trim();
    if (!str) delete values[def.key];
    else {
      const num = Number(str);
      if (Number.isFinite(num)) values[def.key] = num;
    }
  } else {
    const str = String(raw ?? "").trim();
    if (!str) delete values[def.key];
    else values[def.key] = str;
  }
  emitPayload({ values, adHoc: [...currentPayload.value.adHoc] });
}

function selectOptions(def: CustomFieldDefinition): RinSelectOption[] {
  return [
    { value: "", label: "—" },
    ...(def.options ?? []).map((opt) => ({ value: opt, label: opt })),
  ];
}

function addAdHoc() {
  const adHoc: AdHocFieldItem[] = [
    ...currentPayload.value.adHoc,
    { key: "", label: "", value: "", public: false },
  ];
  props.setPluginMeta?.(CUSTOM_FIELDS_PLUGIN_ID, {
    values: { ...currentPayload.value.values },
    adHoc,
  });
}

function getRawAdHoc(): AdHocFieldItem[] {
  const entry = props.pluginMeta?.[CUSTOM_FIELDS_PLUGIN_ID] as { adHoc?: unknown } | undefined;
  return Array.isArray(entry?.adHoc)
    ? [...(entry.adHoc as AdHocFieldItem[])]
    : [...currentPayload.value.adHoc];
}

function updateAdHoc(idx: number, patch: Partial<AdHocFieldItem>) {
  const rawList = getRawAdHoc();
  const prev = rawList[idx] ?? { key: "", label: "", value: "", public: false };
  rawList[idx] = { ...prev, ...patch };
  props.setPluginMeta?.(CUSTOM_FIELDS_PLUGIN_ID, {
    values: { ...currentPayload.value.values },
    adHoc: rawList,
  });
}

function removeAdHoc(idx: number) {
  const rawList = getRawAdHoc().filter((_, i) => i !== idx);
  emitPayload({ values: { ...currentPayload.value.values }, adHoc: rawList });
}

const rawAdHocRows = computed<AdHocFieldItem[]>(() => {
  const raw = props.pluginMeta?.[CUSTOM_FIELDS_PLUGIN_ID] as { adHoc?: unknown } | undefined;
  return Array.isArray(raw?.adHoc) ? (raw.adHoc as AdHocFieldItem[]) : [];
});

onMounted(async () => {
  try {
    schema.value = await customFieldsApi.getSchema();
  } catch (err) {
    console.warn("[custom-fields] failed to load schema:", err);
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div v-if="!loading && (schema.fields.length > 0 || schema.allowAdHoc)" class="cf-editor-box">
    <RinColumn :gap="3">
      <RinRow :gap="2" align="center" justify="between" wrap>
        <RinRow :gap="2" align="center">
          <SlidersHorizontal :size="15" class="cf-editor-icon" />
          <span class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("customFields.editorSectionTitle") }}
          </span>
        </RinRow>
        <RinButton v-if="schema.allowAdHoc" type="button" size="sm" variant="ghost" @click="addAdHoc">
          <Plus :size="14" />
          <span>{{ t("customFields.editorAddAdHoc") }}</span>
        </RinButton>
      </RinRow>

      <RinColumn v-if="schema.fields.length > 0" :gap="3">
        <template v-for="def in schema.fields" :key="def.key">
          <RinCheckbox
            v-if="def.type === 'boolean'"
            :id="`cf-ed-${def.key}`"
            :model-value="Boolean(getFieldValue(def))"
            :label="resolveFieldLabel(def, props.currentTranslation?.locale)"
            @update:model-value="setFieldValue(def, $event)"
          />
          <RinTextarea
            v-else-if="def.type === 'textarea'"
            :id="`cf-ed-${def.key}`"
            :rows="2"
            :model-value="String(getFieldValue(def))"
            :label="resolveFieldLabel(def, props.currentTranslation?.locale)"
            @update:model-value="setFieldValue(def, $event)"
          />
          <RinSelect
            v-else-if="def.type === 'select'"
            :id="`cf-ed-${def.key}`"
            :model-value="String(getFieldValue(def))"
            :label="resolveFieldLabel(def, props.currentTranslation?.locale)"
            :options="selectOptions(def)"
            @update:model-value="setFieldValue(def, $event)"
          />
          <RinInput
            v-else
            :id="`cf-ed-${def.key}`"
            :type="def.type === 'number' ? 'number' : def.type === 'date' ? 'date' : def.type === 'url' ? 'url' : 'text'"
            :model-value="String(getFieldValue(def))"
            :label="resolveFieldLabel(def, props.currentTranslation?.locale)"
            @update:model-value="setFieldValue(def, $event)"
          />
        </template>
      </RinColumn>

      <RinColumn v-if="schema.allowAdHoc && rawAdHocRows.length > 0" :gap="2">
        <span class="rin-text" data-size="xs" data-tone="muted">{{ t("customFields.editorAdHocTitle") }}</span>
        <div v-for="(item, idx) in rawAdHocRows" :key="idx" class="cf-adhoc-row">
          <RinGrid :cols="2" :gap="2" style="flex: 1 1 0%; min-width: 0;">
            <RinInput
              :id="`cf-adhoc-key-${idx}`"
              :model-value="item.key"
              :placeholder="t('customFields.editorAdHocKey')"
              @update:model-value="updateAdHoc(idx, { key: String($event ?? '') })"
            />
            <RinInput
              :id="`cf-adhoc-label-${idx}`"
              :model-value="item.label"
              :placeholder="t('customFields.editorAdHocLabel')"
              @update:model-value="updateAdHoc(idx, { label: String($event ?? '') })"
            />
          </RinGrid>
          <RinRow :gap="2" align="center" wrap>
            <RinInput
              :id="`cf-adhoc-val-${idx}`"
              style="flex: 1 1 12rem;"
              :model-value="item.value"
              :placeholder="t('customFields.editorAdHocValue')"
              @update:model-value="updateAdHoc(idx, { value: String($event ?? '') })"
            />
            <RinCheckbox
              :id="`cf-adhoc-pub-${idx}`"
              :model-value="Boolean(item.public)"
              :label="t('customFields.editorAdHocPublic')"
              @update:model-value="updateAdHoc(idx, { public: Boolean($event) })"
            />
            <RinButton
              type="button"
              size="sm"
              variant="ghost"
              :aria-label="t('customFields.editorRemoveAdHoc')"
              @click="removeAdHoc(idx)"
            >
              <Trash2 :size="14" />
            </RinButton>
          </RinRow>
        </div>
      </RinColumn>
    </RinColumn>
  </div>
</template>

<style scoped lang="less">
.cf-editor-box {
  padding: 0.875rem 1rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);
}

.cf-editor-icon {
  color: var(--rin-text-muted);
  flex-shrink: 0;
}

.cf-adhoc-row {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding-top: 0.625rem;
  border-top: 1px solid var(--rin-border);
}
</style>
