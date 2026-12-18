using System.Data;
using System.Diagnostics;
using System.Reflection;
using System.Text.Json;
using DvSec.Cli.Cli;
using DvSec.Cli.Common;
using DvSec.Cli.Connection;
using DvSec.Cli.Export;
using DvSec.Cli.Extract;
using DvSec.Cli.Reports;
using DvSec.Cli.Store;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Options;
using Serilog;

namespace DvSec.Web;

public sealed record ConnectRequest(
    string? Conn = null,
    string? Url = null,
    string? Auth = null,
    string? ClientId = null,
    string? ClientSecret = null,
    string? Tenant = null,
    string? Username = null,
    string? Cloud = null,
    string? Authority = null);

public sealed record SnapshotRequest(
    string? Conn = null,
    string? Url = null,
    string? Auth = null,
    string? ClientId = null,
    string? ClientSecret = null,
    string? Tenant = null,
    string? Username = null,
    string? Cloud = null,
    string? Authority = null,
    string? OutDir = null,
    string? RoleScope = null);

public sealed record StorageDeleteRequest(string[]? FileNames = null);

public sealed record StorageCleanupRequest(
    bool? RemoveIncomplete = null,
    bool? RemoveOrphanSidecars = null,
    int? KeepRecent = null,
    bool? DryRun = null);

public sealed record FilterRequest(
    string? User = null,
    string? Role = null,
    string? Team = null,
    string? Entity = null,
    string? BusinessUnit = null,
    int[]? Rights = null,
    int DepthMin = 0,
    bool ExcludeDefaultTeam = false)
{
    public ReportFilter ToFilter() => new(User, Role, Team, Entity, BusinessUnit, Rights, DepthMin, ExcludeDefaultTeam);
}

public sealed record ReportRequest(string? Snapshot, string? Report, FilterRequest? Filter);

public sealed record ExportRequest(string? Snapshot, string? Report, FilterRequest? Filter, string? Format = "xlsx");

public sealed record SqlRequest(string? Snapshot, string? Sql);

public sealed record QueryExportRequest(string? Snapshot, string? Sql, string? Format = "csv");

/// <summary>
/// 全部 HTTP 端点。业务调用只经过 DvSec.Cli 里已有的只读服务；这里不新增任何 Dataverse 访问路径。
/// </summary>
public static class Endpoints
{
    private static readonly string Version =
        typeof(Endpoints).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
        ?? typeof(Endpoints).Assembly.GetName().Version?.ToString()
        ?? "0.0.0";

    public static void Map(WebApplication app, JobStore jobs, int port)
    {
        // 防护本地服务的跨站请求伪造（CSRF）：校验所有变更类请求（POST/PUT/DELETE/PATCH）的 Origin / Sec-Fetch-Site / Referer
        app.Use(async (ctx, next) =>
        {
            if (HttpMethods.IsPost(ctx.Request.Method)
                || HttpMethods.IsPut(ctx.Request.Method)
                || HttpMethods.IsDelete(ctx.Request.Method)
                || HttpMethods.IsPatch(ctx.Request.Method))
            {
                if (!IsAllowedLocalOrigin(ctx.Request, port))
                {
                    ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
                    await ctx.Response.WriteAsJsonAsync(new { ok = false, error = "拒绝跨站请求（仅允许本机同源页面调用）。" });
                    return;
                }
            }

            await next();
        });

        MapRoutes(app, jobs, port);
    }

    public static void MapRoutes(
        IEndpointRouteBuilder app,
        JobStore jobs,
        int port,
        Func<(ReadOnlyService Service, ConnectionSpec Spec)?>? hostedSessionFactory = null,
        Func<object?>? hostedStatusFactory = null)
    {
        var hostedInToolbox = hostedSessionFactory is not null;

        app.MapGet("/api/status", () => Api.Ok(new
        {
            version = Version,
            port,
            hostedInToolbox,
            hostedConnection = hostedStatusFactory?.Invoke(),
            busy = jobs.IsBusy,
            paths = new { baseDir = AppPaths.BaseDir, snapDir = AppPaths.SnapDir, outDir = AppPaths.OutDir },
            snapshots = ListSnapshots()
        }));

        app.MapGet("/api/reports", () => Api.Ok(new
        {
            reports = ReportCatalog.All.Select(ReportRules.Describe).ToArray()
        }));

        // 快照目录管理：列表 / 删除指定文件 / 一键清理
        app.MapGet("/api/storage", () => Api.Ok(BuildStorageReport()));

        app.MapPost("/api/storage/delete", (StorageDeleteRequest body) => Api.Run(() =>
        {
            if (jobs.IsBusy)
                return Api.Conflict("当前有抽取任务正在运行，请等任务结束后再删除快照。");

            if (body.FileNames is null || body.FileNames.Length == 0)
                throw new UsageException("没有指定要删除的文件。");

            return DeleteSnapshotFiles(body.FileNames);
        }));

        app.MapPost("/api/storage/cleanup", (StorageCleanupRequest body) => Api.Run(() =>
        {
            if (jobs.IsBusy)
                return Api.Conflict("当前有抽取任务正在运行，请等任务结束后再清理快照。");

            return CleanupSnapshots(body);
        }));

        app.MapPost("/api/test-connection", (ConnectRequest body) => Api.Run(() =>
        {
            var watch = Stopwatch.StartNew();
            ReadOnlyService service;
            ConnectionSpec spec;

            var useHosted = hostedSessionFactory is not null
                            && string.IsNullOrWhiteSpace(body.Conn)
                            && string.IsNullOrWhiteSpace(body.Url);
            if (useHosted)
            {
                var hosted = hostedSessionFactory!()
                             ?? throw new UsageException("工作台尚未连接任何环境，请先在顶部连接栏连接 Online 或 OP 环境。");
                service = hosted.Service;
                spec = hosted.Spec;
            }
            else
            {
                spec = ToSpec(body.Conn, body.Url, body.Auth, body.ClientId, body.ClientSecret,
                    body.Tenant, body.Username, body.Cloud, body.Authority);
                service = DataverseConnector.Connect(spec, _ => { });
            }

            using var ownedService = service;
            var report = new ConnectivityProbe(ownedService).Run(spec);
            watch.Stop();

            return new
            {
                ok = true,
                elapsedSeconds = Math.Round(watch.Elapsed.TotalSeconds, 2),
                orgUrl = spec.OrgUrl,
                authMode = spec.AuthMode.ToString(),
                cloud = spec.Cloud.Name,
                user = new
                {
                    id = report.UserId,
                    fullName = report.UserFullName,
                    domainName = report.DomainName,
                    disabled = report.UserDisabled,
                    businessUnit = report.BusinessUnitName
                },
                org = new
                {
                    friendlyName = report.OrgFriendlyName,
                    uniqueName = report.OrgUniqueName,
                    version = report.OrgVersion
                },
                roles = new
                {
                    direct = report.DirectRoles.Select(r => r.Name).ToArray(),
                    viaTeams = report.TeamRoles.Select(r => new { role = r.RoleName, team = r.TeamName }).ToArray(),
                    distinct = report.DistinctRoleCount
                },
                counts = report.Counts.Select(c => new
                {
                    entity = c.Entity,
                    group = c.LogicalGroup,
                    count = c.Count,
                    error = c.Error,
                    note = c.Note,
                    ms = Math.Round(c.Elapsed.TotalMilliseconds)
                }).ToArray(),
                scale = report.Scale is null ? null : new
                {
                    assignedRoles = report.Scale.AssignedRoles,
                    allRoles = report.Scale.AllRoles,
                    perRole = report.Scale.PerRolePrivileges,
                    sampleRole = report.Scale.SampleRoleName,
                    assignedRows = report.Scale.AssignedRows,
                    allRows = report.Scale.AllRows,
                    allIsHuge = report.Scale.AllIsHuge
                },
                issues = report.Issues.Select(i => new { step = i.Step, message = i.Message, fatal = i.Fatal }).ToArray()
            };
        }));

        app.MapPost("/api/snapshot", (SnapshotRequest body) => Api.Run(() =>
        {
            if (jobs.IsBusy)
                return Api.Conflict("已经有一个抽取任务在跑，等它结束再开始。");

            var useHosted = hostedSessionFactory is not null
                            && string.IsNullOrWhiteSpace(body.Conn)
                            && string.IsNullOrWhiteSpace(body.Url);

            ConnectionSpec? spec = null;
            Func<ReadOnlyService>? serviceCreator = null;
            if (useHosted)
            {
                var probe = hostedSessionFactory!()
                            ?? throw new UsageException("工作台尚未连接任何环境，请先在顶部连接栏连接 Online 或 OP 环境。");
                spec = probe.Spec;
                probe.Service.Dispose();
                serviceCreator = () =>
                {
                    var live = hostedSessionFactory!()
                               ?? throw new ConnectionFailedException("工作台连接已断开，请重新连接后再抽取快照。");
                    return live.Service;
                };
            }
            else
            {
                spec = ToSpec(body.Conn, body.Url, body.Auth, body.ClientId, body.ClientSecret,
                    body.Tenant, body.Username, body.Cloud, body.Authority);
            }

            var outDir = ResolveSnapshotOutDir(body.OutDir);

            // 先校验参数再占坑，否则非法 roleScope 会把 busy 标志永久占住
            var options = ExtractOptions.Parse(body.RoleScope);

            var job = new SnapshotJob
            {
                Id = Guid.NewGuid().ToString("N")[..8],
                StartedAt = DateTimeOffset.Now
            };

            if (!jobs.TryStart(job))
                return Api.Conflict("已经有一个抽取任务在跑。");

            _ = Task.Run(() => RunSnapshot(job, spec, outDir, jobs, options, serviceCreator));
            return Api.Accepted(new { jobId = job.Id });
        }));

        app.MapGet("/api/snapshot/{id}", (string id) =>
        {
            var job = jobs.Get(id);
            if (job is null)
                return Api.NotFound("任务不存在（进程重启后旧任务会丢失）。");

            return Api.Ok(new
            {
                id = job.Id,
                state = job.State,
                currentStep = job.CurrentStep,
                message = job.Message,
                error = job.Error,
                path = job.Path,
                elapsedSeconds = Math.Round(job.ElapsedSeconds, 1),
                steps = job.GetStepsSnapshot().Select(s => new { step = s.Step, rows = s.Rows, ms = Math.Round(s.ElapsedMs), done = s.Done }).ToArray()
            });
        });

        app.MapPost("/api/report", (ReportRequest body) => Api.Run(() =>
        {
            var snapshot = RequireSnapshot(body.Snapshot);
            var spec = RequireReport(body.Report);

            var watch = Stopwatch.StartNew();
            var table = ReportService.Run(snapshot, spec, body.Filter?.ToFilter() ?? new ReportFilter());
            watch.Stop();

            return new
            {
                report = spec.Name,
                title = spec.Title,
                data = Payload.FromTable(table, watch.ElapsedMilliseconds)
            };
        }));

        app.MapPost("/api/export", (ExportRequest body) => Api.Run(() =>
        {
            var snapshot = RequireSnapshot(body.Snapshot);
            var format = (body.Format ?? "xlsx").Trim().ToLowerInvariant();
            if (format is not ("xlsx" or "csv"))
                throw new UsageException($"不支持的导出格式：'{body.Format}'（仅支持 xlsx 或 csv）。");
            var filter = body.Filter?.ToFilter() ?? new ReportFilter();
            var info = SnapshotLabel(snapshot);

            if ((body.Report ?? "").Equals("all", StringComparison.OrdinalIgnoreCase))
            {
                if (format == "csv")
                {
                    var files = new List<object>();
                    foreach (var spec in ReportCatalog.All)
                    {
                        var table = ReportService.Run(snapshot, spec, filter);
                        var path = AppPaths.NewOutFile($"{spec.Name}", "csv");
                        CsvExporter.Write(path, table);
                        files.Add(new { fileName = Path.GetFileName(path), url = DownloadUrl(path), rows = table.Rows.Count });
                    }
                    return new { kind = "csv-all", files };
                }

                var sheets = ReportCatalog.All
                    .Select(spec => new XlsxExporter.SheetContent(spec.Title, spec.Sheet, ReportService.Run(snapshot, spec, filter)))
                    .ToList();

                var xlsxPath = AppPaths.NewOutFile("dvsec_all", "xlsx");
                var written = XlsxExporter.Write(xlsxPath, sheets, info);

                return new
                {
                    kind = "xlsx",
                    fileName = Path.GetFileName(xlsxPath),
                    url = DownloadUrl(xlsxPath),
                    reports = sheets.Count,
                    sheets = written.Worksheets,   // 实际 worksheet 数（超限报表会拆成多页）
                    sizeBytes = new FileInfo(xlsxPath).Length,
                    rows = written.Rows
                };
            }

            var reportSpec = RequireReport(body.Report);
            var single = ReportService.Run(snapshot, reportSpec, filter);

            if (format == "csv")
            {
                var path = AppPaths.NewOutFile(reportSpec.Name, "csv");
                CsvExporter.Write(path, single);
                return new { kind = "csv", fileName = Path.GetFileName(path), url = DownloadUrl(path), rows = single.Rows.Count };
            }

            var file = AppPaths.NewOutFile(reportSpec.Name, "xlsx");
            XlsxExporter.Write(file, [new XlsxExporter.SheetContent(reportSpec.Title, reportSpec.Sheet, single)], info);
            return new
            {
                kind = "xlsx",
                fileName = Path.GetFileName(file),
                url = DownloadUrl(file),
                rows = single.Rows.Count,
                sizeBytes = new FileInfo(file).Length
            };
        }));

        app.MapGet("/api/tables", (string? snapshot) => Api.Run(() =>
        {
            var path = RequireSnapshot(snapshot);
            using var connection = SnapshotWriter.OpenReadOnly(path);
            using var command = connection.CreateCommand();
            command.CommandText =
                "SELECT name, type FROM sqlite_master " +
                "WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' " +
                "ORDER BY CASE type WHEN 'view' THEN 0 ELSE 1 END, name";

            var tables = new List<object>();
            using var reader = command.ExecuteReader();
            while (reader.Read())
            {
                var name = reader.GetString(0);
                tables.Add(new { name, type = reader.GetString(1), rows = CountRows(connection, name) });
            }

            return new { tables };
        }));

        app.MapPost("/api/sql", (SqlRequest body) => Api.Run(() =>
        {
            var path = RequireSnapshot(body.Snapshot);
            var sql = (body.Sql ?? "").Trim();
            Api.RequireReadOnlySql(sql);

            var watch = Stopwatch.StartNew();
            var table = ReportService.RunRaw(path, sql);
            watch.Stop();

            return new
            {
                data = Payload.FromTable(table, watch.ElapsedMilliseconds)
            };
        }));

        app.MapPost("/api/export-query", (QueryExportRequest body) => Api.Run(() =>
        {
            var path = RequireSnapshot(body.Snapshot);
            var sql = (body.Sql ?? "").Trim();
            Api.RequireReadOnlySql(sql);

            var format = (body.Format ?? "csv").Trim().ToLowerInvariant();
            if (format is not ("csv" or "xlsx"))
                throw new UsageException($"不支持的导出格式：'{body.Format}'（仅支持 csv 或 xlsx）。");
            var table = ReportService.RunRaw(path, sql);

            if (format == "xlsx")
            {
                var file = AppPaths.NewOutFile("query", "xlsx");
                XlsxExporter.Write(file, [new XlsxExporter.SheetContent("查询结果", "query", table)], SnapshotLabel(path));
                return new
                {
                    kind = "xlsx",
                    fileName = Path.GetFileName(file),
                    url = DownloadUrl(file),
                    rows = table.Rows.Count
                };
            }

            var csvPath = AppPaths.NewOutFile("query", "csv");
            CsvExporter.Write(csvPath, table);
            return new
            {
                kind = "csv",
                fileName = Path.GetFileName(csvPath),
                url = DownloadUrl(csvPath),
                rows = table.Rows.Count
            };
        }));

        // 演示数据：不连任何环境，生成一份合成快照，方便先看界面与报表格式
        app.MapPost("/api/demo", () => Api.Run(() =>
        {
            var path = DemoCommand.CreateDemoSnapshot(Path.Combine(AppPaths.SnapDir, "demo.db"));
            return new { path, fileName = Path.GetFileName(path) };
        }));

        app.MapGet("/api/file/{name}", (string name) =>
        {
            // 只允许 out 目录下的文件名，不接受任何路径分隔符
            if (name.Contains('/') || name.Contains('\\') || name.Contains(".."))
                return Api.NotFound("非法文件名。");

            var path = Path.Combine(AppPaths.OutDir, name);
            if (!AppPaths.IsInsideOutDir(path))
                return Api.NotFound("文件不存在。");

            var contentType = Path.GetExtension(path).ToLowerInvariant() switch
            {
                ".csv" => "text/csv; charset=utf-8",
                ".xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                _ => "application/octet-stream"
            };

            return Results.File(path, contentType, name);
        });

        // 静态页：public/ 磁盘优先，嵌入资源兜底
        app.MapGet("/", () => Serve("index.html"));
        app.MapGet("/{file}", (string file) =>
            file.Contains('.') ? Serve(file) : Results.NotFound());

        app.MapGet("/api/health", () => Results.Text("ok"));
    }

    private static IResult Serve(string file)
    {
        var bytes = WebAssets.Read(file);
        return bytes is null
            ? Results.NotFound($"未找到页面资源：{file}")
            : Results.Bytes(bytes, WebAssets.ContentType(file));
    }

    private static object[] ListSnapshots()
    {
        try
        {
            return Directory.EnumerateFiles(AppPaths.SnapDir, "*.db")
                .Select(path =>
                {
                    var info = new FileInfo(path);
                    Dictionary<string, string> meta;
                    try { meta = ReportService.ReadInfo(path); }
                    catch { meta = new Dictionary<string, string>(); }

                    return new
                    {
                        fileName = info.Name,
                        path = Path.GetFullPath(path),
                        sizeBytes = info.Length,
                        modifiedAt = info.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss"),
                        orgName = meta.GetValueOrDefault("org_name"),
                        orgUrl = meta.GetValueOrDefault("org_url"),
                        orgVersion = meta.GetValueOrDefault("org_version"),
                        whoami = meta.GetValueOrDefault("whoami"),
                        roleScope = meta.GetValueOrDefault("roleprivilege_scope"),
                        roleScopeText = meta.GetValueOrDefault("roleprivilege_scope_text"),
                        rolesCovered = meta.GetValueOrDefault("roleprivilege_roles_covered"),
                        rolesTotal = meta.GetValueOrDefault("roleprivilege_roles_total")
                    };
                })
                .OrderByDescending(s => s.modifiedAt)
                .ToArray<object>();
        }
        catch
        {
            return [];
        }
    }

    // ---------------- 快照目录管理 ----------------

    /// <summary>snap 目录里允许本工具删除的文件后缀。不在表里的一律不碰。</summary>
    private static readonly string[] SnapFileSuffixes =
    [
        ".db", ".db-shm", ".db-wal",
        ".db.incomplete", ".db-shm.incomplete", ".db-wal.incomplete"
    ];

    private const string KindSnapshot = "snapshot";
    private const string KindDemo = "demo";
    private const string KindIncomplete = "incomplete";
    private const string KindSidecar = "sidecar";

    /// <summary>按文件名判断类型；返回 null 表示不是快照文件，不参与清理。</summary>
    private static string? ClassifySnapFile(string? fileName)
    {
        if (string.IsNullOrWhiteSpace(fileName))
            return null;

        // 长后缀先判，否则 "x.db.incomplete" 会被误认成普通 ".db"
        if (fileName.EndsWith(".db.incomplete", StringComparison.OrdinalIgnoreCase)
            || fileName.EndsWith(".db-shm.incomplete", StringComparison.OrdinalIgnoreCase)
            || fileName.EndsWith(".db-wal.incomplete", StringComparison.OrdinalIgnoreCase))
            return KindIncomplete;

        if (fileName.EndsWith(".db-shm", StringComparison.OrdinalIgnoreCase)
            || fileName.EndsWith(".db-wal", StringComparison.OrdinalIgnoreCase))
            return KindSidecar;

        if (fileName.EndsWith(".db", StringComparison.OrdinalIgnoreCase))
            return fileName.Equals("demo.db", StringComparison.OrdinalIgnoreCase) ? KindDemo : KindSnapshot;

        return null;
    }

    /// <summary>
    /// 只接受 snap 目录顶层的裸文件名。任何带路径分隔符、非法字符、或落在目录外的输入都拒绝，
    /// 避免这条删除接口变成任意文件删除。
    /// </summary>
    private static string? SafeSnapPath(string? fileName)
    {
        if (string.IsNullOrWhiteSpace(fileName))
            return null;

        var name = fileName.Trim();
        if (name != Path.GetFileName(name))
            return null;
        if (name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
            return null;
        if (ClassifySnapFile(name) is null)
            return null;

        var root = Path.GetFullPath(AppPaths.SnapDir).TrimEnd(Path.DirectorySeparatorChar)
                   + Path.DirectorySeparatorChar;
        var full = Path.GetFullPath(Path.Combine(root, name));
        return full.StartsWith(root, StringComparison.OrdinalIgnoreCase) ? full : null;
    }

    private static object BuildStorageReport()
    {
        var root = Path.GetFullPath(AppPaths.SnapDir);
        var present = new HashSet<string>(
            Directory.EnumerateFiles(root).Select(Path.GetFileName).OfType<string>(),
            StringComparer.OrdinalIgnoreCase);

        var files = new List<object>();
        var sidecars = new List<string>();
        var allNames = present.ToList();
        long totalBytes = 0, snapshotBytes = 0, incompleteBytes = 0, sidecarBytes = 0, demoBytes = 0;
        long foldedSidecarBytes = 0;
        int snapshotCount = 0, incompleteCount = 0, sidecarCount = 0, demoCount = 0, fileCount = 0;

        // 快照在前、演示其次、失败残留第三、伴生件最后：列表要按"能不能用"排，不是按时间
        static int KindRank(string kind) => kind switch
        {
            KindSnapshot => 0,
            KindDemo => 1,
            KindIncomplete => 2,
            _ => 3
        };

        var ordered = allNames
            .Where(n => ClassifySnapFile(n) is not null)
            .OrderBy(n => KindRank(ClassifySnapFile(n)!))
            .ThenByDescending(n => new FileInfo(Path.Combine(root, n)).LastWriteTime);

        foreach (var name in ordered)
        {
            var kind = ClassifySnapFile(name);
            if (kind is null)
                continue;

            var info = new FileInfo(Path.Combine(root, name));
            var bytes = info.Exists ? info.Length : 0;
            totalBytes += bytes;
            fileCount++;

            var orphan = false;
            Dictionary<string, string> meta = new();
            switch (kind)
            {
                case KindSnapshot:
                    snapshotCount++;
                    snapshotBytes += bytes;
                    try { meta = ReportService.ReadInfo(info.FullName); }
                    catch { /* 损坏的库不该让整页报错 */ }
                    break;
                case KindDemo:
                    demoCount++;
                    demoBytes += bytes;
                    try { meta = ReportService.ReadInfo(info.FullName); }
                    catch { /* 同上 */ }
                    break;
                case KindIncomplete:
                    incompleteCount++;
                    incompleteBytes += bytes;
                    break;
                default:
                    sidecarCount++;
                    sidecarBytes += bytes;
                    // 主库已经不在了，这对 -shm/-wal 就是纯垃圾
                    var owner = name[..^4];
                    orphan = !present.Contains(owner) && !present.Contains(owner + ".incomplete");
                    if (!orphan)
                    {
                        // 正常伴生件不占列表位置，折叠成一行说明即可。
                        // 这里必须 continue（作用于 foreach），break 只跳出 switch。
                        sidecars.Add(name);
                        foldedSidecarBytes += bytes;
                        continue;
                    }
                    break;
            }

            files.Add(new
            {
                fileName = name,
                kind,
                sizeBytes = bytes,
                sizeText = SizeText(bytes),
                modifiedAt = info.Exists ? info.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss") : null,
                orgName = meta.GetValueOrDefault("org_name"),
                roleScopeText = meta.GetValueOrDefault("roleprivilege_scope_text"),
                rolesCovered = meta.GetValueOrDefault("roleprivilege_roles_covered"),
                rolesTotal = meta.GetValueOrDefault("roleprivilege_roles_total"),
                orphan
            });
        }

        return new
        {
            dir = root,
            files = files.ToArray(),
            sidecars = new
            {
                count = sidecars.Count,
                names = sidecars.ToArray(),
                text = sidecars.Count == 0
                    ? null
                    : $"另有 {sidecars.Count} 个伴生文件（{SizeText(foldedSidecarBytes)}），随主库一起删除"
            },
            totals = new
            {
                count = fileCount,
                bytes = totalBytes,
                bytesText = SizeText(totalBytes),
                snapshotCount,
                snapshotBytes,
                snapshotBytesText = SizeText(snapshotBytes),
                demoCount,
                demoBytes,
                demoBytesText = SizeText(demoBytes),
                incompleteCount,
                incompleteBytes,
                incompleteBytesText = SizeText(incompleteBytes),
                sidecarCount,
                sidecarBytes,
                sidecarBytesText = SizeText(sidecarBytes)
            }
        };
    }

    /// <summary>删主库时要连带的伴生文件（-shm/-wal），预演和实删共用这一处逻辑。</summary>
    private static IEnumerable<string> ExpandSnapshotTargets(string path)
    {
        yield return path;
        if (!path.EndsWith(".db", StringComparison.OrdinalIgnoreCase))
            yield break;
        yield return path + "-shm";
        yield return path + "-wal";
    }

    private static object DeleteSnapshotFiles(IReadOnlyCollection<string> names)
    {
        var deleted = new List<string>();
        var skipped = new List<string>();
        var failed = new List<object>();
        long freed = 0;

        // 报表查询用的连接回到池里后仍占着文件句柄。删之前把空闲连接全部清掉，
        // 否则刚查过的快照会一直报 "being used by another process"。
        SqliteConnection.ClearAllPools();

        foreach (var raw in names.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            var path = SafeSnapPath(raw);
            if (path is null)
            {
                skipped.Add(raw);
                continue;
            }

            if (!File.Exists(path))
            {
                skipped.Add(raw);
                continue;
            }

            // 删主库时连带 -shm/-wal，否则留下孤立伴生文件
            var targets = ExpandSnapshotTargets(path).ToList();

            foreach (var target in targets)
            {
                try
                {
                    if (!File.Exists(target))
                        continue;
                    var size = new FileInfo(target).Length;
                    File.SetAttributes(target, FileAttributes.Normal);
                    File.Delete(target);
                    deleted.Add(Path.GetFileName(target));
                    freed += size;
                }
                catch (Exception ex)
                {
                    // 文件被报表查询占用时删不掉，如实报出来而不是假装成功
                    failed.Add(new { fileName = Path.GetFileName(target), error = ex.Message });
                }
            }
        }

        return new
        {
            deleted,
            skipped,
            failed,
            freedBytes = freed,
            freedText = SizeText(freed),
            storage = BuildStorageReport()
        };
    }

    private static object CleanupSnapshots(StorageCleanupRequest body)
    {
        var removeIncomplete = body.RemoveIncomplete ?? true;
        var removeOrphan = body.RemoveOrphanSidecars ?? true;
        var keepRecent = body.KeepRecent;

        var root = Path.GetFullPath(AppPaths.SnapDir);
        var all = Directory.EnumerateFiles(root)
            .Select(Path.GetFileName)
            .OfType<string>()
            .Where(n => ClassifySnapFile(n) is not null)
            .ToList();

        var present = new HashSet<string>(all, StringComparer.OrdinalIgnoreCase);
        var targets = new List<string>();

        if (removeIncomplete)
            targets.AddRange(all.Where(n => ClassifySnapFile(n) == KindIncomplete));

        if (removeOrphan)
            foreach (var name in all.Where(n => ClassifySnapFile(n) == KindSidecar))
            {
                var owner = name[..^4];
                if (!present.Contains(owner) && !present.Contains(owner + ".incomplete"))
                    targets.Add(name);
            }

        if (keepRecent is >= 0)
        {
            var survivors = all
                .Where(n => ClassifySnapFile(n) == KindSnapshot)
                .Select(n => new FileInfo(Path.Combine(root, n)))
                .OrderByDescending(f => f.LastWriteTime)
                .Skip(keepRecent.Value)
                .Select(f => f.Name);

            targets.AddRange(survivors);
        }

        if (targets.Count == 0)
            return new
            {
                deleted = Array.Empty<string>(),
                skipped = Array.Empty<string>(),
                failed = Array.Empty<object>(),
                dryRun = body.DryRun == true,
                planned = Array.Empty<string>(),
                message = "没有需要清理的文件。",
                storage = BuildStorageReport()
            };

        // 预演：只算清单不删，让前端能先报出"将删除 N 个文件 / 释放多少"再动手
        if (body.DryRun == true)
        {
            var planned = targets
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .Select(SafeSnapPath)
                .OfType<string>()
                .Where(File.Exists)
                .SelectMany(ExpandSnapshotTargets)
                .Where(File.Exists)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToArray();

            var plannedBytes = planned.Sum(p => new FileInfo(p).Length);

            return new
            {
                deleted = Array.Empty<string>(),
                skipped = Array.Empty<string>(),
                failed = Array.Empty<object>(),
                dryRun = true,
                planned = planned.Select(Path.GetFileName).ToArray(),
                plannedBytes,
                plannedText = SizeText(plannedBytes),
                storage = BuildStorageReport()
            };
        }

        return DeleteSnapshotFiles(targets);
    }

    private static string SizeText(long bytes)
        => bytes >= 1024L * 1024 * 1024 ? $"{bytes / 1024.0 / 1024 / 1024:0.##} GB"
           : bytes >= 1024 * 1024 ? $"{bytes / 1024.0 / 1024:0.##} MB"
           : bytes >= 1024 ? $"{bytes / 1024.0:0.#} KB"
           : $"{bytes} B";

    private static void RunSnapshot(
        SnapshotJob job, ConnectionSpec spec, string outDir, JobStore jobs, ExtractOptions options, Func<ReadOnlyService>? serviceCreator = null)
    {
        string? dbPath = null;
        string? tempPath = null;
        try
        {
            job.CurrentStep = "连接环境";
            using var service = serviceCreator is not null
                ? serviceCreator()
                : DataverseConnector.Connect(spec, info => job.Message = info.Message);

            var orgName = service.ConnectedOrgUniqueName ?? new Uri(spec.OrgUrl).Host.Split('.')[0];
            dbPath = Path.Combine(outDir, $"{Sanitize(orgName)}_{DateTime.Now:yyyyMMdd_HHmmss}.db");
            tempPath = dbPath + ".incomplete";

            job.CurrentStep = "抽取中";
            using (var writer = SnapshotWriter.Create(tempPath))
            {
                var builder = new SnapshotBuilder(
                    service, writer,
                    step => { job.CurrentStep = step; job.Message = null; },
                    progress => job.Message = progress,
                    completed => job.AddStep(new JobStep(completed.Step, completed.Rows, completed.Elapsed.TotalMilliseconds, true)));
                var steps = builder.Build(spec, options);

                job.ReplaceSteps(steps.Select(s =>
                    new JobStep(s.Step, s.Rows, s.Elapsed.TotalMilliseconds, true)));

                writer.SetInfo("org_name", service.ConnectedOrgFriendlyName ?? orgName);
                writer.SetInfo("org_version", service.ConnectedOrgVersion ?? string.Empty);
                writer.SetInfo("org_url", spec.OrgUrl);
                writer.SetInfo("auth_mode", spec.AuthMode.ToString());
                writer.SetInfo("cloud", spec.Cloud.Name);
                writer.SetInfo("roleprivilege_scope_text", options.Description);
            }

            foreach (var sidecar in new[] { tempPath + "-wal", tempPath + "-shm" })
            {
                if (File.Exists(sidecar))
                    File.Delete(sidecar);
            }

            File.Move(tempPath, dbPath, overwrite: true);

            job.Path = Path.GetFullPath(dbPath);
            job.State = "done";
            job.CurrentStep = null;
        }
        catch (Exception ex)
        {
            job.State = "failed";
            job.Error = ex is ConnectionFailedException ? ex.Message : ErrorFormatter.Describe(ex);

            // 失败一定要落到日志文件：否则用户只看到 UI 一句话，排查时什么线索都没有。
            Log.Error(ex, "抽取失败（步骤：{Step}）", job.CurrentStep);

            // 清理半成品临时文件，避免残留垃圾。
            if (tempPath is not null)
            {
                foreach (var suffix in new[] { "", "-wal", "-shm" })
                {
                    var path = tempPath + suffix;
                    try { if (File.Exists(path)) File.Delete(path); }
                    catch (Exception cleanupError) { Log.Warning(cleanupError, "删除半成品快照失败：{Path}", path); }
                }
                job.Error += $"\n（失败时生成的半成品快照已删除：{Path.GetFileName(tempPath)}）";
            }
        }
        finally
        {
            job.FinishedAt = DateTimeOffset.Now;
            job.Message = null;
            jobs.Finish(job);
        }
    }

    private static ConnectionSpec ToSpec(
        string? conn, string? url, string? auth, string? clientId, string? clientSecret,
        string? tenant, string? username, string? cloud, string? authority)
        => ConnectionSpec.Create(
            conn: string.IsNullOrWhiteSpace(conn) ? null : conn,
            url: string.IsNullOrWhiteSpace(url) ? null : url,
            auth: string.IsNullOrWhiteSpace(auth) ? "auto" : auth,
            clientId: string.IsNullOrWhiteSpace(clientId) ? null : clientId,
            clientSecret: string.IsNullOrWhiteSpace(clientSecret) ? null : clientSecret,
            tenantId: string.IsNullOrWhiteSpace(tenant) ? null : tenant,
            username: string.IsNullOrWhiteSpace(username) ? null : username,
            cloud: string.IsNullOrWhiteSpace(cloud) ? "auto" : cloud,
            authority: string.IsNullOrWhiteSpace(authority) ? null : authority,
            requireNewInstance: true);

    private static bool IsAllowedLocalOrigin(HttpRequest request, int port)
    {
        var secFetchSite = request.Headers["Sec-Fetch-Site"].FirstOrDefault();
        if (!string.IsNullOrEmpty(secFetchSite)
            && !secFetchSite.Equals("same-origin", StringComparison.OrdinalIgnoreCase)
            && !secFetchSite.Equals("none", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var origin = request.Headers.Origin.FirstOrDefault();
        if (!string.IsNullOrEmpty(origin))
        {
            if (!IsLocalhostUri(origin, port))
                return false;
        }

        var referer = request.Headers.Referer.FirstOrDefault();
        if (!string.IsNullOrEmpty(referer) && !IsLocalhostUri(referer, port))
            return false;

        return true;
    }

    private static bool IsLocalhostUri(string raw, int port)
    {
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var uri))
            return false;
        if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)
            return false;
        var host = uri.Host;
        var isLocalHost = host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
                          || host.Equals("127.0.0.1", StringComparison.Ordinal)
                          || host.Equals("::1", StringComparison.Ordinal)
                          || host.Equals("[::1]", StringComparison.Ordinal);
        return isLocalHost && uri.Port == port;
    }

    private static string ResolveSnapshotOutDir(string? requested)
    {
        var snapRoot = Path.GetFullPath(AppPaths.SnapDir)
            .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        var snapRootWithSep = snapRoot + Path.DirectorySeparatorChar;

        if (string.IsNullOrWhiteSpace(requested))
            return AppPaths.Ensure(snapRoot);

        var candidate = Path.IsPathRooted(requested)
            ? Path.GetFullPath(requested)
            : Path.GetFullPath(Path.Combine(snapRoot, requested));

        if (!candidate.Equals(snapRoot, StringComparison.OrdinalIgnoreCase)
            && !candidate.StartsWith(snapRootWithSep, StringComparison.OrdinalIgnoreCase))
        {
            throw new UsageException($"快照输出目录必须位于快照目录（{snapRoot}）内。");
        }

        return AppPaths.Ensure(candidate);
    }

    private static string RequireSnapshot(string? snapshot)
    {
        if (string.IsNullOrWhiteSpace(snapshot))
            throw new UsageException("没有选择快照。先在「连接与抽取」页抽一次，或选一个已有快照。");

        var snapRoot = Path.GetFullPath(AppPaths.SnapDir)
            .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
            + Path.DirectorySeparatorChar;

        var path = Path.IsPathRooted(snapshot)
            ? Path.GetFullPath(snapshot)
            : Path.GetFullPath(Path.Combine(AppPaths.SnapDir, snapshot));

        if (!path.StartsWith(snapRoot, StringComparison.OrdinalIgnoreCase))
            throw new UsageException("快照路径必须位于 snap 目录内。");

        if (!path.EndsWith(".db", StringComparison.OrdinalIgnoreCase))
            throw new UsageException("只允许访问 .db 快照文件。");

        if (!File.Exists(path))
            throw new UsageException($"快照文件不存在：{path}");

        return path;
    }

    private static ReportSpec RequireReport(string? report)
    {
        if (string.IsNullOrWhiteSpace(report))
            throw new UsageException("没有选择报表。");

        return ReportCatalog.Find(report)
               ?? throw new UsageException($"未知报表：{report}");
    }

    private static string SnapshotLabel(string snapshot)
    {
        try
        {
            var info = ReportService.ReadInfo(snapshot);
            var org = info.GetValueOrDefault("org_name") ?? Path.GetFileNameWithoutExtension(snapshot);
            var when = File.GetLastWriteTime(snapshot).ToString("yyyy-MM-dd HH:mm");
            return $"{org} · 快照 {when}{DvSec.Cli.Cli.ReportCommand.DescribeRoleScope(info)}";
        }
        catch
        {
            return Path.GetFileNameWithoutExtension(snapshot);
        }
    }

    private static long? CountRows(SqliteConnection connection, string table)
    {
        try
        {
            using var command = connection.CreateCommand();
            command.CommandText = $"SELECT COUNT(*) FROM \"{table.Replace("\"", "\"\"")}\"";
            return Convert.ToInt64(command.ExecuteScalar());
        }
        catch
        {
            return null;
        }
    }

    private static string DownloadUrl(string path)
        => "/api/file/" + Uri.EscapeDataString(Path.GetFileName(path));

    private static string Sanitize(string value)
        => string.Concat(value.Where(ch => char.IsLetterOrDigit(ch) || ch is '_' or '-'));
}

/// <summary>统一的 JSON 返回形状：成功 { ok:true, ... }，失败 { ok:false, error, detail }。</summary>
public static class Api
{
    public static IResult Ok(object body) => Results.Json(new { ok = true, data = body });

    public static IResult Accepted(object body) => Results.Json(new { ok = true, data = body }, statusCode: 202);

    public static IResult Conflict(string message) =>
        Results.Json(new { ok = false, error = message }, statusCode: 409);

    public static IResult NotFound(string message) =>
        Results.Json(new { ok = false, error = message }, statusCode: 404);

    public static IResult Run(Func<object> action)
    {
        try
        {
            var value = action();
            // lambda 里可能已经构造了 IResult（Accepted / Conflict / NotFound）：
            // 必须原样返回，否则会被 Ok() 再包一层，变成
            // {"ok":true,"data":{"statusCode":202,"value":...}}，前端就拿不到 data.jobId。
            return value is IResult result ? result : Ok(value);
        }
        catch (UsageException ex)
        {
            return Results.Json(new { ok = false, kind = "usage", error = ex.Message }, statusCode: 400);
        }
        catch (Exception ex)
        {
            return Results.Json(new
            {
                ok = false,
                kind = "server",
                error = ex.Message,
                detail = ErrorFormatter.Describe(ex)
            }, statusCode: 500);
        }
    }

    /// <summary>只放行单条 SELECT / WITH：快照库本身已设 query_only=ON，这里再做语法层拦截。</summary>
    public static void RequireReadOnlySql(string sql) => ReadOnlySqlGuard.Validate(sql);
}
