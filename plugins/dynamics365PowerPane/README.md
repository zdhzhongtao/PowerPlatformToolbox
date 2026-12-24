# Form Workbench for Dataverse (Manifest V3 · v1.5.2)

Dataverse / Dynamics 365 表单开发者浏览器扩展（Edge / Chrome，MV3）：点击浏览器工具栏上的扩展图标后，在模型驱动应用（UCI）与传统 Dynamics CRM 页面顶部弹出一个固定浮层工具坞（不向页面注入任何按钮/图标，不改页面布局）。**安装后默认不碰任何页面**，只有点击工具栏图标时才按需注入；权限仅需 `activeTab`，无任何主机权限。

> 独立工具，与 Microsoft 无关联。基于开源项目 CRM Power Pane（MIT，Copyright (c) 2018 Onur Menal）重写并重新设计，详见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。

## 功能（67 个精简动作 + 自定义命令）

### v1.5.2 重点更新（真实环境全面修复 + 长文本防溢出 + 单页直展全部 Tab）

- **真实 Dataverse Web API 全面修复（覆盖全部 55 处 `$select` 与 Function/Action 核验）**：
  - **Audit History / Field Dependencies / Record Access**：修正 `RetrieveRecordChangeHistory`、`RetrieveDependenciesForDelete`、`RetrieveSharedPrincipalsAndAccess` 为非绑定（Unbound）调用，去除错误的 `Microsoft.Dynamics.CRM.` 前缀。
  - **Plugin Trace Logs**：移除 `plugintracelog` 不存在的 `primaryentityid` 列。
  - **Solution Layers**：修正 `msdyn_componentlayers` 列名为官方真实字段（`msdyn_componentlayerid` / `msdyn_solutionname` / `msdyn_publishername` / `msdyn_order` 等）。
  - **计算/汇总/公式列 & 表信息**：修复基类 `AttributeMetadata` 不支持 `FormulaDefinition` / `AutoNumberFormat` 的报错（改为两阶段按派生类型 OData Cast 查询），并移除 `EntityMetadata` 不存在的 `IsRecycleBinEnabled`。
- **插件步骤与映像增强**：展示绑定的程序集 **DLL + 版本 + 隔离模式**、点击复制完整 **Plugin Class（TypeName）** 与自定义配置（`configuration`）。
- **All Fields 表单外字段编辑**：新增「仅表单外（Off-form）」筛选与「表单外」徽章，支持直接通过 Web API PATCH 修改未拖到表单上的任意实体字段；修复 Boolean 字段编辑初始值预选。
- **Clone Record 优化**：改为在当前浏览器旁新开标签页，不再弹出独立精简窗口。
- **单页展开全部 Tab（适配真实 UCI 懒加载 DOM）**：移除重复菜单「标签显示逻辑名」（精简至 67 项）；重写「单页展开全部 Tab」为逐一切换表单真实 Tab，并通过 Xrm 元数据 + DOM `section[data-id]` 捕获每个 Tab 实际渲染的内容，统一堆叠在当前 CRM 页面的同一滚动视图中：当前激活 Tab 保持实时可编辑，其余 Tab 在等待异步内容渲染完成（检测 MutationObserver 静默 + loading/spinner 结束 + iframe 加载与内部 DOM 稳定）后捕获为真实 DOM 快照：异步子网格行、PCF / Timeline、WebResource iframe（序列化为 `srcdoc` 保留最终渲染结果、剥离脚本与内联事件、注入正确 `<base>`）、Canvas 控件（转为图片）均可显示，并提供「切换到此 Tab 编辑」按钮；兼容 React 延迟挂载与溢出到 More 菜单的 Tab（回退 `tab.setFocus()`），底部悬浮「还原分页」胶囊与 Dock 激活状态指示点；Classic 表单自动回退原生手风琴折叠/展开并标识当前状态。
- **OptionSet Inspector 复制增强**：点击任意选项复制 `value — label`；新增字段标题点击 / 「复制全部 (N)」按钮，一次复制整个选项集全部选项的 `value — label`（每行一个）；同时修复「包含实体全部字段」回退分支误用未定义变量与过期实体名的问题。
- **UI 细节修复**：Dock 与侧边栏「仅表单动作」置灰列表保持一致；「表概览」页签不再重复列出「计算/汇总/公式列」页签已有内容；清理已移除的重复菜单项遗留的事件处理器。
- **全局长文本防溢出治理**：为插件步骤详情标题、Cloud Flows、Modern Commands、Custom API、回收站及全部表格单元格统一增加 2 行截断 / 单行省略 + `title` 悬浮完整预览、自动换行与 `min-width: 0` 约束，杜绝长类名/长字段列表撑爆弹窗布局。

### v1.5.1 重点更新（真实 Dataverse API 修复 + 性能优化 + 菜单瘦身）

- **真实 Dataverse API 修复**：
  - **Solutions 切换器**：移除 `solution` 表不存在的 `isdefault` 字段，改用 `isvisible eq true` + `uniquename === "Default"` 识别默认解决方案。
  - **Dataverse 回收站**：移除不存在的 `deletedrecords` 端点，改为官方 FetchXML `datasource="bin"` 协议查询当前表软删除记录，一键恢复调用 `POST /Restore` 传入真实主键列。
  - **Low-Code Plugins (`fxexpressions`)**：修正 `entitylogicalname` / `uniquename` / `statecode` / `parameters` / `expression` 等真实列名。
- **性能优化**：ALM 自检移除无用 `clientdata` 并改服务端过滤（流量降低 99%+）；Cloud Flows 扫描会话缓存 + 字符串预检跳过无关流程 `JSON.parse`；JSON 树折叠节点懒构建 + `80ms` 搜索防抖 + `150 KB` 以上 Raw 视图跳过正则高亮；首开按需注入并发 `Promise.all`；选项集元数据与 `sdkmessages` 会话缓存；`appactions` / `customapirequestparameters` 服务端过滤；`localStorage` 点击去重与表格 `DocumentFragment` 批量挂载。
- **菜单去重与等宽 5 列布局**：移除 12 项完全重叠或过时的传统菜单（`Open Solution by Name`、`Working Solution`、`Security`、`Entity Editor`、`Fill Minimum Values`、`User & Roles`、`Peek Field Value`、`Record Properties`、`Mobile Client`、`Mailboxes`、`Diagnostics Page`、`Home`），零功能损失；并将 `Plugin Trace Logs`、`Environment Variables`、`Solution Layers`、`Smart Mock Fill` 归位至语义分组，Dock 升级为等宽 5 列、彻底告别文字截断。

### v1.4.0 / v1.5.0 新增（现代直达矩阵 + 关联自动化全景 + 高阶排障）

- **当前工作 Solution（Working Solution）**：Dock 顶栏常驻 `WS` 胶囊，按环境域名记忆当前开发的非托管 Solution；之后「表单设计器 / 表设计器 / 模型驱动应用设计器 / All Fields → 在 Maker 编辑此表字段」都会自动带上该 `solutionId`，避免误改 Default Solution。
- **可搜索 Solution 切换器 + Publish All**：`Solutions` 提供模糊搜索列表（显示名称 / 唯一名称 / 发布者 / 版本 / 托管），每行支持 Maker 打开、经典界面打开、设为 Working Solution；弹窗顶部提供一键 **Publish All Customizations**（环境警示确认）。
- **Model-Driven App 设计器直达**：自动读取当前 URL 的 `appid` 并查 `appmodules`，一键打开现代 App Designer、Command Designer、应用列表页；On-Premises 自动回退经典设计器。
- **当前表设计器卡片**：Columns / Forms（直开当前表单）/ Views / Relationships / Keys / Business Rules / Commands / Data / Global Choices，全部带上 Working Solution。
- **Security & PPAC Hub**：直达 Power Platform 管理中心（PPAC）现代权限设置（Security Roles / Users / Teams / Business Units / Column Security Profiles / Application Users）与环境设置（Overview / All Settings / Features / Audit / Plugin Trace Log / Email / Capacity），同时保留经典高级设置（`settingsonly=true`）兜底。
- **表关联 Cloud Flows 扫描器**：解析 `workflows`（`category eq 5`）的 `clientdata`（兼容 Dataverse V3 扁平 `subscriptionRequest/*` 键、对象与数组格式），找出触发器（或 Actions）绑定当前表的云流，展示状态 / 事件 / Filtering Attributes / Filter Rows / Scope，支持打开运行历史与 Flow 编辑器（使用 `workflowidunique`）、内置 JSON 树查看完整定义。
- **Plugin Steps & Images 全景检视器**：通过 `sdkmessagefilters` + `sdkmessageprocessingsteps`（`_sdkmessagefilterid_value`）+ `sdkmessageprocessingstepimages` + `sdkmessages` 加载当前表全部插件步骤，正确识别同步（`mode=0`）/ 异步（`mode=1`）与 Pre/Post Image，支持名称/消息/字段反查、仅异步筛选与非生产环境 Enable / Disable（生产环境禁止切换）。
- **Modern Commands（`appactions`）检查器**：列出当前表/应用在 Command Designer 配置的按钮、位置、类型、绑定，兼容现代 `appactions` 字段（`contextentity` / `visibilityformulacomponentname` / `onclickeventjavascriptfunctionname` 等），展示 Power Fx Visible 与 OnSelect 公式 / JS，并可带 `ribbondebug=true` 重载。
- **Dataverse 回收站**：通过官方 FetchXML `datasource="bin"` 查询当前表软删记录，预览被删记录 JSON，并一键调用 `Restore`（携带表主键列）恢复。
- **Custom API 测试台**：列出 Custom API（`executeprivilegename`、`bindingtype` 区分 Global / Entity / EntityCollection）与 Low-Code Plugins（`fxexpressions`），按 `customapirequestparameters`（`_customapiid_value` 与官方参数类型枚举）自动生成请求模板并一键调用，响应以 JSON 树展示。
- **表概览与计算/公式列**：`Table Metadata` 新增「表概览」页签（标识 Standard / Elastic / Virtual、Entity Set Name、Change Tracking / Audit、Notes/Activities、Managed 与自定义表等），「计算/汇总/公式列」页签通过两阶段 OData Cast 解析 `SourceType`（`1=Calculated / 2=Rollup / 3=Formula`，过滤普通列 `0`）与 Power Fx Formula / Rollup / AI Prompt 列定义。
- **Record Diff**：输入另一条同表记录 GUID（或从最近打开记录点选），并排高亮差异字段。
- **ALM 发版自检**：一屏扫描未绑定连接的 `connectionreferences` 与关闭 / 草稿态 Cloud Flows。
- **UCI 调试参数补全**：Debug 分组新增 Toggle New Look、Page Checker（不改写现有 `pagetype`）；Performance Center 增加 `perf=true` URL 兜底。
- **真实 Dataverse Web API 兼容性修复（v1.3.1 / v1.5.0）**：All Fields / OptionSet / Code Snippets 通过派生类型 `$expand=OptionSet` 获取选项集；All Fields 内联 PATCH 使用真实导航属性 + `@odata.bind`；Plugin Trace Log 使用真实逻辑名 `createdon` 并按时间范围服务端过滤；Record Access 使用 `@odata.id` Target 并兼容字符串枚举 AccessRights 与 `principalobjectaccessset` / `RetrieveSharedPrincipalsAndAccess`；Audit History 使用非绑定 `RetrieveRecordChangeHistory` 并展开 `AuditDetailCollection.AuditDetails[]`；Solution Layers 改用复数 `msdyn_componentlayers` 与 `msdyn_order`；Table Metadata 修复 1:N `ReferencingEntity`、计算/汇总/公式列 `SourceType` 枚举与字段依赖（原始 GUID + ComponentType 2）；`solutions` 移除 `$select` 中的导航属性 `publisherid`；表级工具在视图页自动回退解析 URL `etn` 参数；Smart Mock Fill 使用 `PrimaryNameAttribute`；OData Playground 动态解析 EntitySetName。
- **交互与 UI 优化（v1.3.1 / v1.5.0）**：Dock 80 动作重新按语义归类（Record Diff / Recycle Bin 归入 Record，Cloud Flows / Plugin Steps / Modern Commands 归入 Inspect，Custom API / ALM Self-Check 归入 Dev Tools，Navigate 保持 24 项纯净导航双列对齐）并修正网格行高；移除 FetchXML / OData / Custom API JSON 视图双层嵌套边框；JSON Viewer「复制 JSON」在启用隐藏 null/注解时复制过滤后结果；FetchXML Runner 点击「执行查询」不再误关弹窗；Side Panel 模式下 `Alt+Shift+G` 恢复可用；浅色/深色主题与中英双语全面对齐。

### v1.3.0 新增（竞品融合与现代化升级）

- **主题系统**：Auto / Dark / Light 三态，Dock 顶栏与侧边栏顶栏（以及设置页）实时切换并持久化，Dock、全部弹窗、侧边栏、设置页与 JSON / XML 代码配色统一走 CSS Variables。
- **高密度侧边栏**：默认双列紧凑网格（可切回单列列表）、★ 星标置顶、分组折叠状态记忆、顶部环境徽章 + 当前实体 + 页面类型（非表单页自动弱化仅表单可用的动作）；设置页可配置「点击图标直接打开侧边栏」。
- **全量 OptionSet 检视器**：一次弹窗查看表单全部选项集（单选 / 多选 / State / Status / Two Options），可切换为当前实体全部元数据选项集；字段名/选项文本/整数值反查、当前值高亮；点击任意选项复制 `value — label`，点击字段名或「复制全部」一次复制整个选项集的全部 `value — label` 行，支持导出 JSON / C# Enum / TS Enum / CSV / Markdown。
- **通用 JSON 树检视器**：新增 Record JSON（完整 Web API 响应，可折叠、语法高亮、隐藏 null / @OData 注解、实时搜索并自动展开命中路径、全部展开/折叠、Raw 视图、点击复制 Value / Key / JSONPath / 完整 JSON）；FetchXML Runner 结果页同步支持 JSON Tree / 表格 / Raw 三视图与 CSV / Markdown 导出。
- **God Mode**：一键解锁全部字段 + 显示隐藏字段/Tab/Section + 清除必填；再次点击尽量还原初始状态。
- **Plugin Trace Log 检视器**：查询 `plugintracelogs`（默认当前实体过滤、可切换全环境最近 50 条），支持仅异常 / Message / Plugin Type / 时间范围筛选，右侧展示 Message Block、Exception Details、耗时、Depth / Mode 并复制堆栈，支持 CSV / Markdown 导出。
- **Web API / OData Playground**：GET/POST/PATCH/PUT/DELETE，自动匹配 `/api/data/v9.x/`，预设模板（当前记录、WhoAmI、元数据、解决方案等）、常用 Header 勾选、MSCRMCallerID 模拟用户（收藏常用账号）、历史记录、JSON 树 / Raw 结果、复制 cURL / JS fetch / Xrm.WebApi。
- **All Fields Inline PATCH**：任意字段行内编辑（文本 / 数字 / 布尔 / OptionSet 下拉 / Lookup GUID / 日期 / 置空 null）并通过 Web API PATCH 写回，带环境色标确认提示与表单刷新；支持仅非空 / 仅脏字段 / 自定义前缀筛选与 CSV / Markdown 导出。
- **Form Events & JS Libraries**：解析 `systemform.formxml`，列出 Form Libraries 与 OnLoad / OnSave / TabStateChange / 字段 OnChange 的函数名、启用状态、executionContext、参数，点击库名拉取 WebResource 并预览 JS 源码。
- **Record Audit History**：`RetrieveRecordChangeHistory` 展示时间 / 操作人 / 动作 / 字段 Old → New 对比，可按字段或值过滤、复制 JSON、导出 CSV。
- **Record Access 权限诊断**：`RetrievePrincipalAccess` 权限位解码（Read/Write/Append/AppendTo/Create/Delete/Share/Assign）、`principalobjectaccess` 共享列表、Owner / Business Unit。
- **Environment & Context 全景面板**：环境 / 上下文 / 用户信息卡片（双击复制）、安全角色（点击直达）与团队、JSON 视图一键复制。
- **多云智能导航**：自动识别 Global / 21Vianet (.cn) / GCC / GCC High / DoD / On-Premises，Maker 门户（当前表的 Columns / Views / Forms / Relationships / Keys）、Solution History、按 UniqueName 打开 Solution、PPAC、Power Automate、Audit Summary、原生 Plugin Trace Logs；On-Premises 自动提示不提供云端入口；Open Form Editor 也改为按云区域生成 Maker 链接。
- **Environment Variables**：列出 `environmentvariabledefinitions` + `environmentvariablevalues`（Schema Name / 类型 / 默认值 / 当前值），搜索过滤并可直接修改当前值（无值记录时自动创建），写入带环境色标确认。
- **Solution Layers**：按当前表单、当前表或当前字段查询 `msdyn_componentlayers`，展示 Active Layer / 托管 / 非托管层顺序与所属 Solution。
- **Table Metadata**：Relationships（1:N / N:1 / N:N、级联行为）、Alternate Keys、Calculated / Rollup / Formula 列（探测公式定义）、Field Dependencies（`RetrieveDependenciesForDelete`）。
- **Code Snippets**：C# 常量类、C# OptionSet 枚举、TypeScript Interface + Enum、Web API（Xrm.WebApi / fetch）模板一键复制。
- **Grid / View Tools**：加载实体视图并提取 FetchXML、查看 Quick Find 搜索列、新窗口打开当前视图、一键载入 FetchXML Runner。
- **Smart Mock Fill**：按字段逻辑名/格式生成 Email、Phone、URL、备注/字符串（遵守 MaxLength）、数值（遵守 Min/Max 与精度）、OptionSet、Boolean、DateTime，可选包含 Recommended 字段，Lookup 自动回填首条可用记录。
- **Expand All Tabs (1 Page)**：逐一切换并捕获 UCI 各 Tab 的真实渲染内容，在当前页面堆叠为一个可滚动整页视图（当前 Tab 保持可编辑，其余 Tab 提供切换编辑按钮）；无 UCI Tab 列表的 Classic 表单回退 `setDisplayState` 折叠 / 展开。
- **环境防误操作徽章**：设置页按域名关键词或正则配置 标签 + 颜色（如 prod → 红色 PROD、uat|test → 琥珀色 UAT、dev → 绿色 DEV），Dock、侧边栏与写入类弹窗中醒目展示。
- **User Impersonation（路线 1）**：FetchXML Runner、OData Playground、Record Access 均支持选择收藏的常用用户以 `MSCRMCallerID` 身份执行。
- **表格导出**：All Fields、OptionSets、FetchXML 表格视图、Table Processes、Plugin Trace Logs 均支持导出 CSV / 复制 Markdown 表格。
- **全局快捷键**：`Alt+Shift+G` 打开/切换 Dock，`Alt+Shift+S` 打开侧边栏（可在浏览器扩展快捷键页自定义）。

### 动作分组总览（7 组 67 个动作 + 自定义命令）

- **Session（会话 · 3）**：FetchXML Runner、OData Playground、Environment & Context（含当前用户 / 角色 / 团队）
- **Dev Tools（开发工具 · 5）**：Code Snippets、Custom API Console、Environment Variables、Solution Layers、ALM Self-Check
- **Debug（调试 · 9）**：Forms Monitor、Command Checker、Disable Form Handlers、Disable Business Rules、Disable Form Libraries、Dark Mode、Toggle New Look、Page Checker、Clear Debug Flags
- **Record（记录 · 12）**：Entity Details、Record ID、Record URL、Web API Endpoint、Record JSON、Clone Record、All Fields（支持表单外字段与行内 PATCH）、Table Processes、Record Audit History、Record Access、Record Diff、Recycle Bin
- **Form（表单 · 10）**：God Mode、Unlock All Fields、Reveal Hidden Fields、Clear Required Fields、Smart Mock Fill、Expand All Tabs (1 Page)、Show Choice Values、OptionSet Inspector、Click-Label Copy Mode、Schema Names in Brackets
- **Inspect（检查 · 14）**：Find Field、Highlight Dirty Fields、Form Events & JS、Clear Notifications、Refresh Ribbon、Refresh Form、Refresh Subgrids、Refresh Without Save、Lookup Quick Links、Table Metadata（含表概览与计算/公式列）、Cloud Flows、Plugin Steps、Plugin Trace Logs、Modern Commands
- **Navigate（导航 · 14）**：Open Record by ID、Open New Form、Open Entity List、Grid / View Tools、Advanced Find、Open Form Editor、Table Designers（OP 回退经典实体编辑器）、Model-Driven App、Solutions（含搜索 / Working Solution / Publish All）、Solution History、Cloud Portal、Security & PPAC Hub（现代 PPAC + 经典兜底）、System Jobs、Performance Center
- **Custom（自定义命令）**：在选项页添加自己的 JavaScript 片段（可用 `Xrm`、`formContext`、`context` 及 `{recordId}` / `{entityName}` / `{clientUrl}` 占位符），保存在面板「自定义」分组中点击执行
- **通用**：面板搜索过滤、↑/↓ 键盘选择 + Enter 执行、顶部环境防误操作徽章 + 上下文胶囊 + Working Solution 胶囊、语义分类配色与等宽 5 列网格、Auto/Dark/Light 主题、中英双语（Auto / English / 简体中文）、选项页双栏瀑布流 + 分类开关 + 实时同步到已打开标签页、高密度侧边栏（双列网格 / 列表切换、星标置顶、分组折叠）

## 安装（Edge / Chrome，开发模式）

1. 打开 `edge://extensions/` 或 `chrome://extensions/`，开启「开发人员模式」。
2. 点击「加载解压缩的扩展」，选择本目录 `plugins\dynamics365PowerPane`（含 `manifest.json`）。
3. 打开 CRM 页面，点击浏览器工具栏上的 Form Workbench 图标弹出/收起面板（再次点击收起；点页面空白处或按 Esc 也可收起）。页面本身不会被添加任何按钮或图标。
4. 在扩展的「选项」中可配置显示的动作、界面语言和自定义命令。

## 权限说明（最小权限）

- `activeTab` + `scripting`：仅在点击工具栏图标后，向当前标签页按需注入面板与样式
- `storage`：保存动作可见性、界面语言与自定义命令（仅存于浏览器）
- `sidePanel`：可选的侧边栏入口（右键工具栏图标打开，或设置页配置为点击图标直接打开，快捷键 `Alt+Shift+S`）
- `contextMenus`：注册「Open Form Workbench side panel」右键菜单
- **无 `host_permissions`、无全站 `content_scripts`**

## 打包 / 构建

> **版本号规范**：未经项目负责人明确允许，**禁止升级主版本号或中间版本号，日常更新只允许升级最低位（Patch）版本号**（如 `1.5.0` → `1.5.1`），并保持 `manifest.json`、`plugin.json`、`README.md`、`store/LISTING.md` 同步。

```powershell
# 在 plugins\dynamics365PowerPane 目录执行
node build.mjs
# 产物：dist\form-workbench-<version>.zip（manifest.json 位于 zip 根目录，可直接上传 Edge Add-ons 后台上架）

# 端到端测试 + 商店截图（无头 Edge，需指定解压后的扩展副本）
node build.mjs
# 解压 dist zip 到临时目录后（Edge）：
# FW_EXT_DIR=<临时目录> node store/mock/shoot.mjs
# 新功能端到端测试（默认 Edge；BROWSER=chrome 切换 Chrome 测试）：
# FW_EXT_DIR=<临时目录> node store/mock/test-v13.mjs
# BROWSER=chrome FW_EXT_DIR=<临时目录> node store/mock/test-v13.mjs
```

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `manifest.json` | MV3 清单（名称、最小权限、侧边栏、图标） |
| `js/background.js` | Service Worker：工具栏点击时按需注入（检测页面 → 注入浮层与脚本 → 切换显示）、自定义命令执行、侧边栏 / 快捷键 / 右键菜单、设置保存与多标签页实时同步 |
| `js/bridge.js` | 隔离世界桥接脚本：转发面板自定义命令请求与结果、保存 / 同步主题与环境规则等设置 |
| `ui/js/fw-lib.js` / `ui/css/fw-lib.css` | 共享无依赖库与样式：JSON 树检视器、语法高亮、CSV/Markdown 导出、云区域识别、环境徽章匹配、代码片段拼装 |
| `ui/pane.html` / `ui/css/pane.css` / `ui/js/pane.js` | 页面内浮层工具坞、弹窗、核心动作与双语字典 |
| `ui/js/pane-features.js` | v1.4 / v1.5 现代 Maker / ALM / 排障模块（Working Solution、Solutions + Publish All、App/Table Designers、Security & PPAC Hub、Cloud Flows、Plugin Steps & Images、Modern Commands、Recycle Bin、Custom API Console、Table Overview、Record Diff、ALM Self-Check） |
| `ui/options.html` / `ui/css/options.css` / `ui/js/options.js` | 选项页（动作开关、语言、自定义命令管理） |
| `ui/sidepanel.html` / `ui/css/sidepanel.css` / `ui/js/sidepanel.js` | 侧边栏面板：复用同一份动作目录（pane.html），支持搜索/语言/显示偏好/自定义命令，点击动作由后台按需注入并在当前标签页执行 |
| `img/` | 原创图标（16/24/32/48/64/128） |
| `store/` | 上架素材（Logo、宣传图、截图、上架文案 LISTING.md）与测试脚本，不打包进扩展 |
| `build.mjs` | 零依赖打包脚本 |
| `PRIVACY.md` / `LICENSE` / `THIRD_PARTY_NOTICES.md` | 隐私政策、MIT 许可与第三方声明 |
