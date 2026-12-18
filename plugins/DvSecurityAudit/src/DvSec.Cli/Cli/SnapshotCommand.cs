using System.CommandLine;
using DvSec.Cli.Common;
using DvSec.Cli.Connection;
using DvSec.Cli.Extract;
using DvSec.Cli.Store;
using Serilog;
using Spectre.Console;

namespace DvSec.Cli.Cli;

public static class SnapshotCommand
{
    private static readonly Option<string?> ConnOption = new("--conn", "-c")
    {
        Description = "完整 connection string（原样交给 ServiceClient）"
    };

    private static readonly Option<string?> UrlOption = new("--url") { Description = "组织地址（不给 --conn 时使用）" };
    private static readonly Option<string?> AuthOption = new("--auth") { Description = "auto | connstring | interactive | clientsecret | devicecode", DefaultValueFactory = _ => "auto" };
    private static readonly Option<string?> ClientIdOption = new("--client-id") { Description = "Application ID" };
    private static readonly Option<string?> ClientSecretOption = new("--client-secret") { Description = "应用密钥（建议用环境变量 DVSEC_CLIENT_SECRET）" };
    private static readonly Option<string?> TenantOption = new("--tenant") { Description = "Tenant ID" };
    private static readonly Option<string?> UsernameOption = new("--username", "-u") { Description = "交互登录 UPN" };
    private static readonly Option<string?> CloudOption = new("--cloud") { Description = "auto | china | global", DefaultValueFactory = _ => "auto" };
    private static readonly Option<string?> AuthorityOption = new("--authority") { Description = "显式 AAD authority host" };

    private static readonly Option<string> OutOption = new("--out", "-o")
    {
        Description = "快照输出目录",
        DefaultValueFactory = _ => "./snap"
    };

    private static readonly Option<string?> RoleScopeOption = new("--role-scope")
    {
        Description = "角色权限范围：assigned（默认，只抽已分配给用户/团队的角色）| all（含没人用的 BU 副本，大环境会非常慢）",
        DefaultValueFactory = _ => "assigned"
    };

    public static Command Build()
    {
        var command = new Command("snapshot", "全量抽取用户/团队/角色/权限到本地 SQLite 快照（只读）");
        foreach (var option in new Option[]
                 {
                     ConnOption, UrlOption, AuthOption, ClientIdOption, ClientSecretOption,
                     TenantOption, UsernameOption, CloudOption, AuthorityOption, OutOption, RoleScopeOption
                 })
        {
            command.Add(option);
        }

        command.SetAction(HandleAsync);
        return command;
    }

    private static async Task<int> HandleAsync(ParseResult parseResult, CancellationToken ct)
    {
        try
        {
            var spec = ConnectionSpec.Create(
                conn: parseResult.GetValue(ConnOption),
                url: parseResult.GetValue(UrlOption),
                auth: parseResult.GetValue(AuthOption),
                clientId: parseResult.GetValue(ClientIdOption),
                clientSecret: parseResult.GetValue(ClientSecretOption),
                tenantId: parseResult.GetValue(TenantOption),
                username: parseResult.GetValue(UsernameOption),
                cloud: parseResult.GetValue(CloudOption),
                authority: parseResult.GetValue(AuthorityOption),
                requireNewInstance: true);

            var outDir = parseResult.GetValue(OutOption) ?? "./snap";
            var options = ExtractOptions.Parse(parseResult.GetValue(RoleScopeOption));

            AnsiConsole.MarkupLine($"[grey]连接 {Markup.Escape(spec.OrgUrl)} …[/]");
            using var service = DataverseConnector.Connect(spec, info => AnsiConsole.MarkupLine("[yellow]" + Markup.Escape(info.Message) + "[/]"));

            var orgName = service.ConnectedOrgUniqueName
                          ?? new Uri(spec.OrgUrl).Host.Split('.')[0];
            var fileName = $"{Sanitize(orgName)}_{DateTime.Now:yyyyMMdd_HHmmss}.db";
            var dbPath = Path.Combine(outDir, fileName);
            var tempPath = dbPath + ".incomplete";

            IReadOnlyList<SnapshotBuilder.StepResult>? steps = null;
            var totalWatch = System.Diagnostics.Stopwatch.StartNew();

            try
            {
                await AnsiConsole.Status()
                    .Spinner(Spinner.Known.Dots)
                    .StartAsync("抽取中（元数据 → 权限 → 角色 → 角色权限 → 用户 → 团队 → 关系表）…", async ctx =>
                    {
                        await Task.Run(() =>
                        {
                            using var writer = SnapshotWriter.Create(tempPath);
                            var builder = new SnapshotBuilder(
                                service, writer, step => ctx.Status(Markup.Escape(step)),
                                progress => ctx.Status(progress));
                            steps = builder.Build(spec, options);

                            writer.SetInfo("org_name", service.ConnectedOrgFriendlyName ?? orgName);
                            writer.SetInfo("org_version", service.ConnectedOrgVersion ?? string.Empty);
                            writer.SetInfo("org_url", spec.OrgUrl);
                            writer.SetInfo("auth_mode", spec.AuthMode.ToString());
                            writer.SetInfo("cloud", spec.Cloud.Name);
                        }, ct);
                    });

                foreach (var sidecar in new[] { tempPath + "-wal", tempPath + "-shm" })
                {
                    if (File.Exists(sidecar))
                        File.Delete(sidecar);
                }

                File.Move(tempPath, dbPath, overwrite: true);
            }
            catch
            {
                foreach (var suffix in new[] { "", "-wal", "-shm" })
                {
                    var cleanup = tempPath + suffix;
                    try { if (File.Exists(cleanup)) File.Delete(cleanup); }
                    catch (Exception cleanupError) { Log.Warning(cleanupError, "删除半成品快照失败：{Path}", cleanup); }
                }
                throw;
            }

            totalWatch.Stop();

            var table = new Table().Border(TableBorder.Square)
                .AddColumn("步骤")
                .AddColumn(new TableColumn("行数").RightAligned())
                .AddColumn(new TableColumn("耗时ms").RightAligned());

            foreach (var step in steps ?? [])
                table.AddRow(Markup.Escape(step.Step), step.Rows.ToString("N0"), step.Elapsed.TotalMilliseconds.ToString("F0"));

            AnsiConsole.Write(table);
            AnsiConsole.MarkupLine($"[green]快照已生成[/] {Markup.Escape(Path.GetFullPath(dbPath))}  " +
                                   $"[grey]({totalWatch.Elapsed.TotalSeconds:F1}s)[/]");
            AnsiConsole.MarkupLine($"[grey]角色权限范围：[/]{Markup.Escape(options.Description)}");
            AnsiConsole.MarkupLine("[grey]下一步：[/]dvsec report all --snapshot " + Markup.Escape(dbPath) + " --format xlsx --out ./out");
            return 0;
        }
        catch (UsageException ex)
        {
            AnsiConsole.MarkupLine("[red]参数错误：[/]" + Markup.Escape(ex.Message));
            return 2;
        }
        catch (ConnectionFailedException ex)
        {
            AnsiConsole.WriteLine();
            AnsiConsole.Write(new Rule("[bold red]连接失败[/]").LeftJustified().RuleStyle("red"));
            AnsiConsole.WriteLine(ex.Message);
            return 3;
        }
        catch (Exception ex)
        {
            AnsiConsole.WriteLine();
            AnsiConsole.Write(new Rule("[bold red]抽取失败[/]").LeftJustified().RuleStyle("red"));
            AnsiConsole.WriteLine(ErrorFormatter.Describe(ex));
            Log.Error(ex, "snapshot 失败");
            return 4;
        }
    }

    private static string Sanitize(string value)
        => string.Concat(value.Where(ch => char.IsLetterOrDigit(ch) || ch is '_' or '-'));
}
