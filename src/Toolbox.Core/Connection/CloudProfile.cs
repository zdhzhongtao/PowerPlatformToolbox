using Toolbox.Core.Common;

namespace Toolbox.Core.Connection;

/// <summary>
/// 主权云配置：同时维护 Entra ID Authority、Power Automate API Base 与 Resource Audience。
/// </summary>
public sealed record CloudProfile(
    string Key,
    string Name,
    Uri AuthorityHost,
    string PowerAutomateApiBase,
    string PowerAutomateResource,
    string PortalBaseUrl)
{
    public static readonly CloudProfile Global = new(
        Key: "global",
        Name: "Global (国际版)",
        AuthorityHost: new Uri("https://login.microsoftonline.com"),
        PowerAutomateApiBase: "https://api.flow.microsoft.com",
        PowerAutomateResource: "https://service.flow.microsoft.com",
        PortalBaseUrl: "https://make.powerautomate.com");

    public static readonly CloudProfile China21Vianet = new(
        Key: "china",
        Name: "China (21Vianet 中国区)",
        AuthorityHost: new Uri("https://login.chinacloudapi.cn"),
        PowerAutomateApiBase: "https://api.powerautomate.cn",
        PowerAutomateResource: "https://service.powerautomate.cn",
        PortalBaseUrl: "https://make.powerautomate.cn");

    public static readonly CloudProfile UsGovGcc = new(
        Key: "usgov-gcc",
        Name: "US Gov GCC",
        AuthorityHost: new Uri("https://login.microsoftonline.com"),
        PowerAutomateApiBase: "https://gov.api.flow.microsoft.us",
        PowerAutomateResource: "https://gov.service.flow.microsoft.us",
        PortalBaseUrl: "https://make.gov.powerautomate.us");

    public static readonly CloudProfile UsGovHigh = new(
        Key: "usgov-high",
        Name: "US Gov GCC High",
        AuthorityHost: new Uri("https://login.microsoftonline.us"),
        PowerAutomateApiBase: "https://high.api.flow.microsoft.us",
        PowerAutomateResource: "https://high.service.flow.microsoft.us",
        PortalBaseUrl: "https://make.high.powerautomate.us");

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

            var baseProfile = explicitCloud?.Trim().ToLowerInvariant() switch
            {
                "china" or "21vianet" or "cn" => China21Vianet,
                "usgov-high" or "gcch" => UsGovHigh,
                "usgov-gcc" or "gcc" => UsGovGcc,
                "global" or "public" => Global,
                _ => DetectFromUrl(orgUrl)
            };

            return baseProfile with
            {
                Key = "custom",
                Name = $"Custom ({host.Host})",
                AuthorityHost = host
            };
        }

        return explicitCloud?.Trim().ToLowerInvariant() switch
        {
            "china" or "21vianet" or "cn" => China21Vianet,
            "usgov-gcc" or "gcc" => UsGovGcc,
            "usgov-high" or "gcch" or "usgov" => UsGovHigh,
            "global" or "public" => Global,
            "auto" or null or "" => DetectFromUrl(orgUrl),
            _ => throw new UsageException($"云配置只接受 auto / global / china / usgov-gcc / usgov-high，收到：'{explicitCloud}'")
        };
    }

    public static CloudProfile DetectFromUrl(string orgUrl)
    {
        if (!Uri.TryCreate(orgUrl, UriKind.Absolute, out var uri) || string.IsNullOrWhiteSpace(uri.Host))
            return Global;

        if (uri.Host.EndsWith(".dynamics.cn", StringComparison.OrdinalIgnoreCase))
            return China21Vianet;

        if (uri.Host.EndsWith(".microsoftdynamics.us", StringComparison.OrdinalIgnoreCase)
            || uri.Host.EndsWith(".appsplatform.us", StringComparison.OrdinalIgnoreCase))
            return UsGovHigh;

        if (uri.Host.EndsWith(".crm9.dynamics.com", StringComparison.OrdinalIgnoreCase))
            return UsGovGcc;

        return Global;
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
