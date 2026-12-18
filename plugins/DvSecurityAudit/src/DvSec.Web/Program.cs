using System.Diagnostics;
using System.Text.Encodings.Web;
using System.Text.Json;
using DvSec.Web;
using Serilog;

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

// 输出被重定向到管道 / 文件时统一 UTF-8，避免中文变成问号
if (Console.IsOutputRedirected)
{
    try { Console.OutputEncoding = System.Text.Encoding.UTF8; }
    catch (IOException) { }
}

if (options.Help)
{
    Console.WriteLine("""
        dvsec-web — Dataverse 权限审计（本地 Web）

        用法:
          dvsec-web [--port 3467] [--data-dir <目录>] [--no-open]

          --port <n>        监听端口，默认 3467
          --data-dir <dir>  快照 / 导出 / 日志的根目录，默认 exe 所在目录
          --no-open         启动后不自动打开浏览器
          --selftest <file> 无界面自检：演示快照 → 报表 → 导出，结果写文件后退出
          --help            显示本帮助
        """);
    return 0;
}

AppPaths.UseDataDir(options.DataDir);
Log.Logger = new LoggerConfiguration()
    .MinimumLevel.Information()
    .WriteTo.File(Path.Combine(AppPaths.LogDir, "dvsec-web-.log"),
        rollingInterval: RollingInterval.Day,
        retainedFileCountLimit: 14)
    .CreateLogger();

try
{
    var builder = WebApplication.CreateBuilder(new WebApplicationOptions
    {
        Args = [],
        ContentRootPath = AppContext.BaseDirectory
    });

    builder.WebHost.UseUrls($"http://127.0.0.1:{options.Port}");
    builder.Logging.ClearProviders();
    builder.Services.ConfigureHttpJsonOptions(json =>
    {
        json.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
        json.SerializerOptions.Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping;
        json.SerializerOptions.DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.Never;
    });

    var app = builder.Build();
    var jobs = new JobStore();
    Endpoints.Map(app, jobs, options.Port);

    var url = $"http://localhost:{options.Port}";
    Log.Information("dvsec-web 启动：{Url}，数据目录 {Dir}", url, AppPaths.BaseDir);

    if (options.SelfTestPath is { } selfTestPath)
        return await SelfTest.RunAsync(app, selfTestPath);

    app.Lifetime.ApplicationStarted.Register(() =>
    {
        Console.WriteLine($"Dataverse 权限审计已启动：{url}");
        Console.WriteLine($"快照目录：{AppPaths.SnapDir}");
        Console.WriteLine($"导出目录：{AppPaths.OutDir}");
        Console.WriteLine("窗口可以直接关掉，本进程结束即停止服务。");

        if (options.OpenBrowser)
            OpenBrowser(url);
    });

    await app.RunAsync();
    return 0;
}
catch (IOException ex) when (ex.Message.Contains("address already in use", StringComparison.OrdinalIgnoreCase))
{
    Console.Error.WriteLine($"端口 {options.Port} 已被占用。换一个：dvsec-web --port 3468");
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

internal sealed record LaunchOptions(
    int Port,
    string? DataDir,
    bool OpenBrowser,
    bool Help,
    string? SelfTestPath)
{
    public static LaunchOptions Parse(string[] argv)
    {
        var port = 3467;
        var portExplicit = false;
        string? dataDir = null;
        var open = true;
        var help = false;
        string? selfTest = null;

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
                case "--selftest" when i + 1 < argv.Length:
                    selfTest = argv[++i];
                    open = false;
                    break;
                case "--help" or "-h" or "-?":
                    help = true;
                    break;
            }
        }

        // 环境变量仅作为未显式传 --port 时的兜底，方便 .bat 里只改一处
        if (!portExplicit
            && Environment.GetEnvironmentVariable("DVSEC_PORT") is { Length: > 0 } envPort)
        {
            if (!int.TryParse(envPort, out var envParsed) || envParsed is < 1 or > 65535)
                throw new ArgumentOutOfRangeException(nameof(envPort), $"环境变量 DVSEC_PORT 无效：'{envPort}'（允许范围 1–65535）。");
            port = envParsed;
        }

        return new LaunchOptions(port, dataDir, open, help, selfTest);
    }
}
