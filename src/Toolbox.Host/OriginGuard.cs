using System.Security.Cryptography;

namespace Toolbox.Host;

public sealed class HostSecurityContext
{
    public string PluginSecret { get; }
    public int HostPort { get; }

    public HostSecurityContext(int hostPort, string? explicitSecret = null)
    {
        HostPort = hostPort;
        PluginSecret = string.IsNullOrWhiteSpace(explicitSecret)
            ? Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant()
            : explicitSecret;
    }

    public bool IsValidPluginSecret(HttpRequest req)
    {
        if (!req.Headers.TryGetValue("X-Toolbox-Plugin-Secret", out var headerVal))
            return false;
        var provided = headerVal.ToString();
        if (provided.Length != PluginSecret.Length) return false;
        return CryptographicOperations.FixedTimeEquals(
            System.Text.Encoding.UTF8.GetBytes(provided),
            System.Text.Encoding.UTF8.GetBytes(PluginSecret));
    }

    public static bool IsAllowedLocalOrigin(HttpRequest req, int port)
    {
        var fetchSite = req.Headers["Sec-Fetch-Site"].ToString();
        if (!string.IsNullOrWhiteSpace(fetchSite)
            && !fetchSite.Equals("same-origin", StringComparison.OrdinalIgnoreCase)
            && !fetchSite.Equals("same-site", StringComparison.OrdinalIgnoreCase)
            && !fetchSite.Equals("none", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var origin = req.Headers.Origin.ToString();
        if (!string.IsNullOrWhiteSpace(origin))
        {
            if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri)) return false;
            if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) return false;
            if (!IsLoopbackHost(uri.Host)) return false;
            if (port > 0 && uri.Port != port) return false;
            return true;
        }

        var referer = req.Headers.Referer.ToString();
        if (!string.IsNullOrWhiteSpace(referer))
        {
            if (!Uri.TryCreate(referer, UriKind.Absolute, out var refUri)) return false;
            if (!IsLoopbackHost(refUri.Host)) return false;
        }

        return true;
    }

    private static bool IsLoopbackHost(string host)
        => host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
           || host.Equals("127.0.0.1", StringComparison.Ordinal)
           || host.Equals("::1", StringComparison.Ordinal)
           || host.Equals("[::1]", StringComparison.Ordinal);
}
