# Form Workbench for Dataverse (Manifest V3)

Dataverse / Dynamics 365 表单开发者浏览器扩展（Edge / Chrome，MV3）：在模型驱动应用（UCI）与传统 Dynamics CRM 页面中注入一个开发者工具坞，可直接复用当前 CRM 会话，快速查看用户与角色、读取实体/记录信息、解锁字段、显示隐藏字段、清除必填、切换 Schema Name、查看选项集数值、执行 FetchXML、跳转记录/解决方案/诊断页等。

> 独立工具，与 Microsoft 无关联。基于开源项目 CRM Power Pane（MIT，Copyright (c) 2018 Onur Menal）重写并重新设计，详见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。

## 功能

- **Session**：User & Roles（当前用户、角色、团队）、FetchXML Runner（Web API 优先，失败回退 SOAP）
- **Record**：Entity Details、Record ID、Record URL、Clone Record、Record Properties
- **Form**：Unlock All Fields、Reveal Hidden Fields、Clear Required Fields、Schema Names as Label、Click-Label Copy Mode、Schema Names in Brackets、Show Choice Values
- **Inspect**：Peek Field Value、Find Field、Highlight Dirty Fields、Clear Notifications、Refresh Ribbon、Refresh Form、Lookup Quick Links
- **Navigate**：Open Record by ID、Open New Form、Entity Editor、Solutions、Diagnostics Page、Performance Center、Mobile Client
- 面板顶部支持搜索过滤动作（回车执行首个匹配），选项页可自定义显示哪些动作并做搜索过滤

## 安装（Edge / Chrome，开发模式）

1. 打开 `edge://extensions/` 或 `chrome://extensions/`，开启「开发人员模式」。
2. 点击「加载解压缩的扩展」，选择本目录 `plugins\dynamics365PowerPane`（含 `manifest.json`）。
3. 刷新 CRM 页面，导航栏会新增 Form Workbench 图标；点击图标或工具栏按钮即可打开/收起工具坞。
4. 在扩展的「选项」中可配置显示哪些动作。

## 打包 / 构建

```powershell
# 在 plugins\dynamics365PowerPane 目录执行
node build.mjs
# 产物：dist\form-workbench-<version>.zip（manifest.json 位于 zip 根目录，可直接上传 Edge Add-ons 后台上架）
```

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `manifest.json` | MV3 清单（名称、权限、图标、入口） |
| `js/background.js` | Service Worker：工具栏图标切换工具坞 + MAIN world 脚本注入 |
| `js/inject.js` | 内容脚本：检测 CRM 页面、注入按钮与面板 DOM、同步可见性配置 |
| `ui/pane.html` / `ui/css/pane.css` / `ui/js/pane.js` | 页面内工具坞（深色浮层 + 内联 SVG 图标） |
| `ui/options.html` / `ui/css/options.css` / `ui/js/options.js` | 选项页（开关卡片 + 搜索） |
| `img/` | 全新设计的图标（16/24/32/48/64/128） |
| `store/` | 商店上架素材（Logo、宣传图、截图、上架文案），不打包进扩展 |
| `build.mjs` | 打包脚本（生成 dist zip） |
| `PRIVACY.md` | 隐私政策 |
| `LICENSE` / `THIRD_PARTY_NOTICES.md` | MIT 许可与第三方组件声明 |

## 权限说明

- `scripting` / `activeTab`：在当前 CRM 标签页注入并切换工具坞
- `storage`：保存面板动作可见性偏好（仅存于浏览器）
- `http://*/*`、`https://*/*`：内容脚本需在所有页面运行以识别模型驱动应用页面；所有数据请求仅从浏览器发往当前已登录的 CRM 组织，不经过任何第三方服务器
