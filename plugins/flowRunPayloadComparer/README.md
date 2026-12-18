# flowRunPayloadComparer

纯离线对比两次 Power Automate Flow Run JSON 载荷（Trigger / Action inputs & outputs），字段级 Diff、支持路径忽略规则、敏感字段脱敏与独立 HTML / JSON 报告导出。

- **运行方式**：通过工作台（`http://localhost:3400`）自动托管启动；独立运行可执行 `npm start` 或 `node src/cli.js`。
- **支持输入**：标准 Run Snapshot、`getDataverseFlowTrigger` 导出 JSON、Power Automate 原始 Run JSON。
- **关键文件**：`plugin.json`、`src/server.js`、`src/compare.js`、`public/`、`tests/`。
