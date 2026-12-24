# Edge Add-ons 上架资料（Form Workbench for Dataverse · v1.5.2）

> 所有字段可直接复制到 Microsoft Partner Center → Microsoft Edge → 提交页。

## 1. 上传包

| 项目 | 值 |
| --- | --- |
| 扩展包 | `dist/form-workbench-1.5.2.zip`（`node build.mjs` 生成） |
| 版本 | `1.5.2` |
| 清单名称 | `Form Workbench for Dataverse` |
| 短名称 | `Form Bench`（Edge 限制 ≤12 字符） |
| 清单描述 | `Developer workbench for Dataverse forms: inspect records, reveal fields, show schema names, run FetchXML and jump fast.` |
| 权限 | `scripting`、`activeTab`、`storage`、`sidePanel`、`contextMenus`（**无任何 host_permissions，无全站 content_scripts**） |
| 最低浏览器版本 | Chrome/Edge 116+ |

## 2. Store Listing（英文，主语言）

- **Extension name**（来自 manifest，只读）：`Form Workbench for Dataverse`
- **Category**：`Developer tools`
- **Short description / Summary**（来自 manifest，只读）：`Developer workbench for Dataverse forms: inspect records, reveal fields, show schema names, run FetchXML and jump fast.`
- **Description**：

```text
Form Workbench for Dataverse opens a fast, focused developer dock as a fixed overlay under the navigation bar of any Dynamics 365 / Dataverse model-driven app (Unified Interface) or classic Dynamics CRM page.

Built for developers, testers and power users, every action runs in your own browser using the CRM session you are already signed in to. The extension asks for no host permissions and injects nothing into any page until you click its toolbar icon, so the CRM layout is never modified.

WHAT YOU CAN DO (67 STREAMLINED ACTIONS + CUSTOM COMMANDS)
• Session — run FetchXML queries with history, formatting, JSON tree / table / raw views, CSV & Markdown export and optional MSCRMCallerID impersonation (Web API first, SOAP fallback, v9.2–v8.0 auto-detected); OData Playground (GET/POST/PATCH/DELETE with presets, history, JSON tree and cURL / JS fetch / Xrm.WebApi copy); Environment & Context panorama panel (organization, form context, signed-in user, roles & teams).
• Record — entity details, record GUID, direct record URL, Web API endpoint, full Record JSON tree viewer (lazy-built tree, search, hide null/annotations, JSONPath copy), clone record in a new tab, All Fields (including off-form columns with inline Web API PATCH and environment warning confirmation, filters, CSV/Markdown/JSON export), Table Processes, Record Audit History (Old → New comparison), Record Access diagnostics (RetrievePrincipalAccess + sharing), Record Diff (side-by-side comparison of two records) and Recycle Bin (FetchXML datasource="bin" + one-click Restore).
• Form — God Mode (one-click unlock + reveal hidden + clear required, toggleable), unlock all fields, reveal hidden fields/tabs/sections, clear required levels, Smart Mock Fill (format-aware test values for required/recommended fields), Expand All Tabs on One Page (waits for async subgrids and WebResource iframes to render, then stacks every real UCI tab into one scrollable page with the active tab live and one-click Restore), show choice values inline, OptionSet Inspector (all form or entity option sets in one dialog with search, click an option to copy value — label, click a field name / Copy all to copy every option value — label, and JSON / C# / TS / CSV / Markdown export), schema names in brackets / click-to-copy mode.
• Inspect — find & focus field, highlight dirty fields, Form Events & JS Libraries (with web resource source preview), clear notifications, refresh ribbon/form/subgrids/without save, lookup quick links, Table Metadata (relationships, alternate keys, calculated/rollup/formula/AI Prompt columns, table type Standard/Elastic/Virtual, field dependencies), Cloud Flows scanner (parses clientdata triggers & actions, run history & editor links), Plugin Steps & Images (bound assembly DLL & class TypeName, filtering attributes, Pre/Post images, Sync/Async, enable/disable in non-prod), Plugin Trace Logs viewer and Modern Commands (appactions Power Fx Visible / OnSelect inspector).
• Navigate — Open Record by ID, Open New Form, Open Entity List, Grid / View Tools (extract view FetchXML & Quick Find columns), Advanced Find, Open Form Editor, Table Designers (Columns, Forms, Views, Relationships, Keys, Business Rules, Commands, Data, Global Choices + classic OP fallback), Model-Driven App Designer & Command Designer, searchable Solutions switcher (with Working Solution pill & Publish All Customizations), Solution History, Cloud Portal (Global / 21Vianet .cn / GCC / On-Premises), Security & PPAC Hub (modern Power Platform Admin Center security & settings + classic fallback), System Jobs and Performance Center.
• Dev Tools — Code Snippets generator (C# constants & enums, TypeScript interfaces, Web API templates), Custom API & Low-Code Plugin Console (request template generator + live invoke), Environment Variables (inline edit), Solution Layers and ALM Self-Check (unbound Connection References + Off/Draft Cloud Flows).
• Debug — reload with Forms Monitor (monitor=true), Command Checker (ribbondebug=true), Disable Form Handlers / Business Rules / Form Libraries, Dark Mode, Toggle New Look, Page Checker and Clear Debug Flags.
• Custom Commands — add your own JavaScript snippets on the options page (Xrm, formContext, context, {recordId}, {entityName}, {clientUrl}) and run them from the “Custom” section.
• Themes, dense side panel & shortcuts — Auto / Dark / Light themes; balanced 5-column dock + high-density 2-column side panel with pinned favourites, collapsible sections and layout toggle; environment warning badges (DEV / UAT / PROD); English & 简体中文; Alt+Shift+G (dock) and Alt+Shift+S (side panel).

PRIVACY & PERMISSIONS
The extension collects no data, has no analytics and contacts no third-party servers. Permissions: activeTab + scripting (inject the dock only after you click the toolbar icon), storage (remember preferences and custom commands in your browser), sidePanel + contextMenus (optional side panel entry). No host permissions and no always-on content scripts. All data shown by actions is requested directly from the CRM organization the current tab is already connected to.

NOTES
• Built for model-driven apps (Unified Interface, e.g. Sales Hub and Customer Service Hub) and classic Dynamics CRM forms.
• Form Workbench is an independent tool and is not affiliated with or endorsed by Microsoft. Microsoft, Dynamics 365 and Dataverse are trademarks of Microsoft Corporation.
```

- **Search terms**（最多 7 个，每个 ≤30 字符）：
  1. `Dynamics 365`
  2. `Dataverse`
  3. `FetchXML`
  4. `model-driven app`
  5. `schema name`
  6. `CRM developer`
  7. `Web API`

## 3. Store Listing（中文，可选添加 zh-CN 语言）

- **名称**：`Form Workbench for Dataverse`
- **简短描述**：`面向 Dataverse / Dynamics 365 表单开发者的浏览器工具：零侵入浮层 + 高密度侧边栏，67 个精简开发动作 + 自定义命令。`
- **详细描述**：

```text
Form Workbench for Dataverse 在 Dynamics 365 / Dataverse 模型驱动应用（Unified Interface）以及传统 Dynamics CRM 页面的导航栏下方弹出一个固定浮层的开发者工具坞，并提供高密度双列侧边栏模式。

专为开发者、测试人员和高级用户设计。扩展不申请任何主机权限，安装后不向任何页面注入内容，也不会修改 CRM 页面布局；只有点击浏览器工具栏上的扩展图标时才按需显示面板，并直接复用当前已登录的 CRM 会话。

主要功能（67 个精简开发动作 + 自定义命令）
• 会话：FetchXML 查询（历史记录、格式化、JSON 树/表格/Raw 三视图、CSV/Markdown 导出、MSCRMCallerID 模拟用户、Web API v9.2~v8.0 自动探测与 SOAP 回退）；OData Playground（GET/POST/PATCH/DELETE、预设模板、历史与 cURL/JS fetch/Xrm.WebApi 导出）；环境与用户上下文全景面板（含当前用户、安全角色与团队）。
• 记录：实体信息、记录 ID、记录链接、Web API 地址、记录原始 JSON 树（懒加载折叠、搜索、隐藏 null/@OData 注解、JSONPath 复制）、新标签页克隆记录、全部字段（含表单外字段筛选与 Web API 行内 PATCH 写回、CSV/Markdown/JSON 导出）、实体流程、审计历史（Old → New 对比）、记录权限诊断（RetrievePrincipalAccess + 共享列表）、双记录对比（Record Diff）、Dataverse 回收站（FetchXML datasource="bin" 预览与一键 Restore）。
• 表单：上帝模式（一键解锁+显隐+去必填，支持二次点击还原）、解锁全部字段、显示隐藏字段/选项卡/分区、清除必填、智能填充数据（Smart Mock Fill）、单页展开全部 Tab（逐一切换并等待异步子网格 / WebResource 渲染完成后捕获 UCI 各 Tab 的真实内容，在同一页面堆叠展示并可一键还原；当前 Tab 保持可编辑，其余 Tab 支持切换编辑）、选项集数值前缀、全量选项集检视器（支持反查、点击单选项复制 `value — label`、点击字段名或「复制全部」复制整个选项集，以及 JSON / C# / TS / CSV / Markdown 导出）、逻辑名括号后缀/点击复制模式。
• 检查：查找字段、高亮脏字段、表单事件与 JS 脚本库（支持 WebResource 源码预览）、清除通知、刷新命令栏/表单/子网格/无保存刷新、查找字段快捷链接、表元数据（关系、替代键、表概览、计算/汇总/Power Fx 公式/AI Prompt 列、Elastic/Virtual 表类型与字段依赖）、表关联 Cloud Flows 扫描器（解析 clientdata 触发器与动作）、插件步骤与 Pre/Post 映像检视器（展示绑定程序集 DLL 与插件类名、支持字段反查与非生产环境启停）、插件跟踪日志检视器、现代命令栏检查器（appactions）。
• 导航：按 ID 打开记录、新建表单、实体列表、视图工具（提取视图 FetchXML 与 Quick Find 字段）、高级查找、表单设计器、当前表设计器卡片（列/表单/视图/关系/键/业务规则/命令/数据/全局选项集 + OP 经典实体编辑器）、模型驱动应用设计器与 Command Designer、可搜索 Solutions 切换器（含顶栏 WS 工作区胶囊与 Publish All Customizations）、解决方案历史、多云导航中心（Global / 21Vianet .cn / GCC / On-Premises）、安全与 PPAC 设置中心（现代 PPAC 权限与环境设置 + 经典兜底）、系统作业与性能中心。
• 开发工具：代码片段生成（C# 常量/枚举、TypeScript 接口、Web API 模板）、Custom API / Low-Code Plugin 测试台、环境变量（行内修改）、解决方案层、ALM 发版自检（未绑定 Connection References 与关闭/草稿态云流）。
• 调试：表单监视器（monitor=true）、命令检查器（ribbondebug=true）、禁用表单事件/业务规则/脚本库、深色模式、切换现代外观（New Look）、页面检查器（Page Checker）与清除全部调试参数。
• 主题、侧边栏与个性化：Auto / Dark / Light 三态主题实时同步；等宽 5 列浮层 + 高密度双列侧边栏（星标置顶、分组折叠、列表切换、可配置为点击图标直接打开）；环境防误操作徽章（DEV / UAT / PROD）；中英双语；自定义 JS 命令；全局快捷键 Alt+Shift+G（浮层）/ Alt+Shift+S（侧边栏）。

隐私与权限
本扩展不收集任何数据，无统计、无广告、不连接任何第三方服务器。权限：activeTab + scripting（仅点击工具栏图标后向当前标签页注入浮层）、storage（在浏览器本地保存偏好与自定义命令）、sidePanel + contextMenus（可选侧边栏入口）。不申请任何主机权限，无全站常驻内容脚本。动作展示的数据均由浏览器直接向当前标签页已连接的组织请求。

说明
• 支持模型驱动应用（Unified Interface，如 Sales Hub、Customer Service Hub）与传统 Dynamics CRM 表单，兼容 Global Online、世纪互联（.cn）、GCC 及 On-Premises 本地部署。
• Form Workbench 为独立工具，与 Microsoft 无关联，也未获得 Microsoft 认可。
```

## 4. Properties / Privacy（属性与隐私页）

| 字段 | 填写内容 |
| --- | --- |
| Privacy policy URL | `https://github.com/zdhzhongtao/PowerPlatformToolbox/blob/master/plugins/dynamics365PowerPane/PRIVACY.md`（已推送，HTTP 200） |
| Support / Website | `https://github.com/zdhzhongtao/PowerPlatformToolbox/issues` |
| Category | `Developer tools` |
| 是否收集个人数据 | 否（「What user data…」9 个数据类别全部不勾，只勾下面 3 条承诺） |
| 是否使用远程代码 | 否（`No, I am not using remote code`；全部代码打包在扩展内） |
| Single Purpose | `Adds an on-demand developer dock to Dynamics 365 / Dataverse forms for inspecting records, revealing/unlocking fields, showing schema names and values, running FetchXML queries, quick navigation, debug URL flags and user-defined custom commands.` |
| `scripting` 理由 | `Injects the workbench markup/style/scripts into the active tab only after the user clicks the extension toolbar icon.` |
| `activeTab` 理由 | `Grants temporary access to the current tab when the user clicks the toolbar icon so the dock can be shown and toggled; no host permissions are requested.` |
| `storage` 理由 | `Stores which actions the user wants to see, the interface language and the user's custom command snippets in browser storage only.` |
| `sidePanel` 理由 | `Provides an optional side panel that lists the workbench actions and runs the selected action on the active tab (using the activeTab grant); dialogs appear on the page.` |
| `contextMenus` 理由 | `Adds an 'Open Form Workbench side panel' item to the extension action's context menu.` |
| 三条承诺 | 全部勾选（不出售/转让数据；不用于单一用途之外；不用于信用评估/放贷） |

## 5. Notes for certification（提交页的测试说明）

```text
Test instructions:
1. Open any Dynamics 365 / Dataverse model-driven app (https://<org>.crm.dynamics.com) and open a record form, or load any page that contains a UCI top bar (<div data-id="topBar"> with <button data-id="officewaffle">) or a classic CRM page (<body scroll="no"> with #navBar). The extension also recognizes UCI URLs shaped like /main.aspx?appid=...&pagetype=entityrecord&etn=....
2. Click the extension's toolbar icon. The dock overlay slides down under the top bar; click the toolbar icon again to close it (or press Esc / click outside / the X button). Nothing is injected into any page before this click, and no page layout is modified.
3. Try actions such as "Record URL", "Entity Details", "All Fields" (reads all columns via Web API or the form), "Table Processes" (workflows/business rules/flows/custom APIs), "Web API Endpoint", "FetchXML Runner" (query history, format, run), "Refresh Subgrids", "Fill Minimum Values", or the Debug URL flag actions (e.g. Command Checker adds ribbondebug=true).
4. Options page (extension details -> Extension options): toggle actions, switch language (English / 简体中文), add a Custom Command such as `console.log(Xrm.Page.data.entity.getEntityName()); return "ok";`. Saved commands appear under "Custom" in the dock and run in the CRM form context only when the user clicks them.
5. Right-click the extension's toolbar icon and choose "Open Form Workbench side panel" to open the optional side panel. It lists all actions with search; click any action (e.g. Record URL) to run it on that tab (the dialog appears on the page). If access is denied, click the extension toolbar icon on that tab once first.

Permissions: the extension requests NO host permissions and has NO always-on content scripts. activeTab + scripting are used only after the toolbar icon is clicked to inject the fixed-position overlay, styles and scripts into that tab. storage keeps preferences and custom commands locally in the browser. sidePanel/contextMenus provide the optional side panel entry. All data requests are issued by the page to the CRM organization the tab is already connected to.

No analytics, no telemetry, no remote code, no third-party servers. Custom commands are user-authored snippets stored locally; they are never downloaded remotely.
```

## 6. 图片素材（均已生成）

| 素材 | 文件 | 规格 |
| --- | --- | --- |
| Store logo | `store/store-logo-300.png` | 300×300 PNG |
| Small promotional tile | `store/small-promo-440x280.png` | 440×280 PNG |
| Large promotional tile | `store/large-promo-1400x560.png` | 1400×560 PNG |
| Screenshot 1 | `store/screenshots/01-workbench-dock.png` | 1280×800 — 工具坞全貌（等宽 5 列 · 7 个分组 67 个动作） |
| Screenshot 2 | `store/screenshots/02-record-url-popup.png` | 1280×800 — Record URL 弹窗 |
| Screenshot 3 | `store/screenshots/03-search-filter.png` | 1280×800 — 搜索过滤 |
| Screenshot 4 | `store/screenshots/04-fetchxml-runner.png` | 1280×800 — FetchXML Runner（结果 + 计数） |
| Screenshot 5 | `store/screenshots/06-all-fields.png` | 1280×800 — All Fields 全部字段表 |
| Screenshot 6 | `store/screenshots/05-options.png` | 1280×800 — 选项页 |
| 中文界面（可选，zh-CN listing 用） | `store/screenshots/07-zh-dock.png` | 1280×800 — 中文工具坞 + 自定义命令 |
| 侧边栏面板（开发参考，非商店规格） | `store/screenshots/08-sidepanel.png` | 380×800 — 侧边栏内完整动作列表（仅内部参考，不上传商店） |

> 截图由 `store/mock/shoot.mjs` 在无头 Edge 中加载真实扩展、访问本地模拟 CRM 页面自动生成，同时完成 12 组端到端校验。

## 7. 提交步骤（Partner Center）

1. 打开 https://partner.microsoft.com/dashboard/microsoftedge/overview （用已登录的 PersonalWork 账号）。
2. 进入 **Form Workbench for Dataverse** → **Packages** → **Replace** 上传 `dist/form-workbench-1.5.1.zip`，等待校验通过（应无 Validation Warnings）。
3. 如首次提交或语言有变：**Store listings** 更新描述与截图（英文用第 2 节文案，中文可选第 3 节文案）。
4. **Privacy** 页按第 4 节更新权限理由（权限说明已变化：现在没有主机权限，新增 sidePanel / contextMenus）。
5. **Notes for certification** 用第 5 节文案（已更新测试步骤）。
6. 保存后点击 **Publish / Update** 提交审核；审核通常 1–7 个工作日。
