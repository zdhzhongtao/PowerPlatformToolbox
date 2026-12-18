using SolSync.Core.Common;

namespace SolSync.Core.Connection;

/// <summary>
/// 主权云配置：国际版与 21Vianet 中国区拥有独立的 Entra ID Authority。
/// </summary>
public sealed record CloudProfile(string Name, Uri AuthorityHost)
{
    public static readonly CloudProfile Global = new("Global (国际版)", new Uri("https://login.microsoftonline.com"));

    public static readonly CloudProfile China21Vianet = new("China (21Vianet 中国区)", new Uri("https://login.chinacloudapi.cn"));

    public static CloudProfile Resolve(string? explicitCloud, string orgUrl, string? explicitAuthorityHost = null)
    {
        if (!string.IsNullOrWhiteSpace(explicitAuthorityHost))
        {
            var raw = explicitAuthorityHost.Trim();
            if (!Uri.TryCreate(raw, UriKind.Absolute, out var host)
                || (host.Scheme != Uri.UriSchemeHttps && host.Scheme != Uri.UriSchemeHttp)
                || string.IsNullOrWhiteSpace(host.Host))
            {
                throw new UsageException($"Authority 地址不合法：'{explicitAuthorityHost}'");
            }

            var label = explicitCloud?.Trim().ToLowerInvariant() switch
            {
                "china" or "21vianet" or "cn" => China21Vianet.Name,
                "global" or "public" => Global.Name,
                _ => $"Custom ({host.Host})"
            };
            return new CloudProfile(label, host);
        }

        return explicitCloud?.Trim().ToLowerInvariant() switch
        {
            "china" or "21vianet" or "cn" => China21Vianet,
            "global" or "public" => Global,
            "auto" or null or "" => DetectFromUrl(orgUrl),
            _ => throw new UsageException($"云配置只接受 auto / china / global，收到：'{explicitCloud}'")
        };
    }

    public static CloudProfile DetectFromUrl(string orgUrl)
    {
        if (!Uri.TryCreate(orgUrl, UriKind.Absolute, out var uri) || string.IsNullOrWhiteSpace(uri.Host))
            return Global;

        return uri.Host.EndsWith(".dynamics.cn", StringComparison.OrdinalIgnoreCase)
            ? China21Vianet
            : Global;
    }

    public static bool IsLikelyOnlineUrl(string orgUrl)
    {
        if (!Uri.TryCreate(orgUrl, UriKind.Absolute, out var uri) || string.IsNullOrWhiteSpace(uri.Host))
            return false;

        return uri.Host.EndsWith(".dynamics.com", StringComparison.OrdinalIgnoreCase)
               || uri.Host.EndsWith(".dynamics.cn", StringComparison.OrdinalIgnoreCase)
               || uri.Host.EndsWith(".dynamics.us", StringComparison.OrdinalIgnoreCase)
               || uri.Host.EndsWith(".dynamics.de", StringComparison.OrdinalIgnoreCase)
               || uri.Host.EndsWith(".microsoftdynamics.us", StringComparison.OrdinalIgnoreCase)
               || uri.Host.EndsWith(".appsplatform.us", StringComparison.OrdinalIgnoreCase);
    }
}
