# PowerPlatformToolbox

Power Platform / Dynamics 365 统一开发与排障工作台（单端口多标签插件化架构，`http://localhost:3400`）。

## 快速启动

```powershell
# 推荐：双击启动（若已有 Release 产物直接运行）
.\启动工具集.bat

# 构建 Release
dotnet build PowerPlatformToolbox.sln -c Release

# 开发模式启动（可选 --portable 将登录缓存落到 runtime\auth\）
dotnet run --project src\Toolbox.Host\Toolbox.Host.csproj -- --port 3400
```

## 统一连接能力（`src/Toolbox.Core`）

- **Online**：Global / 中国区 21Vianet / US Gov（MSAL 交互登录、设备码、ClientSecret、证书、连接字符串），同账号自动复用 Dataverse / Power Automate / MCP Token。
- **OP 本地版**：AD / Windows 集成认证（`Domain\User` 密码或 SSPI 当前凭据）、IFD / ADFS OAuth；组织地址保留路径与端口（如 `http://crm.local:5555/OrgName`，支持直接粘贴 `Organization.svc` 地址），自动探测 Web API 版本（`v9.2 → v8.0`）。
- **登录缓存**：默认保存于 `%LOCALAPPDATA%\PowerPlatformToolbox\auth\`（Windows DPAPI 加密，可选仅驻留内存）。

## 插件清单（`plugins/`）

| 插件 | 运行模式 | 环境 | 写权限 | 用途 |
| --- | --- | --- | --- | --- |
| [`solutionComponentSync`](plugins/solutionComponentSync/README.md) | `.NET 8` 进程内 | Online + OP | 受控写入 | 多子包与全量主包差集比对，防 Command/Ribbon 漏包，一键补齐 |
| [`DvSecurityAudit`](plugins/DvSecurityAudit/README.md) | `.NET 8` 进程内 | Online + OP | 只读 | 用户/团队/角色/权限 SQLite 快照，R1–R8 报表与 Excel 导出 |
| [`dataverseRecordLocator`](plugins/dataverseRecordLocator/README.md) | Node 托管 | Online + OP | 只读 | 按表名 + GUID 或条件快速定位记录并生成直达链接 |
| [`dataverseEnvironmentComparer`](plugins/dataverseEnvironmentComparer/README.md) | Node 托管 | Online + OP | 只读 | 双环境表与字段元数据只读对比，导出 HTML/MD/JSON 报告 |
| [`solutionReleaseChecklist`](plugins/solutionReleaseChecklist/README.md) | Node 托管 | Online + OP / 离线 | 只读 | 发布前 Flow/环境变量/连接引用/人工项核验 |
| [`getDataverseFlowTrigger`](plugins/getDataverseFlowTrigger/README.md) | Node 托管 | Online | 只读 | 查询 Power Automate Flow Run 载荷，按 Trigger/Action/ID 筛选与失败聚类 |
| [`flowRunPayloadComparer`](plugins/flowRunPayloadComparer/README.md) | Node 托管 | 纯离线 | 只读 | 对比两次 Flow Run JSON 载荷，字段级 Diff 与脱敏 HTML 报告 |
| [`dynamics365PowerPane`](plugins/dynamics365PowerPane/README.md) | 浏览器扩展 (MV3) | 浏览器当前 CRM | — | Form Workbench for Dataverse 表单开发者辅助面板（在 Edge/Chrome 加载解压缩扩展指向该目录，`node build.mjs` 打包可上架） |

## 目录结构

```text
PowerPlatformToolbox/
├── PowerPlatformToolbox.sln
├── 启动工具集.bat
├── src/
│   ├── Toolbox.Host/                # ASP.NET Core 宿主、多标签 UI、连接池、认证网关、插件托管
│   ├── Toolbox.Core/                # 统一认证引擎 (MSAL / ServiceClient / OP AD / IFD / DPAPI)
│   ├── Toolbox.PluginAbstractions/  # IToolboxPlugin 契约与 plugin.json 模型
│   ├── Toolbox.NodeBridge/          # Node 插件桥接 SDK (toolbox-client.js)
│   └── Toolbox.Tests/               # 核心单元测试
├── plugins/                         # 全部工具插件（各含 plugin.json 与独立业务缓存）
├── docs/TOOL_CONVENTIONS.md         # 插件接入与安全规范
└── runtime/                         # [不入库] 运行日志、浏览器偏好、便携缓存
```
