# solutionReleaseChecklist

发布前只读检查器：依据发布配置核验目标环境（实时连接或离线快照）中的 Flow、环境变量、连接引用、依赖与人工确认项，输出 `PASS / FAIL / PENDING` 结论及 HTML / JSON 报告。

- **运行方式**：通过工作台（`http://localhost:3400`）自动托管启动（支持 Online + OP 及离线快照）；独立运行可执行 `npm start` 或 `node src/cli.js`。
- **只读保证**：全程只读，拿不到证据标记 `NOT_CHECKED`，绝不伪造通过。
- **配置模板**：`config.example.json`、`release-checks.example.json`、`snapshot.example.json`。
- **关键文件**：`plugin.json`、`src/server.js`、`src/checkRunner.js`、`public/`、`tests/`。
