using Microsoft.AspNetCore.Http;
using SolSync.Web;
using Xunit;

namespace SolSync.Tests;

public sealed class OriginGuardTests
{
    [Theory]
    [InlineData("http://localhost:3475", true)]
    [InlineData("http://127.0.0.1:3475", true)]
    [InlineData("http://localhost:3476", false)]
    [InlineData("https://evil.example.com", false)]
    [InlineData("http://192.168.1.10:3475", false)]
    public void IsAllowedLocalOrigin_ChecksOriginHeader(string origin, bool expected)
    {
        var ctx = new DefaultHttpContext();
        ctx.Request.Headers.Origin = origin;

        Assert.Equal(expected, OriginGuard.IsAllowedLocalOrigin(ctx.Request, 3475));
    }

    [Fact]
    public void IsAllowedLocalOrigin_RejectsCrossSiteSecFetchSite()
    {
        var ctx = new DefaultHttpContext();
        ctx.Request.Headers["Sec-Fetch-Site"] = "cross-site";
        ctx.Request.Headers.Origin = "http://localhost:3475";

        Assert.False(OriginGuard.IsAllowedLocalOrigin(ctx.Request, 3475));
    }

    [Fact]
    public void LaunchOptions_ParsesDefaultPortAndFlags()
    {
        var opts = LaunchOptions.Parse(["--port", "3475", "--no-open"]);
        Assert.Equal(3475, opts.Port);
        Assert.False(opts.OpenBrowser);
        Assert.False(opts.Help);
    }
}
