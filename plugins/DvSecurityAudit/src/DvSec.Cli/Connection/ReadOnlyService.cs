using Microsoft.Crm.Sdk.Messages;
using Microsoft.PowerPlatform.Dataverse.Client;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Messages;
using Microsoft.Xrm.Sdk.Query;
using DvSec.Cli.Common;

namespace DvSec.Cli.Connection;

/// <summary>
/// 只读闸门。全项目对 Dataverse 的调用只允许经过这里，
/// 任何 Create / Update / Delete / Associate / Disassociate 都会在发出前被拦下。
/// </summary>
public sealed class ReadOnlyService : IDisposable
{
    private static readonly HashSet<string> AllowedRequestNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "WhoAmI",
        "Retrieve",
        "RetrieveMultiple",
        "RetrieveAllEntities",
        "RetrieveEntity",
        "RetrieveAttribute",
        "RetrieveRelationship",
        "RetrieveEntityKey",
        "RetrieveMetadataChanges",
        "RetrieveOptionSet",
        "RetrieveAllOptionSets",
        "RetrieveVersion",
        "RetrieveCurrentOrganization",
        "RetrieveLocLabels",
        "RetrievePrincipalAccess",
        "RetrieveSharedPrincipalsAndAccess"
    };

    private readonly ServiceClient? _client;
    private readonly IReadOnlyDataverseTransport? _transport;

    public ReadOnlyService(ServiceClient client) => _client = client;

    public ReadOnlyService(IReadOnlyDataverseTransport transport) => _transport = transport;

    public bool IsReady => _client?.IsReady ?? _transport?.IsReady ?? false;

    public string? ConnectedOrgFriendlyName => _client?.ConnectedOrgFriendlyName ?? _transport?.ConnectedOrgFriendlyName;

    public string? ConnectedOrgUniqueName => _client?.ConnectedOrgUniqueName ?? _transport?.ConnectedOrgUniqueName;

    public string? ConnectedOrgVersion => _client?.ConnectedOrgVersion?.ToString() ?? _transport?.ConnectedOrgVersion;

    public Uri? ConnectedOrgUriActual => _client?.ConnectedOrgUriActual ?? _transport?.ConnectedOrgUriActual;

    public Guid? ConnectedOrganizationId => _client?.ConnectedOrgId ?? _transport?.ConnectedOrganizationId;

    public Entity Retrieve(string entityName, Guid id, ColumnSet columns)
        => _client is not null ? _client.Retrieve(entityName, id, columns) : _transport!.Retrieve(entityName, id, columns);

    public EntityCollection RetrieveMultiple(QueryBase query)
        => _client is not null ? _client.RetrieveMultiple(query) : _transport!.RetrieveMultiple(query);

    public EntityCollection RetrieveMultiple(string fetchXml)
        => RetrieveMultiple(new FetchExpression(fetchXml));

    public TResponse Execute<TResponse>(OrganizationRequest request) where TResponse : OrganizationResponse
    {
        EnsureReadOnly(request);
        var resp = _client is not null ? _client.Execute(request) : _transport!.Execute(request);
        return resp as TResponse
               ?? throw new InvalidOperationException($"响应类型不是 {typeof(TResponse).Name}：{request.RequestName}");
    }

    public OrganizationResponse Execute(OrganizationRequest request)
    {
        EnsureReadOnly(request);
        return _client is not null ? _client.Execute(request) : _transport!.Execute(request);
    }

    private static void EnsureReadOnly(OrganizationRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (request is not (WhoAmIRequest or RetrieveRequest or RetrieveMultipleRequest or RetrieveEntityRequest
            or RetrieveAllEntitiesRequest or RetrieveAttributeRequest or RetrieveRelationshipRequest
            or RetrieveMetadataChangesRequest or RetrieveVersionRequest or RetrieveCurrentOrganizationRequest
            or RetrieveLocLabelsRequest or RetrievePrincipalAccessRequest or RetrieveSharedPrincipalsAndAccessRequest
            or RetrieveEntityKeyRequest or RetrieveOptionSetRequest or RetrieveAllOptionSetsRequest))
        {
            throw new NotSupportedException(
                $"只读工具拒绝执行 '{request.RequestName}'。仅允许 Retrieve / RetrieveMultiple / Execute(Retrieve*)。");
        }

        if (!AllowedRequestNames.Contains(request.RequestName))
            throw new NotSupportedException(
                $"只读工具拒绝执行 '{request.RequestName}'（不在白名单内）。");
    }

    public void Dispose()
    {
        _client?.Dispose();
        _transport?.Dispose();
    }
}
