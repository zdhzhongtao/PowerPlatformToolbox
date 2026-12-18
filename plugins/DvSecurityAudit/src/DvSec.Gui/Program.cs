namespace DvSec.Gui;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        GuiLog.Init();

        // 无界面自检：验证"演示快照 → 8 张报表 → Excel"整条链路，
        // 供发布后自动验证，不弹窗。
        if (args.Any(a => a.Equals("--selftest", StringComparison.OrdinalIgnoreCase)))
            return SelfTest.Run(args);

        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        Application.ThreadException += (_, e) => ShowFatal(e.Exception);
        AppDomain.CurrentDomain.UnhandledException += (_, e) => ShowFatal(e.ExceptionObject as Exception);

        // 界面自检截图：--screenshot <目录>
        var shotIndex = Array.FindIndex(args, a => a.Equals("--screenshot", StringComparison.OrdinalIgnoreCase));
        if (shotIndex >= 0 && args.Length > shotIndex + 1)
            return Screenshot(args[shotIndex + 1]);

        Application.Run(new MainForm());
        return 0;
    }

    private static int Screenshot(string dir)
    {
        Directory.CreateDirectory(dir);
        using var form = new MainForm();
        form.Show();
        Application.DoEvents();

        for (var tab = 0; tab < 3; tab++)
        {
            form.ScreenshotSetup(tab);
            Application.DoEvents();

            using var bitmap = new Bitmap(form.Width, form.Height);
            form.DrawToBitmap(bitmap, new Rectangle(0, 0, form.Width, form.Height));
            bitmap.Save(Path.Combine(dir, $"tab{tab + 1}.png"), System.Drawing.Imaging.ImageFormat.Png);
        }

        form.Close();
        return 0;
    }

    private static void ShowFatal(Exception? ex)
    {
        var text = ex is null ? "未知错误" : DvSec.Cli.Common.ErrorFormatter.Describe(ex);
        try
        {
            MessageBox.Show(text, "程序异常", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        catch
        {
            // 弹窗都失败就只落日志
        }
        Serilog.Log.Fatal(ex, "未处理异常");
    }
}
