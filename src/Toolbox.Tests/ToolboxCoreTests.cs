using Toolbox.Core.Auth;
using Toolbox.Core.Common;
using Toolbox.Core.Connection;
using Toolbox.Core.Security;
using Xunit;

namespace Toolbox.Tests;

public sealed class ToolboxCoreTests
{
    [Fact]
    public void DpapiProtector_RoundTripsSecret_OnWindows()
    {
        if (!OperatingSystem.IsWindows()) return;
        var protector = new DpapiSecretProtector();
        var encrypted = protector.Protect("super-secret-value-123!@#");
        Assert.StartsWith("dpapi:", encrypted);
        Assert.DoesNotContain("super-secret", encrypted);
        Assert.Equal("super-secret-value-123!@#", protector.Unprotect(encrypted));
    }

    [Fact]
    public void CloudProfile_DetectsChinaAndGlobalAndUsGov()
    {
        Assert.Equal("china", CloudProfile.DetectFromUrl("https://org1.crm.dynamics.cn").Key);
        Assert.Equal("https://api.powerautomate.cn", CloudProfile.DetectFromUrl("https://org1.crm.dynamics.cn").PowerAutomateApiBase);
        Assert.Equal("global", CloudProfile.DetectFromUrl("https://org1.crm.dynamics.com").Key);
        Assert.Equal("usgov-high", CloudProfile.DetectFromUrl("https://org1.crm.microsoftdynamics.us").Key);
        Assert.False(CloudProfile.IsLikelyOnlineUrl("https://crm.corp.local/Contoso"));
        Assert.True(CloudProfile.IsLikelyOnlineUrl("https://org1.crm.dynamics.cn"));
    }

    [Fact]
    public void ConnectionSpec_PreservesOnPremOrgPath_AndStripsApiSuffix()
    {
        var spec = ConnectionSpec.Create(
            auth: "ad",
            url: "https://crm.corp.local:5555/Contoso/api/data/v9.0/WhoAmI",
            useDefaultCredentials: true,
            trustSelfSignedCert: true);

        Assert.True(spec.IsOnPremises);
        Assert.Equal("https://crm.corp.local:5555/Contoso", spec.OrgUrl);
        Assert.True(spec.UseDefaultCredentials);
        Assert.True(spec.TrustSelfSignedCert);
    }

    [Fact]
    public void ConnectionSpec_DetectsConnStringRoutes_AndRedactsSecrets()
    {
        var adConn = "AuthType=AD;Url=https://crm.corp.local/OrgA;Domain=CORP;Username=alice;Password=\"p;ass123\"";
        var spec = ConnectionSpec.Create(auth: "connstring", connString: adConn);
        Assert.Equal(ConnStringRoute.OnPremisesAd, spec.ConnStringRoute);
        Assert.True(spec.IsOnPremises);
        Assert.Equal("https://crm.corp.local/OrgA", spec.OrgUrl);

        var redacted = ConnectionSpec.RedactConnectionString(adConn);
        Assert.DoesNotContain("p;ass123", redacted);
        Assert.Contains("Password=***", redacted);
    }

    [Fact]
    public void MsalTokenBroker_ResolvesMultiAudienceScopes_ForChinaAndGlobal()
    {
        var cnSpec = ConnectionSpec.Create(
            auth: "interactive",
            url: "https://myorg.crm.dynamics.cn",
            cloud: "auto",
            appOverrides: new Dictionary<string, string> { ["powerautomate"] = "custom-pa-app-id" });

        Assert.Equal(["https://myorg.crm.dynamics.cn/user_impersonation"], MsalTokenBroker.ResolveScopes(cnSpec, "dataverse", isAppOnly: false));
        Assert.Equal(["https://myorg.crm.dynamics.cn/.default"], MsalTokenBroker.ResolveScopes(cnSpec, "dataverse", isAppOnly: true));
        Assert.Equal(["https://myorg.crm.dynamics.cn/api/mcp/mcp.tools"], MsalTokenBroker.ResolveScopes(cnSpec, "mcp", isAppOnly: false));
        Assert.Equal(["https://service.powerautomate.cn/.default"], MsalTokenBroker.ResolveScopes(cnSpec, "powerautomate", isAppOnly: false));
        Assert.Equal("custom-pa-app-id", MsalTokenBroker.ResolveClientId(cnSpec, "powerautomate"));
        Assert.Equal(MsalTokenBroker.KnownPublicClientId, MsalTokenBroker.ResolveClientId(cnSpec, "dataverse"));
    }

    [Fact]
    public void ConnectionProfileStore_RespectsPersistSecretsToggle()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "pptb-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var store = new ConnectionProfileStore(tempDir);
            var msal = new MsalTokenBroker(tempDir);
            using var mgr = new ConnectionManager(store, msal);

            // 1. Persisted profile encrypts secrets via DPAPI
            var persisted = mgr.SaveProfile(
                new ConnectionProfile
                {
                    Id = "p1",
                    Name = "CN UAT",
                    OrgUrl = "https://uat.crm.dynamics.cn",
                    AuthMode = "clientsecret",
                    ClientId = "app-1",
                    TenantId = "tenant-1",
                    PersistSecrets = true
                },
                new ConnectionSecrets(ClientSecret: "top-secret-999"));

            Assert.True(persisted.HasSavedSecrets);
            var rawJson = File.ReadAllText(Path.Combine(tempDir, "connections.json"));
            Assert.DoesNotContain("top-secret-999", rawJson);
            Assert.Contains("dpapi:", rawJson);

            var builtSpec = mgr.BuildSpec(store.Get("p1")!);
            Assert.Equal("top-secret-999", builtSpec.ClientSecret);

            // 2. Session-only profile keeps secrets ONLY in memory, never on disk
            var sessionOnly = mgr.SaveProfile(
                new ConnectionProfile
                {
                    Id = "p2",
                    Name = "Temp OP",
                    OrgUrl = "https://crm.local/Test",
                    AuthMode = "ad",
                    Username = "bob",
                    Domain = "CORP",
                    PersistSecrets = false
                },
                new ConnectionSecrets(Password: "mem-only-pass"));

            Assert.True(sessionOnly.HasSavedSecrets);
            var rawJson2 = File.ReadAllText(Path.Combine(tempDir, "connections.json"));
            Assert.DoesNotContain("mem-only-pass", rawJson2);
            Assert.Null(store.Get("p2")!.EncryptedSecrets);

            var memSpec = mgr.BuildSpec(store.Get("p2")!);
            Assert.Equal("mem-only-pass", memSpec.Password);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true);
        }
    }

    [Fact]
    public void CertificateAuthMode_ValidatesRequiredFields()
    {
        Assert.Throws<UsageException>(() => ConnectionSpec.Create(
            auth: "certificate",
            url: "https://org.crm.dynamics.com",
            clientId: "app-1",
            tenantId: "t-1"));

        var valid = ConnectionSpec.Create(
            auth: "certificate",
            url: "https://org.crm.dynamics.com",
            clientId: "app-1",
            tenantId: "t-1",
            certificateThumbprint: "AABBCCDD");
        Assert.Equal(AuthMode.Certificate, valid.AuthMode);
    }
}
