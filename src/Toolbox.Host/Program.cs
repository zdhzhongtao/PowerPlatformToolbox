using Serilog;
using Toolbox.Core.Auth;
using Toolbox.Core.Connection;
using Toolbox.Host;
using Toolbox.Host.Plugins;
using Toolbox.PluginAbstractions;

var port = ResolvePort(args);
var noOpen = args.Any(a => a.Equals("--no-open", StringComparison.OrdinalIgnoreCase))
             || Environment.GetEnvironmentVariable("NO_OPEN") == "1";
var appMode = args.Any(a => a.Equals("--app", StringComparison.OrdinalIgnoreCase));
var portableMode = args.Any(a => a.Equals("--portable", StringComparison.OrdinalIgnoreCase));
var explicitRoot = ArgValue(args, "--root");
var repoRoot = HostPaths.ResolveRepoRoot(explicitRoot);
var logsDir = HostPaths.ResolveLogsDir(repoRoot);
var diskPublicDir = HostPaths.ResolveDiskPublicDir(repoRoot);

Log.Logger = new LoggerConfiguration()
    .MinimumLevel.Information()
    .WriteTo.File(Path.Combine(logsDir, "host-.log"), rollingInterval: RollingInterval.Day, retainedFileCountLimit: 14)
    .CreateLogger();

try
{
    var builder = WebApplication.CreateBuilder(args);
    builder.WebHost.UseUrls($"http://127.0.0.1:{port}");
    builder.Logging.ClearProviders();

    var dataDir = HostPaths.ResolveAuthCacheDir(repoRoot, portableMode);
    var profileStore = new ConnectionProfileStore(dataDir);
    var msalBroker = new MsalTokenBroker(dataDir);
    var connectionManager = new ConnectionManager(profileStore, msalBroker);
    var security = new HostSecurityContext(port);
    var eventBus = new HostEventBus();
    var browserPrefs = new BrowserPreferenceService(repoRoot);

    // 注册进程内 .NET 原生插件 (SolSync / DvSec)
    var inProcPlugins = new List<IToolboxPlugin>
    {
        new SolSyncToolboxPlugin(repoRoot),
        new DvSecToolboxPlugin(repoRoot)
    };

    foreach (var plugin in inProcPlugins)
    {
        plugin.ConfigureServices(builder.Services);
    }

    builder.Services.AddSingleton(profileStore);
    builder.Services.AddSingleton(msalBroker);
    builder.Services.AddSingleton(connectionManager);
    builder.Services.AddSingleton(security);
    builder.Services.AddSingleton(eventBus);
    builder.Services.AddSingleton(browserPrefs);
    builder.Services.AddSingleton<IEnumerable<IToolboxPlugin>>(inProcPlugins);
    builder.Services.AddSingleton(sp => new PluginManager(
        repoRoot,
        logsDir,
        security,
        inProcPlugins,
        onWorkerRecycled: id => eventBus.Publish("plugins-updated", new { id, status = "stopped", recycled = true })));

    var app = builder.Build();
    var plugins = app.Services.GetRequiredService<PluginManager>();

    connectionManager.ActiveConnectionChanged += e =>
    {
        eventBus.Publish("active-connection-changed", new
        {
            activeConnectionId = e.ActiveConnectionId,
            activeConnection = e.ActiveInfo
        });
    };

    // 本机同源 CSRF 护栏：拦截非本机来源的变更请求（/_host/* 由 X-Toolbox-Plugin-Secret 单独鉴权）
    app.Use(async (ctx, next) =>
    {
        var path = ctx.Request.Path.Value ?? string.Empty;
        if (!path.StartsWith("/_host/", StringComparison.OrdinalIgnoreCase)
            && (HttpMethods.IsPost(ctx.Request.Method)
                || HttpMethods.IsPut(ctx.Request.Method)
                || HttpMethods.IsDelete(ctx.Request.Method)
                || HttpMethods.IsPatch(ctx.Request.Method)))
        {
            if (!HostSecurityContext.IsAllowedLocalOrigin(ctx.Request, port))
            {
                ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                await ctx.Response.WriteAsJsonAsync(new { ok = false, error = "拒绝跨站请求（仅允许本机同源工作台页面调用）。" });
                return;
            }
        }
        await next();
    });

    // 1. 宿主工作台 API (/api/*)
    HostApiEndpoints.Map(app, connectionManager, plugins, eventBus, browserPrefs, port, repoRoot);

    // 2. 插件内部认证网关 (/_host/*)
    AuthGatewayEndpoints.Map(app, connectionManager, plugins, security);

    // 3. 进程内 .NET 插件路由挂载 (/plugins/{id}/*)
    // 无尾斜杠路径在路由前重定向补齐尾斜杠，避免与插件 group.MapGet("/") 冲突导致 AmbiguousMatchException
    var inProcMounts = inProcPlugins
        .Select(p => (p.Manifest.Entry?.MountPath ?? $"/plugins/{p.Manifest.Id}").TrimEnd('/'))
        .ToHashSet(StringComparer.OrdinalIgnoreCase);

    app.Use(async (ctx, next) =>
    {
        var reqPath = ctx.Request.Path.Value;
        if (HttpMethods.IsGet(ctx.Request.Method) && !string.IsNullOrEmpty(reqPath) && inProcMounts.Contains(reqPath))
        {
            ctx.Response.Redirect(reqPath + "/" + ctx.Request.QueryString, permanent: false);
            return;
        }
        await next();
    });

    foreach (var plugin in inProcPlugins)
    {
        var mount = (plugin.Manifest.Entry?.MountPath ?? $"/plugins/{plugin.Manifest.Id}").TrimEnd('/');
        var group = app.MapGroup(mount);
        plugin.MapEndpoints(group, app.Services);
    }

    // 4. 外部托管插件反向代理 (/plugins/{id}/{**rest})
    app.Map("/plugins/{id}/{**rest}", async (string id, string? rest, HttpContext ctx) =>
    {
        var manifest = plugins.GetManifest(id);
        if (manifest is null)
        {
            ctx.Response.StatusCode = StatusCodes.Status404NotFound;
            await ctx.Response.WriteAsJsonAsync(new { ok = false, error = $"未注册插件：{id}" });
            return;
        }
        // 确保挂载根路径带尾部斜杠，保证插件内相对路径 ./api/... 解析正确
        if (string.IsNullOrEmpty(rest) && !(ctx.Request.Path.Value?.EndsWith('/') ?? false))
        {
            ctx.Response.Redirect(ctx.Request.Path.Value + "/" + ctx.Request.QueryString, permanent: false);
            return;
        }
        await plugins.ProxyToWorkerAsync(id, rest ?? string.Empty, ctx);
    });

    // 5. 工作台静态资源（磁盘优先，嵌入兜底）
    app.MapGet("/{**path}", (string? path) =>
    {
        var rel = string.IsNullOrWhiteSpace(path) ? "index.html" : path;
        var asset = HostPaths.TryReadStaticAsset(rel, diskPublicDir);
        if (asset is null)
            return Results.NotFound("Not Found");
        return Results.Bytes(asset.Value.Content, asset.Value.ContentType);
    });

    app.Lifetime.ApplicationStopping.Register(() =>
    {
        Log.Information("正在关闭宿主与全部插件子进程...");
        plugins.Dispose();
        connectionManager.Dispose();
        msalBroker.Dispose();
    });

    var url = $"http://localhost:{port}";
    Log.Information(
        "Power Platform Toolbox Host 启动: {Url}, RepoRoot={RepoRoot}, LogsDir={LogsDir}, Plugins={Plugins}",
        url,
        repoRoot,
        logsDir,
        string.Join(", ", plugins.GetAllManifests().Select(m => m.Id)));
    Console.WriteLine($"Power Platform Toolbox Host 已启动: {url}");
    Console.WriteLine($"工作台根目录: {repoRoot}");
    Console.WriteLine($"插件目录:     {HostPaths.ResolvePluginsDir(repoRoot)}");
    Console.WriteLine($"全局登录缓存: {dataDir}");
    Console.WriteLine($"已发现插件:   {string.Join(", ", plugins.GetAllManifests().Select(m => m.Name))}");

    if (!noOpen)
    {
        app.Lifetime.ApplicationStarted.Register(() =>
        {
            var r = browserPrefs.OpenUrl(url, forceAppMode: appMode);
            if (r.Opened is "edge" or "chrome")
                Console.WriteLine($"打开方式:     {r.Browser?.ToUpperInvariant()} · {r.Name ?? r.ProfileDir}（已记住的配置文件）");
            else
                Console.WriteLine("打开方式:     系统默认浏览器");
        });
    }

    await app.RunAsync();
}
finally
{
    Log.CloseAndFlush();
}

static int ResolvePort(string[] args)
{
    var fromArg = ArgValue(args, "--port");
    if (int.TryParse(fromArg, out var p) && p > 0 && p < 65536) return p;
    var fromEnv = Environment.GetEnvironmentVariable("PORT");
    if (int.TryParse(fromEnv, out var ep) && ep > 0 && ep < 65536) return ep;
    return 3400;
}

static string? ArgValue(string[] args, string key)
{
    for (var i = 0; i < args.Length - 1; i++)
    {
        if (args[i].Equals(key, StringComparison.OrdinalIgnoreCase))
            return args[i + 1];
    }
    return null;
}
