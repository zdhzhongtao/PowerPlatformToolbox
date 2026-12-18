using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using DvSec.Cli.Cli;
using DvSec.Cli.Reports;
using DvSec.Web;

namespace DvSec.Web;

/// <summary>
/// 无界面自检：起服务 → 用 HTTP 自己调自己 → 把每步结果写文件。
/// 覆盖「快照 → 8 张报表 → 导出 xlsx → ad-hoc SQL」全链路，用于改代码后的回归。
/// </summary>
public static class SelfTest
{
    public static async Task<int> RunAsync(WebApplication app, string outputPath)
    {
        var lines = new List<string>();
        var failures = 0;

        void Check(string name, bool ok, string detail)
        {
            if (!ok) failures++;
            lines.Add($"{(ok ? "OK  " : "FAIL")}  {name,-28} {detail}");
        }

        try
        {
            await app.StartAsync();
            var baseUrl = app.Urls.First();
            using var client = new HttpClient { BaseAddress = new Uri(baseUrl), Timeout = TimeSpan.FromMinutes(2) };

            var demoPath = DemoCommand.CreateDemoSnapshot(Path.Combine(AppPaths.SnapDir, "demo.db"));
            Check("demo snapshot", File.Exists(demoPath), Path.GetFileName(demoPath));

            var status = await GetData(client, "/api/status");
            var snapshotCount = status.GetProperty("snapshots").GetArrayLength();
            Check("GET /api/status", snapshotCount > 0, $"snapshots={snapshotCount}");

            var reports = await GetData(client, "/api/reports");
            var reportList = reports.GetProperty("reports").EnumerateArray().ToArray();
            Check("GET /api/reports", reportList.Length == 8, $"{reportList.Length} 张");

            foreach (var report in reportList)
            {
                var name = report.GetProperty("name").GetString()!;
                var response = await client.PostAsJsonAsync("/api/report", new
                {
                    snapshot = demoPath,
                    report = name,
                    filter = new { }
                });
                var json = await ReadData(response);
                var total = json.GetProperty("data").GetProperty("total").GetInt32();
                Check($"report {name}", response.IsSuccessStatusCode && total > 0, $"rows={total}");
            }

            var export = await client.PostAsJsonAsync("/api/export", new
            {
                snapshot = demoPath,
                report = "all",
                format = "xlsx"
            });
            var exportJson = await ReadData(export);
            var fileName = exportJson.GetProperty("fileName").GetString()!;
            var exported = Path.Combine(AppPaths.OutDir, fileName);
            Check("export all xlsx", File.Exists(exported) && new FileInfo(exported).Length > 4096,
                $"{fileName} {new FileInfo(exported).Length / 1024} KB");

            var sql = await client.PostAsJsonAsync("/api/sql", new
            {
                snapshot = demoPath,
                sql = "SELECT COUNT(*) AS n FROM meta_privilege"
            });
            var sqlJson = await ReadData(sql);
            var sqlRows = sqlJson.GetProperty("data").GetProperty("rows").GetArrayLength();
            Check("POST /api/sql", sql.IsSuccessStatusCode && sqlRows == 1, $"rows={sqlRows}");

            var blockWrite = await client.PostAsJsonAsync("/api/sql", new
            {
                snapshot = demoPath,
                sql = "DELETE FROM meta_privilege"
            });
            Check("reject write sql", blockWrite.StatusCode == System.Net.HttpStatusCode.BadRequest,
                $"status={(int)blockWrite.StatusCode}");

            var tables = await GetData(client, $"/api/tables?snapshot={Uri.EscapeDataString(demoPath)}");
            var tableCount = tables.GetProperty("tables").GetArrayLength();
            Check("GET /api/tables", tableCount > 10, $"{tableCount} 个表/视图");

            var page = await client.GetAsync("/");
            var html = await page.Content.ReadAsStringAsync();
            Check("GET / (index.html)", page.IsSuccessStatusCode && html.Contains("Dataverse"),
                $"{(int)page.StatusCode} {html.Length} bytes");

            var css = await client.GetAsync("/styles.css");
            Check("GET /styles.css", css.IsSuccessStatusCode, $"{(int)css.StatusCode}");
        }
        catch (Exception ex)
        {
            failures++;
            lines.Add("FAIL  自检异常: " + ex.Message);
            lines.Add(ex.ToString());
        }
        finally
        {
            await app.StopAsync();
        }

        lines.Add($"---");
        lines.Add(failures == 0 ? "结论: 全部通过" : $"结论: {failures} 项失败");

        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outputPath))!);
        await File.WriteAllTextAsync(outputPath, string.Join(Environment.NewLine, lines), Encoding.UTF8);
        Console.WriteLine(string.Join(Environment.NewLine, lines));
        return failures == 0 ? 0 : 1;
    }

    private static async Task<JsonElement> GetData(HttpClient client, string url)
    {
        var response = await client.GetAsync(url);
        return await ReadData(response);
    }

    private static async Task<JsonElement> ReadData(HttpResponseMessage response)
    {
        var json = await response.Content.ReadFromJsonAsync<JsonElement>();
        if (json.TryGetProperty("ok", out var ok) && !ok.GetBoolean())
        {
            var error = json.TryGetProperty("error", out var e) ? e.GetString() : "(no error)";
            throw new InvalidOperationException($"API 返回失败：{error}");
        }

        return json.GetProperty("data");
    }
}
