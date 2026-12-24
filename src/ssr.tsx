/** @jsxImportSource @openrin/jsx */
import { defineSsrPlugin, type SsrRegistryService } from "@openrin/plugin-kernel/ssr";
import {
  getActiveReadTraceDeps,
  registerTableProvenance,
  traceJsonSettingRead,
} from "@openrin/server/input-provenance";
import {
  buildCardCustomFieldItems,
  CUSTOM_FIELDS_EXTRAS_KEY,
  CUSTOM_FIELDS_SETTING_KEY,
  CUSTOM_FIELDS_TABLE_PROVENANCE,
  type CustomFieldPlacement,
  parseCustomFieldsConfigJson,
  parseEntryCustomFieldsJson,
  type RenderedCustomFieldItem,
} from "./lib/types.ts";

interface CustomFieldsExtras {
  displayPosition: CustomFieldPlacement;
  items: RenderedCustomFieldItem[];
}

const BOOL_LABELS: Record<string, { yes: string; no: string }> = {
  "zh-CN": { yes: "是", no: "否" },
  "zh-TW": { yes: "是", no: "否" },
  ja: { yes: "はい", no: "いいえ" },
  en: { yes: "Yes", no: "No" },
};

function formatValue(value: string | number | boolean, locale?: string): string {
  if (typeof value === "boolean") {
    const pair = (locale && BOOL_LABELS[locale]) || BOOL_LABELS.en!;
    return value ? pair.yes : pair.no;
  }
  return String(value);
}

function renderCustomFieldsSlot(
  placement: Exclude<CustomFieldPlacement, "none">,
  ctx: { mode: string; model: Record<string, unknown>; site: Record<string, unknown> },
) {
  if (ctx.mode !== "entry") return null;
  const entry = ctx.model.entry as { isProtected?: boolean } | undefined;
  if (!entry || entry.isProtected) return null;

  const extras =
    ctx.model.extras && typeof ctx.model.extras === "object"
      ? (ctx.model.extras as Record<string, unknown>)
      : undefined;
  const data = extras?.[CUSTOM_FIELDS_EXTRAS_KEY] as CustomFieldsExtras | undefined;
  if (!data || data.displayPosition !== placement || data.items.length === 0) return null;

  const locale = typeof ctx.site.locale === "string" ? ctx.site.locale : undefined;

  return (
    <section class="rin-cf-card" data-rin-custom-fields="">
      <dl class="rin-cf-grid">
        {data.items.map((item) => (
          <div key={item.key} class="rin-cf-item" data-rin-cf-key={item.key}>
            <dt class="rin-cf-label">{item.label}</dt>
            <dd class="rin-cf-value">
              {item.isSafeUrl && typeof item.value === "string" ? (
                <a href={item.value} target="_blank" rel="noopener noreferrer" class="rin-cf-link">
                  {item.value}
                </a>
              ) : (
                formatValue(item.value, locale)
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export const customFieldsSsrPlugin = defineSsrPlugin({
  id: "custom-fields",
  inject: ["ssr"],
  apply(ctx) {
    const ssr = ctx.require("ssr") as SsrRegistryService;
    ctx.onDispose(registerTableProvenance(CUSTOM_FIELDS_TABLE_PROVENANCE));

    ctx.onDispose(
      ssr.extendPageBatch("entry", ({ db, params }) => {
        const subQuery = typeof params.subQuery === "string" ? params.subQuery : undefined;
        const bindArgs = Array.isArray(params.bindArgs) ? params.bindArgs : undefined;
        const locale = typeof params.locale === "string" ? params.locale : undefined;
        const statements = [
          db
            .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
            .bind(CUSTOM_FIELDS_SETTING_KEY),
        ];
        if (subQuery && bindArgs) {
          // Exclude password-protected entries at SQL time so private values never enter extras.
          statements.push(
            db
              .prepare(
                `SELECT cf.values_json FROM entry_custom_fields cf INNER JOIN entries e ON e.id = cf.entry_id WHERE cf.entry_id = ${subQuery} AND e.password_hash IS NULL LIMIT 1`,
              )
              .bind(...bindArgs),
          );
        }
        return {
          statements,
          parse(results, state) {
            const cfgRow = results[0]?.results?.[0] as { value_json?: string } | undefined;
            const cfRow = results[1]?.results?.[0] as { values_json?: string } | undefined;
            const config = traceJsonSettingRead(
              CUSTOM_FIELDS_SETTING_KEY,
              parseCustomFieldsConfigJson(cfgRow?.value_json),
              getActiveReadTraceDeps(db as unknown as D1Database),
            );
            if (config.displayPosition === "none" || !cfRow?.values_json) return;
            const values = parseEntryCustomFieldsJson(cfRow.values_json, config);
            const items = buildCardCustomFieldItems(values, config, locale);
            if (items.length === 0) return;
            const prevExtras =
              state.extras && typeof state.extras === "object"
                ? (state.extras as Record<string, unknown>)
                : {};
            state.extras = {
              ...prevExtras,
              [CUSTOM_FIELDS_EXTRAS_KEY]: {
                displayPosition: config.displayPosition,
                items,
              } satisfies CustomFieldsExtras,
            };
          },
        };
      }),
    );

    ctx.onDispose(
      ssr.addSlot("entry:before-content", (slotCtx) =>
        renderCustomFieldsSlot("entry:before-content", slotCtx),
      ),
    );
    ctx.onDispose(
      ssr.addSlot("entry:after-prose", (slotCtx) =>
        renderCustomFieldsSlot("entry:after-prose", slotCtx),
      ),
    );
  },
});

export default customFieldsSsrPlugin;
