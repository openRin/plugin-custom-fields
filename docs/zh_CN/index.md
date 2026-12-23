# 文章自定义字段

`custom-fields`（`@openrin/plugin-custom-fields`）是 OpenRin 官方独立插件，用于为文章提供全局结构化字段 Schema（文本、多行文本、数字、开关、日期、URL、单选）以及可选的单篇临时键值对。字段值通过 Rin 的 `pluginMeta` 受控透传钩子随文章保存原子写入独立表 `entry_custom_fields`，无需修改核心表结构。

## 界面预览

![文章详情页展示的自定义字段信息卡片](/screenshots/plugin-custom-fields-public.webp)

![后台设置中的自定义字段 Schema 管理](/screenshots/plugin-custom-fields-admin.webp)

## 安装与配置

### 1. 安装插件

```bash
RIN_PLUGINS="openRin/plugin-custom-fields#main"
```

> 需要 `openRin/Rin` 已包含 `#805` 插件扩展钩子（`pluginMeta` 与增强版 `editor:meta` 插槽）。

### 2. 定义字段 Schema

前往 **管理后台 → 站点设置 → 文章自定义字段**，配置：

- **前台卡片展示位置**：正文之前（默认）、正文之后，或不自动渲染（仅透出至 API / 主题）；
- **允许单篇文章添加临时键值对**：开启后，作者可在文章设置弹窗内按需添加临时字段；
- **字段 Schema**：设置键名、显示名称（支持可选多语言）、类型、默认值、是否公开透出（`public`）及是否在卡片展示（`showInCard`）。

### 3. 在文章中填写

打开任意文章编辑器的 **文章设置** 弹窗即可填写已定义字段与临时键值对，点击保存将随文章主记录原子落库。受保护（密码锁定）的文章会自动隐藏全部自定义字段。

<details>
<summary>开发者参考（存储表、API 与事件钩子）</summary>

- `ownedTables`：`["entry_custom_fields"]`（`entry_id` 主键外键级联删除、`values_json`、`updated_at`）。
- 路由：
  - `GET /api/v1/admin/custom-fields/schema`（`entries:manage:own` / `any` / `site:manage`）：作者编辑器读取全局 Schema。
  - `GET` / `PUT /api/v1/admin/custom-fields/config`（`site:manage`）：读写插件配置并自动刷新边缘缓存。
- 事件钩子：监听 `entry:write-batch`、`entry:hydrate-batch-plan`、`public:entry-contributors`、`public:entries-contributors`。
- SSR：通过 `extendPageBatch("entry")` 在单次批处理中加载配置与字段值，在 `entry:before-content` 或 `entry:after-prose` 渲染纯文本卡片（安全校验后的 `url` 字段输出 `rel="noopener noreferrer"` 外链）。

</details>
