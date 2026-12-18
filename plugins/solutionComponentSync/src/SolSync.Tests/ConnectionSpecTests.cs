using SolSync.Core.Common;
using SolSync.Core.Connection;
using Xunit;

namespace SolSync.Tests;

public sealed class ConnectionSpecTests
{
    [Fact]
    public void Online_Urls_DetectCloudAndNormalizeToRoot()
    {
        var globalSpec = ConnectionSpec.Create(
            auth: "interactive",
            url: "https://contoso.crm.dynamics.com/main.aspx?pagetype=entitylist");

        Assert.Equal("https://contoso.crm.dynamics.com", globalSpec.OrgUrl);
        Assert.False(globalSpec.IsOnPremises);
        Assert.Equal("Online", globalSpec.EnvironmentType);
        Assert.Equal(CloudProfile.Global.AuthorityHost, globalSpec.Cloud.AuthorityHost);

        var chinaSpec = ConnectionSpec.Create(
            auth: "interactive",
            url: "https://contoso-cn.crm.dynamics.cn/");

        Assert.Equal("https://contoso-cn.crm.dynamics.cn", chinaSpec.OrgUrl);
        Assert.Equal(CloudProfile.China21Vianet.AuthorityHost, chinaSpec.Cloud.AuthorityHost);
    }

    [Theory]
    [InlineData("https://crm.corp.local/Contoso", "https://crm.corp.local/Contoso")]
    [InlineData("https://crm.corp.local/Contoso/", "https://crm.corp.local/Contoso")]
    [InlineData("http://10.0.0.10:5555/Contoso", "http://10.0.0.10:5555/Contoso")]
    [InlineData("http://10.0.0.10:5555/Contoso/main.aspx?etn=account", "http://10.0.0.10:5555/Contoso")]
    [InlineData("https://crm.corp.local/Contoso/api/data/v9.1/WhoAmI", "https://crm.corp.local/Contoso")]
    public void OnPremises_Ad_PreservesOrganizationPath(string inputUrl, string expectedOrgUrl)
    {
        var spec = ConnectionSpec.Create(
            auth: "ad",
            url: inputUrl,
            useDefaultCredentials: true,
            trustSelfSignedCert: true);

        Assert.Equal(expectedOrgUrl, spec.OrgUrl);
        Assert.True(spec.IsOnPremises);
        Assert.Equal("OnPremises", spec.EnvironmentType);
        Assert.True(spec.UseDefaultCredentials);
        Assert.True(spec.TrustSelfSignedCert);
    }

    [Fact]
    public void ConnString_RoutesOnlineAndOnPremisesCorrectly()
    {
        var onlineSpec = ConnectionSpec.Create(
            auth: "connstring",
            connString: "AuthType=ClientSecret;Url=https://myorg.crm.dynamics.com;ClientId=11111111-1111-1111-1111-111111111111;ClientSecret=SuperSecret12345");
        Assert.Equal(ConnStringRoute.OnlineServiceClient, onlineSpec.ConnStringRoute);
        Assert.False(onlineSpec.IsOnPremises);

        var opAdSpec = ConnectionSpec.Create(
            auth: "connstring",
            connString: "AuthType=AD;Url=https://crm.corp.local/Contoso;Domain=CORP;Username=alice;Password=MyPass!99");
        Assert.Equal(ConnStringRoute.OnPremisesAd, opAdSpec.ConnStringRoute);
        Assert.True(opAdSpec.IsOnPremises);
        Assert.Equal("https://crm.corp.local/Contoso", opAdSpec.OrgUrl);
        Assert.Equal("CORP", opAdSpec.Domain);
        Assert.False(opAdSpec.UseDefaultCredentials);

        var opImplicitAd = ConnectionSpec.Create(
            auth: "connstring",
            connString: "Url=http://10.0.0.10:5555/SalesOrg;IntegratedSecurity=true");
        Assert.Equal(ConnStringRoute.OnPremisesAd, opImplicitAd.ConnStringRoute);
        Assert.True(opImplicitAd.UseDefaultCredentials);
        Assert.Equal("http://10.0.0.10:5555/SalesOrg", opImplicitAd.OrgUrl);

        var opIfdSpec = ConnectionSpec.Create(
            auth: "connstring",
            connString: "AuthType=IFD;Url=https://org.corp.com;Authority=https://adfs.corp.com/adfs;ClientId=abc;Username=alice;Password=pwd");
        Assert.Equal(ConnStringRoute.OnPremisesIfd, opIfdSpec.ConnStringRoute);
        Assert.True(opIfdSpec.IsOnPremises);
    }

    [Fact]
    public void RedactConnectionString_MasksAllSensitiveKeysIncludingQuotedSemicolons()
    {
        var raw = "AuthType=ClientSecret;Url=https://org.crm.dynamics.com;ClientSecret=\"Abc;Def#99\";Password=TopSecret42;AccessToken=eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9";
        var redacted = ConnectionSpec.RedactConnectionString(raw);

        Assert.DoesNotContain("Abc;Def#99", redacted);
        Assert.DoesNotContain("TopSecret42", redacted);
        Assert.DoesNotContain("eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9", redacted);
        Assert.Contains("Url=https://org.crm.dynamics.com", redacted);
        Assert.Contains("***99", redacted);
        Assert.Contains("***42", redacted);
    }

    [Fact]
    public void ClientSecret_WithoutTenant_ThrowsUsageException()
    {
        Assert.Throws<UsageException>(() => ConnectionSpec.Create(
            auth: "clientsecret",
            url: "https://org.crm.dynamics.com",
            clientId: "11111111-1111-1111-1111-111111111111",
            clientSecret: "secret-value"));
    }
}
