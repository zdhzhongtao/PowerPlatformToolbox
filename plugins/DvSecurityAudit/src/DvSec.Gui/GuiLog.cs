using Serilog;

namespace DvSec.Gui;

/// <summary>GUI 侧日志：文件（排障用）+ 界面文本框。</summary>
public static class GuiLog
{
    public static event Action<string>? Line;

    public static string FilePath { get; private set; } = string.Empty;

    public static void Init()
    {
        FilePath = Path.Combine(AppPaths.LogDir, "dvsec-gui-.log");
        Log.Logger = new LoggerConfiguration()
            .MinimumLevel.Debug()
            .WriteTo.File(FilePath,
                rollingInterval: RollingInterval.Day,
                retainedFileCountLimit: 14,
                outputTemplate: "{Timestamp:yyyy-MM-dd HH:mm:ss.fff} [{Level:u3}] {Message:lj}{NewLine}{Exception}")
            .CreateLogger();
    }

    public static void Write(string message)
    {
        var text = $"[{DateTime.Now:HH:mm:ss}] {message}";
        Log.Information(message);
        Line?.Invoke(text);
    }

    public static void Restart()
    {
        Log.CloseAndFlush();
        Init();
    }
}
