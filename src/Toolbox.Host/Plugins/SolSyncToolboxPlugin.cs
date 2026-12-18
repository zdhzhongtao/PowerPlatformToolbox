using System.Collections.Concurrent;
using SolSync.Core.Connection;
using SolSync.Core.Dataverse;
using SolSync.Core.Store;
using SolSync.Web;
using Toolbox.Core.Connection;
using Toolbox.PluginAbstractions;
using SolConnectionInfo = SolSync.Core.Dataverse.ConnectionInfo;
using SolConnectionSpec = SolSync.Core.Connection.ConnectionSpec;
using SolCloudProfile = SolSync.Core.Connection.CloudProfile;
using SolAuthMode = SolSync.Core.Connection.AuthMode;

namespace Toolbox.Host.Plugins;

/// <summary>
/// solutionComponentSync 进程内原生插件：
/// 直接复用宿主的 UnifiedDataverseSession（支持 Online 国际版/21Vianet 与 OP AD/IFD），切换顶部环境零重登。
/// </summary>
public sealed class SolSyncToolboxPlugin(string repoRoot) : IToolboxPlugin
{
    public PluginManifest Manifest { get; } = new()
    {
        Id = "solution-component-sync",
        Name = "全量 Solution 查漏补缺",
        Category = "solution",
        Version = "1.0.0",
        Runtime = "dotnet-inproc",
        Order = 10,
        Connection = new PluginConnectionRequirement
        {
            Mode = "single",
            Targets = ["dataverse-online", "dataverse-op"],
            WriteAccess = true
        },
        Entry = new PluginEntrySpec
        {
            MountPath = "/plugins/solution-component-sync"
        },
        Ui = new PluginUiSpec
        {
            Accent = "#0b5cad",
            Tagline = "多子包与全量主包差集比对，严防 Command/Ribbon 漏包，二次确认一键补齐",
            Detail = "进程内原生插件，直接复用工作台统一连接（Online + OP）"
        }
    };

    public void ConfigureServices(IServiceCollection services)
    {
        var dataDir = Path.Combine(repoRoot, "plugins", "solutionComponentSync", "data");
        SolSync.Web.AppPaths.UseDataDir(dataDir);
        services.AddSingleton<SolSync.Web.SessionManager>();
        services.AddSingleton<SolSync.Web.SyncJobManager>();
        services.AddSingleton(_ => new HistoryStore(Path.Combine(dataDir, "history.json")));
    }

    public void MapEndpoints(RouteGroupBuilder group, IServiceProvider services)
    {
        var diskPublic = Path.Combine(repoRoot, "plugins", "solutionComponentSync", "src", "SolSync.Web", "public");
        if (Directory.Exists(diskPublic))
            SolSync.Web.WebAssets.DiskPublicRootOverride = diskPublic;

        var connMgr = services.GetRequiredService<ConnectionManager>();
        var sessionMgr = services.GetRequiredService<SolSync.Web.SessionManager>();
        var jobs = services.GetRequiredService<SolSync.Web.SyncJobManager>();
        var history = services.GetRequiredService<HistoryStore>();
        var security = services.GetRequiredService<HostSecurityContext>();

        var clientCache = new ConcurrentDictionary<UnifiedDataverseSession, IDataverseApi>();

        static SolConnectionInfo BuildSolConnectionInfo(UnifiedDataverseSession session)
        {
            var info = session.Info;
            var isV8 = info.DetectedApiVersion.StartsWith("v8.", StringComparison.OrdinalIgnoreCase);
            return new SolConnectionInfo(
                OrgUrl: info.OrgUrl,
                ApiVersion: info.DetectedApiVersion,
                EnvironmentType: info.EnvironmentType,
                AuthModeLabel: info.AuthModeLabel,
                CloudName: info.CloudName,
                UserId: info.UserId,
                OrganizationId: info.OrganizationId,
                OrganizationName: info.OrganizationName,
                UserFullName: info.UserDisplayName,
                UserDomainName: info.UserDisplayName,
                SupportsComponentDefinitions: !isV8,
                SupportsRootComponentBehavior: !isV8,
                SupportsDoNotIncludeSubcomponents: !isV8);
        }

        IDataverseApi? ResolveClient()
        {
            var active = connMgr.ActiveSession;
            if (active is null) return null;

            return clientCache.GetOrAdd(active, s =>
            {
                var solSpec = ToSolSyncSpec(s);
                var http = new HttpClient(new ToolboxSessionDelegatingHandler(s)) { Timeout = TimeSpan.FromSeconds(90) };
                // 直接注入宿主已探测的 ConnectionInfo，彻底消除同步阻塞与重复 WhoAmI 探测
                return new WebApiDataverseClient(
                    solSpec,
                    http,
                    tokenProvider: null,
                    ownsHttpClient: true,
                    preloadedConnectionInfo: BuildSolConnectionInfo(s));
            });
        }

        SolConnectionInfo? ResolveInfo()
        {
            var active = connMgr.ActiveSession;
            return active is null ? null : BuildSolConnectionInfo(active);
        }

        connMgr.ActiveConnectionChanged += _ =>
        {
            // 清理已失效会话的缓存适配器
            foreach (var key in clientCache.Keys.ToList())
            {
                if (!ReferenceEquals(key, connMgr.ActiveSession) && clientCache.TryRemove(key, out var old))
                    old.Dispose();
            }
        };

        sessionMgr.SetExternalSessionProvider(ResolveClient, ResolveInfo);
        SolSync.Web.Endpoints.MapRoutes(group, sessionMgr, jobs, history, security.HostPort, hostedInToolbox: true);
    }

    private static SolConnectionSpec ToSolSyncSpec(UnifiedDataverseSession s)
    {
        return new SolConnectionSpec
        {
            OrgUrl = s.Spec.OrgUrl,
            AuthMode = s.Spec.IsOnPremises ? SolAuthMode.Ad : SolAuthMode.AccessToken,
            Cloud = SolCloudProfile.Resolve(s.Spec.Cloud.Key, s.Spec.OrgUrl),
            UseDefaultCredentials = s.Spec.UseDefaultCredentials,
            TrustSelfSignedCert = s.Spec.TrustSelfSignedCert
        };
    }

    /// <summary>
    /// 从 WebApiDataverseClient 构造的完整 URL 中提取相对路径，兼容 OP 组织路径以及反向代理下 @odata.nextLink 协议/主机变化。
    /// </summary>
    public static string ExtractRelativeDataversePath(Uri uri, string orgUrl)
    {
        var orgBase = orgUrl.TrimEnd('/');
        var abs = uri.AbsoluteUri;
        if (abs.StartsWith(orgBase, StringComparison.OrdinalIgnoreCase))
        {
            var tail = abs[orgBase.Length..];
            if (tail.Length == 0 || tail[0] == '/' || tail[0] == '?')
                return tail.TrimStart('/');
        }

        var pathAndQuery = uri.PathAndQuery;
        var apiIdx = pathAndQuery.IndexOf("/api/data/", StringComparison.OrdinalIgnoreCase);
        if (apiIdx >= 0)
            return pathAndQuery[(apiIdx + 1)..];

        return pathAndQuery.TrimStart('/');
    }

    /// <summary>
    /// 将 SolSync.Core WebApiDataverseClient 发出的 HTTP 请求直接委托给宿主 UnifiedDataverseSession，
    /// 透明享有 Online MSAL Token 自动刷新、OP NTLM/Kerberos、ADFS 与自签名证书处理。
    /// </summary>
    private sealed class ToolboxSessionDelegatingHandler(UnifiedDataverseSession session) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var uri = request.RequestUri ?? throw new InvalidOperationException("Missing RequestUri");
            var rel = ExtractRelativeDataversePath(uri, session.Spec.OrgUrl);

            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var h in request.Headers)
                headers[h.Key] = string.Join(", ", h.Value);

            return await session.SendDataverseAsync(request.Method, rel, request.Content, headers, cancellationToken);
        }
    }
}
