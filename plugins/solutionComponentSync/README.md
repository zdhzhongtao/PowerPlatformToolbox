# solutionComponentSync

全量 Solution 组件查漏补缺工具：将多个子包与目标全量非托管主包做差集比对，重点防 Online Command 按钮（`appaction`）与经典 Ribbon 漏包，二次确认后以「只增不删」方式按依赖顺序一键补齐。

- **运行方式**：作为 `.NET 8` 进程内插件挂载于工作台 `/plugins/solution-component-sync`（支持 Online + OP）；独立调试可执行 `dotnet run --project src\SolSync.Web`。
- **安全边界**：仅调用 `AddSolutionComponent` 补齐缺失组件，绝不删除或覆盖已有组件。
- **本地缓存**：常用主包历史存于 `data/`（不入库）。
- **关键文件**：`plugin.json`、`src/SolSync.Core/`、`src/SolSync.Web/`、`src/SolSync.Tests/`。
