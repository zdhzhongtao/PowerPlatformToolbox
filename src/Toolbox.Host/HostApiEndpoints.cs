using System.Collections.Concurrent;
using System.Text.Json;
using Toolbox.Core.Common;
using Toolbox.Core.Connection;

namespace Toolbox.Host;

public sealed record SaveConnectionRequest(
    string? Id = null,
    string? Name = null,
    string? EnvironmentTag = null,
    string? AccentColor = null,
    string? OrgUrl = null,
    string? AuthMode = null,
    string? Cloud = null,
    string? Authority = null,
    string? TenantId = null,
    string? ClientId = null,
    string? Username = null,
    string? Domain = null,
    bool UseDefaultCredentials = false,
    bool TrustSelfSignedCert = false,
    string? AdfsAuthority = null,
    string? CertificatePath = null,
    string? CertificateThumbprint = null,
    string? PowerAutomateEnvId = null,
    Dictionary<string, string>? AppOverrides = null,
    bool PersistSecrets = true,
    bool ClearSavedSecrets = false,
    string? ClientSecret = null,
    string? Password = null,
    string? RawConnectionString = null,
    string? CertificatePassword = null,
    string? AccessToken = null);

public sealed record ConnectProfileRequest(
    bool MakeActive = true,
    string? ClientSecret = null,
    string? Password = null,
    string? RawConnectionString = null,
    string? CertificatePassword = null,
    string? AccessToken = null);

public sealed record DisconnectProfileRequest(bool ClearTokenCache = false);

public sealed record SaveBrowserPreferenceRequest(
    string? Browser = null,
    string? ProfileDir = null,
    bool AppMode = false,
    bool Open = false,
    string? Url = null);

/// <summary>
/// SSE 广播中心：实时通知工作台所有已打开的标签页连接切换或插件状态变更。
/// </summary>
public sealed class HostEventBus
{
    private static readonly JsonSerializerOptions CamelJsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private readonly ConcurrentDictionary<Guid, Func<string, string, Task>> _subscribers = new();

    public IDisposable Subscribe(Func<string, string, Task> handler)
    {
        var id = Guid.NewGuid();
        _subscribers[id] = handler;
        return new Subscription(() => _subscribers.TryRemove(id, out _));
    }

    public void Publish(string eventName, object payload)
    {
        var json = JsonSerializer.Serialize(payload, CamelJsonOpts);
        foreach (var sub in _subscribers.Values)
        {
            _ = Task.Run(async () =>
            {
                try { await sub(eventName, json); } catch { }
            });
        }
    }

    private sealed class Subscription(Action dispose) : IDisposable
    {
        public void Dispose() => dispose();
    }
}

public static class HostApiEndpoints
{
    public static void Map(
        WebApplication app,
        ConnectionManager connections,
        PluginManager plugins,
        HostEventBus events,
        BrowserPreferenceService browserPrefs,
        int hostPort,
        string repoRoot)
    {
        var api = app.MapGroup("/api");

        // 全局状态总览（工作台首屏一次拉齐）
        api.MapGet("/workbench", () =>
        {
            var active = connections.ActiveSession;
            return Results.Ok(new
            {
                ok = true,
                repoRoot,
                activeConnectionId = connections.ActiveConnectionId,
                activeConnection = active?.Info,
                pendingDeviceCode = connections.GetPendingDeviceCode(),
                connections = connections.ListProfiles(),
                plugins = plugins.GetStatuses(active?.Info)
            });
        });

        // --- 连接管理 ---
        api.MapGet("/connections", () =>
        {
            var active = connections.ActiveSession;
            return Results.Ok(new
            {
                ok = true,
                activeConnectionId = connections.ActiveConnectionId,
                activeConnection = active?.Info,
                pendingDeviceCode = connections.GetPendingDeviceCode(),
                connections = connections.ListProfiles()
            });
        });

        api.MapPost("/connections", (SaveConnectionRequest req) =>
        {
            try
            {
                if (string.IsNullOrWhiteSpace(req.OrgUrl) && string.IsNullOrWhiteSpace(req.RawConnectionString))
                    return Results.Json(new { ok = false, error = "请填写组织 URL（或连接字符串）。" }, statusCode: 400);

                var rawUrl = req.OrgUrl;
                if (string.IsNullOrWhiteSpace(rawUrl) && !string.IsNullOrWhiteSpace(req.RawConnectionString))
                {
                    var keys = ConnectionSpec.ParseConnectionString(req.RawConnectionString);
                    rawUrl = keys.GetValueOrDefault("Url") ?? keys.GetValueOrDefault("ServiceUri") ?? keys.GetValueOrDefault("Server");
                }
                if (string.IsNullOrWhiteSpace(rawUrl))
                    return Results.Json(new { ok = false, error = "无法从连接字符串解析出 Url / ServiceUri / Server。" }, statusCode: 400);

                var profile = new ConnectionProfile
                {
                    Id = string.IsNullOrWhiteSpace(req.Id) ? Guid.NewGuid().ToString("N")[..12] : req.Id.Trim(),
                    Name = string.IsNullOrWhiteSpace(req.Name) ? rawUrl.Trim() : req.Name.Trim(),
                    EnvironmentTag = string.IsNullOrWhiteSpace(req.EnvironmentTag) ? "DEV" : req.EnvironmentTag.Trim().ToUpperInvariant(),
                    AccentColor = string.IsNullOrWhiteSpace(req.AccentColor) ? "#2563eb" : req.AccentColor.Trim(),
                    OrgUrl = rawUrl.Trim(),
                    AuthMode = string.IsNullOrWhiteSpace(req.AuthMode) ? "interactive" : req.AuthMode.Trim().ToLowerInvariant(),
                    Cloud = string.IsNullOrWhiteSpace(req.Cloud) ? "auto" : req.Cloud.Trim().ToLowerInvariant(),
                    Authority = req.Authority,
                    TenantId = req.TenantId,
                    ClientId = req.ClientId,
                    Username = req.Username,
                    Domain = req.Domain,
                    UseDefaultCredentials = req.UseDefaultCredentials,
                    TrustSelfSignedCert = req.TrustSelfSignedCert,
                    AdfsAuthority = req.AdfsAuthority,
                    CertificatePath = req.CertificatePath,
                    CertificateThumbprint = req.CertificateThumbprint,
                    PowerAutomateEnvId = req.PowerAutomateEnvId,
                    AppOverrides = req.AppOverrides,
                    PersistSecrets = req.PersistSecrets
                };

                var secrets = new ConnectionSecrets(
                    ClientSecret: req.ClientSecret,
                    Password: req.Password,
                    RawConnectionString: req.RawConnectionString,
                    CertificatePassword: req.CertificatePassword,
                    AccessToken: req.AccessToken);

                var saved = connections.SaveProfile(profile, secrets, req.ClearSavedSecrets);
                events.Publish("connections-updated", new { activeConnectionId = connections.ActiveConnectionId });
                return Results.Ok(new { ok = true, connection = saved });
            }
            catch (UsageException ex)
            {
                return Results.Json(new { ok = false, error = ex.Message }, statusCode: 400);
            }
        });

        api.MapDelete("/connections/{id}", (string id) =>
        {
            var removed = connections.DeleteProfile(id);
            events.Publish("connections-updated", new { activeConnectionId = connections.ActiveConnectionId });
            return Results.Ok(new { ok = removed });
        });

        api.MapPost("/connections/{id}/connect", async (string id, ConnectProfileRequest? req, CancellationToken ct) =>
        {
            try
            {
                var profile = connections.ListProfiles().FirstOrDefault(p => string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase));
                if (profile is null)
                    return Results.Json(new { ok = false, error = $"找不到连接档案：{id}" }, statusCode: 404);

                var mode = AuthModeText.Parse(profile.AuthMode);
                if (mode == AuthMode.DeviceCode)
                {
                    var state = await connections.StartDeviceCodeConnectAsync(id, req?.MakeActive ?? true, ct);
                    events.Publish("connections-updated", new { activeConnectionId = connections.ActiveConnectionId });
                    return Results.Ok(new
                    {
                        ok = true,
                        connected = state.ConnectedInfo is not null,
                        connectionInfo = state.ConnectedInfo,
                        deviceCode = state.Prompt
                    });
                }

                var runtimeSecrets = req is null ? null : new ConnectionSecrets(
                    ClientSecret: req.ClientSecret,
                    Password: req.Password,
                    RawConnectionString: req.RawConnectionString,
                    CertificatePassword: req.CertificatePassword,
                    AccessToken: req.AccessToken);

                var info = await connections.ConnectAsync(id, runtimeSecrets, req?.MakeActive ?? true, ct);
                events.Publish("connections-updated", new { activeConnectionId = connections.ActiveConnectionId, activeConnection = info });
                return Results.Ok(new { ok = true, connected = true, connectionInfo = info });
            }
            catch (UsageException ex)
            {
                return Results.Json(new { ok = false, error = ex.Message }, statusCode: 400);
            }
            catch (ConnectionFailedException ex)
            {
                return Results.Json(new { ok = false, error = ex.Message, hint = ex.DiagnosticHint }, statusCode: 400);
            }
            catch (OperationCanceledException)
            {
                return Results.Json(new { ok = false, error = "连接已取消或超时，请重试。" }, statusCode: 408);
            }
            catch (Exception ex)
            {
                return Results.Json(new { ok = false, error = $"连接异常：{ErrorDiagnostics.DescribeExceptionChain(ex)}" }, statusCode: 500);
            }
        });

        api.MapPost("/connections/{id}/disconnect", async (string id, DisconnectProfileRequest? req) =>
        {
            if (req?.ClearTokenCache == true)
                await connections.DisconnectAndClearTokenCacheAsync(id);
            else
                connections.Disconnect(id);

            events.Publish("connections-updated", new { activeConnectionId = connections.ActiveConnectionId });
            return Results.Ok(new { ok = true });
        });

        api.MapPost("/connections/{id}/activate", (string id) =>
        {
            connections.SetActiveConnection(id);
            events.Publish("active-connection-changed", new
            {
                activeConnectionId = connections.ActiveConnectionId,
                activeConnection = connections.ActiveSession?.Info
            });
            return Results.Ok(new
            {
                ok = true,
                activeConnectionId = connections.ActiveConnectionId,
                activeConnection = connections.ActiveSession?.Info
            });
        });

        api.MapPost("/connections/test", async (SaveConnectionRequest req, CancellationToken ct) =>
        {
            try
            {
                ConnectionSpec spec;
                if (!string.IsNullOrWhiteSpace(req.Id) && string.IsNullOrWhiteSpace(req.OrgUrl) && string.IsNullOrWhiteSpace(req.RawConnectionString))
                {
                    // 按已有档案测试
                    var savedList = connections.ListProfiles();
                    var exists = savedList.Any(x => x.Id.Equals(req.Id, StringComparison.OrdinalIgnoreCase));
                    if (!exists) return Results.Json(new { ok = false, error = $"找不到连接档案：{req.Id}" }, statusCode: 404);
                    var info = await connections.ConnectAsync(req.Id!, makeActive: false, ct: ct);
                    return Results.Ok(new { ok = true, connectionInfo = info });
                }

                var savedSecrets = connections.ResolveSavedSecrets(req.Id);
                string? PickSecret(string? explicitVal, string? fallbackVal)
                    => !string.IsNullOrWhiteSpace(explicitVal) ? explicitVal : fallbackVal;

                spec = ConnectionSpec.Create(
                    auth: req.AuthMode,
                    url: req.OrgUrl,
                    connString: PickSecret(req.RawConnectionString, savedSecrets?.RawConnectionString),
                    clientId: req.ClientId,
                    clientSecret: PickSecret(req.ClientSecret, savedSecrets?.ClientSecret),
                    tenantId: req.TenantId,
                    username: req.Username,
                    password: PickSecret(req.Password, savedSecrets?.Password),
                    domain: req.Domain,
                    useDefaultCredentials: req.UseDefaultCredentials,
                    trustSelfSignedCert: req.TrustSelfSignedCert,
                    cloud: req.Cloud,
                    authority: req.AuthMode?.Equals("ifd", StringComparison.OrdinalIgnoreCase) == true ? req.AdfsAuthority : req.Authority,
                    accessToken: PickSecret(req.AccessToken, savedSecrets?.AccessToken),
                    certificatePath: req.CertificatePath,
                    certificatePassword: PickSecret(req.CertificatePassword, savedSecrets?.CertificatePassword),
                    certificateThumbprint: req.CertificateThumbprint,
                    powerAutomateEnvId: req.PowerAutomateEnvId,
                    appOverrides: req.AppOverrides);

                var testInfo = await connections.TestSpecAsync(spec, ct);
                return Results.Ok(new { ok = true, connectionInfo = testInfo });
            }
            catch (UsageException ex)
            {
                return Results.Json(new { ok = false, error = ex.Message }, statusCode: 400);
            }
            catch (ConnectionFailedException ex)
            {
                return Results.Json(new { ok = false, error = ex.Message, hint = ex.DiagnosticHint }, statusCode: 400);
            }
            catch (OperationCanceledException)
            {
                return Results.Json(new { ok = false, error = "连接测试已取消或超时，请重试。" }, statusCode: 408);
            }
            catch (Exception ex)
            {
                return Results.Json(new { ok = false, error = $"连接测试异常：{ErrorDiagnostics.DescribeExceptionChain(ex)}" }, statusCode: 500);
            }
        });

        // --- 插件管理 ---
        api.MapGet("/plugins", () =>
        {
            var active = connections.ActiveSession?.Info;
            return Results.Ok(new { ok = true, plugins = plugins.GetStatuses(active) });
        });

        api.MapPost("/plugins/{id}/start", async (string id, CancellationToken ct) =>
        {
            try
            {
                var manifest = plugins.GetManifest(id);
                if (manifest is null)
                    return Results.Json(new { ok = false, error = $"未知插件：{id}" }, statusCode: 404);

                if (manifest.Runtime.Equals("dotnet-inproc", StringComparison.OrdinalIgnoreCase))
                    return Results.Ok(new { ok = true, id, status = "inproc", mountPath = manifest.Entry?.MountPath ?? $"/plugins/{id}" });

                var worker = await plugins.EnsureWorkerStartedAsync(id, ct);
                events.Publish("plugins-updated", new { id, status = "running" });
                return Results.Ok(new
                {
                    ok = true,
                    id,
                    status = "running",
                    port = worker.Port,
                    pid = worker.Pid,
                    mountPath = manifest.Entry?.MountPath ?? $"/plugins/{id}"
                });
            }
            catch (Exception ex)
            {
                return Results.Json(new { ok = false, error = ex.Message, log = plugins.TailLog(id, 1500) }, statusCode: 500);
            }
        });

        api.MapPost("/plugins/{id}/stop", (string id) =>
        {
            var stopped = plugins.StopWorker(id);
            events.Publish("plugins-updated", new { id, status = "stopped" });
            return Results.Ok(new { ok = true, stopped });
        });

        api.MapPost("/plugins/{id}/tab-closed", (string id) =>
        {
            var tracked = plugins.NotifyTabClosed(id);
            return Results.Ok(new { ok = true, tracked });
        });

        api.MapGet("/plugins/{id}/log", (string id) =>
            Results.Ok(new { ok = true, id, log = plugins.TailLog(id, 5000) }));

        // --- 浏览器 / Profile 打开偏好 ---
        api.MapGet("/browser", () => Results.Ok(browserPrefs.GetState()));

        api.MapPost("/browser", (SaveBrowserPreferenceRequest req) =>
        {
            if (req.Url is not null && !string.IsNullOrWhiteSpace(req.Url) && !BrowserPreferenceService.IsLocalHttpUrl(req.Url))
                return Results.Json(new { ok = false, error = "仅允许打开本机 http://localhost 或 http://127.0.0.1 地址。" }, statusCode: 400);

            var openTarget = (!string.IsNullOrWhiteSpace(req.Url) && BrowserPreferenceService.IsLocalHttpUrl(req.Url))
                ? req.Url
                : $"http://localhost:{hostPort}";

            if (string.IsNullOrWhiteSpace(req.ProfileDir)
                || string.Equals(req.Browser, "default", StringComparison.OrdinalIgnoreCase))
            {
                var cleared = browserPrefs.Forget();
                var opened = req.Open ? browserPrefs.OpenUrl(openTarget, explicitBrowser: "default") : null;
                return Results.Ok(new
                {
                    ok = cleared,
                    remembered = (RememberedBrowserPreference?)null,
                    opened,
                    state = browserPrefs.GetState()
                });
            }

            var browserKey = string.IsNullOrWhiteSpace(req.Browser) ? "edge" : req.Browser.Trim().ToLowerInvariant();
            var (ok, saved, err) = browserPrefs.Remember(browserKey, req.ProfileDir.Trim(), appMode: false);
            if (!ok)
                return Results.Json(new { ok = false, error = err ?? "保存浏览器偏好失败", state = browserPrefs.GetState() }, statusCode: 400);

            var openResult = req.Open
                ? browserPrefs.OpenUrl(openTarget, explicitBrowser: saved!.Browser, explicitProfileDir: saved.ProfileDir, forceAppMode: false)
                : null;

            return Results.Ok(new
            {
                ok = true,
                remembered = saved,
                opened = openResult,
                state = browserPrefs.GetState()
            });
        });

        api.MapPost("/browser/open", () =>
        {
            var res = browserPrefs.OpenUrl($"http://localhost:{hostPort}");
            return Results.Ok(res);
        });

        // --- 实时事件流 (SSE) ---
        api.MapGet("/events", async (HttpContext ctx) =>
        {
            ctx.Response.Headers.ContentType = "text/event-stream; charset=utf-8";
            ctx.Response.Headers.CacheControl = "no-cache";
            ctx.Response.Headers["X-Accel-Buffering"] = "no";

            var writeLock = new SemaphoreSlim(1, 1);
            async Task SendAsync(string evt, string data)
            {
                if (ctx.RequestAborted.IsCancellationRequested) return;
                await writeLock.WaitAsync(ctx.RequestAborted);
                try
                {
                    await ctx.Response.WriteAsync($"event: {evt}\ndata: {data}\n\n", ctx.RequestAborted);
                    await ctx.Response.Body.FlushAsync(ctx.RequestAborted);
                }
                finally
                {
                    writeLock.Release();
                }
            }

            using var sub = events.Subscribe(SendAsync);
            await SendAsync("ready", "{\"ok\":true}");

            try
            {
                while (!ctx.RequestAborted.IsCancellationRequested)
                {
                    await Task.Delay(TimeSpan.FromSeconds(20), ctx.RequestAborted);
                    await SendAsync("ping", "{}");
                }
            }
            catch (OperationCanceledException) { }
        });
    }
}
