using System.Net;
using System.Text.Json;
using SolSync.Core.Common;
using SolSync.Core.Dataverse;

namespace SolSync.Core.Diff;

/// <summary>
/// 组件可读名称批量解析器：
/// - 按 componenttype 分组并自动分片（每批默认 25 个 ID），避免触发 HTTP 414 URI Too Long
/// - 优先返回人工可读 DisplayName (Label) + LogicalName/SchemaName + 所属表 (Label + LogicalName) + 枚举标签（含枚举值）
/// - Attribute (2) / EntityKey (14) 结合 RootSolutionComponentId 与 EntityDefinitions 元数据接口拉取真实 Label 与字段类型，彻底避免 attributes.entitylogicalname 400 降级
/// - EntityRelationship (10) 优先调用 RelationshipDefinitions 获取完整 1:N / N:N 关系与关联实体
/// - 专门优化 Online Command 按钮（appaction*）、Custom API（customapi*）、Flow、WebResource、表单、视图、插件、连接引用、环境变量等
/// - 任何类型解析失败（例如 OP 缺失虚拟表或权限不足）均优雅降级为「类型名 + GUID」，不阻塞主流程
/// </summary>
public sealed class ComponentResolver
{
    public const int DefaultBatchSize = 25;

    private readonly IDataverseApi _api;
    private readonly int _batchSize;

    public ComponentResolver(IDataverseApi api, int batchSize = DefaultBatchSize)
    {
        _api = api;
        _batchSize = Math.Clamp(batchSize, 1, 50);
    }

    public async Task<(IReadOnlyDictionary<(int ComponentType, Guid ObjectId), ResolvedComponentInfo> Resolved, IReadOnlyList<string> Warnings)>
        ResolveBatchAsync(
            IEnumerable<(int ComponentType, Guid ObjectId)> items,
            IReadOnlyDictionary<int, ComponentDefinitionInfo> dynamicDefs,
            IReadOnlyList<EntityMetadataInfo> entityDefs,
            CancellationToken ct = default,
            IReadOnlyDictionary<(int ComponentType, Guid ObjectId), Guid>? parentEntityHints = null)
    {
        var result = new Dictionary<(int, Guid), ResolvedComponentInfo>();
        var warnings = new List<string>();
        var hints = parentEntityHints ?? new Dictionary<(int, Guid), Guid>();

        var entityById = entityDefs.ToDictionary(e => e.MetadataId);
        var entityByLogical = new Dictionary<string, EntityMetadataInfo>(StringComparer.OrdinalIgnoreCase);
        var entityByOtc = new Dictionary<int, EntityMetadataInfo>();
        foreach (var e in entityDefs)
        {
            entityByLogical[e.LogicalName] = e;
            if (e.ObjectTypeCode is { } otc)
                entityByOtc[otc] = e;
        }

        var grouped = items
            .Distinct()
            .GroupBy(x => x.ComponentType);

        foreach (var group in grouped)
        {
            var compType = group.Key;
            var ids = group.Select(x => x.ObjectId).Distinct().ToList();
            var logicalName = ComponentTypes.GetLogicalName(compType, dynamicDefs);
            var typeName = ComponentTypes.GetTypeName(compType, dynamicDefs);

            try
            {
                await ResolveTypeGroupAsync(
                    compType,
                    logicalName,
                    typeName,
                    ids,
                    entityById,
                    entityByLogical,
                    entityByOtc,
                    hints,
                    result,
                    ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                warnings.Add($"组件类型 {typeName} 名称解析已降级：{ex.Message}");
            }

            // 未解析到的条目全部兜底降级为「类型名 + GUID」
            foreach (var id in ids)
            {
                if (!result.ContainsKey((compType, id)))
                {
                    result[(compType, id)] = new ResolvedComponentInfo(
                        ObjectId: id,
                        ComponentType: compType,
                        DisplayName: $"{typeName} ({id:D})",
                        SchemaName: null,
                        Resolved: false);
                }
            }
        }

        return (result, warnings);
    }

    private async Task ResolveTypeGroupAsync(
        int compType,
        string? logicalName,
        string typeName,
        List<Guid> ids,
        Dictionary<Guid, EntityMetadataInfo> entityById,
        Dictionary<string, EntityMetadataInfo> entityByLogical,
        Dictionary<int, EntityMetadataInfo> entityByOtc,
        IReadOnlyDictionary<(int ComponentType, Guid ObjectId), Guid> parentEntityHints,
        Dictionary<(int, Guid), ResolvedComponentInfo> result,
        CancellationToken ct)
    {
        // 1. 实体：直接从已缓存的 EntityDefinitions 解析，零额外网络请求
        if (compType == ComponentTypes.Entity)
        {
            foreach (var id in ids)
            {
                if (entityById.TryGetValue(id, out var ent))
                {
                    var label = string.IsNullOrWhiteSpace(ent.DisplayName)
                        ? ent.LogicalName
                        : $"{ent.DisplayName} ({ent.LogicalName})";
                    var extraParts = new List<string>();
                    if (!string.IsNullOrWhiteSpace(ent.SchemaName) && !ent.SchemaName.Equals(ent.LogicalName, StringComparison.Ordinal))
                        extraParts.Add($"SchemaName: {ent.SchemaName}");
                    if (ent.ObjectTypeCode is { } otc)
                        extraParts.Add($"OTC: {otc}");

                    result[(compType, id)] = new ResolvedComponentInfo(
                        ObjectId: id,
                        ComponentType: compType,
                        DisplayName: label,
                        SchemaName: ent.LogicalName,
                        ParentEntityMetadataId: ent.MetadataId,
                        ParentEntityLogicalName: ent.LogicalName,
                        ParentEntityDisplayName: ent.DisplayName,
                        ExtraDetail: extraParts.Count > 0 ? string.Join(" · ", extraParts) : null);
                }
            }
            return;
        }

        // 2. Online 新版 Command 按钮与常见动态组件专项解析
        if (logicalName?.Equals("appaction", StringComparison.OrdinalIgnoreCase) == true)
        {
            await ResolveAppActionsAsync(compType, ids, entityByLogical, result, ct);
            return;
        }

        if (logicalName?.Equals("appactionrule", StringComparison.OrdinalIgnoreCase) == true)
        {
            await ResolveSimpleEntityBatchAsync(
                compType, ids, "appactionrules", "appactionruleid",
                ["appactionruleid", "name", "uniquename", "description"],
                el =>
                {
                    var id = WebApiDataverseClient.GetGuid(el, "appactionruleid");
                    var name = WebApiDataverseClient.GetString(el, "name");
                    var unique = WebApiDataverseClient.GetString(el, "uniquename");
                    var disp = !string.IsNullOrWhiteSpace(name) ? name : unique ?? id.ToString("D");
                    return new ResolvedComponentInfo(id, compType, disp, unique ?? name, ExtraDetail: "Command 可见性/启用规则");
                },
                result, ct);
            return;
        }

        if (logicalName?.Equals("appactionset", StringComparison.OrdinalIgnoreCase) == true)
        {
            await ResolveSimpleEntityBatchAsync(
                compType, ids, "appactionsets", "appactionsetid",
                ["appactionsetid", "name"],
                el =>
                {
                    var id = WebApiDataverseClient.GetGuid(el, "appactionsetid");
                    var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                    return new ResolvedComponentInfo(id, compType, name, name, ExtraDetail: "Command 按钮集");
                },
                result, ct);
            return;
        }

        if (logicalName?.Equals("connectionreference", StringComparison.OrdinalIgnoreCase) == true)
        {
            await ResolveSimpleEntityBatchAsync(
                compType, ids, "connectionreferences", "connectionreferenceid",
                ["connectionreferenceid", "connectionreferencedisplayname", "connectionreferencelogicalname", "connectorid"],
                el =>
                {
                    var id = WebApiDataverseClient.GetGuid(el, "connectionreferenceid");
                    var disp = WebApiDataverseClient.GetString(el, "connectionreferencedisplayname");
                    var log = WebApiDataverseClient.GetString(el, "connectionreferencelogicalname");
                    var conn = WebApiDataverseClient.GetString(el, "connectorid");
                    var shortConn = ShortenConnectorId(conn);
                    return new ResolvedComponentInfo(
                        id, compType,
                        disp ?? log ?? id.ToString("D"),
                        log,
                        ExtraDetail: shortConn is null ? null : $"连接器: {shortConn}");
                },
                result, ct);
            return;
        }

        if (logicalName?.Equals("customapi", StringComparison.OrdinalIgnoreCase) == true)
        {
            await ResolveCustomApisAsync(compType, ids, entityByLogical, result, ct);
            return;
        }

        if (logicalName?.Equals("customapirequestparameter", StringComparison.OrdinalIgnoreCase) == true)
        {
            await ResolveCustomApiParametersAsync(
                compType, ids, "customapirequestparameters", "customapirequestparameterid",
                isRequestParam: true, entityByLogical, result, ct);
            return;
        }

        if (logicalName?.Equals("customapiresponseproperty", StringComparison.OrdinalIgnoreCase) == true)
        {
            await ResolveCustomApiParametersAsync(
                compType, ids, "customapiresponseproperties", "customapiresponsepropertyid",
                isRequestParam: false, entityByLogical, result, ct);
            return;
        }

        // 3. 标准静态组件类型批量解析
        switch (compType)
        {
            case ComponentTypes.Attribute:
                await ResolveAttributesAsync(compType, ids, entityById, entityByLogical, entityByOtc, parentEntityHints, result, ct);
                break;

            case ComponentTypes.EntityRelationship:
                await ResolveRelationshipsAsync(compType, ids, entityById, entityByLogical, entityByOtc, parentEntityHints, result, ct);
                break;

            case ComponentTypes.EntityKey:
                await ResolveEntityKeysAsync(compType, ids, entityById, parentEntityHints, result, ct);
                break;

            case ComponentTypes.OptionSet:
                foreach (var id in ids)
                {
                    var el = await _api.GetSingleAsync($"GlobalOptionSetDefinitions({id:D})?$select=MetadataId,Name,DisplayName,OptionSetType", ct);
                    if (el is not null)
                    {
                        var name = WebApiDataverseClient.GetString(el.Value, "Name") ?? id.ToString("D");
                        var label = WebApiDataverseClient.ExtractLocalizedLabel(el.Value, "DisplayName");
                        var osType = WebApiDataverseClient.GetString(el.Value, "OptionSetType");
                        var osTypeLabel = FormatOptionSetType(osType);
                        result[(compType, id)] = new ResolvedComponentInfo(
                            id, compType,
                            string.IsNullOrWhiteSpace(label) ? name : label,
                            name,
                            ExtraDetail: osTypeLabel is null ? null : $"选项集类型: {osTypeLabel}");
                    }
                }
                break;

            case ComponentTypes.Role:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "roles", "roleid", ["roleid", "name"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "roleid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        return new ResolvedComponentInfo(id, compType, name, null);
                    },
                    result, ct);
                break;

            case ComponentTypes.Form:
            case ComponentTypes.SystemForm:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "systemforms", "formid", ["formid", "name", "objecttypecode", "type", "formactivationstate"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "formid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        var otcStr = WebApiDataverseClient.GetString(el, "objecttypecode");
                        var otcInt = WebApiDataverseClient.GetInt(el, "objecttypecode");
                        var parent = TryFindEntity(otcStr, otcInt, entityByLogical, entityByOtc);

                        var detailParts = new List<string>();
                        var formType = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "type"),
                            WebApiDataverseClient.GetFormattedValue(el, "type"),
                            DescribeFormType);
                        if (!string.IsNullOrWhiteSpace(formType))
                            detailParts.Add($"表单类型: {formType}");

                        var actState = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "formactivationstate"),
                            WebApiDataverseClient.GetFormattedValue(el, "formactivationstate"),
                            v => v switch { 0 => "已停用", 1 => "已启用", _ => null });
                        if (!string.IsNullOrWhiteSpace(actState))
                            detailParts.Add($"状态: {actState}");

                        return new ResolvedComponentInfo(
                            id, compType, name, null,
                            ParentEntityMetadataId: parent?.MetadataId,
                            ParentEntityLogicalName: parent?.LogicalName ?? otcStr,
                            ParentEntityDisplayName: parent?.DisplayName,
                            ExtraDetail: detailParts.Count > 0 ? string.Join(" · ", detailParts) : null);
                    },
                    result, ct);
                break;

            case ComponentTypes.SavedQuery:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "savedqueries", "savedqueryid", ["savedqueryid", "name", "returnedtypecode", "querytype", "statecode"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "savedqueryid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        var rtcStr = WebApiDataverseClient.GetString(el, "returnedtypecode");
                        var rtcInt = WebApiDataverseClient.GetInt(el, "returnedtypecode");
                        var parent = TryFindEntity(rtcStr, rtcInt, entityByLogical, entityByOtc);

                        var detailParts = new List<string>();
                        var qType = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "querytype"),
                            WebApiDataverseClient.GetFormattedValue(el, "querytype"),
                            DescribeSavedQueryType);
                        if (!string.IsNullOrWhiteSpace(qType))
                            detailParts.Add($"视图类型: {qType}");

                        var state = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "statecode"),
                            WebApiDataverseClient.GetFormattedValue(el, "statecode"),
                            v => v switch { 0 => "已启用", 1 => "已停用", _ => null });
                        if (!string.IsNullOrWhiteSpace(state))
                            detailParts.Add($"状态: {state}");

                        return new ResolvedComponentInfo(
                            id, compType, name, null,
                            ParentEntityMetadataId: parent?.MetadataId,
                            ParentEntityLogicalName: parent?.LogicalName ?? rtcStr,
                            ParentEntityDisplayName: parent?.DisplayName,
                            ExtraDetail: detailParts.Count > 0 ? string.Join(" · ", detailParts) : null);
                    },
                    result, ct);
                break;

            case ComponentTypes.SavedQueryVisualization:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "savedqueryvisualizations", "savedqueryvisualizationid",
                    ["savedqueryvisualizationid", "name", "primaryentitytypecode"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "savedqueryvisualizationid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        var petcStr = WebApiDataverseClient.GetString(el, "primaryentitytypecode");
                        var petcInt = WebApiDataverseClient.GetInt(el, "primaryentitytypecode");
                        var parent = TryFindEntity(petcStr, petcInt, entityByLogical, entityByOtc);
                        return new ResolvedComponentInfo(
                            id, compType, name, null,
                            ParentEntityMetadataId: parent?.MetadataId,
                            ParentEntityLogicalName: parent?.LogicalName ?? petcStr,
                            ParentEntityDisplayName: parent?.DisplayName);
                    },
                    result, ct);
                break;

            case ComponentTypes.HierarchyRule:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "hierarchyrules", "hierarchyruleid",
                    ["hierarchyruleid", "name", "primaryentitylogicalname"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "hierarchyruleid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        var entLog = WebApiDataverseClient.GetString(el, "primaryentitylogicalname");
                        var parent = TryFindEntity(entLog, null, entityByLogical, entityByOtc);
                        return new ResolvedComponentInfo(
                            id, compType, name, null,
                            ParentEntityMetadataId: parent?.MetadataId,
                            ParentEntityLogicalName: parent?.LogicalName ?? entLog,
                            ParentEntityDisplayName: parent?.DisplayName);
                    },
                    result, ct);
                break;

            case ComponentTypes.Workflow:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "workflows", "workflowid",
                    ["workflowid", "name", "category", "primaryentity", "statecode", "uniquename"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "workflowid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        var unique = WebApiDataverseClient.GetString(el, "uniquename");

                        var detailParts = new List<string>();
                        var cat = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "category"),
                            WebApiDataverseClient.GetFormattedValue(el, "category"),
                            DescribeWorkflowCategory);
                        if (!string.IsNullOrWhiteSpace(cat))
                            detailParts.Add($"类别: {cat}");

                        var state = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "statecode"),
                            WebApiDataverseClient.GetFormattedValue(el, "statecode"),
                            v => v switch { 0 => "草稿", 1 => "已激活", 2 => "已暂停", _ => null });
                        if (!string.IsNullOrWhiteSpace(state))
                            detailParts.Add($"状态: {state}");

                        var ent = WebApiDataverseClient.GetString(el, "primaryentity");
                        EntityMetadataInfo? parent = null;
                        if (!string.IsNullOrWhiteSpace(ent) && !ent.Equals("none", StringComparison.OrdinalIgnoreCase))
                            parent = TryFindEntity(ent, null, entityByLogical, entityByOtc);

                        return new ResolvedComponentInfo(
                            id, compType, name, unique,
                            ParentEntityMetadataId: parent?.MetadataId,
                            ParentEntityLogicalName: parent?.LogicalName ?? (ent?.Equals("none", StringComparison.OrdinalIgnoreCase) == true ? null : ent),
                            ParentEntityDisplayName: parent?.DisplayName,
                            ExtraDetail: detailParts.Count > 0 ? string.Join(" · ", detailParts) : null);
                    },
                    result, ct);
                break;

            case ComponentTypes.Report:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "reports", "reportid",
                    ["reportid", "name", "filename", "reporttypecode"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "reportid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        var fileName = WebApiDataverseClient.GetString(el, "filename");
                        var rType = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "reporttypecode"),
                            WebApiDataverseClient.GetFormattedValue(el, "reporttypecode"),
                            v => v switch { 1 => "Reporting Services 报表", 2 => "其他报表", 3 => "链接报表", _ => null });
                        return new ResolvedComponentInfo(id, compType, name, fileName, ExtraDetail: rType is null ? null : $"报表类型: {rType}");
                    },
                    result, ct);
                break;

            case ComponentTypes.EmailTemplate:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "templates", "templateid",
                    ["templateid", "title", "templatetypecode"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "templateid");
                        var title = WebApiDataverseClient.GetString(el, "title") ?? id.ToString("D");
                        var ttcStr = WebApiDataverseClient.GetString(el, "templatetypecode");
                        var ttcInt = WebApiDataverseClient.GetInt(el, "templatetypecode");
                        var parent = TryFindEntity(ttcStr, ttcInt, entityByLogical, entityByOtc);
                        return new ResolvedComponentInfo(
                            id, compType, title, null,
                            ParentEntityMetadataId: parent?.MetadataId,
                            ParentEntityLogicalName: parent?.LogicalName ?? ttcStr,
                            ParentEntityDisplayName: parent?.DisplayName);
                    },
                    result, ct);
                break;

            case ComponentTypes.DuplicateRule:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "duplicaterules", "duplicateruleid",
                    ["duplicateruleid", "name", "baseentityname", "matchingentityname", "statecode"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "duplicateruleid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        var baseEnt = WebApiDataverseClient.GetString(el, "baseentityname");
                        var matchEnt = WebApiDataverseClient.GetString(el, "matchingentityname");
                        var parent = TryFindEntity(baseEnt, null, entityByLogical, entityByOtc);

                        var detailParts = new List<string>();
                        if (!string.IsNullOrWhiteSpace(matchEnt))
                            detailParts.Add($"匹配表: {FormatEntityRef(matchEnt, entityByLogical)}");
                        var state = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "statecode"),
                            WebApiDataverseClient.GetFormattedValue(el, "statecode"),
                            v => v switch { 0 => "未发布", 1 => "已发布", _ => null });
                        if (!string.IsNullOrWhiteSpace(state))
                            detailParts.Add($"状态: {state}");

                        return new ResolvedComponentInfo(
                            id, compType, name, null,
                            ParentEntityMetadataId: parent?.MetadataId,
                            ParentEntityLogicalName: parent?.LogicalName ?? baseEnt,
                            ParentEntityDisplayName: parent?.DisplayName,
                            ExtraDetail: detailParts.Count > 0 ? string.Join(" · ", detailParts) : null);
                    },
                    result, ct);
                break;

            case ComponentTypes.RibbonCustomization:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "ribboncustomizations", "ribboncustomizationid",
                    ["ribboncustomizationid", "entity"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "ribboncustomizationid");
                        var ent = WebApiDataverseClient.GetString(el, "entity");
                        var parent = TryFindEntity(ent, null, entityByLogical, entityByOtc);
                        var label = string.IsNullOrWhiteSpace(ent)
                            ? "Application Ribbon (全局命令栏)"
                            : $"Ribbon: {FormatEntityRef(ent, entityByLogical)}";
                        return new ResolvedComponentInfo(
                            id, compType, label, ent,
                            ParentEntityMetadataId: parent?.MetadataId,
                            ParentEntityLogicalName: parent?.LogicalName ?? ent,
                            ParentEntityDisplayName: parent?.DisplayName,
                            ExtraDetail: "经典 RibbonDiffXml（独立组件，不被全量实体包含自动覆盖）");
                    },
                    result, ct);
                break;

            case ComponentTypes.WebResource:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "webresourceset", "webresourceid",
                    ["webresourceid", "name", "displayname", "webresourcetype"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "webresourceid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        var disp = WebApiDataverseClient.GetString(el, "displayname");
                        var wrType = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "webresourcetype"),
                            WebApiDataverseClient.GetFormattedValue(el, "webresourcetype"),
                            DescribeWebResourceType);
                        var label = !string.IsNullOrWhiteSpace(disp) ? disp : name;
                        return new ResolvedComponentInfo(
                            id, compType, label, name,
                            ExtraDetail: wrType is null ? null : $"资源类型: {wrType}");
                    },
                    result, ct);
                break;

            case ComponentTypes.SiteMap:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "sitemaps", "sitemapid", ["sitemapid", "sitemapname", "sitemapnameunique"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "sitemapid");
                        var name = WebApiDataverseClient.GetString(el, "sitemapname") ?? WebApiDataverseClient.GetString(el, "sitemapnameunique") ?? id.ToString("D");
                        return new ResolvedComponentInfo(id, compType, name, WebApiDataverseClient.GetString(el, "sitemapnameunique"));
                    },
                    result, ct);
                break;

            case ComponentTypes.CustomControl:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "customcontrols", "customcontrolid", ["customcontrolid", "name"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "customcontrolid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        return new ResolvedComponentInfo(id, compType, name, name);
                    },
                    result, ct);
                break;

            case ComponentTypes.FieldSecurityProfile:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "fieldsecurityprofiles", "fieldsecurityprofileid", ["fieldsecurityprofileid", "name"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "fieldsecurityprofileid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        return new ResolvedComponentInfo(id, compType, name, null);
                    },
                    result, ct);
                break;

            case ComponentTypes.AppModule:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "appmodules", "appmoduleid", ["appmoduleid", "name", "uniquename"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "appmoduleid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? WebApiDataverseClient.GetString(el, "uniquename") ?? id.ToString("D");
                        var unique = WebApiDataverseClient.GetString(el, "uniquename");
                        return new ResolvedComponentInfo(id, compType, name, unique);
                    },
                    result, ct);
                break;

            case ComponentTypes.PluginType:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "plugintypes", "plugintypeid", ["plugintypeid", "typename", "friendlyname", "assemblyname"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "plugintypeid");
                        var friendly = WebApiDataverseClient.GetString(el, "friendlyname");
                        var typeStr = WebApiDataverseClient.GetString(el, "typename");
                        var asm = WebApiDataverseClient.GetString(el, "assemblyname");
                        var disp = !string.IsNullOrWhiteSpace(friendly) ? friendly : typeStr ?? id.ToString("D");
                        return new ResolvedComponentInfo(
                            id, compType, disp, typeStr,
                            ExtraDetail: string.IsNullOrWhiteSpace(asm) ? null : $"程序集: {asm}");
                    },
                    result, ct);
                break;

            case ComponentTypes.PluginAssembly:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "pluginassemblies", "pluginassemblyid", ["pluginassemblyid", "name", "version"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "pluginassemblyid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        var ver = WebApiDataverseClient.GetString(el, "version");
                        return new ResolvedComponentInfo(id, compType, name, name, ExtraDetail: string.IsNullOrWhiteSpace(ver) ? null : $"版本: v{ver}");
                    },
                    result, ct);
                break;

            case ComponentTypes.SdkMessageProcessingStep:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "sdkmessageprocessingsteps", "sdkmessageprocessingstepid",
                    ["sdkmessageprocessingstepid", "name", "stage", "mode", "statecode", "rank"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "sdkmessageprocessingstepid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        var stage = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "stage"),
                            WebApiDataverseClient.GetFormattedValue(el, "stage"),
                            v => v switch { 10 => "PreValidation", 20 => "PreOperation", 40 => "PostOperation", _ => null });
                        var mode = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "mode"),
                            WebApiDataverseClient.GetFormattedValue(el, "mode"),
                            v => v switch { 0 => "同步 Sync", 1 => "异步 Async", _ => null });
                        var state = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "statecode"),
                            WebApiDataverseClient.GetFormattedValue(el, "statecode"),
                            v => v switch { 0 => "已启用", 1 => "已禁用", _ => null });
                        var detail = string.Join(" · ", new[] { stage, mode, state }.Where(x => !string.IsNullOrWhiteSpace(x)));
                        return new ResolvedComponentInfo(id, compType, name, null, ExtraDetail: detail.Length > 0 ? detail : null);
                    },
                    result, ct);
                break;

            case ComponentTypes.SdkMessageProcessingStepImage:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "sdkmessageprocessingstepimages", "sdkmessageprocessingstepimageid",
                    ["sdkmessageprocessingstepimageid", "name", "entityalias", "imagetype", "messagepropertyname", "_sdkmessageprocessingstepid_value"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "sdkmessageprocessingstepimageid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? WebApiDataverseClient.GetString(el, "entityalias") ?? id.ToString("D");
                        var alias = WebApiDataverseClient.GetString(el, "entityalias");
                        var imgType = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "imagetype"),
                            WebApiDataverseClient.GetFormattedValue(el, "imagetype"),
                            v => v switch { 0 => "PreImage", 1 => "PostImage", 2 => "Both (Pre + Post)", _ => null });
                        var stepName = WebApiDataverseClient.GetFormattedValue(el, "_sdkmessageprocessingstepid_value");
                        var detailParts = new List<string>();
                        if (!string.IsNullOrWhiteSpace(imgType)) detailParts.Add($"映像类型: {imgType}");
                        if (!string.IsNullOrWhiteSpace(stepName)) detailParts.Add($"所属步骤: {stepName}");
                        return new ResolvedComponentInfo(id, compType, name, alias, ExtraDetail: detailParts.Count > 0 ? string.Join(" · ", detailParts) : null);
                    },
                    result, ct);
                break;

            case ComponentTypes.ServiceEndpoint:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "serviceendpoints", "serviceendpointid",
                    ["serviceendpointid", "name", "contract"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "serviceendpointid");
                        var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                        var contract = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "contract"),
                            WebApiDataverseClient.GetFormattedValue(el, "contract"),
                            v => v switch
                            {
                                1 => "OneWay", 2 => "Queue", 3 => "REST", 4 => "TwoWay",
                                5 => "Topic", 6 => "PersistentQueue", 7 => "EventHub",
                                8 => "Webhook", 9 => "EventGrid", _ => null
                            });
                        return new ResolvedComponentInfo(id, compType, name, null, ExtraDetail: contract is null ? null : $"协议: {contract}");
                    },
                    result, ct);
                break;

            case ComponentTypes.CanvasApp:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "canvasapps", "canvasappid", ["canvasappid", "displayname", "name", "canvasapptype"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "canvasappid");
                        var disp = WebApiDataverseClient.GetString(el, "displayname");
                        var name = WebApiDataverseClient.GetString(el, "name");
                        var appType = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "canvasapptype"),
                            WebApiDataverseClient.GetFormattedValue(el, "canvasapptype"),
                            v => v switch { 0 => "画布应用 Canvas App", 1 => "组件库 Component Library", 2 => "自定义页面 Custom Page", _ => null });
                        return new ResolvedComponentInfo(id, compType, disp ?? name ?? id.ToString("D"), name, ExtraDetail: appType is null ? null : $"类型: {appType}");
                    },
                    result, ct);
                break;

            case ComponentTypes.Connector:
            case ComponentTypes.ConnectorAlt:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "connectors", "connectorid", ["connectorid", "displayname", "name"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "connectorid");
                        var disp = WebApiDataverseClient.GetString(el, "displayname");
                        var name = WebApiDataverseClient.GetString(el, "name");
                        return new ResolvedComponentInfo(id, compType, disp ?? name ?? id.ToString("D"), name);
                    },
                    result, ct);
                break;

            case ComponentTypes.EnvironmentVariableDefinition:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "environmentvariabledefinitions", "environmentvariabledefinitionid",
                    ["environmentvariabledefinitionid", "displayname", "schemaname", "type", "defaultvalue"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "environmentvariabledefinitionid");
                        var disp = WebApiDataverseClient.GetString(el, "displayname");
                        var schema = WebApiDataverseClient.GetString(el, "schemaname");
                        var evType = FormatEnum(
                            WebApiDataverseClient.GetInt(el, "type"),
                            WebApiDataverseClient.GetFormattedValue(el, "type"),
                            DescribeEnvVarType);
                        return new ResolvedComponentInfo(
                            id, compType, disp ?? schema ?? id.ToString("D"), schema,
                            ExtraDetail: evType is null ? null : $"数据类型: {evType}");
                    },
                    result, ct);
                break;

            case ComponentTypes.EnvironmentVariableValue:
                await ResolveSimpleEntityBatchAsync(
                    compType, ids, "environmentvariablevalues", "environmentvariablevalueid",
                    ["environmentvariablevalueid", "schemaname", "_environmentvariabledefinitionid_value"],
                    el =>
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "environmentvariablevalueid");
                        var schema = WebApiDataverseClient.GetString(el, "schemaname");
                        var defName = WebApiDataverseClient.GetFormattedValue(el, "_environmentvariabledefinitionid_value");
                        var title = !string.IsNullOrWhiteSpace(defName) ? $"{defName} (值)" : schema ?? $"EnvVarValue ({id:D})";
                        return new ResolvedComponentInfo(
                            id, compType, title, schema,
                            ExtraDetail: string.IsNullOrWhiteSpace(defName) ? null : $"所属环境变量: {defName}");
                    },
                    result, ct);
                break;

            default:
                // 其他动态 10xxx 类型：优先使用 EntityDefinitions 中的 PrimaryNameAttribute，避免硬编码 name 导致 400
                if (!string.IsNullOrWhiteSpace(logicalName)
                    && entityByLogical.TryGetValue(logicalName, out var dynEntity)
                    && !string.IsNullOrWhiteSpace(dynEntity.EntitySetName))
                {
                    await ResolveGenericDynamicEntityAsync(compType, typeName, ids, dynEntity, result, ct);
                }
                break;
        }
    }

    /// <summary>
    /// 字段 / 列 (Attribute, type=2) 专项解析：
    /// 1) 优先结合 RootSolutionComponentId 定位所属实体，调 EntityDefinitions({entityId})/Attributes 获取真实 DisplayName (Label)、LogicalName、SchemaName、AttributeType；
    /// 2) 对未带 RootSolutionComponentId 的字段，回退查 attributes 虚拟表（不指定会报 400 的 entitylogicalname），拿到 entityid / logicalname 后再按表补拉元数据 Label。
    /// </summary>
    private async Task ResolveAttributesAsync(
        int compType,
        List<Guid> ids,
        Dictionary<Guid, EntityMetadataInfo> entityById,
        Dictionary<string, EntityMetadataInfo> entityByLogical,
        Dictionary<int, EntityMetadataInfo> entityByOtc,
        IReadOnlyDictionary<(int ComponentType, Guid ObjectId), Guid> parentEntityHints,
        Dictionary<(int, Guid), ResolvedComponentInfo> result,
        CancellationToken ct)
    {
        var entityToAttrIds = new Dictionary<Guid, HashSet<Guid>>();
        var unmappedIds = new List<Guid>();

        foreach (var id in ids)
        {
            if (parentEntityHints.TryGetValue((compType, id), out var entMetaId) && entMetaId != Guid.Empty)
            {
                if (!entityToAttrIds.TryGetValue(entMetaId, out var set))
                    entityToAttrIds[entMetaId] = set = [];
                set.Add(id);
            }
            else
            {
                unmappedIds.Add(id);
            }
        }

        // 1) 对没有 RootSolutionComponentId 线索的字段，查询 attributes 虚拟表（不传 entitylogicalname 避免 400）
        var fallbackRawRows = new Dictionary<Guid, (string? LogicalName, string? Name, EntityMetadataInfo? Parent, string? ParentLogicalFallback)>();
        Exception? attributesTableError = null;
        if (unmappedIds.Count > 0)
        {
            try
            {
                foreach (var batch in Chunk(unmappedIds, _batchSize))
                {
                    var filter = string.Join(" or ", batch.Select(id => $"attributeid eq {id:D}"));
                    var rel = $"attributes?$filter={Uri.EscapeDataString(filter)}";
                    var rows = await _api.GetPagedCollectionAsync(rel, ct);
                    foreach (var el in rows)
                    {
                        var id = WebApiDataverseClient.GetGuid(el, "attributeid");
                        if (id == Guid.Empty) continue;

                        var log = WebApiDataverseClient.GetString(el, "logicalname");
                        var name = WebApiDataverseClient.GetString(el, "name");
                        var entId = WebApiDataverseClient.GetNullableGuid(el, "entityid")
                                    ?? WebApiDataverseClient.GetNullableGuid(el, "_entityid_value")
                                    ?? WebApiDataverseClient.GetNullableGuid(el, "parententityid");
                        var entLog = WebApiDataverseClient.GetString(el, "entitylogicalname");

                        EntityMetadataInfo? parent = null;
                        if (entId is { } eid && entityById.TryGetValue(eid, out var byId))
                            parent = byId;
                        else if (!string.IsNullOrWhiteSpace(entLog))
                            parent = TryFindEntity(entLog, null, entityByLogical, entityByOtc);

                        fallbackRawRows[id] = (log, name, parent, entLog);

                        var resolvedEntityId = parent?.MetadataId ?? entId;
                        if (resolvedEntityId is { } targetEntId && targetEntId != Guid.Empty)
                        {
                            if (!entityToAttrIds.TryGetValue(targetEntId, out var set))
                                entityToAttrIds[targetEntId] = set = [];
                            set.Add(id);
                        }
                    }
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                attributesTableError = ex;
            }
        }

        // 2) 按所属实体批量调用 EntityDefinitions({entityId})/Attributes，获取真实 DisplayName (Label)、LogicalName、SchemaName、AttributeType
        foreach (var (entMetaId, targetAttrIds) in entityToAttrIds)
        {
            entityById.TryGetValue(entMetaId, out var parentEnt);
            try
            {
                var rel = $"EntityDefinitions({entMetaId:D})/Attributes?$select=MetadataId,LogicalName,SchemaName,DisplayName,AttributeType";
                var attrRows = await _api.GetPagedCollectionAsync(rel, ct);
                foreach (var el in attrRows)
                {
                    var metaId = WebApiDataverseClient.GetGuid(el, "MetadataId");
                    if (metaId == Guid.Empty || !targetAttrIds.Contains(metaId))
                        continue;

                    var log = WebApiDataverseClient.GetString(el, "LogicalName");
                    var schema = WebApiDataverseClient.GetString(el, "SchemaName");
                    var label = WebApiDataverseClient.ExtractLocalizedLabel(el, "DisplayName");
                    var attrType = WebApiDataverseClient.GetString(el, "AttributeType");
                    var attrTypeLabel = FormatAttributeType(attrType);

                    var title = !string.IsNullOrWhiteSpace(label)
                        ? label
                        : log ?? schema ?? metaId.ToString("D");

                    var detailParts = new List<string>();
                    if (!string.IsNullOrWhiteSpace(attrTypeLabel))
                        detailParts.Add($"字段类型: {attrTypeLabel}");
                    if (!string.IsNullOrWhiteSpace(schema) && !string.Equals(schema, log, StringComparison.Ordinal))
                        detailParts.Add($"SchemaName: {schema}");

                    result[(compType, metaId)] = new ResolvedComponentInfo(
                        ObjectId: metaId,
                        ComponentType: compType,
                        DisplayName: title,
                        SchemaName: log ?? schema,
                        ParentEntityMetadataId: parentEnt?.MetadataId ?? entMetaId,
                        ParentEntityLogicalName: parentEnt?.LogicalName,
                        ParentEntityDisplayName: parentEnt?.DisplayName,
                        ExtraDetail: detailParts.Count > 0 ? string.Join(" · ", detailParts) : null);
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // 单表元数据拉取失败时保留回退路径
                attributesTableError ??= ex;
            }
        }

        // 3) 若某字段尚未通过 EntityDefinitions/Attributes 解析，使用 attributes 虚拟表结果兜底
        foreach (var (id, raw) in fallbackRawRows)
        {
            if (result.ContainsKey((compType, id)))
                continue;

            var log = raw.LogicalName ?? raw.Name ?? id.ToString("D");
            var label = !string.IsNullOrWhiteSpace(raw.Name) && !string.Equals(raw.Name, raw.LogicalName, StringComparison.OrdinalIgnoreCase)
                ? raw.Name!
                : log;
            result[(compType, id)] = new ResolvedComponentInfo(
                ObjectId: id,
                ComponentType: compType,
                DisplayName: label,
                SchemaName: raw.LogicalName ?? raw.Name,
                ParentEntityMetadataId: raw.Parent?.MetadataId,
                ParentEntityLogicalName: raw.Parent?.LogicalName ?? raw.ParentLogicalFallback,
                ParentEntityDisplayName: raw.Parent?.DisplayName);
        }

        // 若完全没有解析出任何条目且确实遇到异常（如 OP 缺少 attributes 虚拟表返回 404），抛出让上层记录降级告警
        if (result.Keys.All(k => k.Item1 != compType) && attributesTableError is not null)
            throw attributesTableError;
    }

    /// <summary>
    /// 实体关系 (EntityRelationship, type=10) 专项解析：
    /// 优先调用 RelationshipDefinitions({id}) 获取真实 SchemaName、1:N / N:N 类型与关联表 Label，
    /// 避免 relationships 虚拟表不存在 schemaname/referencingentity 字段导致 HTTP 400。
    /// </summary>
    private async Task ResolveRelationshipsAsync(
        int compType,
        List<Guid> ids,
        Dictionary<Guid, EntityMetadataInfo> entityById,
        Dictionary<string, EntityMetadataInfo> entityByLogical,
        Dictionary<int, EntityMetadataInfo> entityByOtc,
        IReadOnlyDictionary<(int ComponentType, Guid ObjectId), Guid> parentEntityHints,
        Dictionary<(int, Guid), ResolvedComponentInfo> result,
        CancellationToken ct)
    {
        var remaining = new List<Guid>();
        foreach (var id in ids)
        {
            try
            {
                var el = await _api.GetSingleAsync($"RelationshipDefinitions({id:D})", ct);
                if (el is null)
                {
                    remaining.Add(id);
                    continue;
                }

                var schema = WebApiDataverseClient.GetString(el.Value, "SchemaName") ?? id.ToString("D");
                var relType = WebApiDataverseClient.GetString(el.Value, "RelationshipType");
                var referencing = WebApiDataverseClient.GetString(el.Value, "ReferencingEntity");
                var referenced = WebApiDataverseClient.GetString(el.Value, "ReferencedEntity");
                var refAttr = WebApiDataverseClient.GetString(el.Value, "ReferencingAttribute");
                var ent1 = WebApiDataverseClient.GetString(el.Value, "Entity1LogicalName");
                var ent2 = WebApiDataverseClient.GetString(el.Value, "Entity2LogicalName");
                var intersect = WebApiDataverseClient.GetString(el.Value, "IntersectEntityName");

                EntityMetadataInfo? parent = null;
                if (parentEntityHints.TryGetValue((compType, id), out var hintId) && entityById.TryGetValue(hintId, out var hintEnt))
                    parent = hintEnt;
                parent ??= TryFindEntity(referencing ?? referenced ?? ent1, null, entityByLogical, entityByOtc);

                var detailParts = new List<string>();
                if (!string.IsNullOrWhiteSpace(referenced) && !string.IsNullOrWhiteSpace(referencing))
                {
                    detailParts.Add($"1:N 关系: {FormatEntityRef(referenced, entityByLogical)} → {FormatEntityRef(referencing, entityByLogical)}");
                    if (!string.IsNullOrWhiteSpace(refAttr))
                        detailParts.Add($"查找字段: {refAttr}");
                }
                else if (!string.IsNullOrWhiteSpace(ent1) && !string.IsNullOrWhiteSpace(ent2))
                {
                    detailParts.Add($"N:N 关系: {FormatEntityRef(ent1, entityByLogical)} ↔ {FormatEntityRef(ent2, entityByLogical)}");
                    if (!string.IsNullOrWhiteSpace(intersect))
                        detailParts.Add($"中间表: {intersect}");
                }
                else if (!string.IsNullOrWhiteSpace(relType))
                {
                    detailParts.Add(relType);
                }

                result[(compType, id)] = new ResolvedComponentInfo(
                    ObjectId: id,
                    ComponentType: compType,
                    DisplayName: schema,
                    SchemaName: schema,
                    ParentEntityMetadataId: parent?.MetadataId,
                    ParentEntityLogicalName: parent?.LogicalName ?? referencing ?? referenced ?? ent1,
                    ParentEntityDisplayName: parent?.DisplayName,
                    ExtraDetail: detailParts.Count > 0 ? string.Join(" · ", detailParts) : null);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                remaining.Add(id);
            }
        }

        if (remaining.Count > 0)
        {
            await ResolveSimpleEntityBatchAsync(
                compType, remaining, "relationships", "relationshipid",
                ["relationshipid", "name"],
                el =>
                {
                    var id = WebApiDataverseClient.GetGuid(el, "relationshipid");
                    var name = WebApiDataverseClient.GetString(el, "name") ?? id.ToString("D");
                    EntityMetadataInfo? parent = null;
                    if (parentEntityHints.TryGetValue((compType, id), out var hintId) && entityById.TryGetValue(hintId, out var hintEnt))
                        parent = hintEnt;
                    return new ResolvedComponentInfo(
                        id, compType, name, name,
                        ParentEntityMetadataId: parent?.MetadataId,
                        ParentEntityLogicalName: parent?.LogicalName,
                        ParentEntityDisplayName: parent?.DisplayName);
                },
                result, ct);
        }
    }

    /// <summary>
    /// 备用键 (EntityKey, type=14) 专项解析。
    /// </summary>
    private async Task ResolveEntityKeysAsync(
        int compType,
        List<Guid> ids,
        Dictionary<Guid, EntityMetadataInfo> entityById,
        IReadOnlyDictionary<(int ComponentType, Guid ObjectId), Guid> parentEntityHints,
        Dictionary<(int, Guid), ResolvedComponentInfo> result,
        CancellationToken ct)
    {
        var entityToKeyIds = new Dictionary<Guid, HashSet<Guid>>();
        var unmapped = new List<Guid>();

        foreach (var id in ids)
        {
            if (parentEntityHints.TryGetValue((compType, id), out var entId) && entId != Guid.Empty)
            {
                if (!entityToKeyIds.TryGetValue(entId, out var set))
                    entityToKeyIds[entId] = set = [];
                set.Add(id);
            }
            else
            {
                unmapped.Add(id);
            }
        }

        foreach (var (entId, targetKeyIds) in entityToKeyIds)
        {
            entityById.TryGetValue(entId, out var parent);
            try
            {
                var rel = $"EntityDefinitions({entId:D})/Keys?$select=MetadataId,LogicalName,SchemaName,DisplayName,KeyAttributes";
                var keyRows = await _api.GetPagedCollectionAsync(rel, ct);
                foreach (var el in keyRows)
                {
                    var metaId = WebApiDataverseClient.GetGuid(el, "MetadataId");
                    if (metaId == Guid.Empty || !targetKeyIds.Contains(metaId))
                        continue;

                    var log = WebApiDataverseClient.GetString(el, "LogicalName");
                    var schema = WebApiDataverseClient.GetString(el, "SchemaName");
                    var label = WebApiDataverseClient.ExtractLocalizedLabel(el, "DisplayName");
                    var keyAttrs = ExtractStringArray(el, "KeyAttributes");
                    var extra = keyAttrs.Count > 0 ? $"组成字段: {string.Join(", ", keyAttrs)}" : null;

                    result[(compType, metaId)] = new ResolvedComponentInfo(
                        ObjectId: metaId,
                        ComponentType: compType,
                        DisplayName: !string.IsNullOrWhiteSpace(label) ? label : log ?? schema ?? metaId.ToString("D"),
                        SchemaName: log ?? schema,
                        ParentEntityMetadataId: parent?.MetadataId ?? entId,
                        ParentEntityLogicalName: parent?.LogicalName,
                        ParentEntityDisplayName: parent?.DisplayName,
                        ExtraDetail: extra);
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                unmapped.AddRange(targetKeyIds.Where(k => !result.ContainsKey((compType, k))));
            }
        }

        if (unmapped.Count > 0)
        {
            await ResolveSimpleEntityBatchAsync(
                compType, unmapped, "entitykeys", "entitykeyid",
                ["entitykeyid", "logicalname", "name"],
                el =>
                {
                    var id = WebApiDataverseClient.GetGuid(el, "entitykeyid");
                    var log = WebApiDataverseClient.GetString(el, "logicalname");
                    var name = WebApiDataverseClient.GetString(el, "name");
                    return new ResolvedComponentInfo(id, compType, name ?? log ?? id.ToString("D"), log ?? name);
                },
                result, ct);
        }
    }

    private async Task ResolveCustomApisAsync(
        int compType,
        List<Guid> ids,
        Dictionary<string, EntityMetadataInfo> entityByLogical,
        Dictionary<(int, Guid), ResolvedComponentInfo> result,
        CancellationToken ct)
    {
        await ResolveSimpleEntityBatchAsync(
            compType, ids, "customapis", "customapiid",
            ["customapiid", "displayname", "uniquename", "name", "boundentitylogicalname", "bindingtype", "isfunction", "isprivate"],
            el =>
            {
                var id = WebApiDataverseClient.GetGuid(el, "customapiid");
                var disp = WebApiDataverseClient.GetString(el, "displayname");
                var unique = WebApiDataverseClient.GetString(el, "uniquename");
                var name = WebApiDataverseClient.GetString(el, "name");
                var boundEnt = WebApiDataverseClient.GetString(el, "boundentitylogicalname");
                var isFunc = WebApiDataverseClient.GetBool(el, "isfunction");
                var isPriv = WebApiDataverseClient.GetBool(el, "isprivate");

                var parent = string.IsNullOrWhiteSpace(boundEnt) ? null : TryFindEntity(boundEnt, null, entityByLogical, []);

                var detailParts = new List<string>();
                if (isFunc is not null)
                    detailParts.Add(isFunc.Value ? "调用方式: 函数 (Function)" : "调用方式: 动作 (Action)");

                var binding = FormatEnum(
                    WebApiDataverseClient.GetInt(el, "bindingtype"),
                    WebApiDataverseClient.GetFormattedValue(el, "bindingtype"),
                    v => v switch { 0 => "全局 Global", 1 => "实体 Entity", 2 => "实体集合 EntityCollection", _ => null });
                if (!string.IsNullOrWhiteSpace(binding))
                    detailParts.Add($"绑定类型: {binding}");

                if (isPriv == true)
                    detailParts.Add("访问级别: 私有");

                var title = !string.IsNullOrWhiteSpace(disp) ? disp : unique ?? name ?? id.ToString("D");
                return new ResolvedComponentInfo(
                    ObjectId: id,
                    ComponentType: compType,
                    DisplayName: title,
                    SchemaName: unique ?? name,
                    ParentEntityMetadataId: parent?.MetadataId,
                    ParentEntityLogicalName: parent?.LogicalName ?? boundEnt,
                    ParentEntityDisplayName: parent?.DisplayName,
                    ExtraDetail: detailParts.Count > 0 ? string.Join(" · ", detailParts) : null);
            },
            result, ct);
    }

    private async Task ResolveCustomApiParametersAsync(
        int compType,
        List<Guid> ids,
        string entitySetName,
        string primaryIdField,
        bool isRequestParam,
        Dictionary<string, EntityMetadataInfo> entityByLogical,
        Dictionary<(int, Guid), ResolvedComponentInfo> result,
        CancellationToken ct)
    {
        var selectFields = isRequestParam
            ? new[] { primaryIdField, "displayname", "uniquename", "name", "type", "isoptional", "logicalentityname", "_customapiid_value" }
            : new[] { primaryIdField, "displayname", "uniquename", "name", "type", "logicalentityname", "_customapiid_value" };

        await ResolveSimpleEntityBatchAsync(
            compType, ids, entitySetName, primaryIdField,
            selectFields,
            el =>
            {
                var id = WebApiDataverseClient.GetGuid(el, primaryIdField);
                var disp = WebApiDataverseClient.GetString(el, "displayname");
                var unique = WebApiDataverseClient.GetString(el, "uniquename");
                var name = WebApiDataverseClient.GetString(el, "name");
                var apiName = WebApiDataverseClient.GetFormattedValue(el, "_customapiid_value");
                var entLog = WebApiDataverseClient.GetString(el, "logicalentityname");
                var isOptional = isRequestParam ? WebApiDataverseClient.GetBool(el, "isoptional") : null;

                var paramType = FormatEnum(
                    WebApiDataverseClient.GetInt(el, "type"),
                    WebApiDataverseClient.GetFormattedValue(el, "type"),
                    DescribeCustomApiParamType);

                var detailParts = new List<string>();
                if (!string.IsNullOrWhiteSpace(apiName))
                    detailParts.Add($"所属 API: {apiName}");
                if (!string.IsNullOrWhiteSpace(paramType))
                    detailParts.Add($"参数类型: {paramType}");
                if (isOptional is not null)
                    detailParts.Add(isOptional.Value ? "可选" : "必填");
                if (!string.IsNullOrWhiteSpace(entLog))
                    detailParts.Add($"关联表: {FormatEntityRef(entLog, entityByLogical)}");

                var parent = string.IsNullOrWhiteSpace(entLog) ? null : TryFindEntity(entLog, null, entityByLogical, []);
                var title = !string.IsNullOrWhiteSpace(disp) ? disp : unique ?? name ?? id.ToString("D");

                return new ResolvedComponentInfo(
                    ObjectId: id,
                    ComponentType: compType,
                    DisplayName: title,
                    SchemaName: unique ?? name,
                    ParentEntityMetadataId: parent?.MetadataId,
                    ParentEntityLogicalName: parent?.LogicalName ?? entLog,
                    ParentEntityDisplayName: parent?.DisplayName,
                    ExtraDetail: detailParts.Count > 0 ? string.Join(" · ", detailParts) : null);
            },
            result, ct);
    }

    private async Task ResolveAppActionsAsync(
        int compType,
        List<Guid> ids,
        Dictionary<string, EntityMetadataInfo> entityByLogical,
        Dictionary<(int, Guid), ResolvedComponentInfo> result,
        CancellationToken ct)
    {
        // appaction 在不同版本上使用 buttonlabeltext（或旧测试/局部字段 label）、uniquename、_appmoduleid_value/appmoduleuniqueid；
        // 使用带 400 自动降级的查询，确保既能拿到按钮显示标签又不因单列差异失败。
        await ResolveSimpleEntityBatchAsync(
            compType,
            ids,
            "appactions",
            "appactionid",
            ["appactionid", "uniquename", "name", "buttonlabeltext", "contextentity", "appmoduleuniqueid", "_appmoduleid_value", "location"],
            el =>
            {
                var id = WebApiDataverseClient.GetGuid(el, "appactionid");
                var unique = WebApiDataverseClient.GetString(el, "uniquename");
                var name = WebApiDataverseClient.GetString(el, "name");
                var label = WebApiDataverseClient.GetString(el, "buttonlabeltext")
                            ?? WebApiDataverseClient.GetString(el, "label");
                var contextEntity = WebApiDataverseClient.GetString(el, "contextentity");
                var appUnique = WebApiDataverseClient.GetString(el, "appmoduleuniqueid")
                                ?? WebApiDataverseClient.GetFormattedValue(el, "_appmoduleid_value");
                var location = FormatEnum(
                    WebApiDataverseClient.GetInt(el, "location"),
                    WebApiDataverseClient.GetFormattedValue(el, "location"),
                    DescribeAppActionLocation);

                var schema = unique ?? name;
                var display = !string.IsNullOrWhiteSpace(label) && !string.IsNullOrWhiteSpace(schema) && !label.Equals(schema, StringComparison.OrdinalIgnoreCase)
                    ? $"{label} ({schema})"
                    : label ?? schema ?? $"appaction ({id:D})";

                var detailParts = new List<string>();
                if (!string.IsNullOrWhiteSpace(contextEntity))
                    detailParts.Add($"实体: {FormatEntityRef(contextEntity, entityByLogical)}");
                if (!string.IsNullOrWhiteSpace(appUnique))
                    detailParts.Add($"App: {appUnique}");
                if (!string.IsNullOrWhiteSpace(location))
                    detailParts.Add($"位置: {location}");

                EntityMetadataInfo? parent = null;
                if (!string.IsNullOrWhiteSpace(contextEntity))
                    entityByLogical.TryGetValue(contextEntity, out parent);

                return new ResolvedComponentInfo(
                    ObjectId: id,
                    ComponentType: compType,
                    DisplayName: display,
                    SchemaName: schema,
                    ParentEntityMetadataId: parent?.MetadataId,
                    ParentEntityLogicalName: parent?.LogicalName ?? contextEntity,
                    ParentEntityDisplayName: parent?.DisplayName,
                    ExtraDetail: detailParts.Count > 0 ? string.Join(" · ", detailParts) : "Online 新版命令栏按钮");
            },
            result,
            ct);
    }

    private async Task ResolveGenericDynamicEntityAsync(
        int compType,
        string typeName,
        List<Guid> ids,
        EntityMetadataInfo dynEntity,
        Dictionary<(int, Guid), ResolvedComponentInfo> result,
        CancellationToken ct)
    {
        var pk = $"{dynEntity.LogicalName}id";
        var primaryNameAttr = string.IsNullOrWhiteSpace(dynEntity.PrimaryNameAttribute)
            ? "name"
            : dynEntity.PrimaryNameAttribute!;

        var selectCols = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { pk, primaryNameAttr };

        await ResolveSimpleEntityBatchAsync(
            compType, ids, dynEntity.EntitySetName!, pk,
            [.. selectCols],
            el =>
            {
                var id = WebApiDataverseClient.GetGuid(el, pk);
                var displayName = WebApiDataverseClient.GetString(el, "displayname")
                                  ?? WebApiDataverseClient.GetString(el, primaryNameAttr)
                                  ?? WebApiDataverseClient.GetString(el, "name");
                var logical = WebApiDataverseClient.GetString(el, "uniquename")
                              ?? WebApiDataverseClient.GetString(el, "schemaname")
                              ?? WebApiDataverseClient.GetString(el, "logicalname")
                              ?? WebApiDataverseClient.GetString(el, primaryNameAttr);
                return new ResolvedComponentInfo(
                    id, compType,
                    displayName ?? logical ?? $"{typeName} ({id:D})",
                    logical);
            },
            result, ct);
    }

    private async Task ResolveSimpleEntityBatchAsync(
        int compType,
        List<Guid> ids,
        string entitySetName,
        string primaryIdField,
        string[] selectFields,
        Func<JsonElement, ResolvedComponentInfo> mapper,
        Dictionary<(int, Guid), ResolvedComponentInfo> result,
        CancellationToken ct)
    {
        var useSelect = selectFields.Length > 0;
        var select = string.Join(",", selectFields);

        foreach (var batch in Chunk(ids, _batchSize))
        {
            var filter = string.Join(" or ", batch.Select(id => $"{primaryIdField} eq {id:D}"));
            var encodedFilter = Uri.EscapeDataString(filter);
            IReadOnlyList<JsonElement> rows;

            if (useSelect)
            {
                try
                {
                    var rel = $"{entitySetName}?$select={select}&$filter={encodedFilter}";
                    rows = await _api.GetPagedCollectionAsync(rel, ct);
                }
                catch (DataverseApiException ex) when (ex.StatusCode == HttpStatusCode.BadRequest)
                {
                    // 某些 OP 或版本缺少个别可选列时，自动去掉 $select 回退拉取完整行，避免整体降级成纯 GUID
                    useSelect = false;
                    var fallbackRel = $"{entitySetName}?$filter={encodedFilter}";
                    rows = await _api.GetPagedCollectionAsync(fallbackRel, ct);
                }
            }
            else
            {
                var fallbackRel = $"{entitySetName}?$filter={encodedFilter}";
                rows = await _api.GetPagedCollectionAsync(fallbackRel, ct);
            }

            foreach (var row in rows)
            {
                var info = mapper(row);
                if (info.ObjectId != Guid.Empty)
                    result[(compType, info.ObjectId)] = info;
            }
        }
    }

    private static EntityMetadataInfo? TryFindEntity(
        string? logicalName,
        int? otc,
        Dictionary<string, EntityMetadataInfo> entityByLogical,
        Dictionary<int, EntityMetadataInfo> entityByOtc)
    {
        if (!string.IsNullOrWhiteSpace(logicalName) && entityByLogical.TryGetValue(logicalName, out var e1))
            return e1;
        if (otc is { } code && entityByOtc.TryGetValue(code, out var e2))
            return e2;
        return null;
    }

    private static string FormatEntityRef(string logicalName, Dictionary<string, EntityMetadataInfo> entityByLogical)
    {
        if (entityByLogical.TryGetValue(logicalName, out var ent) && !string.IsNullOrWhiteSpace(ent.DisplayName))
            return $"{ent.DisplayName} ({ent.LogicalName})";
        return logicalName;
    }

    private static string? ShortenConnectorId(string? connectorId)
    {
        if (string.IsNullOrWhiteSpace(connectorId))
            return null;
        var idx = connectorId.LastIndexOf('/');
        var shortName = idx >= 0 && idx < connectorId.Length - 1 ? connectorId[(idx + 1)..] : connectorId;
        return shortName.Equals(connectorId, StringComparison.Ordinal)
            ? connectorId
            : $"{shortName} ({connectorId})";
    }

    private static List<string> ExtractStringArray(JsonElement el, string prop)
    {
        var list = new List<string>();
        if (el.TryGetProperty(prop, out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in arr.EnumerateArray())
            {
                if (item.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(item.GetString()))
                    list.Add(item.GetString()!);
            }
        }
        return list;
    }

    public static string? FormatEnum(int? value, string? formattedValue, Func<int, string?> labelMap)
    {
        if (value is null)
            return string.IsNullOrWhiteSpace(formattedValue) ? null : formattedValue;

        var mapped = labelMap(value.Value);
        if (!string.IsNullOrWhiteSpace(mapped))
            return $"{mapped} ({value.Value})";

        if (!string.IsNullOrWhiteSpace(formattedValue))
            return $"{formattedValue} ({value.Value})";

        return $"未知枚举 ({value.Value})";
    }

    private static string? FormatAttributeType(string? raw) => raw switch
    {
        null or "" => null,
        "String" => "单行文本 (String)",
        "Memo" => "多行文本 (Memo)",
        "Integer" => "整数 (Integer)",
        "BigInt" => "长整数 (BigInt)",
        "Decimal" => "十进制数 (Decimal)",
        "Double" => "浮点数 (Double)",
        "Money" => "货币 (Money)",
        "Boolean" => "是/否 (Boolean)",
        "DateTime" => "日期时间 (DateTime)",
        "Picklist" => "选项集 (Picklist)",
        "MultiSelectPicklist" => "多选选项集 (MultiSelectPicklist)",
        "State" => "状态 (State)",
        "Status" => "状态原因 (Status)",
        "Lookup" => "查找 (Lookup)",
        "Customer" => "客户查找 (Customer)",
        "Owner" => "所有者 (Owner)",
        "Uniqueidentifier" => "唯一标识符 (Uniqueidentifier)",
        "PartyList" => "参与方列表 (PartyList)",
        "File" => "文件 (File)",
        "Image" => "图像 (Image)",
        "Virtual" => "虚拟字段 (Virtual)",
        "EntityName" => "实体名称 (EntityName)",
        _ => raw
    };

    private static string? FormatOptionSetType(string? raw) => raw switch
    {
        null or "" => null,
        "Picklist" => "选项集 (Picklist)",
        "Boolean" => "是/否 (Boolean)",
        "State" => "状态 (State)",
        "Status" => "状态原因 (Status)",
        _ => raw
    };

    private static string? DescribeCustomApiParamType(int v) => v switch
    {
        0 => "布尔 Boolean",
        1 => "日期时间 DateTime",
        2 => "十进制数 Decimal",
        3 => "实体 Entity",
        4 => "实体集合 EntityCollection",
        5 => "实体引用 EntityReference",
        6 => "浮点数 Float",
        7 => "整数 Integer",
        8 => "货币 Money",
        9 => "选项集 Picklist",
        10 => "字符串 String",
        11 => "字符串数组 StringArray",
        12 => "唯一标识 Guid",
        _ => null
    };

    private static string? DescribeFormType(int v) => v switch
    {
        0 => "仪表板 Dashboard",
        1 => "约会簿 AppointmentBook",
        2 => "主表单 Main",
        4 => "预览 Preview",
        5 => "移动端 Express",
        6 => "快速视图 Quick View",
        7 => "快速创建 Quick Create",
        8 => "对话框 Dialog",
        9 => "任务流 Task Flow",
        10 => "交互体验仪表板",
        11 => "卡片表单 Card",
        12 => "主交互体验表单",
        13 => "上下文仪表板",
        _ => null
    };

    private static string? DescribeSavedQueryType(int v) => v switch
    {
        0 => "公共视图 Public View",
        1 => "高级查找视图 Advanced Find",
        2 => "关联视图 Associated View",
        4 => "快速查找视图 Quick Find",
        8 => "报表视图",
        16 => "离线筛选",
        64 => "查找视图 Lookup View",
        1024 => "子网格视图",
        _ => null
    };

    private static string? DescribeWorkflowCategory(int v) => v switch
    {
        0 => "经典工作流",
        1 => "对话框 Dialog",
        2 => "业务规则 Business Rule",
        3 => "操作 Action",
        4 => "业务流程流 BPF",
        5 => "云端流 Cloud Flow",
        6 => "桌面流 Desktop Flow",
        _ => null
    };

    private static string? DescribeWebResourceType(int v) => v switch
    {
        1 => "HTML",
        2 => "CSS",
        3 => "JavaScript (JS)",
        4 => "XML",
        5 => "PNG",
        6 => "JPG",
        7 => "GIF",
        8 => "Silverlight (XAP)",
        9 => "XSL",
        10 => "ICO",
        11 => "SVG",
        12 => "RESX 本地化字符串",
        _ => null
    };

    private static string? DescribeEnvVarType(int v) => v switch
    {
        100000000 => "字符串 String",
        100000001 => "数字 Number",
        100000002 => "是/否 Boolean",
        100000003 => "JSON",
        100000004 => "数据源 Data Source",
        100000005 => "机密 Secret",
        _ => null
    };

    private static string? DescribeAppActionLocation(int v) => v switch
    {
        0 => "主表单 Form",
        1 => "主网格 MainGrid",
        2 => "子网格 SubGrid",
        3 => "关联视图 AssociatedGrid",
        4 => "快速表单 QuickForm",
        5 => "全局命令栏 Global",
        6 => "仪表板 Dashboard",
        _ => null
    };

    public static IEnumerable<List<T>> Chunk<T>(IReadOnlyList<T> source, int size)
    {
        for (var i = 0; i < source.Count; i += size)
        {
            var count = Math.Min(size, source.Count - i);
            var list = new List<T>(count);
            for (var j = 0; j < count; j++)
                list.Add(source[i + j]);
            yield return list;
        }
    }
}
