using SolSync.Core.Dataverse;
using Xunit;

namespace SolSync.Tests;

public sealed class SolutionIdentifierParserTests
{
    private static readonly Guid SampleId = Guid.Parse("a1b2c3d4-e5f6-4789-abcd-1234567890ef");

    [Theory]
    [InlineData("https://make.powerapps.com/environments/Default-12345/solutions/a1b2c3d4-e5f6-4789-abcd-1234567890ef", "MakerPortal")]
    [InlineData("https://make.powerapps.com/environments/Default-12345/solutions/a1b2c3d4-e5f6-4789-abcd-1234567890ef/objects?source=solution", "MakerPortal")]
    [InlineData("https://make.powerapps.cn/environments/Default-cn/solutions/a1b2c3d4-e5f6-4789-abcd-1234567890ef", "MakerPortalChina")]
    [InlineData("https://make.preview.powerapps.com/environments/env1/solutions/a1b2c3d4-e5f6-4789-abcd-1234567890ef/entities", "MakerPortal")]
    [InlineData("https://make.powerautomate.cn/environments/env-cn/solutions/a1b2c3d4-e5f6-4789-abcd-1234567890ef", "MakerPortalChina")]
    [InlineData("https://crm.corp.local/Contoso/tools/solution/edit.aspx?id=%7ba1b2c3d4-e5f6-4789-abcd-1234567890ef%7d", "ClassicEditAspx")]
    [InlineData("http://10.0.0.10:5555/Contoso/tools/solution/edit.aspx?id={a1b2c3d4-e5f6-4789-abcd-1234567890ef}", "ClassicEditAspx")]
    [InlineData("https://myorg.crm.dynamics.com/main.aspx?etn=solution&pagetype=entityrecord&extraqs=id%3d%7ba1b2c3d4-e5f6-4789-abcd-1234567890ef%7d%26etc%3d7100", "ClassicMainExtraQs")]
    [InlineData("https://myorg.crm.dynamics.com/main.aspx?extraqs=id%253d%257ba1b2c3d4-e5f6-4789-abcd-1234567890ef%257d", "ClassicMainExtraQs")]
    [InlineData("https://myorg.crm.dynamics.cn/api/data/v9.2/solutions(a1b2c3d4-e5f6-4789-abcd-1234567890ef)", "WebApiUrl")]
    [InlineData("a1b2c3d4-e5f6-4789-abcd-1234567890ef", "BareGuid")]
    [InlineData("{A1B2C3D4-E5F6-4789-ABCD-1234567890EF}", "BareGuid")]
    public void TryParse_ExtractsGuidAcrossAllSupportedUrlAndGuidFormats(string input, string expectedPattern)
    {
        var ok = SolutionIdentifierParser.TryParse(input, out var parsed, out var err);

        Assert.True(ok, err);
        Assert.NotNull(parsed);
        Assert.Equal(SolutionIdentifierKind.Guid, parsed!.Kind);
        Assert.Equal(SampleId, parsed.SolutionId);
        Assert.Equal(expectedPattern, parsed.SourcePattern);
    }

    [Fact]
    public void TryParse_PlainUniqueName_ReturnsUniqueNameKind()
    {
        var ok = SolutionIdentifierParser.TryParse("Contoso_Full_Release", out var parsed, out var err);

        Assert.True(ok, err);
        Assert.NotNull(parsed);
        Assert.Equal(SolutionIdentifierKind.UniqueName, parsed!.Kind);
        Assert.Equal("Contoso_Full_Release", parsed.Name);
        Assert.Null(parsed.SolutionId);
    }

    [Fact]
    public void TryParse_UrlWithoutSolutionGuid_FailsWithHelpfulError()
    {
        var ok = SolutionIdentifierParser.TryParse("https://make.powerapps.com/environments/Default-123/home", out var parsed, out var err);

        Assert.False(ok);
        Assert.Null(parsed);
        Assert.NotNull(err);
        Assert.Contains("GUID", err);
    }

    [Fact]
    public void SplitBatchInput_HandlesMixedUrlsGuidsAndNames()
    {
        var batch = """
            https://make.powerapps.cn/environments/env1/solutions/a1b2c3d4-e5f6-4789-abcd-1234567890ef
            Contoso_Sales_Sub, Contoso_Service_Sub; {a1b2c3d4-e5f6-4789-abcd-1234567890ef}
            https://crm.corp.local/Contoso/tools/solution/edit.aspx?id=%7ba1b2c3d4-e5f6-4789-abcd-1234567890ef%7d
            """;

        var tokens = SolutionIdentifierParser.SplitBatchInput(batch);
        Assert.Equal(5, tokens.Count);
        Assert.StartsWith("https://make.powerapps.cn/", tokens[0]);
        Assert.Equal("Contoso_Sales_Sub", tokens[1]);
        Assert.Equal("Contoso_Service_Sub", tokens[2]);
        Assert.Equal("{a1b2c3d4-e5f6-4789-abcd-1234567890ef}", tokens[3]);
        Assert.StartsWith("https://crm.corp.local/Contoso/", tokens[4]);
    }
}
