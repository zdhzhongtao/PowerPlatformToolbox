# getDataverseFlowTrigger

查询 Power Automate（国际版 / 中国区 21Vianet）Flow Run 历史载荷，支持按 Trigger 入参、Action 内容、记录 ID 与时间范围筛选，按错误聚类生成失败摘要并跳转运行日志页。

- **运行方式**：通过工作台（`http://localhost:3400`）自动托管启动，自动复用 Online Entra SSO；独立运行可执行 `npm start`（默认端口 3457）。
- **边界**：只读搜索 Power Automate 运行载荷（仅 Online）；查 Dataverse 记录请用 `dataverseRecordLocator`。
- **关键文件**：`plugin.json`、`server.js`、`src/`、`public/`。
