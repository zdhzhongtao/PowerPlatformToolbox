using System.Diagnostics;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using Serilog;
using SolSync.Core.Store;
using SolSync.Web;

LaunchOptions options;
try
{
    options = LaunchOptions.Parse(args);
}
catch (ArgumentException ex)
{
    Console.Error.WriteLine("参数错误：" + ex.Message);
    return 2;
}

if (Console.IsOutputRedirected)
{
    try { Console.OutputEncoding = Encoding.UTF8; }
    catch (IOException) { }
}

if (options.Help)
{
    Console.WriteLine("""
        solsync-web — 全量 Solution 组件查漏补缺与一键补齐工具（本地 Web）

        用法:
          solsync-web [--port 3475] [--data-dir <目录>] [--no-open]

          --port <n>        监听端口，默认 3475（仅绑定 127.0.0.1）
          --data-dir <dir>  .cache / logs 的根目录，默认 exe 所在目录
          --no-open         启动后不自动打开浏览器
          --help            显示本帮助
        """);
    return 0;
}

AppPaths.UseDataDir(options.DataDir);
Log.Logger = new LoggerConfiguration()
    .MinimumLevel.Information()
    .WriteTo.File(
        Path.Combine(AppPaths.LogDir, "solsync-web-.log"),
        rollingInterval: RollingInterval.Day,
        retainedFileCountLimit: 14)
    .CreateLogger();

using var session = new SessionManager();
var jobs = new SyncJobManager();
var history = new HistoryStore(AppPaths.HistoryFilePath);

try
{
    var builder = WebApplication.CreateBuilder(new WebApplicationOptions
    {
        Args = [],
        ContentRootPath = AppContext.BaseDirectory
    });

    // 强制默认绑定 127.0.0.1，严禁暴露到局域网
    builder.WebHost.UseUrls($"http://127.0.0.1:{options.Port}");
    builder.Logging.ClearProviders();
    builder.Services.ConfigureHttpJsonOptions(json =>
    {
        json.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
        json.SerializerOptions.Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping;
        json.SerializerOptions.DefaultIgnoreCondition = JsonIgnoreCondition.Never;
        json.SerializerOptions.Converters.Add(new JsonStringEnumConverter(JsonNamingPolicy.CamelCase));
    });

    var app = builder.Build();
    Endpoints.Map(app, session, jobs, history, options.Port);

    var url = $"http://localhost:{options.Port}";
    Log.Information("solsync-web 启动：{Url}，数据目录：{Dir}", url, AppPaths.BaseDir);

    app.Lifetime.ApplicationStarted.Register(() =>
    {
        Console.WriteLine($"Solution 组件查漏补缺工具已启动：{url}");
        Console.WriteLine($"数据目录：{AppPaths.BaseDir}");
        Console.WriteLine("按 Ctrl+C 或关闭窗口即可停止服务。");

        if (options.OpenBrowser)
            OpenBrowser(url);
    });

    await app.RunAsync();
    return 0;
}
catch (IOException ex) when (ex.Message.Contains("address already in use", StringComparison.OrdinalIgnoreCase))
{
    Console.Error.WriteLine($"端口 {options.Port} 已被占用，请改用：solsync-web --port 3477");
    return 3;
}
catch (Exception ex)
{
    Console.Error.WriteLine("启动失败：" + ex.Message);
    Log.Error(ex, "启动失败");
    return 4;
}
finally
{
    Log.CloseAndFlush();
}

static void OpenBrowser(string url)
{
    try
    {
        Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    }
    catch (Exception ex)
    {
        Log.Warning(ex, "自动打开浏览器失败，请手动访问 {Url}", url);
    }
}

public sealed record LaunchOptions(int Port, string? DataDir, bool OpenBrowser, bool Help)
{
    public const int DefaultPort = 3475;

    public static LaunchOptions Parse(string[] argv)
    {
        var port = DefaultPort;
        var portExplicit = false;
        string? dataDir = null;
        var open = !string.Equals(Environment.GetEnvironmentVariable("NO_OPEN"), "1", StringComparison.Ordinal);
        var help = false;

        for (var i = 0; i < argv.Length; i++)
        {
            switch (argv[i].ToLowerInvariant())
            {
                case "--port" or "-p":
                    if (i + 1 >= argv.Length)
                        throw new ArgumentException("--port 缺少端口号参数（允许范围 1–65535）。");
                    var rawPort = argv[++i];
                    if (!int.TryParse(rawPort, out var parsed) || parsed is < 1 or > 65535)
                        throw new ArgumentOutOfRangeException(nameof(argv), $"端口号无效：'{rawPort}'（允许范围 1–65535）。");
                    port = parsed;
                    portExplicit = true;
                    break;
                case "--data-dir" or "-d" when i + 1 < argv.Length:
                    dataDir = argv[++i];
                    break;
                case "--no-open":
                    open = false;
                    break;
                case "--help" or "-h" or "-?":
                    help = true;
                    break;
            }
        }

        if (!portExplicit)
        {
            var envPort = Environment.GetEnvironmentVariable("SOLSYNC_PORT")
                          ?? Environment.GetEnvironmentVariable("PORT");
            if (!string.IsNullOrWhiteSpace(envPort))
            {
                if (!int.TryParse(envPort, out var envParsed) || envParsed is < 1 or > 65535)
                    throw new ArgumentOutOfRangeException(nameof(envPort), $"环境变量端口无效：'{envPort}'（允许范围 1–65535）。");
                port = envParsed;
            }
        }

        return new LaunchOptions(port, dataDir, open, help);
    }
}
