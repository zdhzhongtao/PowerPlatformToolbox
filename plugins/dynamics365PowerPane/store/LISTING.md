# Edge Add-ons 上架资料（Form Workbench for Dataverse）

> 所有字段可直接复制到 Microsoft Partner Center → Microsoft Edge → 新建扩展 提交页。

## 1. 上传包

| 项目 | 值 |
| --- | --- |
| 扩展包 | `dist/form-workbench-1.0.0.zip`（`node build.mjs` 生成） |
| 版本 | `1.0.0` |
| 清单名称 | `Form Workbench for Dataverse` |
| 短名称 | `Form Workbench` |
| 清单描述 | `Developer workbench for Dataverse forms: inspect records, reveal fields, show schema names, run FetchXML and jump fast.` |

## 2. Store Listing（英文，主语言）

- **Extension name**（来自 manifest，只读）：`Form Workbench for Dataverse`
- **Category**：`Developer tools`
- **Short description / Summary**（来自 manifest，只读）：`Developer workbench for Dataverse forms: inspect records, reveal fields, show schema names, run FetchXML and jump fast.`
- **Description**：

```text
Form Workbench for Dataverse puts a fast, focused developer dock right under the navigation bar of any Dynamics 365 / Dataverse model-driven app (Unified Interface) or classic Dynamics CRM page.

Built for developers, testers and power users, every action runs in your own browser using the CRM session you are already signed in to — no setup, no external server, and no data leaves your browser.

WHAT YOU CAN DO
• Session — view the signed-in user, roles and teams; run FetchXML queries and inspect the JSON/XML result (Web API first, SOAP fallback).
• Record — read the entity logical name and type code, copy the record GUID or a direct record URL, clone the current record into a pre-filled create form, open the classic record properties dialog.
• Form — unlock all fields, reveal hidden fields, tabs and sections, clear the required level on every field, toggle labels to schema names, append schema names in brackets, enable click-a-label-to-copy mode, prefix choice (option set) options with their numeric value.
• Inspect — peek at any field's value and control type, find and focus a field by logical name, highlight modified (dirty) fields, clear field notifications, refresh the ribbon, refresh the form, add quick "open in new window" links next to lookup fields.
• Navigate — jump to a record by entity and GUID, open a blank create form, open the entity editor, solutions, diagnostics page, Performance Center (when available) or the mobile client.
• Search — filter the dock's actions as you type and press Enter to run the first match.
• Personalise — open the extension's options page to hide any action you don't need, with search and bulk enable/disable.

PRIVACY & PERMISSIONS
The extension collects no data, has no analytics and contacts no third-party servers. Requests made by actions go only to the organisation the current tab is already connected to. Permissions: scripting and activeTab (inject and toggle the dock), storage (remember which actions you show), and host access (the content script runs on pages to detect model-driven apps and add the launcher button).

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
  7. `form tools`

## 3. Store Listing（中文，可选添加 zh-CN 语言）

- **名称**：`Form Workbench for Dataverse`
- **简短描述**：`面向 Dataverse / Dynamics 365 表单开发者的浏览器工具：查看记录、显示字段、Schema Name、FetchXML 一键直达。`
- **详细描述**：

```text
Form Workbench for Dataverse 在 Dynamics 365 / Dataverse 模型驱动应用（Unified Interface）以及传统 Dynamics CRM 页面的导航栏下方注入一个专注、高效的开发者工具坞。

专为开发者、测试人员和高级用户设计。所有动作都在你自己的浏览器中、直接复用当前已登录的 CRM 会话执行——无需配置、没有外部服务器、数据不会离开你的浏览器。

主要功能
• Session：查看当前登录用户、角色与团队；执行 FetchXML 查询并查看 JSON/XML 结果（优先 Web API，失败回退 SOAP）。
• Record：查看实体逻辑名与类型码；复制记录 GUID 或记录直达链接；克隆当前记录到预填充的新建表单；打开经典记录属性对话框。
• Form：解锁全部字段；显示隐藏的字段、选项卡与分区；清除所有字段的必填级别；将标签切换为 Schema Name；在标签后追加 [Schema Name]；开启点击标签复制逻辑名模式；为选项集选项加上数值前缀。
• Inspect：查看任意字段的值与控件类型；按逻辑名查找并聚焦字段；高亮已修改（dirty）字段；清除字段通知；刷新 Ribbon；刷新表单；为查找字段添加“新窗口打开”快捷链接。
• Navigate：按实体名 + GUID 跳转记录；打开新建表单；打开实体编辑器、解决方案、诊断页、Performance Center（如可用）或移动客户端。
• 搜索：在工具坞顶部输入关键字实时过滤动作，按 Enter 执行首个匹配项。
• 个性化：在扩展选项页中搜索、批量启用/停用，自定义显示哪些动作。

隐私与权限
本扩展不收集任何数据，无统计、无广告、不连接任何第三方服务器。动作请求仅发往当前标签页已连接的组织。权限说明：scripting / activeTab 用于注入与切换工具坞；storage 用于记住你显示的动作；主机权限用于内容脚本识别模型驱动应用页面并添加启动按钮。

说明
• 支持模型驱动应用（Unified Interface，如 Sales Hub、Customer Service Hub）与传统 Dynamics CRM 表单。
• Form Workbench 为独立工具，与 Microsoft 无关联，也未获得 Microsoft 认可。
```

## 4. 属性与隐私

| 字段 | 填写内容 |
| --- | --- |
| Privacy policy URL | `https://github.com/zdhzhongtao/PowerPlatformToolbox/blob/master/plugins/dynamics365PowerPane/PRIVACY.md`（需先 `git push` 到 GitHub 公开仓库，确认链接可打开；或换用你自己的公开托管地址） |
| Support / Website | `https://github.com/zdhzhongtao/PowerPlatformToolbox/issues` |
| 是否收集个人数据 | 否（不收集、不上传） |
| 是否使用远程代码 | 否（全部逻辑打包在扩展内） |
| 是否有付费功能 | 否 |

## 5. Notes for certification（提交页的测试说明）

```text
Test instructions:
1. Open any Dynamics 365 / Dataverse model-driven app (https://<org>.crm.dynamics.com) and open a record form, or load any page that contains a UCI top bar (<div data-id="topBar"> with <button data-id="officewaffle">) or a classic CRM page (<body scroll="no"> with #navBar).
2. A launcher icon appears in the navigation bar next to the app launcher button. Click it, or click the extension's toolbar icon, to open or close the dock.
3. Try "Record URL", "Entity Details" or "FetchXML Runner" in the dock. The options page is reachable from the extension details page.

Host permissions: the content script (js/inject.js) runs on all pages only to detect whether a page is a Dynamics CRM / Dataverse page; on non-CRM pages it exits after a quick DOM check and injects nothing. All data requests (FetchXML, user roles/teams) are issued from the page to the CRM organisation the tab is already connected to, using the existing session.

No analytics, no telemetry, no remote code, no third-party servers.
```

## 6. 图片素材（均已生成）

| 素材 | 文件 | 规格 |
| --- | --- | --- |
| Store logo | `store/store-logo-300.png` | 300×300 PNG |
| Small promotional tile | `store/small-promo-440x280.png` | 440×280 PNG |
| Large promotional tile | `store/large-promo-1400x560.png` | 1400×560 PNG |
| Screenshot 1 | `store/screenshots/01-workbench-dock.png` | 1280×800 — 工具坞全貌 |
| Screenshot 2 | `store/screenshots/02-record-url-popup.png` | 1280×800 — Record URL 弹窗 |
| Screenshot 3 | `store/screenshots/03-search-filter.png` | 1280×800 — 搜索过滤 |
| Screenshot 4 | `store/screenshots/04-fetchxml-runner.png` | 1280×800 — FetchXML Runner |
| Screenshot 5 | `store/screenshots/05-options.png` | 1280×800 — 选项页 |

> 截图由 `store/mock/shoot.mjs` 在无头 Edge 中加载真实扩展、访问本地模拟 CRM 页面自动生成，同时完成端到端冒烟测试。

## 7. 提交步骤（Partner Center）

1. 打开 https://partner.microsoft.com/dashboard/microsoftedge/overview （用已登录的 PersonalWork 账号）。
2. 首次使用需完成 Edge 扩展开发者注册（免费，接受协议、填写发布者名称与联系信息）。
3. 「新建扩展 / New extension」→ 上传 `dist/form-workbench-1.0.0.zip`。
4. 填写 **Availability**（公开）、**Properties**（分类 Developer tools、隐私政策 URL、支持链接）、**Store listings**（复制上方英文/中文文案，上传 logo、宣传图、5 张截图，填 7 个搜索词）。
5. 填写 **Notes for certification**（复制上方测试说明）→ 提交审核。
6. 审核通常 1–3 个工作日，通过后即可在 Edge 加载项商店搜索到。
