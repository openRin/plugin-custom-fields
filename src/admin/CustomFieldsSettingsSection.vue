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
const tk = (key: string) => t(`customFields.${key}` as never);

const loading = ref(true);
const saving = ref(false);
const displayPosition = ref<CustomFieldPlacement>("entry:before-content");
const allowAdHoc = ref(true);
const fields = ref<CustomFieldDefinition[]>([]);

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

const placementOptions = computed<RinSelectOption[]>(() => [
  { value: "entry:before-content", label: tk("positionBeforeContent") },
  { value: "entry:after-prose", label: tk("positionAfterProse") },
  { value: "none", label: tk("positionNone") },
]);

const typeOptions = computed<RinSelectOption[]>(() =>
  CUSTOM_FIELD_TYPES.map((ft) => ({
    value: ft,
    label: tk(`type${ft.charAt(0).toUpperCase()}${ft.slice(1)}`),
  })),
);

function typeLabel(ft: CustomFieldType): string {
  return tk(`type${ft.charAt(0).toUpperCase()}${ft.slice(1)}`);
}

async function load() {
  loading.value = true;
  try {
    const cfg = await customFieldsApi.getConfig();
    displayPosition.value = cfg.displayPosition;
    allowAdHoc.value = cfg.allowAdHoc;
    fields.value = cfg.fields.map((f) => ({
      ...f,
      ...(f.options ? { options: [...f.options] } : {}),
      ...(f.i18nLabels ? { i18nLabels: { ...f.i18nLabels } } : {}),
    }));
  } catch (err) {
    toastApiError(err, tk("loadFailed"));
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
    draftError.value = tk("keyInvalid");
    return;
  }
  const dupIdx = fields.value.findIndex((f, i) => f.key === key && i !== editingIndex.value);
  if (dupIdx !== -1) {
    draftError.value = tk("keyDuplicate");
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
    toast.success(tk("savedNotice"));
  } catch (err) {
    toastApiError(err, tk("saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AdminSectionCard :title="tk('title')" :description="tk('description')" :gap="4">
    <template #icon>
      <SlidersHorizontal :size="16" />
    </template>

    <RinColumn :gap="4">
      <RinGrid :cols="2" :gap="4">
        <RinSelect
          id="cf-display-position"
          :model-value="displayPosition"
          :label="tk('displayPositionLabel')"
          :options="placementOptions"
          @update:model-value="displayPosition = $event as CustomFieldPlacement"
        />
        <RinRow align="end" style="padding-bottom: 0.375rem;">
          <RinCheckbox
            id="cf-allow-adhoc"
            v-model="allowAdHoc"
            :label="tk('allowAdHocLabel')"
          />
        </RinRow>
      </RinGrid>

      <RinColumn :gap="2">
        <RinRow align="center" justify="between" wrap :gap="2">
          <span class="rin-text" data-size="sm" data-weight="semibold">
            {{ tk("schemaTitle") }}
          </span>
          <RinButton size="sm" variant="secondary" @click="openCreate">
            <Plus :size="14" />
            <span>{{ tk("addField") }}</span>
          </RinButton>
        </RinRow>

        <p v-if="!loading && fields.length === 0" class="rin-text" data-size="xs" data-tone="muted">
          {{ tk("emptySchema") }}
        </p>

        <div v-else class="cf-schema-list">
          <div v-for="(field, idx) in fields" :key="field.key" class="cf-schema-row">
            <RinColumn :gap="0" style="min-width: 0; flex: 1 1 12rem;">
              <RinRow :gap="2" align="center" wrap>
                <span class="rin-text" data-size="sm" data-weight="medium" data-truncate="true">
                  {{ field.label }}
                </span>
                <span class="rin-text cf-meta-inline" data-size="xs" data-tone="muted">
                  {{ field.key }} · {{ typeLabel(field.type) }}
                  <template v-if="!field.public"> · {{ tk("privateTag") }}</template>
                  <template v-else-if="!field.showInCard"> · {{ tk("hiddenCardTag") }}</template>
                </span>
              </RinRow>
            </RinColumn>
            <RinRow :gap="1" align="center" style="flex-shrink: 0; margin-left: auto;">
              <RinButton
                size="sm"
                variant="ghost"
                :disabled="idx === 0"
                :aria-label="tk('moveUp')"
                @click="moveField(idx, -1)"
              >
                <ArrowUp :size="14" />
              </RinButton>
              <RinButton
                size="sm"
                variant="ghost"
                :disabled="idx === fields.length - 1"
                :aria-label="tk('moveDown')"
                @click="moveField(idx, 1)"
              >
                <ArrowDown :size="14" />
              </RinButton>
              <RinButton size="sm" variant="ghost" :aria-label="tk('editField')" @click="openEdit(idx)">
                <Pencil :size="14" />
              </RinButton>
              <RinButton size="sm" variant="ghost" :aria-label="tk('deleteField')" @click="removeField(idx)">
                <Trash2 :size="14" />
              </RinButton>
            </RinRow>
          </div>
        </div>
      </RinColumn>

      <RinRow justify="end">
        <RinButton size="sm" :disabled="saving || loading" @click="handleSave">
          <Save :size="14" />
          <span>{{ tk("saveSettings") }}</span>
        </RinButton>
      </RinRow>
    </RinColumn>
  </AdminSectionCard>

  <RinDialog
    v-model:open="dialogOpen"
    :title="editingIndex === null ? tk('addField') : tk('editField')"
    size="md"
  >
    <RinColumn :gap="3">
      <RinGrid :cols="2" :gap="3">
        <RinInput
          id="cf-field-key"
          v-model="draftKey"
          :label="tk('keyLabel')"
          :placeholder="tk('keyPlaceholder')"
        />
        <RinSelect
          id="cf-field-type"
          :model-value="draftType"
          :label="tk('typeLabel')"
          :options="typeOptions"
          @update:model-value="draftType = $event as CustomFieldType"
        />
      </RinGrid>

      <RinInput
        id="cf-field-label"
        v-model="draftLabel"
        :label="tk('labelLabel')"
        :placeholder="tk('labelPlaceholder')"
      />

      <RinTextarea
        v-if="draftType === 'select'"
        id="cf-field-options"
        v-model="draftOptionsText"
        :rows="3"
        :label="tk('optionsLabel')"
      />

      <RinInput
        v-if="draftType !== 'boolean'"
        id="cf-field-default"
        v-model="draftDefaultValue"
        :label="tk('defaultValueLabel')"
      />

      <RinRow :gap="4" wrap>
        <RinCheckbox id="cf-field-public" v-model="draftPublic" :label="tk('publicLabel')" />
        <RinCheckbox
          id="cf-field-card"
          v-model="draftShowInCard"
          :disabled="!draftPublic"
          :label="tk('showInCardLabel')"
        />
      </RinRow>

      <RinCheckbox
        id="cf-field-i18n-toggle"
        v-model="draftShowI18n"
        :label="tk('i18nLabelsToggle')"
      />
      <RinGrid v-if="draftShowI18n" :cols="2" :gap="3">
        <RinInput id="cf-label-zh-cn" v-model="draftLabelZhCN" :label="tk('labelZhCN')" />
        <RinInput id="cf-label-zh-tw" v-model="draftLabelZhTW" :label="tk('labelZhTW')" />
        <RinInput id="cf-label-en" v-model="draftLabelEn" :label="tk('labelEn')" />
        <RinInput id="cf-label-ja" v-model="draftLabelJa" :label="tk('labelJa')" />
      </RinGrid>

      <p v-if="draftError" class="rin-text" data-size="xs" style="color: var(--rin-danger); margin: 0;">
        {{ draftError }}
      </p>

      <RinRow justify="end" :gap="2">
        <RinButton variant="secondary" size="sm" @click="dialogOpen = false">
          {{ tk("cancel") }}
        </RinButton>
        <RinButton size="sm" @click="applyDraft">
          {{ tk("applyField") }}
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
