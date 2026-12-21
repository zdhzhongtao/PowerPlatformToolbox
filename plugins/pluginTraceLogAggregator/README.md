# Plugin Trace Log 聚合器（pluginTraceLogAggregator）

只读的 Dataverse 插件跟踪日志诊断台：把逐条翻页的 `plugintracelog` 记录变成 **异常聚类**、**慢执行榜（次数 / 平均 / P50 / P95 / 最大）**、**CorrelationId 时间线**，并导出 **Markdown / 自包含 HTML / JSON** 报告。支持工作台托管的 Online / OP 本地版统一认证网关，也支持 **离线导入 JSON/CSV**（无需连接环境）。

> 定位说明：本插件专注 `plugintracelog` 聚合诊断；查询业务记录请使用「Dataverse 记录定位器」（`dataverseRecordLocator`）。

## 只读与安全约定

- `plugin.json` 声明 `connection.writeAccess: false`，宿主网关硬性拦截所有非只读请求。
- 插件内所有 Dataverse 请求只通过 `src/dataverseClient.js` 发起 **GET**，不存在任何 POST / PATCH / PUT / DELETE 的 Dataverse 调用；不提供清空或删除 trace log 的入口。
- 不读取、不保存任何访问令牌，`config.json` / `cache/last-query.json` 中不含凭据。
- 运行日志仅记录查询条数、耗时与错误摘要，不写入 `exceptiondetails` / `messageblock` 全文。
- 所有查询参数先经白名单 / GUID / ISO 8601 校验再拼 `$filter`，非法参数返回 HTTP 400 中文错误。
- 报告与界面默认对 `password=`、`client_secret`、`Bearer `、`AccountKey=` 等密钥形态做掩码，界面提供开关；HTML 报告严格转义且无外部资源。

## 核心特性

| 功能 | 说明 |
| --- | --- |
| 查询工作台 | 时间范围（1h / 24h / 7d / 自定义 UTC）、实体、消息、类型名包含、CorrelationId、仅异常、最小耗时、深度、最大记录数 |
| 在线拉取 | `GET plugintracelogs`；**不使用 `$top` 分页**，通过 `Prefer: odata.maxpagesize=500, odata.include-annotations="OData.Community.Display.V1.FormattedValue"` 分页并跟随 `@odata.nextLink`；`@odata.nextLink` 必须同源并转换为宿主网关可接受的相对路径（保留 `/api/data/vX.Y/...` 与 queryString）；续页保持相同 `Prefer` 头 |
| 字段兼容 | 首轮 `$select` 仅使用标准字段白名单（不含 `pluginstepname` / `solutionname`）；遇 400 字段不存在时自动回退最小字段集重试一次 |
| 异常聚类 | 对 `exceptiondetails` 归一化（GUID / URL / 时间 / 数字 / 行号 / 路径 → 占位符），提取异常首行与首个非框架栈帧；按签名聚合次数、首末时间、涉及实体/消息与代表样本（最新一条） |
| 慢执行榜 | 按 `typename + messagename` 统计次数、平均、P50、P95、最大耗时（线性插值分位数），支持升/降序、Top N 与单条最慢记录 |
| CorrelationId 时间线 | 优先从当前结果过滤，在线模式下支持一键从环境拉取完整链：只读追加 `$filter=correlationid eq {guid}&$orderby=createdon asc&$top=200`（`Edm.Guid` 无引号；仅该单次上限查询使用 `$top`） |
| 详情面板 | 原始字段、MessageBlock、ExceptionDetails 逐帧高亮、复制为 Markdown、打开 Trace Log 记录直达链接 |
| 离线导入 | JSON 支持数组、`{ "value": [...] }`、`{ "records": [...] }`；CSV 支持引号/转义引号/嵌入逗号换行/BOM 与表头容错；与在线共用同一聚合管线 |
| 报告导出 | Markdown / 自包含 HTML / JSON（含查询条件、聚类表、耗时榜、代表堆栈、时间线），可导出可再次离线导入的结果快照 JSON |
| 筛选模板 | 保存到插件目录 `queries.json`（不入库，已 gitignore） |
| 枚举标签 | `operationtype` / `mode` 优先读取 `@OData.Community.Display.V1.FormattedValue` 注解，缺失时按静态映射兜底 |
| 未连接环境 | 页面不锁死、不白屏：给出清晰提示并允许直接使用「离线导入（JSON/CSV）」 |

## 目录结构

```text
plugins/pluginTraceLogAggregator/
├─ plugin.json            清单（node-worker，只读，order 90，legacyPort 3475）
├─ server.js              本地 HTTP 服务与路由
├─ package.json           零第三方依赖（Node 18+ 内置模块）
├─ config.example.json    示例配置
├─ src/
│  ├─ cli.js              独立命令行入口（serve / query / report）
│  ├─ queryBuilder.js     OData $filter/$select 白名单构造与校验
│  ├─ dataverseClient.js  toolbox-client 只读封装与分页
│  ├─ offlineImport.js    JSON / CSV 解析
│  ├─ records.js          记录字段归一化与 FormattedValue 注解映射
│  ├─ normalizer.js       异常堆栈归一化与签名提取
│  ├─ cluster.js          异常聚类与样本选择
│  ├─ durations.js        耗时分位数统计
│  ├─ aggregator.js       统一聚合管线
│  ├─ report.js           Markdown / HTML / JSON 报告
│  ├─ redact.js           密钥形态掩码
│  ├─ templates.js        本地筛选模板
│  ├─ config.js / errors.js / runlog.js / tls.js
├─ public/                index.html、styles.css、app.js（原生 JS，零构建）
├─ tests/                 node:test 单元测试与只读护栏
└─ README.md
```

## 运行

### 工作台托管（推荐）

工作台启动时扫描到 `plugin.json`，打开插件页面即可；未连接环境时仍可使用「离线导入」。

```bash
# 独立启动本地服务（legacyPort 3475）
node plugins/pluginTraceLogAggregator/server.js
# 或
node plugins/pluginTraceLogAggregator/src/cli.js serve --port 3475
```

独立运行时在线查询需要 Toolbox.Host 统一认证网关（插件模式环境变量），不读取/保存令牌；离线导入与报告导出可直接使用。

### 命令行

```bash
# 离线解析 JSON/CSV 并生成报告（无需连接环境）
node src/cli.js query --input trace.json --format markdown --output report.md
node src/cli.js report --input trace.csv --format html --output report.html
node src/cli.js report --input trace.json --format json --no-redact

# 在线查询（仅在工作台托管环境变量下可用）
node src/cli.js query --hours 1 --errors-only --output report.md
```

## 配置

复制 `config.example.json` 为 `config.json`（本地文件，已 gitignore）：

```json
{
  "server": { "port": 3475 },
  "query": {
    "defaultWindowHours": 24,
    "maxRecords": 5000,
    "timeBudgetMs": 120000,
    "pageSize": 500,
    "timelineLimit": 200
  },
  "report": { "defaultRedact": true },
  "templates": { "file": "queries.json" }
}
```

## 本地 HTTP 接口

- `GET /api/health` — 健康检查
- `GET /api/config` — 连接状态与默认配置（脱敏，不含令牌）
- `POST /api/query` — 在线只读聚合查询（未连接返回 409 中文提示）
- `GET /api/timeline?correlationId=<GUID>` — 在线追加 CorrelationId 时间线（上限 200 条）
- `POST /api/offline` — 离线 JSON/CSV 解析与聚合
- `POST /api/report` — 生成 Markdown / HTML / JSON 报告内容
- `GET/POST /api/templates`、`DELETE /api/templates/{name}` — 本地模板读写（不访问 Dataverse）
- `GET /api/cache/last` — 最近一次查询缓存摘要

## 离线导入格式

- JSON：`[ { ... } ]`、`{ "value": [ ... ] }`、`{ "records": [ ... ] }`；字段名大小写/分隔符容错，保留 `@OData.Community.Display.V1.FormattedValue` 注解。
- CSV：首行表头（支持 `CreatedOn` / `Created On` / `createdon` 等写法），UTF-8（可带 BOM）；支持引号包裹、`""` 转义与字段内换行。

## 测试

```bash
node --test "plugins/pluginTraceLogAggregator/tests/**/*.test.js"
```

覆盖：异常归一化与聚类、耗时分位数、OData `$filter` 校验与注入防护、`Prefer: odata.maxpagesize` + `@odata.nextLink` 相对路径转换与同源校验、400 字段降级重试、JSON/CSV 离线导入、HTML/Markdown 转义与密钥掩码、只读护栏（静态扫描）、本地服务接口。

## 已知边界

- 耗时字段单位以目标环境实测为准（界面统一显示 ms 并保留原始数值列，不做换算）。
- 在线查询依赖 Toolbox.Host 统一认证网关；插件不接触令牌。独立运行仅支持离线导入与报告导出。
- 不做实时流式监听、后台轮询、跨环境合并查询，也不解析程序集 IL / 源码（堆栈只做文本级归一化）。
- 单次查询受 `maxRecords`（默认 5000）与时间预算限制，截断时界面与报告都会明确提示。
- 分页跟随 `@odata.nextLink` 时无法在单页请求进行中打断（宿主网关封装不支持 AbortSignal），取消会在下一页请求前生效。
- 聚类签名基于异常的文本归一化；若业务数据中的可变文本未被占位符覆盖，可能拆分为多个聚类。
- `operationtype` 静态兜底映射覆盖 Dataverse `plugintracelog` 标准码值（0 未知 / 1 插件 Plug-in / 2 工作流活动 Workflow Activity）；环境返回注解时以注解显示为准。
