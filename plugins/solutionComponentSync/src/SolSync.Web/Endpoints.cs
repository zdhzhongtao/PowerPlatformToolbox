using System.Reflection;
using Serilog;
using SolSync.Core.Common;
using SolSync.Core.Connection;
using SolSync.Core.Dataverse;
using SolSync.Core.Diff;
using SolSync.Core.Store;
using SolSync.Core.Sync;

namespace SolSync.Web;

public sealed record ConnectRequest(
    string? Auth = null,
    string? Url = null,
    string? ConnString = null,
    string? ClientId = null,
    string? ClientSecret = null,
    string? TenantId = null,
    string? Username = null,
    string? Password = null,
    string? Domain = null,
    bool UseDefaultCredentials = false,
    bool TrustSelfSignedCert = false,
    string? Cloud = null,
    string? Authority = null,
    string? AccessToken = null);

public sealed record ResolveSolutionsRequest(
    string[]? Items = null,
    string? BatchText = null,
    bool RequireUnmanaged = false,
    bool ParseOnly = false,
    bool Demo = false);

public sealed record DiffRequest(
    string? TargetUniqueName = null,
    Guid? TargetSolutionId = null,
    string[]? SourceUniqueNames = null,
    Guid[]? SourceSolutionIds = null);

public sealed record SyncStartRequest(
    string? TargetUniqueName = null,
    Guid? TargetSolutionId = null,
    SyncItemRequest[]? Items = null,
    bool AddRequiredComponents = false,
    bool IsDemo = false);

public sealed record HistoryUpsertRequest(
    string? OrgUrl = null,
    string? UniqueName = null,
    string? FriendlyName = null,
    Guid? SolutionId = null,
    string? Version = null,
    string[]? SourceSolutions = null);

public sealed record HistoryKeyRequest(
    string? OrgUrl = null,
    string? UniqueName = null,
    bool? Pinned = null);

public static class OriginGuard
{
    public static bool IsAllowedLocalOrigin(HttpRequest request, int port)
    {
        var secFetchSite = request.Headers["Sec-Fetch-Site"].FirstOrDefault();
        if (!string.IsNullOrEmpty(secFetchSite)
            && !secFetchSite.Equals("same-origin", StringComparison.OrdinalIgnoreCase)
            && !secFetchSite.Equals("none", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var origin = request.Headers.Origin.FirstOrDefault();
        if (!string.IsNullOrEmpty(origin) && !IsLocalhostUri(origin, port))
            return false;

        var referer = request.Headers.Referer.FirstOrDefault();
        if (!string.IsNullOrEmpty(referer) && !IsLocalhostUri(referer, port))
            return false;

        return true;
    }

    public static bool IsLocalhostUri(string raw, int port)
    {
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var uri))
            return false;
        if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)
            return false;

        var host = uri.Host;
        var isLocal = host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
                      || host.Equals("127.0.0.1", StringComparison.Ordinal)
                      || host.Equals("::1", StringComparison.Ordinal)
                      || host.Equals("[::1]", StringComparison.Ordinal);

        return isLocal && uri.Port == port;
    }
}

public static class Endpoints
{
    private static readonly string Version =
        typeof(Endpoints).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
        ?? typeof(Endpoints).Assembly.GetName().Version?.ToString()
        ?? "1.0.0";

    public static void Map(
        WebApplication app,
        SessionManager session,
        SyncJobManager jobs,
        HistoryStore history,
        int port)
    {
        // 防跨站请求伪造（CSRF）：所有写/变更请求强校验本机同源 Origin / Sec-Fetch-Site / Referer
        app.Use(async (ctx, next) =>
        {
            if (HttpMethods.IsPost(ctx.Request.Method)
                || HttpMethods.IsPut(ctx.Request.Method)
                || HttpMethods.IsDelete(ctx.Request.Method)
                || HttpMethods.IsPatch(ctx.Request.Method))
            {
                if (!OriginGuard.IsAllowedLocalOrigin(ctx.Request, port))
                {
                    ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                    await ctx.Response.WriteAsJsonAsync(new
                    {
                        ok = false,
                        error = "拒绝跨站请求（仅允许本机同源页面调用）。"
                    });
                    return;
                }
            }

            await next();
        });

        MapRoutes(app, session, jobs, history, port, hostedInToolbox: false);
    }

    public static void MapRoutes(
        IEndpointRouteBuilder app,
        SessionManager session,
        SyncJobManager jobs,
        HistoryStore history,
        int port,
        bool hostedInToolbox = false)
    {
        // 1. 健康检查
        app.MapGet("/api/health", () =>
        {
            var st = session.GetStatus();
            return ApiResult.Ok(new
            {
                status = "ok",
                tool = "solutionComponentSync",
                version = Version,
                port,
                hostedInToolbox,
                connected = st.Connected,
                demoMode = st.DemoMode,
                busy = jobs.IsBusy
            });
        });

        // 2. 连接状态查询
        app.MapGet("/api/connect/status", () =>
        {
            var st = session.GetStatus();
            return ApiResult.Ok(new
            {
                st.Connected,
                st.Connecting,
                st.DemoMode,
                st.ConnectionInfo,
                st.DeviceCode,
                st.ConnectError,
                st.DiagnosticHint,
                hostedInToolbox,
                busy = jobs.IsBusy
            });
        });

        // 3. 测试连接并建立内存会话
        app.MapPost("/api/connect/test", async (ConnectRequest req, CancellationToken ct) =>
        {
            return await ApiResult.RunAsync(async () =>
            {
                var spec = ConnectionSpec.Create(
                    auth: req.Auth,
                    url: req.Url,
                    connString: req.ConnString,
                    clientId: req.ClientId,
                    clientSecret: req.ClientSecret,
                    tenantId: req.TenantId,
                    username: req.Username,
                    password: req.Password,
                    domain: req.Domain,
                    useDefaultCredentials: req.UseDefaultCredentials,
                    trustSelfSignedCert: req.TrustSelfSignedCert,
                    cloud: req.Cloud,
                    authority: req.Authority,
                    accessToken: req.AccessToken);

                if (spec.AuthMode == AuthMode.DeviceCode)
                {
                    var (connected, info, deviceCode) = await session.StartDeviceCodeConnectAsync(spec, ct);
                    return (object)new
                    {
                        connected,
                        pendingDeviceCode = !connected && deviceCode is not null,
                        connectionInfo = info,
                        deviceCode,
                        safeSummary = spec.DescribeSafe()
                    };
                }

                var connInfo = await session.ConnectAsync(spec, ct);
                return new
                {
                    connected = true,
                    pendingDeviceCode = false,
                    connectionInfo = connInfo,
                    deviceCode = (DeviceCodePrompt?)null,
                    safeSummary = spec.DescribeSafe()
                };
            });
        });

        // 4. 断开连接并清理内存凭据
        app.MapPost("/api/connect/disconnect", () =>
        {
            session.Disconnect();
            return ApiResult.Ok(new { disconnected = true });
        });

        // 5. 刷新会话级元数据缓存
        app.MapPost("/api/cache/refresh", () =>
        {
            session.RefreshMetadataCache();
            return ApiResult.Ok(new { refreshed = true });
        });

        // 6. 内置演示数据入口
        app.MapGet("/api/demo", () =>
        {
            var demoConn = DemoDataProvider.BuildDemoConnectionInfo();
            var demoDiff = DemoDataProvider.BuildDemoDiffResult();
            session.EnableDemoMode(demoConn);
            return ApiResult.Ok(new
            {
                connectionInfo = demoConn,
                solutions = DemoDataProvider.DemoSolutions,
                diff = demoDiff
            });
        });

        // 7. 模糊搜索当前环境 Solution
        app.MapGet("/api/solutions/search", async (
            string? q,
            bool? unmanagedOnly,
            int? top,
            bool? demo,
            CancellationToken ct) =>
        {
            return await ApiResult.RunAsync(async () =>
            {
                var filterUnmanaged = unmanagedOnly ?? false;
                var limit = Math.Clamp(top ?? 30, 1, 100);

                if ((demo == true) || session.IsDemoMode)
                {
                    var list = DemoDataProvider.DemoSolutions.AsEnumerable();
                    if (filterUnmanaged)
                        list = list.Where(s => !s.IsManaged);
                    if (!string.IsNullOrWhiteSpace(q))
                    {
                        var kw = q.Trim();
                        list = list.Where(s =>
                            s.UniqueName.Contains(kw, StringComparison.OrdinalIgnoreCase)
                            || s.FriendlyName.Contains(kw, StringComparison.OrdinalIgnoreCase));
                    }
                    return (object)new { items = list.Take(limit).ToList(), isDemo = true };
                }

                var client = session.CurrentClient
                    ?? throw new UsageException("尚未连接 Dataverse 环境，请先测试连接或载入演示数据。");

                var solutions = await client.SearchSolutionsAsync(q, filterUnmanaged, limit, ct);
                return new { items = solutions, isDemo = false };
            });
        });

        // 8. 统一标识 / Solution URL 批量解析
        app.MapPost("/api/solutions/resolve", async (ResolveSolutionsRequest req, CancellationToken ct) =>
        {
            return await ApiResult.RunAsync(async () =>
            {
                var rawInputs = new List<string>();
                if (req.Items is { Length: > 0 })
                    rawInputs.AddRange(req.Items.Where(x => !string.IsNullOrWhiteSpace(x)).Select(x => x.Trim()));
                if (!string.IsNullOrWhiteSpace(req.BatchText))
                    rawInputs.AddRange(SolutionIdentifierParser.SplitBatchInput(req.BatchText));

                if (rawInputs.Count == 0)
                    throw new UsageException("请至少提供一个 Solution URL、GUID 或 UniqueName。");

                var client = session.CurrentClient;
                var useDemo = req.Demo || (client is null && session.IsDemoMode);
                var results = new List<object>(rawInputs.Count);

                foreach (var raw in rawInputs)
                {
                    if (!SolutionIdentifierParser.TryParse(raw, out var parsed, out var parseErr) || parsed is null)
                    {
                        results.Add(new
                        {
                            rawInput = raw,
                            found = false,
                            parsed = (ParsedSolutionIdentifier?)null,
                            solution = (SolutionInfo?)null,
                            sourcePattern = (string?)null,
                            error = parseErr ?? "无法识别该 Solution 标识。"
                        });
                        continue;
                    }

                    // 仅解析模式或未连接环境时的降级返回
                    if (req.ParseOnly || (client is null && !useDemo))
                    {
                        results.Add(new
                        {
                            rawInput = raw,
                            found = false,
                            parsed,
                            solution = (SolutionInfo?)null,
                            sourcePattern = parsed.SourcePattern,
                            error = req.ParseOnly ? null : "已提取标识，但当前尚未连接 Dataverse 环境，连接后可自动反查 Solution 名称。"
                        });
                        continue;
                    }

                    SolutionInfo? found = useDemo
                        ? ResolveFromDemo(parsed)
                        : await ResolveFromDataverseAsync(client!, parsed, ct);

                    if (found is null)
                    {
                        results.Add(new
                        {
                            rawInput = raw,
                            found = false,
                            parsed,
                            solution = (SolutionInfo?)null,
                            sourcePattern = parsed.SourcePattern,
                            error = parsed.Kind == SolutionIdentifierKind.Guid
                                ? $"当前环境中未找到 Solution ID ({parsed.SolutionId:D})，请核对是否连接了正确环境。"
                                : $"当前环境中未找到名为「{parsed.Name}」的 Solution。"
                        });
                        continue;
                    }

                    if (req.RequireUnmanaged)
                    {
                        if (found.IsManaged)
                        {
                            results.Add(new
                            {
                                rawInput = raw,
                                found = false,
                                parsed,
                                solution = found,
                                sourcePattern = parsed.SourcePattern,
                                error = $"「{found.FriendlyName} ({found.UniqueName})」是托管解决方案（Managed），不能作为目标全量包。"
                            });
                            continue;
                        }
                        if (found.UniqueName.Equals("Default", StringComparison.OrdinalIgnoreCase)
                            || found.UniqueName.Equals("Active", StringComparison.OrdinalIgnoreCase)
                            || found.UniqueName.Equals("Basic", StringComparison.OrdinalIgnoreCase))
                        {
                            results.Add(new
                            {
                                rawInput = raw,
                                found = false,
                                parsed,
                                solution = found,
                                sourcePattern = parsed.SourcePattern,
                                error = $"系统保留解决方案「{found.UniqueName}」不能作为目标全量包。"
                            });
                            continue;
                        }
                    }

                    results.Add(new
                    {
                        rawInput = raw,
                        found = true,
                        parsed,
                        solution = found,
                        sourcePattern = parsed.SourcePattern,
                        error = (string?)null
                    });
                }

                return (object)new
                {
                    connected = client is not null,
                    isDemo = useDemo,
                    items = results
                };
            });
        });

        // 9. 组件差集比对
        app.MapPost("/api/diff", async (DiffRequest req, CancellationToken ct) =>
        {
            return await ApiResult.RunAsync(async () =>
            {
                if (session.IsDemoMode && session.CurrentClient is null)
                    return (object)DemoDataProvider.BuildDemoDiffResult();

                var client = session.CurrentClient
                    ?? throw new UsageException("尚未连接 Dataverse 环境，请先测试连接。");

                if (string.IsNullOrWhiteSpace(req.TargetUniqueName) && req.TargetSolutionId is null)
                    throw new UsageException("请先在左侧选择或粘贴目标全量包（Target Full Solution）。");

                var target = req.TargetSolutionId is { } tid && tid != Guid.Empty
                    ? await client.GetSolutionByIdAsync(tid, ct)
                    : await client.GetSolutionByUniqueNameAsync(req.TargetUniqueName!.Trim(), ct);

                if (target is null)
                    throw new UsageException($"当前环境中找不到目标全量包「{req.TargetUniqueName ?? req.TargetSolutionId?.ToString()}」。");

                SyncExecutor.ValidateTargetSolution(target);

                var sourceMap = new Dictionary<Guid, SolutionInfo>();
                if (req.SourceSolutionIds is { Length: > 0 })
                {
                    foreach (var sid in req.SourceSolutionIds.Where(id => id != Guid.Empty))
                    {
                        var sol = await client.GetSolutionByIdAsync(sid, ct)
                            ?? throw new UsageException($"当前环境中找不到来源子包 ID：{sid:D}");
                        if (sol.SolutionId != target.SolutionId)
                            sourceMap[sol.SolutionId] = sol;
                    }
                }

                if (req.SourceUniqueNames is { Length: > 0 })
                {
                    foreach (var name in req.SourceUniqueNames.Where(n => !string.IsNullOrWhiteSpace(n)))
                    {
                        var sol = await client.GetSolutionByUniqueNameAsync(name.Trim(), ct)
                            ?? throw new UsageException($"当前环境中找不到来源子包「{name}」。");
                        if (sol.SolutionId != target.SolutionId)
                            sourceMap[sol.SolutionId] = sol;
                    }
                }

                if (sourceMap.Count == 0)
                    throw new UsageException("请至少在右侧添加一个与目标全量包不同的来源子包。");

                var sources = sourceMap.Values.OrderBy(s => s.UniqueName, StringComparer.OrdinalIgnoreCase).ToList();
                var engine = new SolutionDiffEngine();
                var diff = await engine.ComputeAsync(client, target, sources, ct);

                // 记录到常用全量包历史（Top 5）
                history.RecordUsage(
                    client.ConnectionInfo!.OrgUrl,
                    target,
                    sources.Select(s => s.UniqueName));

                return (object)diff;
            });
        });

        // 10. 一键添加到全量包（受控异步写入）
        app.MapPost("/api/sync", async (SyncStartRequest req, CancellationToken ct) =>
        {
            return await ApiResult.RunAsync(async () =>
            {
                if (req.Items is null || req.Items.Length == 0)
                    throw new UsageException("请至少勾选 1 个需要添加的组件。");

                if (jobs.IsBusy)
                    return (object)ApiResult.Conflict("当前已有批量添加任务正在执行，请等待完成后再操作。");

                if (req.IsDemo || (session.IsDemoMode && session.CurrentClient is null))
                {
                    var targetName = string.IsNullOrWhiteSpace(req.TargetUniqueName)
                        ? DemoDataProvider.TargetFullSolution.UniqueName
                        : req.TargetUniqueName!.Trim();
                    var demoJob = jobs.StartDemoSync(targetName, req.Items, req.AddRequiredComponents);
                    if (demoJob is null)
                        return ApiResult.Conflict("当前已有批量添加任务正在执行。");
                    return ApiResult.Accepted(new { jobId = demoJob.Id, isDemo = true });
                }

                var client = session.CurrentClient
                    ?? throw new UsageException("尚未连接 Dataverse 环境，无法执行写入。");

                if (string.IsNullOrWhiteSpace(req.TargetUniqueName) && req.TargetSolutionId is null)
                    throw new UsageException("缺少目标全量包名称。");

                var target = req.TargetSolutionId is { } tid && tid != Guid.Empty
                    ? await client.GetSolutionByIdAsync(tid, ct)
                    : await client.GetSolutionByUniqueNameAsync(req.TargetUniqueName!.Trim(), ct);

                if (target is null)
                    throw new UsageException($"找不到目标全量包「{req.TargetUniqueName}」。");

                SyncExecutor.ValidateTargetSolution(target);

                var job = jobs.StartRealSync(
                    client,
                    target,
                    req.Items,
                    req.AddRequiredComponents,
                    AppPaths.SyncAuditLogPath);

                if (job is null)
                    return ApiResult.Conflict("当前已有批量添加任务正在执行。");

                return ApiResult.Accepted(new { jobId = job.Id, isDemo = false });
            });
        });

        // 11. 查询批量添加任务实时进度
        app.MapGet("/api/jobs/{jobId}", (string jobId) =>
        {
            var job = jobs.Get(jobId);
            if (job is null)
                return ApiResult.NotFound($"未找到任务：{jobId}");

            return ApiResult.Ok(job.ToSnapshot());
        });

        // 12. 常用全量包历史记录（Top 5）
        app.MapGet("/api/history", (string? orgUrl) =>
        {
            var effectiveOrg = ResolveOrgKey(orgUrl, session);
            return ApiResult.Ok(new
            {
                orgUrl = effectiveOrg,
                items = history.GetTop(effectiveOrg)
            });
        });

        app.MapPost("/api/history", (HistoryUpsertRequest req) =>
        {
            return ApiResult.Run(() =>
            {
                if (string.IsNullOrWhiteSpace(req.UniqueName))
                    throw new UsageException("uniqueName 不能为空。");

                var effectiveOrg = ResolveOrgKey(req.OrgUrl, session);
                var sol = new SolutionInfo(
                    SolutionId: req.SolutionId ?? Guid.Empty,
                    UniqueName: req.UniqueName.Trim(),
                    FriendlyName: string.IsNullOrWhiteSpace(req.FriendlyName) ? req.UniqueName.Trim() : req.FriendlyName.Trim(),
                    Version: req.Version,
                    IsManaged: false,
                    IsVisible: true,
                    ModifiedOn: DateTimeOffset.Now);

                var updated = history.RecordUsage(effectiveOrg, sol, req.SourceSolutions);
                return new { orgUrl = effectiveOrg, items = updated };
            });
        });

        app.MapPost("/api/history/pin", (HistoryKeyRequest req) =>
        {
            return ApiResult.Run(() =>
            {
                if (string.IsNullOrWhiteSpace(req.UniqueName))
                    throw new UsageException("uniqueName 不能为空。");
                var effectiveOrg = ResolveOrgKey(req.OrgUrl, session);
                var updated = history.SetPinned(effectiveOrg, req.UniqueName, req.Pinned);
                return new { orgUrl = effectiveOrg, items = updated };
            });
        });

        app.MapPost("/api/history/delete", (HistoryKeyRequest req) =>
        {
            return ApiResult.Run(() =>
            {
                if (string.IsNullOrWhiteSpace(req.UniqueName))
                    throw new UsageException("uniqueName 不能为空。");
                var effectiveOrg = ResolveOrgKey(req.OrgUrl, session);
                var updated = history.Remove(effectiveOrg, req.UniqueName);
                return new { orgUrl = effectiveOrg, items = updated };
            });
        });

        app.MapDelete("/api/history", (string? orgUrl, string? uniqueName) =>
        {
            return ApiResult.Run(() =>
            {
                if (string.IsNullOrWhiteSpace(uniqueName))
                    throw new UsageException("uniqueName 不能为空。");
                var effectiveOrg = ResolveOrgKey(orgUrl, session);
                var updated = history.Remove(effectiveOrg, uniqueName);
                return new { orgUrl = effectiveOrg, items = updated };
            });
        });

        // 13. 静态页面与前端资源（磁盘 public/ 优先，嵌入资源兜底）
        app.MapGet("/", () => ServeAsset("index.html"));
        app.MapGet("/{**path}", (string path) => ServeAsset(path));
    }

    private static string ResolveOrgKey(string? explicitOrgUrl, SessionManager session)
    {
        if (!string.IsNullOrWhiteSpace(explicitOrgUrl))
            return HistoryStore.NormalizeOrgKey(explicitOrgUrl);

        var conn = session.CurrentConnectionInfo;
        return HistoryStore.NormalizeOrgKey(conn?.OrgUrl);
    }

    private static SolutionInfo? ResolveFromDemo(ParsedSolutionIdentifier parsed)
    {
        if (parsed.Kind == SolutionIdentifierKind.Guid && parsed.SolutionId is { } id)
            return DemoDataProvider.DemoSolutions.FirstOrDefault(s => s.SolutionId == id);

        if (!string.IsNullOrWhiteSpace(parsed.Name))
        {
            return DemoDataProvider.DemoSolutions.FirstOrDefault(s =>
                       s.UniqueName.Equals(parsed.Name, StringComparison.OrdinalIgnoreCase))
                   ?? DemoDataProvider.DemoSolutions.FirstOrDefault(s =>
                       s.FriendlyName.Equals(parsed.Name, StringComparison.OrdinalIgnoreCase));
        }

        return null;
    }

    private static async Task<SolutionInfo?> ResolveFromDataverseAsync(
        IDataverseApi api,
        ParsedSolutionIdentifier parsed,
        CancellationToken ct)
    {
        if (parsed.Kind == SolutionIdentifierKind.Guid && parsed.SolutionId is { } id)
            return await api.GetSolutionByIdAsync(id, ct);

        if (!string.IsNullOrWhiteSpace(parsed.Name))
        {
            return await api.GetSolutionByUniqueNameAsync(parsed.Name, ct)
                   ?? await api.GetSolutionByFriendlyNameAsync(parsed.Name, ct);
        }

        return null;
    }

    private static IResult ServeAsset(string relativePath)
    {
        var bytes = WebAssets.Read(relativePath);
        if (bytes is null)
            return Results.NotFound("Not Found");

        return Results.File(bytes, WebAssets.ContentType(relativePath));
    }
}

public static class ApiResult
{
    public static IResult Ok(object body) => Results.Json(new { ok = true, data = body });

    public static IResult Accepted(object body) => Results.Json(new { ok = true, data = body }, statusCode: 202);

    public static IResult Conflict(string message) => Results.Json(new { ok = false, error = message }, statusCode: 409);

    public static IResult NotFound(string message) => Results.Json(new { ok = false, error = message }, statusCode: 404);

    public static IResult Run(Func<object> action)
    {
        try
        {
            var value = action();
            return value is IResult res ? res : Ok(value);
        }
        catch (UsageException ex)
        {
            return Results.Json(new { ok = false, kind = "usage", error = ex.Message }, statusCode: 400);
        }
        catch (ConnectionFailedException ex)
        {
            Log.Warning(ex, "SolSync 连接异常: {Message}", ex.Message);
            return Results.Json(new
            {
                ok = false,
                kind = "connection",
                error = ex.Message,
                hint = ex.DiagnosticHint
            }, statusCode: 502);
        }
        catch (DataverseApiException ex)
        {
            var code = ex.StatusCode is { } sc && (int)sc >= 400 && (int)sc < 600 ? (int)sc : 502;
            var rawSnippet = string.IsNullOrWhiteSpace(ex.RawResponse)
                ? null
                : (ex.RawResponse.Length > 500 ? ex.RawResponse[..500] + "…" : ex.RawResponse);
            Log.Warning(
                "SolSync Dataverse API 错误 HTTP {StatusCode} URL={RequestUrl}: {Message} | Raw={RawSnippet}",
                code,
                ex.RequestUrl ?? "<unknown>",
                ex.Message,
                rawSnippet);
            return Results.Json(new
            {
                ok = false,
                kind = "dataverse",
                error = ex.Message,
                hint = ex.DiagnosticHint
            }, statusCode: code);
        }
        catch (Exception ex)
        {
            Log.Error(ex, "SolSync 未处理异常: {Message}", ex.Message);
            return Results.Json(new
            {
                ok = false,
                kind = "server",
                error = ex.Message,
                detail = ErrorDiagnostics.DescribeExceptionChain(ex)
            }, statusCode: 500);
        }
    }

    public static async Task<IResult> RunAsync(Func<Task<object>> action)
    {
        try
        {
            var value = await action();
            return value is IResult res ? res : Ok(value);
        }
        catch (UsageException ex)
        {
            return Results.Json(new { ok = false, kind = "usage", error = ex.Message }, statusCode: 400);
        }
        catch (ConnectionFailedException ex)
        {
            Log.Warning(ex, "SolSync 连接异常: {Message}", ex.Message);
            return Results.Json(new
            {
                ok = false,
                kind = "connection",
                error = ex.Message,
                hint = ex.DiagnosticHint
            }, statusCode: 502);
        }
        catch (DataverseApiException ex)
        {
            var code = ex.StatusCode is { } sc && (int)sc >= 400 && (int)sc < 600 ? (int)sc : 502;
            var rawSnippet = string.IsNullOrWhiteSpace(ex.RawResponse)
                ? null
                : (ex.RawResponse.Length > 500 ? ex.RawResponse[..500] + "…" : ex.RawResponse);
            Log.Warning(
                "SolSync Dataverse API 错误 HTTP {StatusCode} URL={RequestUrl}: {Message} | Raw={RawSnippet}",
                code,
                ex.RequestUrl ?? "<unknown>",
                ex.Message,
                rawSnippet);
            return Results.Json(new
            {
                ok = false,
                kind = "dataverse",
                error = ex.Message,
                hint = ex.DiagnosticHint
            }, statusCode: code);
        }
        catch (Exception ex)
        {
            Log.Error(ex, "SolSync 未处理异常: {Message}", ex.Message);
            return Results.Json(new
            {
                ok = false,
                kind = "server",
                error = ex.Message,
                detail = ErrorDiagnostics.DescribeExceptionChain(ex)
            }, statusCode: 500);
        }
    }
}
