using DvSec.Cli.Connection;
using DvSec.Web;
using Toolbox.Core.Connection;
using Toolbox.PluginAbstractions;
using DvAuthMode = DvSec.Cli.Connection.AuthMode;
using DvCloudProfile = DvSec.Cli.Connection.CloudProfile;
using DvConnectionSpec = DvSec.Cli.Connection.ConnectionSpec;

namespace Toolbox.Host.Plugins;

/// <summary>
/// DvSecurityAudit 进程内原生插件：
/// 通过 WebApiReadOnlyTransport 复用宿主统一连接，原生解锁 Online + OP 本地版权限审计，零重复登录。
/// </summary>
public sealed class DvSecToolboxPlugin(string repoRoot) : IToolboxPlugin
{
    public PluginManifest Manifest { get; } = new()
    {
        Id = "dv-security-audit",
        Name = "Dataverse 权限审计",
        Category = "security",
        Version = "1.0.0",
        Runtime = "dotnet-inproc",
        Order = 20,
        Connection = new PluginConnectionRequirement
        {
            Mode = "single",
            Targets = ["dataverse-online", "dataverse-op"],
            WriteAccess = false
        },
        Entry = new PluginEntrySpec
        {
            MountPath = "/plugins/dv-security-audit"
        },
        Ui = new PluginUiSpec
        {
            Accent = "#b45309",
            Tagline = "用户 / 团队 / 角色 / 权限全量 SQLite 快照，R1–R8 报表与 Excel 导出",
            Detail = "进程内原生插件，全程只读，已升级支持 Online + OP 本地版"
        }
    };

    public void ConfigureServices(IServiceCollection services)
    {
        services.AddSingleton<DvSec.Web.JobStore>();
    }

    public void MapEndpoints(RouteGroupBuilder group, IServiceProvider services)
    {
        var pluginRoot = Path.Combine(repoRoot, "plugins", "DvSecurityAudit");
        if (Directory.Exists(pluginRoot))
            DvSec.Web.AppPaths.UseDataDir(pluginRoot);

        var diskPublic = Path.Combine(pluginRoot, "src", "DvSec.Web", "public");
        if (Directory.Exists(diskPublic))
            DvSec.Web.WebAssets.DiskPublicRootOverride = diskPublic;

        var connMgr = services.GetRequiredService<ConnectionManager>();
        var jobs = services.GetRequiredService<DvSec.Web.JobStore>();
        var security = services.GetRequiredService<HostSecurityContext>();

        (ReadOnlyService Service, DvConnectionSpec Spec)? ResolveHostedSession()
        {
            var active = connMgr.ActiveSession;
            if (active is null) return null;

            var info = active.Info;
            var transport = new WebApiReadOnlyTransport(
                orgUrl: info.OrgUrl,
                orgName: info.OrganizationName,
                organizationId: info.OrganizationId,
                apiVersion: info.DetectedApiVersion,
                sendAsync: (method, rel, headers, ct) => active.SendDataverseAsync(method, rel, null, headers, ct));

            var dvSpec = new DvConnectionSpec
            {
                OrgUrl = info.OrgUrl,
                AuthMode = DvAuthMode.Interactive,
                Cloud = DvCloudProfile.Resolve(active.Spec.IsOnPremises ? "global" : active.Spec.Cloud.Key, info.OrgUrl, explicitAuthorityHost: null)
            };

            return (new ReadOnlyService(transport), dvSpec);
        }

        DvSec.Web.Endpoints.MapRoutes(
            group,
            jobs,
            security.HostPort,
            hostedSessionFactory: ResolveHostedSession,
            hostedStatusFactory: () => connMgr.ActiveSession?.Info);
    }
}
