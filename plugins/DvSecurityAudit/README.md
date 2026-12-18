# DvSecurityAudit

只读 Dataverse 权限审计工具：抽取用户 / 团队 / 角色 / 权限全量 SQLite 快照，在页面筛选并导出 R1–R8 报表与 Excel。

- **运行方式**：作为 `.NET 8` 进程内插件挂载于工作台 `/plugins/dv-security-audit`（支持 Online + OP）；独立调试可执行 `dotnet run --project src\DvSec.Web`。
- **只读保证**：所有查询经 `ReadOnlyService` 门禁，禁止写操作。
- **本地缓存**：快照存于 `snap/`，导出报表存于 `out/`（均不入库）。
- **关键文件**：`plugin.json`、`src/DvSec.Cli/`、`src/DvSec.Web/`。
