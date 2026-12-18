using Serilog;
using Toolbox.Core.Common;
using Toolbox.Core.Connection;

namespace Toolbox.Host;

/// <summary>
/// 本地认证网关（/_host/*）：
/// 供托管插件（Node.js 等）透明复用宿主的全部登录态（Online 多云 + OP AD NTLM/Kerberos + OP IFD）。
/// 强制校验 X-Toolbox-Plugin-Secret；若插件声明 writeAccess=false，则硬性拦截非只读请求。
/// </summary>
public static class AuthGatewayEndpoints
{
    public sealed record TokenRequest(string? Audience = "dataverse", bool AllowInteractive = false);

    public static void Map(WebApplication app, ConnectionManager connections, PluginManager plugins, HostSecurityContext security)
    {
        var group = app.MapGroup("/_host");

        group.AddEndpointFilter(async (context, next) =>
        {
            var req = context.HttpContext.Request;
            if (!security.IsValidPluginSecret(req))
            {
                context.HttpContext.Response.StatusCode = StatusCodes.Status401Unauthorized;
                await context.HttpContext.Response.WriteAsJsonAsync(new { ok = false, error = "缺少或无效的宿主插件内部凭证（X-Toolbox-Plugin-Secret）。" });
                return null;
            }
            return await next(context);
        });

        // 1. 查询连接列表与当前活跃连接（脱敏）
        group.MapGet("/api/connections", () =>
        {
            var active = connections.ActiveSession;
            return Results.Ok(new
            {
                ok = true,
                activeConnectionId = connections.ActiveConnectionId,
                activeConnection = active?.Info,
                connections = connections.ListProfiles()
            });
        });

        // 2. 查询单个活跃连接上下文（含 PA BaseUrl、ApiVersion 等）
        group.MapGet("/api/connections/{id}/context", (string id) =>
        {
            var resolvedId = id.Equals("active", StringComparison.OrdinalIgnoreCase)
                ? connections.ActiveConnectionId
                : id;

            if (string.IsNullOrWhiteSpace(resolvedId))
                return Results.Json(new { ok = false, error = "当前尚未连接任何环境。" }, statusCode: 404);

            var session = connections.GetSession(resolvedId);
            if (session is null)
                return Results.Json(new { ok = false, error = $"连接 '{resolvedId}' 未处于已连接状态。" }, statusCode: 409);

            return Results.Ok(new
            {
                ok = true,
                connection = session.Info,
                cloud = new
                {
                    key = session.Spec.IsOnPremises ? "onprem" : session.Spec.Cloud.Key,
                    name = session.Spec.IsOnPremises ? "On-Premises" : session.Spec.Cloud.Name,
                    powerAutomateApiBase = session.Spec.IsOnPremises ? null : session.Spec.Cloud.PowerAutomateApiBase,
                    portalBaseUrl = session.Spec.IsOnPremises ? null : session.Spec.Cloud.PortalBaseUrl
                }
            });
        });

        // 3. 按需签发短期 Token（仅针对特殊协议如 MCP 或 PA 直连；绝不返回密钥/密码/RefreshToken）
        group.MapPost("/api/connections/{id}/token", async (string id, TokenRequest? body, CancellationToken ct) =>
        {
            var session = ResolveSession(connections, id, out var errResult);
            if (session is null) return errResult!;

            try
            {
                var audience = string.IsNullOrWhiteSpace(body?.Audience) ? "dataverse" : body.Audience!;
                var token = await session.GetTokenAsync(audience, body?.AllowInteractive == true, ct);
                return Results.Ok(new
                {
                    ok = true,
                    audience,
                    orgUrl = session.Spec.OrgUrl,
                    isOnPremises = session.Spec.IsOnPremises,
                    tokenType = token is null ? "IntegratedWindowsAuth" : "Bearer",
                    accessToken = token
                });
            }
            catch (ConnectionFailedException ex)
            {
                return Results.Json(new { ok = false, error = ex.Message, hint = ex.DiagnosticHint }, statusCode: 401);
            }
            catch (UsageException ex)
            {
                return Results.Json(new { ok = false, error = ex.Message }, statusCode: 400);
            }
        });

        // 4. Dataverse Web API 认证反向代理（自动附带 Online Bearer / OP NTLM-Kerberos / ADFS / 429退避）
        group.Map("/proxy/{id}/dataverse/{**rest}", async (string id, string? rest, HttpContext ctx) =>
        {
            var session = ResolveSession(connections, id, out var errResult);
            if (session is null) { await errResult!.ExecuteAsync(ctx); return; }

            if (!IsWriteAllowed(ctx.Request, plugins, out var denyReason))
            {
                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                await ctx.Response.WriteAsJsonAsync(new { ok = false, error = denyReason });
                return;
            }

            await ForwardAsync(ctx, (method, content, headers, ct) =>
                session.SendDataverseAsync(method, (rest ?? string.Empty) + ctx.Request.QueryString, content, headers, ct));
        });

        // 5. Power Automate API 认证反向代理（同账号 MSAL 静默换取 PA Token）
        group.Map("/proxy/{id}/powerautomate/{**rest}", async (string id, string? rest, HttpContext ctx) =>
        {
            var session = ResolveSession(connections, id, out var errResult);
            if (session is null) { await errResult!.ExecuteAsync(ctx); return; }

            if (!IsWriteAllowed(ctx.Request, plugins, out var denyReason))
            {
                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                await ctx.Response.WriteAsJsonAsync(new { ok = false, error = denyReason });
                return;
            }

            await ForwardAsync(ctx, (method, content, headers, ct) =>
                session.SendPowerAutomateAsync(method, (rest ?? string.Empty) + ctx.Request.QueryString, content, headers, ct));
        });
    }

    private static UnifiedDataverseSession? ResolveSession(ConnectionManager connections, string id, out IResult? errResult)
    {
        var resolvedId = id.Equals("active", StringComparison.OrdinalIgnoreCase)
            ? connections.ActiveConnectionId
            : id;

        if (string.IsNullOrWhiteSpace(resolvedId))
        {
            errResult = Results.Json(new { ok = false, error = "当前尚未连接任何环境，请先在工作台顶部连接目标环境。" }, statusCode: 401);
            return null;
        }

        var session = connections.GetSession(resolvedId);
        if (session is null)
        {
            errResult = Results.Json(new { ok = false, error = $"目标连接（{resolvedId}）当前未连接，请先在顶部连接栏连接。" }, statusCode: 401);
            return null;
        }

        errResult = null;
        return session;
    }

    private static bool IsWriteAllowed(HttpRequest req, PluginManager plugins, out string? reason)
    {
        if (HttpMethods.IsGet(req.Method) || HttpMethods.IsHead(req.Method) || HttpMethods.IsOptions(req.Method))
        {
            reason = null;
            return true;
        }

        var pluginId = req.Headers["X-Toolbox-Plugin-Id"].ToString();
        if (string.IsNullOrWhiteSpace(pluginId))
        {
            reason = "变更请求必须提供 X-Toolbox-Plugin-Id 以校验写权限声明。";
            return false;
        }

        var manifest = plugins.GetManifest(pluginId);
        if (manifest is null || !manifest.Connection.WriteAccess)
        {
            reason = $"只读护栏拦截：插件 '{pluginId}' 未声明 writeAccess=true，禁止执行 {req.Method} 写入请求。";
            return false;
        }

        reason = null;
        return true;
    }

    private static async Task ForwardAsync(
        HttpContext ctx,
        Func<HttpMethod, HttpContent?, IReadOnlyDictionary<string, string>, CancellationToken, Task<HttpResponseMessage>> sender)
    {
        try
        {
            HttpContent? body = null;
            if (!HttpMethods.IsGet(ctx.Request.Method) && !HttpMethods.IsHead(ctx.Request.Method) && !HttpMethods.IsDelete(ctx.Request.Method))
            {
                body = new StreamContent(ctx.Request.Body);
                if (!string.IsNullOrWhiteSpace(ctx.Request.ContentType))
                    body.Headers.TryAddWithoutValidation("Content-Type", ctx.Request.ContentType);
            }

            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var h in ctx.Request.Headers)
            {
                if (h.Key.StartsWith("X-Toolbox-", StringComparison.OrdinalIgnoreCase)
                    || h.Key.Equals("Host", StringComparison.OrdinalIgnoreCase)
                    || h.Key.Equals("Authorization", StringComparison.OrdinalIgnoreCase)
                    || h.Key.Equals("Content-Length", StringComparison.OrdinalIgnoreCase)
                    || h.Key.Equals("Content-Type", StringComparison.OrdinalIgnoreCase))
                    continue;
                headers[h.Key] = h.Value.ToString();
            }

            using var resp = await sender(new HttpMethod(ctx.Request.Method), body, headers, ctx.RequestAborted);
            if ((int)resp.StatusCode >= 500)
            {
                Log.Warning(
                    "AuthGateway 上游代理返回 {StatusCode}: {Method} {Path}",
                    (int)resp.StatusCode,
                    ctx.Request.Method,
                    ctx.Request.Path.Value);
            }
            ctx.Response.StatusCode = (int)resp.StatusCode;
            foreach (var h in resp.Headers)
            {
                if (h.Key.Equals("Transfer-Encoding", StringComparison.OrdinalIgnoreCase)) continue;
                ctx.Response.Headers[h.Key] = h.Value.ToArray();
            }
            foreach (var h in resp.Content.Headers)
            {
                if (h.Key.Equals("Transfer-Encoding", StringComparison.OrdinalIgnoreCase)) continue;
                ctx.Response.Headers[h.Key] = h.Value.ToArray();
            }
            await resp.Content.CopyToAsync(ctx.Response.Body, ctx.RequestAborted);
        }
        catch (UsageException ex)
        {
            ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
            await ctx.Response.WriteAsJsonAsync(new { ok = false, error = ex.Message });
        }
        catch (ConnectionFailedException ex)
        {
            ctx.Response.StatusCode = StatusCodes.Status502BadGateway;
            await ctx.Response.WriteAsJsonAsync(new { ok = false, error = ex.Message, hint = ex.DiagnosticHint });
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            ctx.Response.StatusCode = StatusCodes.Status502BadGateway;
            await ctx.Response.WriteAsJsonAsync(new { ok = false, error = ex.Message });
        }
    }
}
