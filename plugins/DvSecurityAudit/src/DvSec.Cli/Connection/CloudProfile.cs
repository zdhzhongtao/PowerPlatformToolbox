using DvSec.Cli.Common;

namespace DvSec.Cli.Connection;

/// <summary>
/// 云（主权云差异只体现在 authority host 上）。21Vianet 中国版与公共云是两个独立的 AAD。
/// 自动探测依据组织地址域名；探测不准时用 --cloud / --authority 覆盖。
/// </summary>
public sealed record CloudProfile(string Name, Uri AuthorityHost)
{
    public static readonly CloudProfile Global = new("Global (public)", new Uri("https://login.microsoftonline.com"));

    public static readonly CloudProfile China21Vianet = new("China (21Vianet)", new Uri("https://login.chinacloudapi.cn"));

    public static CloudProfile Resolve(string? explicitCloud, string orgUrl, string? explicitAuthorityHost)
    {
        if (!string.IsNullOrWhiteSpace(explicitAuthorityHost))
        {
            if (!Uri.TryCreate(explicitAuthorityHost.Trim(), UriKind.Absolute, out var host)
                || (host.Scheme != Uri.UriSchemeHttps && host.Scheme != Uri.UriSchemeHttp)
                || string.IsNullOrWhiteSpace(host.Host))
            {
                throw new UsageException($"Authority 地址不合法：'{explicitAuthorityHost}'");
            }
            var name = explicitCloud?.Trim().ToLowerInvariant() switch
            {
                "china" or "21vianet" => China21Vianet.Name,
                "global" or "public" => Global.Name,
                _ => $"Custom ({host.Host})"
            };
            return new CloudProfile(name, host);
        }

        return explicitCloud?.Trim().ToLowerInvariant() switch
        {
            "china" or "21vianet" => China21Vianet,
            "global" or "public" => Global,
            "auto" or null or "" => DetectFromUrl(orgUrl),
            _ => throw new UsageException($"--cloud 只接受 auto|china|global，收到 '{explicitCloud}'")
        };
    }

    private static CloudProfile DetectFromUrl(string orgUrl)
    {
        if (!Uri.TryCreate(orgUrl, UriKind.Absolute, out var uri) || string.IsNullOrWhiteSpace(uri.Host))
            throw new UsageException($"组织地址不合法：'{orgUrl}'");
        // 中国版组织地址后缀历史上是 .crm.dynamics.cn
        return uri.Host.EndsWith(".dynamics.cn", StringComparison.OrdinalIgnoreCase) ? China21Vianet : Global;
    }
}
