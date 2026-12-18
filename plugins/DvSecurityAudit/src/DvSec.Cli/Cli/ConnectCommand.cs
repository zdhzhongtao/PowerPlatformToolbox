using System.CommandLine;
using Azure.Identity;
using DvSec.Cli.Common;
using DvSec.Cli.Connection;
using DvSec.Cli.Export;
using Serilog;
using Spectre.Console;

namespace DvSec.Cli.Cli;

public static class ConnectCommand
{
    private static readonly Option<string?> ConnOption = new("--conn", "-c")
    {
        Description = "完整 connection string（原样交给 ServiceClient）。例：AuthType=OAuth;Url=https://<org>.crm.dynamics.com;Username=<upn>;LoginPrompt=Auto;RequireNewInstance=true"
    };

    private static readonly Option<string?> UrlOption = new("--url")
    {
        Description = "组织地址，如 https://<org>.crm.dynamics.com。不给 --conn 时用于自组连接。"
    };

    private static readonly Option<string?> AuthOption = new("--auth")
    {
        Description = "认证方式：auto | connstring | interactive | clientsecret | devicecode（默认 auto）",
        DefaultValueFactory = _ => "auto"
    };

    private static readonly Option<string?> ClientIdOption = new("--client-id")
    {
        Description = "应用注册的 Application (client) ID。也可用环境变量 DVSEC_CLIENT_ID。"
    };

    private static readonly Option<string?> ClientSecretOption = new("--client-secret")
    {
        Description = "应用密钥（不推荐写在命令行，优先环境变量 DVSEC_CLIENT_SECRET）。"
    };

    private static readonly Option<string?> TenantOption = new("--tenant")
    {
        Description = "Tenant ID / 域名。也可用环境变量 DVSEC_TENANT_ID。"
    };

    private static readonly Option<string?> UsernameOption = new("--username", "-u")
    {
        Description = "交互式登录使用的 UPN。留空则由登录窗口决定。"
    };

    private static readonly Option<string?> CloudOption = new("--cloud")
    {
        Description = "云：auto | china | global（默认 auto，按组织域名判断）",
        DefaultValueFactory = _ => "auto"
    };

    private static readonly Option<string?> AuthorityOption = new("--authority")
    {
        Description = "显式指定 AAD authority host，如 https://login.chinacloudapi.cn（interactive / clientsecret / devicecode 生效）"
    };

    private static readonly Option<bool> VerboseOption = new("--verbose", "-v")
    {
        Description = "输出调试日志与完整角色列表"
    };

    public static Command Build()
    {
        var command = new Command("connect", "连通性自检：WhoAmI、组织信息、该账号角色数、关键表行数抽查（只读）");
        command.Add(ConnOption);
        command.Add(UrlOption);
        command.Add(AuthOption);
        command.Add(ClientIdOption);
        command.Add(ClientSecretOption);
        command.Add(TenantOption);
        command.Add(UsernameOption);
        command.Add(CloudOption);
        command.Add(AuthorityOption);
        command.Add(VerboseOption);
        command.SetAction(HandleAsync);
        return command;
    }

    private static async Task<int> HandleAsync(ParseResult parseResult, CancellationToken ct)
    {
        var verbose = parseResult.GetValue(VerboseOption);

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

            Log.Information("connect url={Url} auth={Auth} cloud={Cloud}", spec.OrgUrl, spec.AuthMode, spec.Cloud.Name);

            using var service = DataverseConnector.Connect(spec, PrintDeviceCode);
            var report = await Task.Run(() => new ConnectivityProbe(service).Run(spec), ct);

            ProbeConsoleRenderer.Render(report, verbose);

            if (report.HasIssues)
            {
                AnsiConsole.MarkupLine("[yellow]自检完成，但有失败/可疑项（见上表），日志：" + Markup.Escape(LogPath()) + "[/]");
                return 1;
            }

            AnsiConsole.MarkupLine("[green]自检通过。[/]");
            return 0;
        }
        catch (UsageException ex)
        {
            AnsiConsole.MarkupLine("[red]参数错误：[/]" + Markup.Escape(ex.Message));
            return 2;
        }
        catch (ConnectionFailedException ex)
        {
            PrintConnectionFailure(ex);
            return 3;
        }
        catch (OperationCanceledException)
        {
            AnsiConsole.MarkupLine("[yellow]已取消。[/]");
            return 130;
        }
        catch (Exception ex)
        {
            PrintBlock("未处理异常", ErrorFormatter.Describe(ex), "red");
            Log.Error(ex, "未处理异常");
            return 4;
        }
    }

    /// <summary>
    /// 不用 Panel 包长文本：终端窄时 Spectre 会按宽度截断，异常链会被吃掉。
    /// 这里只给一条标题线 + 原样多行输出，保证底层错误码一定能看全。
    /// </summary>
    private static void PrintBlock(string title, string body, string color)
    {
        AnsiConsole.WriteLine();
        AnsiConsole.Write(new Rule($"[bold {color}]✗ {title}[/]").LeftJustified().RuleStyle(color));
        AnsiConsole.WriteLine(body);
        AnsiConsole.WriteLine();
    }

    private static void PrintConnectionFailure(ConnectionFailedException ex)
    {
        PrintBlock("连接失败", ex.Message, "red");

        AnsiConsole.MarkupLine("[grey]可以换一种认证方式再试：[/]");
        AnsiConsole.MarkupLine("  [bold]1) 交互式[/]   " +
                               Markup.Escape("--auth interactive --url https://<org>.crm.dynamics.com --username <upn>"));
        AnsiConsole.MarkupLine("  [bold]2) 应用密钥[/] " +
                               Markup.Escape("--auth clientsecret --url <org url> --client-id <appid> --tenant <tid> --client-secret <secret>（或用环境变量 DVSEC_CLIENT_SECRET）"));
        AnsiConsole.MarkupLine("  [bold]3) 设备码[/]   " +
                               Markup.Escape("--auth devicecode --url <org url> --client-id <appid> --tenant <tid> [--cloud china]"));
        AnsiConsole.MarkupLine("  [bold]4) 原样连接串[/] " +
                               Markup.Escape("--conn \"AuthType=ClientSecret;Url=...;ClientId=...;ClientSecret=...\""));
        AnsiConsole.MarkupLine("[grey]完整日志：" + Markup.Escape(LogPath()) + "[/]");
    }

    private static void PrintDeviceCode(DeviceCodeInfo info)
        => AnsiConsole.MarkupLine("[yellow]" + Markup.Escape(info.Message) + "[/]");

    private static string LogPath() => Program.LogFilePath;
}
