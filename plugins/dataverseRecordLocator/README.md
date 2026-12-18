# dataverseRecordLocator

按 **表逻辑名 + GUID** 精确定位 Dataverse 记录，或按条件快速筛选异常记录并生成 D365 记录直达链接。

- **运行方式**：通过工作台（`http://localhost:3400`）自动托管启动，复用 Online + OP 连接；独立运行可执行 `npm start`。
- **只读保证**：全程只读查询，默认限制返回字段与条数。
- **本地缓存**：查询模板存于本目录 `queries.json`（不入库）。
- **关键文件**：`plugin.json`、`server.js`、`src/`、`public/`、`tests/`。
