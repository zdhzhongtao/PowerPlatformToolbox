# 插件接入与安全规范

## 1. 缓存与安全边界

- **全局登录态由宿主唯一托管**：默认 `%LOCALAPPDATA%\PowerPlatformToolbox\auth\`（`--portable` 落到 `runtime/auth/`），DPAPI 加密。插件严禁自建 OAuth 回调端口或落盘保存凭据。
- **插件业务缓存独立隔离**：位于各自 `plugins/<name>/`（如 `snap/`、`data/`、`out/`、`queries.json`），不入库。
- **只读硬护栏**：`plugin.json` 中 `connection.writeAccess` 默认 `false`；网关拦截未声明写权限插件的所有非 `GET/HEAD/OPTIONS` 请求。受控写入插件须具备前置校验、二次确认与审计日志。
- **本机防线**：宿主仅绑定 `127.0.0.1`，变更接口强校验同源 `Origin` / `Sec-Fetch-Site`；`/_host/*` 内部网关强制校验启动随机 32 字节 `X-Toolbox-Plugin-Secret`。

## 2. 插件接入

- **清单**：在 `plugins/<tool>/plugin.json` 声明 `id / name / category / runtime / order / connection / entry / ui`，宿主自动发现并挂载到 `/plugins/<id>/`。
- **`.NET 8` 进程内插件**：实现 `IToolboxPlugin`，在 `src/Toolbox.Host/Program.cs` 注册并直接注入 `ConnectionManager`。
- **`Node.js` 托管插件**：引入 `src/Toolbox.NodeBridge/toolbox-client.js`，通过 `/_host/proxy/{connId}/dataverse/...` 或 `.../powerautomate/...` 复用 Online + OP 连接。

## 3. 前端嵌入约定

- 资源与接口统一使用相对路径（`./styles.css`、`./api/...`），兼容独立运行与 `/plugins/<id>/` 挂载。
- 页面就绪后发送 `window.parent.postMessage({ type: 'toolbox:ready' }, window.location.origin)`，监听 `toolbox:connection-changed` / `toolbox:theme-changed`；触发全局连接器发送 `{ type: 'toolbox:open-connection-manager' }`。

## 4. 版本号规范

- **未经明确允许，严禁升级主版本号（Major）或中间版本号（Minor，例如 `1.4.x` → `1.5.0`），日常迭代与修复只允许升级最低位版本号（Patch，例如 `1.5.0` → `1.5.1`）**。
- 升级版本号时需同步更新对应插件的 `plugin.json`、`manifest.json`（浏览器扩展）、`package.json`（如有）及相关文档。
