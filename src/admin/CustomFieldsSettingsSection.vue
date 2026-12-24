<script setup lang="ts">
import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import {
  RinButton,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinGrid,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { ArrowDown, ArrowUp, Pencil, Plus, Save, SlidersHorizontal, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import {
  CUSTOM_FIELD_TYPES,
  type CustomFieldDefinition,
  type CustomFieldPlacement,
  type CustomFieldType,
  isValidFieldKey,
} from "../lib/types.ts";
import { customFieldsApi } from "./api.ts";

const { t } = useAdminI18n();

const loading = ref(true);
const loadError = ref(false);
const saving = ref(false);
const displayPosition = ref<CustomFieldPlacement>("entry:before-content");
const allowAdHoc = ref(true);
const fields = ref<CustomFieldDefinition[]>([]);
const savedSnapshot = ref("");

const dialogOpen = ref(false);
const editingIndex = ref<number | null>(null);
const draftKey = ref("");
const draftLabel = ref("");
const draftType = ref<CustomFieldType>("text");
const draftOptionsText = ref("");
const draftDefaultValue = ref("");
const draftPublic = ref(true);
const draftShowInCard = ref(true);
const draftShowI18n = ref(false);
const draftLabelZhCN = ref("");
const draftLabelZhTW = ref("");
const draftLabelEn = ref("");
const draftLabelJa = ref("");
const draftError = ref("");

function snapshotConfig(): string {
  return JSON.stringify({
    displayPosition: displayPosition.value,
    allowAdHoc: allowAdHoc.value,
    fields: fields.value,
  });
}

const isDirty = computed(
  () => !loading.value && !loadError.value && snapshotConfig() !== savedSnapshot.value,
);

const placementOptions = computed<RinSelectOption[]>(() => [
  { value: "entry:before-content", label: t("customFields.positionBeforeContent") },
  { value: "entry:after-prose", label: t("customFields.positionAfterProse") },
  { value: "none", label: t("customFields.positionNone") },
]);

const FIELD_TYPE_LABEL_KEYS: Record<
  CustomFieldType,
  | "customFields.typeText"
  | "customFields.typeTextarea"
  | "customFields.typeNumber"
  | "customFields.typeBoolean"
  | "customFields.typeDate"
  | "customFields.typeUrl"
  | "customFields.typeSelect"
> = {
  text: "customFields.typeText",
  textarea: "customFields.typeTextarea",
  number: "customFields.typeNumber",
  boolean: "customFields.typeBoolean",
  date: "customFields.typeDate",
  url: "customFields.typeUrl",
  select: "customFields.typeSelect",
};

function typeLabel(ft: CustomFieldType): string {
  return t(FIELD_TYPE_LABEL_KEYS[ft]);
}

const typeOptions = computed<RinSelectOption[]>(() =>
  CUSTOM_FIELD_TYPES.map((ft) => ({
    value: ft,
    label: typeLabel(ft),
  })),
);

async function load() {
  loading.value = true;
  loadError.value = false;
  try {
    const cfg = await customFieldsApi.getConfig();
    displayPosition.value = cfg.displayPosition;
    allowAdHoc.value = cfg.allowAdHoc;
    fields.value = cfg.fields.map((f) => ({
      ...f,
      ...(f.options ? { options: [...f.options] } : {}),
      ...(f.i18nLabels ? { i18nLabels: { ...f.i18nLabels } } : {}),
    }));
    savedSnapshot.value = snapshotConfig();
  } catch (err) {
    loadError.value = true;
    toastApiError(err, t("customFields.loadFailed"));
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});

function openCreate() {
  editingIndex.value = null;
  draftKey.value = "";
  draftLabel.value = "";
  draftType.value = "text";
  draftOptionsText.value = "";
  draftDefaultValue.value = "";
  draftPublic.value = true;
  draftShowInCard.value = true;
  draftShowI18n.value = false;
  draftLabelZhCN.value = "";
  draftLabelZhTW.value = "";
  draftLabelEn.value = "";
  draftLabelJa.value = "";
  draftError.value = "";
  dialogOpen.value = true;
}

function openEdit(idx: number) {
  const f = fields.value[idx];
  if (!f) return;
  editingIndex.value = idx;
  draftKey.value = f.key;
  draftLabel.value = f.label;
  draftType.value = f.type;
  draftOptionsText.value = (f.options ?? []).join("\n");
  draftDefaultValue.value = f.defaultValue !== undefined ? String(f.defaultValue) : "";
  draftPublic.value = f.public;
  draftShowInCard.value = f.showInCard;
  draftLabelZhCN.value = f.i18nLabels?.["zh-CN"] ?? "";
  draftLabelZhTW.value = f.i18nLabels?.["zh-TW"] ?? "";
  draftLabelEn.value = f.i18nLabels?.en ?? "";
  draftLabelJa.value = f.i18nLabels?.ja ?? "";
  draftShowI18n.value = Boolean(f.i18nLabels && Object.keys(f.i18nLabels).length > 0);
  draftError.value = "";
  dialogOpen.value = true;
}

function applyDraft() {
  const key = draftKey.value.trim();
  if (!isValidFieldKey(key)) {
    draftError.value = t("customFields.keyInvalid");
    return;
  }
  const dupIdx = fields.value.findIndex((f, i) => f.key === key && i !== editingIndex.value);
  if (dupIdx !== -1) {
    draftError.value = t("customFields.keyDuplicate");
    return;
  }
  const i18nLabels: Record<string, string> = {};
  if (draftLabelZhCN.value.trim()) i18nLabels["zh-CN"] = draftLabelZhCN.value.trim();
  if (draftLabelZhTW.value.trim()) i18nLabels["zh-TW"] = draftLabelZhTW.value.trim();
  if (draftLabelEn.value.trim()) i18nLabels.en = draftLabelEn.value.trim();
  if (draftLabelJa.value.trim()) i18nLabels.ja = draftLabelJa.value.trim();

  const options =
    draftType.value === "select"
      ? draftOptionsText.value
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

  let defaultValue: string | number | boolean | undefined;
  const rawDef = draftDefaultValue.value.trim();
  if (rawDef && draftType.value !== "boolean") {
    if (draftType.value === "number" && Number.isFinite(Number(rawDef))) {
      defaultValue = Number(rawDef);
    } else if (draftType.value !== "number") {
      defaultValue = rawDef;
    }
  }

  const next: CustomFieldDefinition = {
    key,
    label: draftLabel.value.trim() || key,
    type: draftType.value,
    ...(Object.keys(i18nLabels).length > 0 ? { i18nLabels } : {}),
    ...(options ? { options } : {}),
    ...(defaultValue !== undefined ? { defaultValue } : {}),
    public: draftPublic.value,
    showInCard: draftShowInCard.value,
  };

  if (editingIndex.value === null) fields.value.push(next);
  else fields.value[editingIndex.value] = next;
  dialogOpen.value = false;
}

function moveField(idx: number, delta: number) {
  const target = idx + delta;
  if (target < 0 || target >= fields.value.length) return;
  const list = [...fields.value];
  const [moved] = list.splice(idx, 1);
  if (!moved) return;
  list.splice(target, 0, moved);
  fields.value = list;
}

function removeField(idx: number) {
  fields.value = fields.value.filter((_, i) => i !== idx);
}

async function handleSave() {
  if (loadError.value || !isDirty.value) return;
  saving.value = true;
  try {
    const saved = await customFieldsApi.saveConfig({
      displayPosition: displayPosition.value,
      allowAdHoc: allowAdHoc.value,
      fields: fields.value,
    });
    displayPosition.value = saved.displayPosition;
    allowAdHoc.value = saved.allowAdHoc;
    fields.value = saved.fields;
    savedSnapshot.value = snapshotConfig();
    toast.success(t("customFields.savedNotice"));
  } catch (err) {
    toastApiError(err, t("customFields.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AdminSectionCard
    :title="t('customFields.title')"
    :description="t('customFields.description')"
    :gap="4"
  >
    <template #icon>
      <SlidersHorizontal :size="16" />
    </template>

    <RinColumn :gap="4">
      <p
        v-if="loadError"
        class="rin-text"
        data-size="xs"
        style="color: var(--rin-danger); margin: 0;"
      >
        {{ t("customFields.loadFailed") }}
      </p>

      <RinGrid :cols="2" :gap="4">
        <RinSelect
          id="cf-display-position"
          :model-value="displayPosition"
          :label="t('customFields.displayPositionLabel')"
          :options="placementOptions"
          :disabled="loading || loadError"
          @update:model-value="displayPosition = $event as CustomFieldPlacement"
        />
        <RinRow align="end" style="padding-bottom: 0.375rem;">
          <RinCheckbox
            id="cf-allow-adhoc"
            v-model="allowAdHoc"
            :disabled="loading || loadError"
            :label="t('customFields.allowAdHocLabel')"
          />
        </RinRow>
      </RinGrid>

      <RinColumn :gap="2">
        <RinRow align="center" justify="between" wrap :gap="2">
          <span class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("customFields.schemaTitle") }}
          </span>
          <RinButton size="sm" variant="secondary" :disabled="loading || loadError" @click="openCreate">
            <Plus :size="14" />
            <span>{{ t("customFields.addField") }}</span>
          </RinButton>
        </RinRow>

        <p v-if="!loading && !loadError && fields.length === 0" class="rin-text" data-size="xs" data-tone="muted">
          {{ t("customFields.emptySchema") }}
        </p>

        <div v-else-if="fields.length > 0" class="cf-schema-list">
          <div v-for="(field, idx) in fields" :key="field.key" class="cf-schema-row">
            <RinColumn :gap="0" style="min-width: 0; flex: 1 1 12rem;">
              <RinRow :gap="2" align="center" wrap>
                <span class="rin-text" data-size="sm" data-weight="medium" data-truncate="true">
                  {{ field.label }}
                </span>
                <span class="rin-text cf-meta-inline" data-size="xs" data-tone="muted">
                  {{ field.key }} · {{ typeLabel(field.type) }}
                  <template v-if="!field.public"> · {{ t("customFields.privateTag") }}</template>
                  <template v-else-if="!field.showInCard"> · {{ t("customFields.hiddenCardTag") }}</template>
                </span>
              </RinRow>
            </RinColumn>
            <RinRow :gap="1" align="center" style="flex-shrink: 0; margin-left: auto;">
              <RinButton
                size="sm"
                variant="ghost"
                :disabled="idx === 0"
                :aria-label="t('customFields.moveUp')"
                @click="moveField(idx, -1)"
              >
                <ArrowUp :size="14" />
              </RinButton>
              <RinButton
                size="sm"
                variant="ghost"
                :disabled="idx === fields.length - 1"
                :aria-label="t('customFields.moveDown')"
                @click="moveField(idx, 1)"
              >
                <ArrowDown :size="14" />
              </RinButton>
              <RinButton
                size="sm"
                variant="ghost"
                :aria-label="t('customFields.editField')"
                @click="openEdit(idx)"
              >
                <Pencil :size="14" />
              </RinButton>
              <RinButton
                size="sm"
                variant="ghost"
                :aria-label="t('customFields.deleteField')"
                @click="removeField(idx)"
              >
                <Trash2 :size="14" />
              </RinButton>
            </RinRow>
          </div>
        </div>
      </RinColumn>

      <RinRow justify="end">
        <RinButton size="sm" :disabled="saving || loading || loadError || !isDirty" @click="handleSave">
          <Save :size="14" />
          <span>{{ t("customFields.saveSettings") }}</span>
        </RinButton>
      </RinRow>
    </RinColumn>
  </AdminSectionCard>

  <RinDialog
    v-model:open="dialogOpen"
    :title="editingIndex === null ? t('customFields.addField') : t('customFields.editField')"
    size="md"
  >
    <RinColumn :gap="3">
      <RinGrid :cols="2" :gap="3">
        <RinInput
          id="cf-field-key"
          v-model="draftKey"
          :label="t('customFields.keyLabel')"
          :placeholder="t('customFields.keyPlaceholder')"
        />
        <RinSelect
          id="cf-field-type"
          :model-value="draftType"
          :label="t('customFields.typeLabel')"
          :options="typeOptions"
          @update:model-value="draftType = $event as CustomFieldType"
        />
      </RinGrid>

      <RinInput
        id="cf-field-label"
        v-model="draftLabel"
        :label="t('customFields.labelLabel')"
        :placeholder="t('customFields.labelPlaceholder')"
      />

      <RinTextarea
        v-if="draftType === 'select'"
        id="cf-field-options"
        v-model="draftOptionsText"
        :rows="3"
        :label="t('customFields.optionsLabel')"
      />

      <RinInput
        v-if="draftType !== 'boolean'"
        id="cf-field-default"
        v-model="draftDefaultValue"
        :label="t('customFields.defaultValueLabel')"
      />

      <RinRow :gap="4" wrap>
        <RinCheckbox
          id="cf-field-public"
          v-model="draftPublic"
          :label="t('customFields.publicLabel')"
        />
        <RinCheckbox
          id="cf-field-card"
          v-model="draftShowInCard"
          :disabled="!draftPublic"
          :label="t('customFields.showInCardLabel')"
        />
      </RinRow>

      <RinCheckbox
        id="cf-field-i18n-toggle"
        v-model="draftShowI18n"
        :label="t('customFields.i18nLabelsToggle')"
      />
      <RinGrid v-if="draftShowI18n" :cols="2" :gap="3">
        <RinInput id="cf-label-zh-cn" v-model="draftLabelZhCN" :label="t('customFields.labelZhCN')" />
        <RinInput id="cf-label-zh-tw" v-model="draftLabelZhTW" :label="t('customFields.labelZhTW')" />
        <RinInput id="cf-label-en" v-model="draftLabelEn" :label="t('customFields.labelEn')" />
        <RinInput id="cf-label-ja" v-model="draftLabelJa" :label="t('customFields.labelJa')" />
      </RinGrid>

      <p v-if="draftError" class="rin-text" data-size="xs" style="color: var(--rin-danger); margin: 0;">
        {{ draftError }}
      </p>

      <RinRow justify="end" :gap="2">
        <RinButton variant="secondary" size="sm" @click="dialogOpen = false">
          {{ t("customFields.cancel") }}
        </RinButton>
        <RinButton size="sm" @click="applyDraft">
          {{ t("customFields.applyField") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>

<style scoped lang="less">
.cf-schema-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
  background: var(--rin-surface);
}

.cf-schema-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 0.75rem;
  padding: 0.625rem 0.875rem;
  min-width: 0;

  & + & {
    border-top: 1px solid var(--rin-border);
  }
}

.cf-meta-inline {
  overflow-wrap: anywhere;
}
</style>
