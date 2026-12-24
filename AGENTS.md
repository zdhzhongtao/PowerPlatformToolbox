# PowerPlatformToolbox — AI 开发与协作规范

> 本文件供 Antigravity / Claude Code / Codex / Cursor 等 AI 助手自动加载，请严格遵守以下仓库约定。

## 1. 版本号升级硬规则

- **未经用户明确允许，严禁升级主版本号（Major）或中间版本号（Minor，例如 `1.4.x` → `1.5.0`），只允许升级最低位版本号（Patch，例如 `1.5.0` → `1.5.1`）**。
- 任何插件或宿主更新版本时，需同步维护对应清单与文档（如 `plugin.json`、`manifest.json`、`package.json`、`README.md`、`store/LISTING.md`）中的版本号一致。
- 若认为某次改动应升至新的中间位或主版本号，必须先向用户说明并取得明确同意。

## 2. 插件开发与安全约定

- 完整插件接入、缓存隔离与只读护栏规范见 `docs/TOOL_CONVENTIONS.md`。
- 浏览器扩展插件 `plugins/dynamics365PowerPane` 必须保持最小权限原则（**禁止新增 `host_permissions` 或全站 `content_scripts`**），并同时兼容 Global Online、世纪互联（`.cn`）、GCC 及 On-Premises 本地部署环境。
- Git 提交时仅暂存与当前任务相关的插件文件，严禁误提交其他插件目录下的构建产物、`node_modules` 或运行期缓存。
