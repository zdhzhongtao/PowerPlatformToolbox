using System.CommandLine;
using DvSec.Cli.Cli;
using DvSec.Cli.Common;
using Serilog;
using Serilog.Events;

namespace DvSec.Cli;

public static class Program
{
    public static string LogFilePath { get; private set; } = string.Empty;

    public static async Task<int> Main(string[] args)
    {
        ConfigureConsoleEncoding();
        var verbose = args.Any(a => a is "--verbose" or "-v");
        ConfigureLogging(verbose);

        try
        {
            var root = new RootCommand("dvsec — Dataverse 权限审计与报表（只读）");
            root.Add(ConnectCommand.Build());
            root.Add(SnapshotCommand.Build());
            root.Add(ReportCommand.Build());
            root.Add(SqlCommand.Build());
            root.Add(DemoCommand.Build());

            return await root.Parse(args).InvokeAsync();
        }
        catch (Exception ex)
        {
            Log.Fatal(ex, "启动失败");
            Console.Error.WriteLine(ErrorFormatter.Describe(ex));
            return 4;
        }
        finally
        {
            await Log.CloseAndFlushAsync();
        }
    }

    /// <summary>
    /// 控制台代码页决定中文能不能显示：
    /// 中日韩代码页（936/950/932/54936…）保持不动，中文 Windows 下直接正确；
    /// 其它（如 437/65001 之外的西文页、被重定向到管道）切 UTF-8，避免全变问号。
    /// DVSEC_CONSOLE_UTF8=1 可强制 UTF-8。
    /// </summary>
    private static void ConfigureConsoleEncoding()
    {
        var forceUtf8 = Environment.GetEnvironmentVariable("DVSEC_CONSOLE_UTF8") == "1";

        try
        {
            if (!forceUtf8 && IsCjkCodePage(Console.OutputEncoding.CodePage))
                return;

            Console.OutputEncoding = System.Text.Encoding.UTF8;
            if (forceUtf8)
                Console.InputEncoding = System.Text.Encoding.UTF8;
        }
        catch (IOException)
        {
            // 无控制台（重定向 / 作为子进程）时忽略
        }
        catch (System.Security.SecurityException)
        {
        }
    }

    private static bool IsCjkCodePage(int codePage)
        => codePage is 936 or 950 or 932 or 949 or 54936 or 65001;

    private static void ConfigureLogging(bool verbose)
    {
        var logDir = Environment.GetEnvironmentVariable("DVSEC_LOG_DIR");
        if (string.IsNullOrWhiteSpace(logDir))
            logDir = Path.Combine(Directory.GetCurrentDirectory(), "logs");

        Directory.CreateDirectory(logDir);
        LogFilePath = Path.Combine(logDir, "dvsec-.log");

        var config = new LoggerConfiguration()
            .MinimumLevel.Debug()
            .WriteTo.File(
                LogFilePath,
                rollingInterval: RollingInterval.Day,
                retainedFileCountLimit: 14,
                outputTemplate: "{Timestamp:yyyy-MM-dd HH:mm:ss.fff} [{Level:u3}] {Message:lj}{NewLine}{Exception}");

        if (verbose)
            config = config.WriteTo.Console(restrictedToMinimumLevel: LogEventLevel.Debug);

        Log.Logger = config.CreateLogger();
    }
}
