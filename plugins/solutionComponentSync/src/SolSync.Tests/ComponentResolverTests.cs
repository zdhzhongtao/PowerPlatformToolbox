using System.Net;
using System.Text;
using System.Text.Json;
using SolSync.Core.Connection;
using SolSync.Core.Dataverse;
using SolSync.Core.Diff;
using Xunit;

namespace SolSync.Tests;

public sealed class ComponentResolverTests
{
    [Fact]
    public async Task ComponentResolver_ChunksLargeIdListsToAvoidUriTooLong()
    {
        var api = new FakeDataverseApi();
        var ids = Enumerable.Range(0, 60).Select(_ => Guid.NewGuid()).ToList();

        var wfJson = JsonSerializer.Serialize(ids.Select((id, i) => new
        {
            workflowid = id,
            name = $"Flow_{i}",
            category = 5,
            primaryentity = "account"
        }));
        using var doc = JsonDocument.Parse(wfJson);
        api.RegisterCollection("workflows", doc.RootElement.EnumerateArray().Select(e => e.Clone()).ToList());

        var resolver = new ComponentResolver(api, batchSize: 25);
        var (resolved, warnings) = await resolver.ResolveBatchAsync(
            ids.Select(id => (ComponentTypes.Workflow, id)),
            new Dictionary<int, ComponentDefinitionInfo>(),
            []);

        Assert.Empty(warnings);
        Assert.Equal(60, resolved.Count);
        // 60 个 ID 按每批 25 分片 → 精确发出 3 次请求（25 + 25 + 10）
        Assert.Equal(3, api.RequestedUrls.Count);
        Assert.All(resolved.Values, r => Assert.True(r.Resolved));
    }

    [Fact]
    public async Task ComponentResolver_ResolvesAppActionDetailsAndDegradesGracefullyOn404()
    {
        var api = new FakeDataverseApi();
        var accountId = Guid.NewGuid();
        var actionId = Guid.NewGuid();
        var attrId = Guid.NewGuid();

        var appActionJson = JsonSerializer.Serialize(new[]
        {
            new
            {
                appactionid = actionId,
                name = "contoso_ExportPdf",
                label = "导出 PDF",
                contextentity = "account",
                appmoduleuniqueid = "contoso_SalesHub",
                location = 0
            }
        });
        using var doc = JsonDocument.Parse(appActionJson);
        api.RegisterCollection("appactions", doc.RootElement.EnumerateArray().Select(e => e.Clone()).ToList());

        // 模拟 OP 本地版缺少 attributes 虚拟表返回 404
        api.FailEntitySet("attributes");

        var dynDefs = new Dictionary<int, ComponentDefinitionInfo>
        {
            [10042] = new(10042, "App Action", "appaction")
        };
        var entityDefs = new List<EntityMetadataInfo>
        {
            new(accountId, "account", "Account", "客户", 1, "accounts")
        };

        var resolver = new ComponentResolver(api);
        var (resolved, warnings) = await resolver.ResolveBatchAsync(
            [(10042, actionId), (ComponentTypes.Attribute, attrId)],
            dynDefs,
            entityDefs);

        // appaction 完整解析出 label、name、所属实体、所属 App
        var act = resolved[(10042, actionId)];
        Assert.True(act.Resolved);
        Assert.Contains("导出 PDF", act.DisplayName);
        Assert.Contains("contoso_ExportPdf", act.DisplayName);
        Assert.Contains("account", act.ExtraDetail);
        Assert.Contains("contoso_SalesHub", act.ExtraDetail);
        Assert.Equal(accountId, act.ParentEntityMetadataId);

        // OP 404 优雅降级为 类型名 + GUID，不抛异常
        var attr = resolved[(ComponentTypes.Attribute, attrId)];
        Assert.False(attr.Resolved);
        Assert.Contains(attrId.ToString("D"), attr.DisplayName);
        Assert.Single(warnings);
    }

    [Fact]
    public async Task WebApiClient_ProbesDownToV82AndFallsBackSilentlyWhenComponentDefinitions404()
    {
        var handler = new StubHttpHandler(req =>
        {
            var path = req.RequestUri!.AbsolutePath;
            if (path.Contains("/api/data/v9.2/") || path.Contains("/api/data/v9.1/") || path.Contains("/api/data/v9.0/"))
                return new HttpResponseMessage(HttpStatusCode.NotFound);

            if (path.EndsWith("/api/data/v8.2/WhoAmI", StringComparison.OrdinalIgnoreCase))
            {
                var body = JsonSerializer.Serialize(new { UserId = Guid.NewGuid(), OrganizationId = Guid.NewGuid() });
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
            }

            if (path.Contains("solutioncomponentdefinitions", StringComparison.OrdinalIgnoreCase))
                return new HttpResponseMessage(HttpStatusCode.NotFound);

            if (path.Contains("solutioncomponents", StringComparison.OrdinalIgnoreCase))
            {
                // 校验 v8.2 不会查询 rootcomponentbehavior / ismetadata
                Assert.DoesNotContain("rootcomponentbehavior", req.RequestUri.Query);
                Assert.DoesNotContain("ismetadata", req.RequestUri.Query);
                var body = JsonSerializer.Serialize(new { value = Array.Empty<object>() });
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
            }

            return new HttpResponseMessage(HttpStatusCode.NotFound);
        });

        var spec = ConnectionSpec.Create(auth: "ad", url: "https://crm.corp.local/Contoso", useDefaultCredentials: true);
        using var http = new HttpClient(handler);
        using var client = new WebApiDataverseClient(spec, http, ownsHttpClient: false);

        var info = await client.ConnectAndProbeAsync();
        Assert.Equal("v8.2", info.ApiVersion);
        Assert.False(info.SupportsComponentDefinitions);
        Assert.False(info.SupportsRootComponentBehavior);
        Assert.False(info.SupportsDoNotIncludeSubcomponents);

        // OP 404 时静默返回空列表
        var defs = await client.GetComponentDefinitionsAsync();
        Assert.Empty(defs);

        var comps = await client.GetSolutionComponentsAsync(Guid.NewGuid());
        Assert.Empty(comps);
    }

    [Fact]
    public async Task WebApiClient_SolutionComponents_UsesGuidPropertyAndCachesFallbackOnOp400()
    {
        var compId = Guid.NewGuid();
        var objId = Guid.NewGuid();
        var rootCompId = Guid.NewGuid();
        var solutionCompRequests = new List<string>();

        var handler = new StubHttpHandler(req =>
        {
            var url = req.RequestUri!.ToString();
            if (url.Contains("solutioncomponents", StringComparison.OrdinalIgnoreCase))
            {
                solutionCompRequests.Add(url);
                // 绝不应出现错误的 lookup 命名 _rootsolutioncomponentid_value
                Assert.DoesNotContain("_rootsolutioncomponentid_value", url, StringComparison.OrdinalIgnoreCase);

                // 模拟 OP v9.1 缺少 ismetadata 列时返回 400，但支持 rootcomponentbehavior + rootsolutioncomponentid
                if (url.Contains("ismetadata", StringComparison.OrdinalIgnoreCase))
                {
                    var err = JsonSerializer.Serialize(new
                    {
                        error = new { code = "0x0", message = "Could not find a property named 'ismetadata' on type 'Microsoft.Dynamics.CRM.solutioncomponent'." }
                    });
                    return new HttpResponseMessage(HttpStatusCode.BadRequest)
                    {
                        Content = new StringContent(err, Encoding.UTF8, "application/json")
                    };
                }

                var ok = JsonSerializer.Serialize(new
                {
                    value = new[]
                    {
                        new
                        {
                            solutioncomponentid = compId,
                            objectid = objId,
                            componenttype = 1,
                            rootcomponentbehavior = 0,
                            rootsolutioncomponentid = rootCompId
                        }
                    }
                });
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(ok, Encoding.UTF8, "application/json")
                };
            }

            return new HttpResponseMessage(HttpStatusCode.NotFound);
        });

        var preloaded = new ConnectionInfo(
            OrgUrl: "http://crm.qa.local:5555/QFGNUAT",
            ApiVersion: "v9.1",
            EnvironmentType: "OnPremises",
            AuthModeLabel: "AD",
            CloudName: "On-Premises",
            UserId: Guid.NewGuid(),
            OrganizationId: Guid.NewGuid(),
            OrganizationName: "QFGNUAT",
            UserFullName: "Tester",
            UserDomainName: "CORP\\tester",
            SupportsComponentDefinitions: true,
            SupportsRootComponentBehavior: true,
            SupportsDoNotIncludeSubcomponents: true);

        var spec = ConnectionSpec.Create(auth: "ad", url: "http://crm.qa.local:5555/QFGNUAT", useDefaultCredentials: true);
        using var http = new HttpClient(handler);
        using var client = new WebApiDataverseClient(spec, http, ownsHttpClient: false, preloadedConnectionInfo: preloaded);

        var rows1 = await client.GetSolutionComponentsAsync(Guid.NewGuid());
        var row = Assert.Single(rows1);
        Assert.Equal(compId, row.SolutionComponentId);
        Assert.Equal(objId, row.ObjectId);
        Assert.Equal(0, row.RootComponentBehavior);
        Assert.Equal(rootCompId, row.RootSolutionComponentId);

        // 第一次调用：首次带 ismetadata 返回 400，降级到不含 ismetadata 后成功（共 2 次请求）
        Assert.Equal(2, solutionCompRequests.Count);

        // 第二次调用应命中缓存的 $select，直接 1 次请求成功
        var rows2 = await client.GetSolutionComponentsAsync(Guid.NewGuid());
        Assert.Single(rows2);
        Assert.Equal(3, solutionCompRequests.Count);
        Assert.DoesNotContain("ismetadata", solutionCompRequests[2], StringComparison.OrdinalIgnoreCase);
        Assert.Contains("rootsolutioncomponentid", solutionCompRequests[2], StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task ComponentResolver_ResolvesAttributeLabelLogicalNameAndTypeWithoutEntityLogicalName400()
    {
        var entityId = Guid.NewGuid();
        var attrByHintId = Guid.NewGuid();
        var attrByVirtualTableId = Guid.NewGuid();
        var api = new FakeDataverseApi();

        // 模拟 EntityDefinitions({entityId})/Attributes 返回真实 Label、LogicalName、SchemaName、AttributeType
        var metadataAttrsJson = JsonSerializer.Serialize(new object[]
        {
            new
            {
                MetadataId = attrByHintId,
                LogicalName = "fcp_emailnotification",
                SchemaName = "fcp_EmailNotification",
                AttributeType = "Boolean",
                DisplayName = new { UserLocalizedLabel = new { Label = "邮件通知" } }
            },
            new
            {
                MetadataId = attrByVirtualTableId,
                LogicalName = "fcp_approvalstatus",
                SchemaName = "fcp_ApprovalStatus",
                AttributeType = "Picklist",
                DisplayName = new { UserLocalizedLabel = new { Label = "审批状态" } }
            }
        });
        using (var doc = JsonDocument.Parse(metadataAttrsJson))
        {
            api.RegisterCollection(
                $"EntityDefinitions({entityId:D})/Attributes",
                doc.RootElement.EnumerateArray().Select(e => e.Clone()).ToList());
        }

        // 对未带 RootSolutionComponentId 的字段，attributes 虚拟表返回 entityid + logicalname（不含 entitylogicalname）
        var virtualAttrsJson = JsonSerializer.Serialize(new[]
        {
            new { attributeid = attrByVirtualTableId, logicalname = "fcp_approvalstatus", name = "fcp_approvalstatus", entityid = entityId }
        });
        using (var doc = JsonDocument.Parse(virtualAttrsJson))
        {
            api.RegisterCollection("attributes", doc.RootElement.EnumerateArray().Select(e => e.Clone()).ToList());
        }

        var entityDefs = new List<EntityMetadataInfo>
        {
            new(entityId, "fcp_preapproval", "fcp_Preapproval", "预审批申请", 10050, "fcp_preapprovals")
        };
        var parentHints = new Dictionary<(int, Guid), Guid>
        {
            [(ComponentTypes.Attribute, attrByHintId)] = entityId
        };

        var resolver = new ComponentResolver(api);
        var (resolved, warnings) = await resolver.ResolveBatchAsync(
            [(ComponentTypes.Attribute, attrByHintId), (ComponentTypes.Attribute, attrByVirtualTableId)],
            new Dictionary<int, ComponentDefinitionInfo>(),
            entityDefs,
            parentEntityHints: parentHints);

        Assert.Empty(warnings);
        // 绝不向 attributes 请求不存在的 entitylogicalname 字段
        Assert.All(api.RequestedUrls, u => Assert.DoesNotContain("entitylogicalname", u, StringComparison.OrdinalIgnoreCase));

        var r1 = resolved[(ComponentTypes.Attribute, attrByHintId)];
        Assert.True(r1.Resolved);
        Assert.Equal("邮件通知", r1.DisplayName);
        Assert.Equal("fcp_emailnotification", r1.SchemaName);
        Assert.Equal("预审批申请", r1.ParentEntityDisplayName);
        Assert.Equal("fcp_preapproval", r1.ParentEntityLogicalName);
        Assert.Contains("是/否 (Boolean)", r1.ExtraDetail);

        var r2 = resolved[(ComponentTypes.Attribute, attrByVirtualTableId)];
        Assert.True(r2.Resolved);
        Assert.Equal("审批状态", r2.DisplayName);
        Assert.Equal("fcp_approvalstatus", r2.SchemaName);
        Assert.Equal(entityId, r2.ParentEntityMetadataId);
        Assert.Contains("选项集 (Picklist)", r2.ExtraDetail);
    }

    [Fact]
    public async Task ComponentResolver_ResolvesCustomApiParamsAndRelationshipWithHumanLabels()
    {
        var entId = Guid.NewGuid();
        var customApiId = Guid.NewGuid();
        var paramId = Guid.NewGuid();
        var relId = Guid.NewGuid();
        var api = new FakeDataverseApi();

        var customApiJson = JsonSerializer.Serialize(new[]
        {
            new
            {
                customapiid = customApiId,
                displayname = "提交预审批申请",
                uniquename = "fcp_SubmitPreapprovalApplication",
                name = "SubmitPreapprovalApplication",
                boundentitylogicalname = "fcp_preapproval",
                bindingtype = 1,
                isfunction = false,
                isprivate = false
            }
        });
        using (var d = JsonDocument.Parse(customApiJson))
            api.RegisterCollection("customapis", d.RootElement.EnumerateArray().Select(e => e.Clone()).ToList());

        var paramJson = """
            [
              {
                "customapirequestparameterid": "__PID__",
                "displayname": "实体标识",
                "uniquename": "EntityId",
                "name": "EntityId",
                "type": 12,
                "isoptional": false,
                "_customapiid_value": "__APIID__",
                "_customapiid_value@OData.Community.Display.V1.FormattedValue": "SubmitPreapprovalApplication"
              }
            ]
            """.Replace("__PID__", paramId.ToString("D")).Replace("__APIID__", customApiId.ToString("D"));
        using (var d = JsonDocument.Parse(paramJson))
            api.RegisterCollection("customapirequestparameters", d.RootElement.EnumerateArray().Select(e => e.Clone()).ToList());

        var relJson = JsonSerializer.Serialize(new
        {
            MetadataId = relId,
            SchemaName = "fcp_account_preapproval",
            RelationshipType = "OneToManyRelationship",
            ReferencedEntity = "account",
            ReferencingEntity = "fcp_preapproval",
            ReferencingAttribute = "fcp_accountid"
        });
        using (var d = JsonDocument.Parse(relJson))
            api.RegisterSingle($"RelationshipDefinitions({relId:D})", d.RootElement.Clone());

        var dynDefs = new Dictionary<int, ComponentDefinitionInfo>
        {
            [10021] = new(10021, "customapi", "customapi"),
            [10022] = new(10022, "customapirequestparameter", "customapirequestparameter")
        };
        var entityDefs = new List<EntityMetadataInfo>
        {
            new(Guid.NewGuid(), "account", "Account", "客户", 1, "accounts"),
            new(entId, "fcp_preapproval", "fcp_Preapproval", "预审批申请", 10050, "fcp_preapprovals")
        };

        Assert.Equal("自定义 API (Custom API)", ComponentTypes.GetTypeName(10021, dynDefs));
        Assert.Equal("自定义 API 请求参数 (Custom API Request Parameter)", ComponentTypes.GetTypeName(10022, dynDefs));

        var resolver = new ComponentResolver(api);
        var (resolved, warnings) = await resolver.ResolveBatchAsync(
            [(10021, customApiId), (10022, paramId), (ComponentTypes.EntityRelationship, relId)],
            dynDefs,
            entityDefs);

        Assert.Empty(warnings);

        var ca = resolved[(10021, customApiId)];
        Assert.Equal("提交预审批申请", ca.DisplayName);
        Assert.Equal("fcp_SubmitPreapprovalApplication", ca.SchemaName);
        Assert.Equal("预审批申请", ca.ParentEntityDisplayName);
        Assert.Contains("动作 (Action)", ca.ExtraDetail);
        Assert.Contains("实体 Entity (1)", ca.ExtraDetail);

        var p = resolved[(10022, paramId)];
        Assert.Equal("实体标识", p.DisplayName);
        Assert.Equal("EntityId", p.SchemaName);
        Assert.Contains("SubmitPreapprovalApplication", p.ExtraDetail);
        Assert.Contains("唯一标识 Guid (12)", p.ExtraDetail);
        Assert.Contains("必填", p.ExtraDetail);

        var rel = resolved[(ComponentTypes.EntityRelationship, relId)];
        Assert.Equal("fcp_account_preapproval", rel.DisplayName);
        Assert.Contains("客户 (account)", rel.ExtraDetail);
        Assert.Contains("预审批申请 (fcp_preapproval)", rel.ExtraDetail);
        Assert.Contains("fcp_accountid", rel.ExtraDetail);
    }
}

internal sealed class StubHttpHandler(Func<HttpRequestMessage, HttpResponseMessage> responder) : HttpMessageHandler
{
    public List<(HttpMethod Method, string Url, string? Body)> Requests { get; } = [];

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var body = request.Content is not null ? await request.Content.ReadAsStringAsync(cancellationToken) : null;
        Requests.Add((request.Method, request.RequestUri!.ToString(), body));
        return responder(request);
    }
}
