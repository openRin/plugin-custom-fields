# Entry Custom Fields

`custom-fields` (`@openrin/plugin-custom-fields`) is an official standalone OpenRin plugin providing reusable article metadata schemas (text, multiline text, number, boolean, date, URL, select) and optional per-entry ad-hoc key-value pairs. Values sync atomically through Rin's `pluginMeta` pass-through hooks into the plugin-owned `entry_custom_fields` table with zero core schema migrations.

## Screenshots

![Custom fields metadata card rendered on an article page](/screenshots/plugin-custom-fields-public.webp)

![Custom fields schema manager in Admin Settings](/screenshots/plugin-custom-fields-admin.webp)

## Installation & Setup

### 1. Install the plugin

```bash
RIN_PLUGINS="openRin/plugin-custom-fields#main"
```

> Requires `openRin/Rin` with the `#805` plugin extension hooks (`pluginMeta` and enriched `editor:meta` slot).

### 2. Define your field schema

Open **Admin → Settings → Entry Custom Fields** and configure:

- **Public Card Position**: before content (default), after prose, or API / theme only;
- **Allow ad-hoc key-value fields**: let authors add temporary fields inside the entry settings dialog;
- **Schema Fields**: key, label (with optional per-locale overrides), type, default value, `public` visibility, and `showInCard` toggle.

### 3. Fill in fields per entry

Open **Entry Settings** inside the article editor to populate schema and ad-hoc fields. Changes save atomically with the entry. Password-protected entries automatically hide all custom fields from public SSR and API responses.

<details>
<summary>Developer Reference (Table, API & Hooks)</summary>

- `ownedTables`: `["entry_custom_fields"]` (`entry_id` PK with `ON DELETE CASCADE`, `values_json`, `updated_at`).
- Routes:
  - `GET /api/v1/admin/custom-fields/schema` (`entries:manage:own` / `any` / `site:manage`): editor schema read.
  - `GET` / `PUT /api/v1/admin/custom-fields/config` (`site:manage`): manage config and bump cache epoch.
- Hooks: `entry:write-batch`, `entry:hydrate-batch-plan`, `public:entry-contributors`, `public:entries-contributors`.
- SSR: `extendPageBatch("entry")` loads config and values in the existing batch and renders an escaped plain-text metadata card (safe `http:`/`https:` URLs render as external links with `rel="noopener noreferrer"`).

</details>
