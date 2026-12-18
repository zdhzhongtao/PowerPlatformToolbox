# dataverseEnvironmentComparer

只读对比两个 Dataverse 环境（支持跨租户与 Online ↔ OP）的表与字段元数据，输出 `ONLY_SOURCE / ONLY_TARGET / DIFFERENT / MATCH / UNSUPPORTED` 差异及 HTML / Markdown / JSON 报告。

- **运行方式**：通过工作台（`http://localhost:3400`）自动托管启动并复用统一连接池；独立运行可执行 `npm start`（端口 3465）。
- **只读保证**：仅读取元数据，绝不写入任何环境；读取失败标记 `UNSUPPORTED`，不伪造一致结论。
- **关键文件**：`plugin.json`、`server.js`、`src/compare.js`、`src/toolboxMetadataReader.js`、`tests/`。
