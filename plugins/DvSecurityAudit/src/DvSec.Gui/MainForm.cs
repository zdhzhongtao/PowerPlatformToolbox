using System.Data;
using System.Diagnostics;
using DvSec.Cli.Cli;
using DvSec.Cli.Common;
using DvSec.Cli.Connection;
using DvSec.Cli.Export;
using DvSec.Cli.Extract;
using DvSec.Cli.Reports;
using DvSec.Cli.Store;
using Microsoft.Data.Sqlite;

namespace DvSec.Gui;

public sealed class MainForm : Form
{
    // ---------- 连接页 ----------
    private readonly ComboBox _auth = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 320 };
    private readonly TextBox _url = new();
    private readonly TextBox _username = new();
    private readonly TextBox _clientId = new();
    private readonly TextBox _tenant = new();
    private readonly TextBox _secret = new() { UseSystemPasswordChar = true };
    private readonly TextBox _connString = new() { Multiline = true, ScrollBars = ScrollBars.Vertical, Height = 70 };
    private readonly GroupBox _gbConn = new();
    private readonly Button _testBtn = new() { Text = "① 测试连接", Width = 130, Height = 36 };
    private readonly Button _snapshotBtn = new() { Text = "② 开始抽取快照", Width = 170, Height = 36 };
    private readonly Button _demoBtn = new() { Text = "先看演示数据", Width = 140, Height = 36 };
    private readonly Button _openOutBtn = new() { Text = "打开输出目录", Width = 130, Height = 36 };
    private readonly ProgressBar _progress = new() { Style = ProgressBarStyle.Marquee, Visible = false };
    private readonly Label _connectStatus = new() { AutoSize = false, Height = 22, Text = "填好连接信息后点「测试连接」。" };
    private readonly RichTextBox _log = new()
    {
        Dock = DockStyle.Fill,
        ReadOnly = true,
        BackColor = Color.White,
        BorderStyle = BorderStyle.None,
        Font = new Font("Consolas", 9F),
        WordWrap = false
    };

    // ---------- 报表页 ----------
    private readonly ComboBox _snapshotCombo = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 480 };
    private readonly ComboBox _reportCombo = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 460 };
    private readonly Label _snapshotInfo = new() { AutoSize = false, Height = 24, ForeColor = Color.DimGray, Margin = new Padding(2, 2, 2, 4) };
    private readonly TextBox _fUser = new();
    private readonly TextBox _fRole = new();
    private readonly TextBox _fTeam = new();
    private readonly TextBox _fEntity = new();
    private readonly TextBox _fBu = new();
    private readonly CheckBox _excludeDefault = new() { Text = "排除 BU 默认团队", AutoSize = true };
    private readonly ComboBox _depth = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 150 };
    private readonly CheckBox[] _rightChecks;
    private readonly Label _hint = new() { AutoSize = false, Height = 20, ForeColor = Color.DimGray };
    private readonly DataGridView _grid;
    private readonly Label _gridStatus = new() { AutoSize = false, Height = 20, ForeColor = Color.DimGray };
    private readonly Button _queryBtn = new() { Text = "查询", Width = 110, Height = 36 };
    private readonly Button _clearBtn = new() { Text = "清空条件", Width = 100, Height = 36 };
    private readonly Button _exportBtn = new() { Text = "导出当前结果 (Excel)", Width = 180, Height = 36 };
    private readonly Button _exportAllBtn = new() { Text = "导出全部 8 张报表 (Excel)", Width = 200, Height = 36 };

    // ---------- 原始数据页 ----------
    private readonly ComboBox _tableCombo = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 300 };
    private readonly NumericUpDown _limit = new() { Minimum = 100, Maximum = 200000, Value = 5000, Increment = 1000, Width = 100 };
    private readonly DataGridView _rawGrid;
    private readonly Label _rawStatus = new() { AutoSize = false, Height = 20, ForeColor = Color.DimGray };

    private readonly ToolStripStatusLabel _globalStatus = new() { Text = "就绪" };
    private readonly Font _boldCellFont = new("Microsoft YaHei UI", 9F, FontStyle.Bold);

    private string? _snapshot;
    private Dictionary<string, string> _snapshotMeta = new(StringComparer.OrdinalIgnoreCase);
    private DataTable? _rawTable;
    private DataTable? _currentTable;
    private const int MaxPreviewRows = 20000;

    private sealed record SnapshotItem(string Path)
    {
        public override string ToString() => $"{System.IO.Path.GetFileName(Path)}    ({File.GetLastWriteTime(Path):MM-dd HH:mm})";
    }

    private sealed record ReportChoice(ReportSpec Spec)
    {
        public override string ToString() => $"{Spec.Sheet} · {Spec.Title}";
    }

    /// <summary>每张报表哪些筛选框有效 —— 避免"填了不生效"和"多条件互相 AND 成空结果"。</summary>
    private sealed record UiRule(bool User, bool Role, bool Team, bool Entity, bool Bu, bool Rights, bool Depth, bool ExcludeDefaultTeam, string Hint);

    private static readonly Dictionary<string, UiRule> Rules = new(StringComparer.OrdinalIgnoreCase)
    {
        ["team-entities"] = new(false, false, true, true, true, false, false, true, "按团队 / 实体 / 业务部门过滤。Access Team 显示「(无角色)」是正常的：它的权限来自记录级共享，不挂角色。"),
        ["user-roles"] = new(true, true, false, false, false, false, false, false, "看某个人的角色：用户框填姓名或邮箱；角色框可再收窄。来源列区分「直接分配」和「经团队」。"),
        ["user-entities"] = new(true, false, false, true, false, false, true, false, "这个人对每张表的有效权限（直接角色 ∪ 团队角色，取最大深度）。深度选「组织」可快速找高危授权。"),
        ["role-entities"] = new(false, true, false, true, true, false, false, false, "角色是每个业务部门一份副本，所以同名角色会出现多行 —— 看「角色所属BU」区分。"),
        ["role-users"] = new(false, true, false, false, false, false, false, false, "角色框留空 = 所有角色。直接分配和经团队分配分别成行。"),
        ["role-teams"] = new(false, true, true, false, false, false, false, true, "角色挂在哪些团队上；成员数一列可看出影响面。"),
        ["entity-principals"] = new(true, false, false, true, false, true, true, false, "最常用：实体框填 account 或 客户。权限默认八项全查（读/写/创建/删除/追加/追加到/分派/共享）。"),
        ["entity-roles"] = new(false, true, false, true, false, false, false, false, "这张表被哪些角色挂上，以及每个角色的用户数/团队数。")
    };

    public MainForm()
    {
        Text = "Dataverse 权限审计 — 只读（不写入任何数据）";
        ClientSize = new Size(1220, 820);
        MinimumSize = new Size(1040, 700);
        StartPosition = FormStartPosition.CenterScreen;
        Font = new Font("Microsoft YaHei UI", 9F);
        AutoScaleMode = AutoScaleMode.Font;
        BackColor = Color.FromArgb(244, 246, 250);

        _rightChecks =
        [
            new CheckBox { Text = "读", AutoSize = true, Tag = 1 },
            new CheckBox { Text = "写", AutoSize = true, Tag = 2 },
            new CheckBox { Text = "创建", AutoSize = true, Tag = 32 },
            new CheckBox { Text = "删除", AutoSize = true, Tag = 65536 },
            new CheckBox { Text = "追加", AutoSize = true, Tag = 4 },
            new CheckBox { Text = "追加到", AutoSize = true, Tag = 16 },
            new CheckBox { Text = "分派", AutoSize = true, Tag = 524288 },
            new CheckBox { Text = "共享", AutoSize = true, Tag = 262144 }
        ];
        // 默认八项全勾：报表要能查全权限，少勾一项就会在导出里静默丢数据
        foreach (var check in _rightChecks)
            check.Checked = true;

        _grid = NewGrid();
        _rawGrid = NewGrid();

        BuildLayout();
        WireEvents();
        ReloadSnapshots();
        ApplyAuthMode();
        ApplyRules();
        AppendLog("就绪。第一次使用：填连接信息 → 测试连接 → 抽取快照。想先看长什么样，点「先看演示数据」。");
    }

    // ================= 布局 =================

    private void BuildLayout()
    {
        var root = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 3, BackColor = Color.Transparent };
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 54));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 24));

        root.Controls.Add(BuildHeader(), 0, 0);

        var tabs = new TabControl { Dock = DockStyle.Fill, Padding = new Point(16, 6) };
        tabs.TabPages.Add(BuildConnectPage());
        tabs.TabPages.Add(BuildReportPage());
        tabs.TabPages.Add(BuildRawPage());
        root.Controls.Add(tabs, 0, 1);

        var strip = new StatusStrip { SizingGrip = false };
        strip.Items.Add(_globalStatus);
        root.Controls.Add(strip, 0, 2);

        Controls.Add(root);
    }

    private static Control BuildHeader()
    {
        var panel = new Panel { Dock = DockStyle.Fill, BackColor = Color.FromArgb(31, 56, 100) };
        panel.Controls.Add(new Label
        {
            Text = "Dataverse 权限审计",
            ForeColor = Color.White,
            Font = new Font("Microsoft YaHei UI", 15F, FontStyle.Bold),
            AutoSize = true,
            Location = new Point(18, 8)
        });
        panel.Controls.Add(new Label
        {
            Text = "只读抽取 → 本地快照 → 8 张权限报表 · 全程不写入环境",
            ForeColor = Color.FromArgb(198, 212, 235),
            Font = new Font("Microsoft YaHei UI", 9F),
            AutoSize = true,
            Location = new Point(20, 34)
        });
        return panel;
    }

    private TabPage BuildConnectPage()
    {
        var page = new TabPage("① 连接环境") { BackColor = Color.White, Padding = new Padding(12) };
        var split = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1 };
        split.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 700));
        split.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

        var left = new Panel { Dock = DockStyle.Fill, AutoScroll = true };
        var right = new GroupBox { Text = "运行日志", Dock = DockStyle.Fill, Padding = new Padding(8) };
        right.Controls.Add(_log);

        // --- 认证 ---
        var gbAuth = new GroupBox { Text = "连接方式", Dock = DockStyle.Top, AutoSize = true, Padding = new Padding(10, 6, 10, 10) };
        var rows = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2 };
        rows.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 96));
        rows.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        AddRow(rows, "认证方式", _auth);
        AddRow(rows, "组织地址", _url, "https://orgxxxxx.crm.dynamics.com");
        AddRow(rows, "登录用户名", _username, "交互登录时可留空，会弹登录窗");
        AddRow(rows, "ClientId", _clientId, "应用注册的 Application ID");
        AddRow(rows, "TenantId", _tenant, "应用密钥方式必填；设备码可留空");
        AddRow(rows, "ClientSecret", _secret, "只在内存里用，不落盘；建议用环境变量 DVSEC_CLIENT_SECRET");
        gbAuth.Controls.Add(rows);

        // --- 连接字符串 ---
        _gbConn.Text = "连接字符串（已有现成的一整串就粘这里，选「连接字符串」方式）";
        _gbConn.Dock = DockStyle.Top;
        _gbConn.AutoSize = true;
        _gbConn.Padding = new Padding(10, 6, 10, 10);
        _connString.Dock = DockStyle.Top;
        _gbConn.Controls.Add(_connString);

        // --- 操作 ---
        var buttons = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, Padding = new Padding(0, 10, 0, 4), WrapContents = true };
        buttons.Controls.Add(_testBtn);
        buttons.Controls.Add(_snapshotBtn);
        buttons.Controls.Add(_demoBtn);
        buttons.Controls.Add(_openOutBtn);

        _progress.Dock = DockStyle.Top;
        _progress.Height = 12;
        _connectStatus.Dock = DockStyle.Top;
        _connectStatus.Padding = new Padding(2, 6, 2, 0);

        // Dock=Top 是后加的先贴顶，所以倒序添加
        left.Controls.Add(_connectStatus);
        left.Controls.Add(_progress);
        left.Controls.Add(buttons);
        left.Controls.Add(_gbConn);
        left.Controls.Add(gbAuth);

        split.Controls.Add(left, 0, 0);
        split.Controls.Add(right, 1, 0);
        page.Controls.Add(split);
        return page;
    }

    private TabPage BuildReportPage()
    {
        var page = new TabPage("② 查报表") { BackColor = Color.White, Padding = new Padding(12) };

        var root = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 7 };
        for (var i = 0; i < 5; i++)
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));

        var snapBar = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, WrapContents = false };
        snapBar.Controls.Add(LabelOf("快照"));
        snapBar.Controls.Add(_snapshotCombo);
        var browseBtn = new Button { Text = "浏览…", Width = 80, Height = 26 };
        var refreshBtn = new Button { Text = "刷新", Width = 60, Height = 26 };
        browseBtn.Click += (_, _) => BrowseSnapshot();
        refreshBtn.Click += (_, _) => ReloadSnapshots();
        snapBar.Controls.Add(browseBtn);
        snapBar.Controls.Add(refreshBtn);

        var reportBar = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, WrapContents = false };
        reportBar.Controls.Add(LabelOf("报表"));
        reportBar.Controls.Add(_reportCombo);

        _snapshotInfo.Dock = DockStyle.Top;
        _hint.Dock = DockStyle.Top;

        // --- 筛选 ---
        var gbFilter = new GroupBox { Text = "筛选条件（只对当前报表有效的框才可编辑）", Dock = DockStyle.Top, AutoSize = true, Padding = new Padding(8, 4, 8, 8) };

        var filterWrap = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 1 };
        filterWrap.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        filterWrap.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        filterWrap.RowStyles.Add(new RowStyle(SizeType.AutoSize));

        var row1 = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, WrapContents = true };
        row1.Controls.Add(Field("用户", _fUser, 150));
        row1.Controls.Add(Field("角色", _fRole, 150));
        row1.Controls.Add(Field("团队", _fTeam, 150));
        row1.Controls.Add(Field("实体", _fEntity, 150));
        row1.Controls.Add(Field("业务部门", _fBu, 150));

        var row2 = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, WrapContents = true };
        row2.Controls.Add(LabelOf("权限"));
        foreach (var check in _rightChecks)
            row2.Controls.Add(check);

        var row3 = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, WrapContents = true };
        row3.Controls.Add(LabelOf("深度"));
        _depth.Items.AddRange(["不限", "个人及以上", "部门及以上", "上下级及以上", "仅组织"]);
        _depth.SelectedIndex = 0;
        row3.Controls.Add(_depth);
        row3.Controls.Add(_excludeDefault);

        filterWrap.Controls.Add(row1, 0, 0);
        filterWrap.Controls.Add(row2, 0, 1);
        filterWrap.Controls.Add(row3, 0, 2);
        gbFilter.Controls.Add(_hint);
        gbFilter.Controls.Add(filterWrap);

        var buttons = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, WrapContents = true, Padding = new Padding(0, 6, 0, 6) };
        buttons.Controls.Add(_queryBtn);
        buttons.Controls.Add(_clearBtn);
        buttons.Controls.Add(_exportBtn);
        buttons.Controls.Add(_exportAllBtn);

        _gridStatus.Dock = DockStyle.Top;
        _grid.Margin = new Padding(0, 4, 0, 0);

        root.Controls.Add(snapBar, 0, 0);
        root.Controls.Add(reportBar, 0, 1);
        root.Controls.Add(_snapshotInfo, 0, 2);
        root.Controls.Add(gbFilter, 0, 3);
        root.Controls.Add(buttons, 0, 4);
        root.Controls.Add(_grid, 0, 5);
        root.Controls.Add(_gridStatus, 0, 6);

        page.Controls.Add(root);
        return page;
    }

    private TabPage BuildRawPage()
    {
        var page = new TabPage("③ 原始数据（自己拉透视）") { BackColor = Color.White, Padding = new Padding(12) };
        var root = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 3 };
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));

        var bar = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, WrapContents = true };
        bar.Controls.Add(LabelOf("表 / 视图"));
        bar.Controls.Add(_tableCombo);
        bar.Controls.Add(LabelOf("最多行数"));
        bar.Controls.Add(_limit);
        var loadBtn = new Button { Text = "加载", Width = 70, Height = 26 };
        var exportRawBtn = new Button { Text = "导出这张表", Width = 120, Height = 26 };
        loadBtn.Click += async (_, _) => await LoadRawTableAsync();
        exportRawBtn.Click += async (_, _) => await ExportRawAsync();
        bar.Controls.Add(loadBtn);
        bar.Controls.Add(exportRawBtn);
        bar.Controls.Add(LabelOf("提示：v_user_entity_priv / v_role_entity_priv / v_team_entity_priv 最适合直接透视；深度列是数值：1=个人 2=部门 4=上下级 8=组织"));

        root.Controls.Add(bar, 0, 0);
        root.Controls.Add(_rawGrid, 0, 1);
        root.Controls.Add(_rawStatus, 0, 2);

        page.Controls.Add(root);
        return page;
    }

    private static void AddRow(TableLayoutPanel table, string label, Control input, string? hint = null)
    {
        var row = table.RowCount;
        table.RowCount = row + 1;
        table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        table.Controls.Add(new Label { Text = label, AutoSize = true, Anchor = AnchorStyles.Left, Margin = new Padding(4, 8, 6, 2) }, 0, row);

        var cell = new TableLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, ColumnCount = 1 };
        cell.RowCount = hint is null ? 1 : 2;
        cell.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        input.Dock = DockStyle.Fill;
        input.Margin = new Padding(0, 2, 0, 2);
        cell.Controls.Add(input, 0, 0);
        if (hint is not null)
        {
            cell.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            cell.Controls.Add(new Label
            {
                Text = hint,
                AutoSize = true,
                ForeColor = Color.DimGray,
                Font = new Font("Microsoft YaHei UI", 8F),
                Margin = new Padding(0, 0, 0, 4)
            }, 0, 1);
        }
        table.Controls.Add(cell, 1, row);
    }

    private static Label LabelOf(string text) => new()
    {
        Text = text,
        AutoSize = true,
        Margin = new Padding(3, 8, 6, 3),
        Anchor = AnchorStyles.Left
    };

    private static Control Field(string label, TextBox box, int width)
    {
        var wrap = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0, 2, 10, 2) };
        wrap.Controls.Add(new Label { Text = label, AutoSize = true, Margin = new Padding(0, 6, 4, 0) });
        box.Width = width;
        wrap.Controls.Add(box);
        return wrap;
    }

    private static DataGridView NewGrid()
    {
        var grid = new DataGridView
        {
            Dock = DockStyle.Fill,
            BackgroundColor = Color.White,
            BorderStyle = BorderStyle.FixedSingle,
            AllowUserToAddRows = false,
            AllowUserToDeleteRows = false,
            AllowUserToResizeRows = false,
            AllowUserToOrderColumns = true,
            ReadOnly = true,
            RowHeadersVisible = false,
            SelectionMode = DataGridViewSelectionMode.FullRowSelect,
            AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.None,
            ColumnHeadersHeight = 32,
            ColumnHeadersHeightSizeMode = DataGridViewColumnHeadersHeightSizeMode.DisableResizing,
            EnableHeadersVisualStyles = false,
            ClipboardCopyMode = DataGridViewClipboardCopyMode.EnableAlwaysIncludeHeaderText
        };
        grid.ColumnHeadersDefaultCellStyle.BackColor = Color.FromArgb(31, 56, 100);
        grid.ColumnHeadersDefaultCellStyle.ForeColor = Color.White;
        grid.ColumnHeadersDefaultCellStyle.Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold);
        grid.ColumnHeadersDefaultCellStyle.Alignment = DataGridViewContentAlignment.MiddleLeft;
        grid.AlternatingRowsDefaultCellStyle.BackColor = Color.FromArgb(246, 248, 252);
        grid.RowTemplate.Height = 24;
        grid.CellFormatting += GridOnCellFormatting;
        return grid;
    }

    private static void GridOnCellFormatting(object? sender, DataGridViewCellFormattingEventArgs e)
    {
        if (e.Value is not string text)
            return;

        var style = e.CellStyle;
        if (style is null)
            return;

        switch (text)
        {
            case "组织":
                style.ForeColor = Color.FromArgb(192, 0, 0);
                style.Font = new Font(style.Font ?? Control.DefaultFont, FontStyle.Bold);
                break;
            case "上下级":
                style.ForeColor = Color.FromArgb(200, 96, 20);
                break;
            case "部门":
                style.ForeColor = Color.FromArgb(150, 110, 0);
                break;
            case "个人":
                style.ForeColor = Color.Gray;
                break;
        }
    }

    // ================= 事件 =================

    private void WireEvents()
    {
        _auth.Items.AddRange([
            "连接字符串（粘一整串）",
            "交互登录（浏览器弹窗，推荐先试）",
            "应用密钥 ClientSecret",
            "设备码 DeviceCode（弹窗被拦时）"
        ]);
        _auth.SelectedIndex = 1;
        _auth.SelectedIndexChanged += (_, _) => ApplyAuthMode();

        GuiLog.Line += OnLogLine;
        FormClosed += (_, _) => GuiLog.Line -= OnLogLine;

        _testBtn.Click += async (_, _) => await TestConnectionAsync();
        _snapshotBtn.Click += async (_, _) => await TakeSnapshotAsync();
        _demoBtn.Click += (_, _) => UseDemoData();
        _openOutBtn.Click += (_, _) => OpenFolder(AppPaths.OutDir);

        _snapshotCombo.SelectedIndexChanged += (_, _) => OnSnapshotChanged();

        _reportCombo.Items.AddRange(ReportCatalog.All.Select(s => (object)new ReportChoice(s)).ToArray());
        _reportCombo.SelectedIndex = Array.FindIndex(ReportCatalog.All.ToArray(), s => s.Name == "entity-principals");
        _reportCombo.SelectedIndexChanged += (_, _) => ApplyRules();

        _queryBtn.Click += async (_, _) => await QueryAsync();
        _clearBtn.Click += (_, _) => ClearFilters();
        _exportBtn.Click += async (_, _) => await ExportCurrentAsync();
        _exportAllBtn.Click += async (_, _) => await ExportAllAsync();

        _grid.CellDoubleClick += (_, e) => { if (e.RowIndex >= 0) CopyRow(e.RowIndex); };
    }

    private void OnLogLine(string line)
    {
        if (InvokeRequired)
        {
            BeginInvoke(new Action<string>(OnLogLine), line);
            return;
        }
        _log.AppendText(line + Environment.NewLine);
    }

    private void ApplyAuthMode()
    {
        var mode = _auth.SelectedIndex;
        var useConnString = mode == 0;
        _gbConn.Enabled = useConnString;
        _connString.ReadOnly = !useConnString;

        _url.Enabled = !useConnString;
        _username.Enabled = mode == 1;
        _clientId.Enabled = mode is 2 or 3;
        _tenant.Enabled = mode is 2 or 3;
        _secret.Enabled = mode == 2;

        _connectStatus.Text = mode switch
        {
            0 => "整串交给 SDK 解析，最省事；AuthType 写什么就按什么走。",
            1 => "推荐：浏览器弹窗登录。组织地址必填，用户名可留空。",
            2 => "应用注册（client credentials）：ClientId / TenantId / Secret 都要填，且应用必须在 Dataverse 里加过应用用户。",
            3 => "设备码：会弹出一段 code，用它去 microsoft 登录页完成认证；适合交互弹窗被策略拦住时。",
            _ => string.Empty
        };
    }

    private void ApplyRules()
    {
        var spec = CurrentSpec;
        if (spec is null || !Rules.TryGetValue(spec.Name, out var rule))
            return;

        _fUser.Enabled = rule.User;
        _fRole.Enabled = rule.Role;
        _fTeam.Enabled = rule.Team;
        _fEntity.Enabled = rule.Entity;
        _fBu.Enabled = rule.Bu;
        _depth.Enabled = rule.Depth;
        _excludeDefault.Enabled = rule.ExcludeDefaultTeam;
        foreach (var check in _rightChecks)
            check.Enabled = rule.Rights;

        _hint.Text = rule.Hint;
    }

    private ReportSpec? CurrentSpec => (_reportCombo.SelectedItem as ReportChoice)?.Spec;

    /// <summary>仅用于 --screenshot 自检：装好演示数据并切到指定页。</summary>
    internal void ScreenshotSetup(int tabIndex)
    {
        if (tabIndex > 0 && _snapshot is null)
        {
            var path = DemoCommand.CreateDemoSnapshot(Path.Combine(AppPaths.SnapDir, "demo.db"));
            ReloadSnapshots(path);
        }

        if (tabIndex == 1)
        {
            var spec = ReportCatalog.Find("entity-principals")!;
            _reportCombo.SelectedItem = _reportCombo.Items.Cast<ReportChoice>().First(c => c.Spec.Name == spec.Name);
            _fEntity.Text = "account";
            var table = ReportService.Run(_snapshot!, spec, BuildFilter(spec));
            _currentTable = table;
            BindGrid(_grid, PreviewOf(table));
            _gridStatus.Text = $"{spec.Title} — 共 {table.Rows.Count:N0} 行 · {table.Columns.Count} 列";
        }

        if (tabIndex == 2)
        {
            LoadRawTableList();
            _tableCombo.SelectedItem = "v_user_entity_priv";
            if (_tableCombo.SelectedItem is string tableName)
            {
                using var connection = SnapshotWriter.OpenReadOnly(_snapshot!);
                using var command = connection.CreateCommand();
                command.CommandText = $"SELECT * FROM \"{tableName}\" LIMIT 200";
                using var reader = command.ExecuteReader();
                var data = new DataTable(tableName);
                data.Load(reader);
                BindGrid(_rawGrid, data);
                _rawStatus.Text = $"{tableName} — 显示 {data.Rows.Count:N0} 行";
            }
        }

        if (TabControlOf(this) is { } tabs)
            tabs.SelectedIndex = tabIndex;
    }

    // ================= 连接 / 抽取 =================

    private async Task TestConnectionAsync()
    {
        ConnectionSpec spec;
        try
        {
            spec = BuildSpec();
        }
        catch (Exception ex)
        {
            ShowError("参数有问题", ex.Message);
            return;
        }

        await RunBusyAsync("测试连接中…", async () =>
        {
            AppendLog($"→ {spec.OrgUrl}    认证：{spec.DescribeAuth()}");
            var report = await Task.Run(() =>
            {
                using var service = DataverseConnector.Connect(spec, info => AppendLog("设备码：" + info.Message));
                return new ConnectivityProbe(service).Run(spec);
            });

            AppendLog("── 连接结果 ────────────────");
            AppendLog($"账号：{report.UserFullName} ({report.DomainName})");
            AppendLog($"业务部门：{report.BusinessUnitName}   上级：{report.ParentBusinessUnitName}");
            AppendLog($"组织：{report.OrgFriendlyName} / {report.OrgUniqueName}   版本：{report.OrgVersion}");
            AppendLog($"该账号角色数（直接 ∪ 团队）：{report.DistinctRoleCount}  （直接 {report.DirectRoles.Count}，经团队 {report.TeamRoles.Count}）");
            foreach (var count in report.Counts)
                AppendLog($"   {count.Entity,-16} {(count.Count?.ToString("N0") ?? "读取失败"),10}   {count.LogicalGroup}");

            if (report.HasIssues)
            {
                AppendLog("── 需要留意 ────────────────");
                foreach (var issue in report.Issues)
                    AppendLog($"   [{issue.Step}] {issue.Message}");
            }

            AppendLog(report.DistinctRoleCount > 0
                ? "✓ 连接正常，可以开始抽取快照。"
                : "⚠ 连接成功但没读到角色，先看上面的提示再抽取。");

            _connectStatus.Text = report.DistinctRoleCount > 0
                ? $"✓ 已连接 {report.OrgUniqueName}（{report.UserFullName}）"
                : "⚠ 已连接，但角色数为 0，请检查权限";
        });
    }

    private async Task TakeSnapshotAsync()
    {
        ConnectionSpec spec;
        try
        {
            spec = BuildSpec();
        }
        catch (Exception ex)
        {
            ShowError("参数有问题", ex.Message);
            return;
        }

        await RunBusyAsync("抽取中…（数据量大时 5–20 分钟，别关窗口）", async () =>
        {
            var progress = new Progress<string>(step => _connectStatus.Text = "抽取中：" + step);

            var result = await Task.Run(() =>
            {
                using var service = DataverseConnector.Connect(spec, info => AppendLog("设备码：" + info.Message));

                var orgName = service.ConnectedOrgUniqueName ?? new Uri(spec.OrgUrl).Host.Split('.')[0];
                var dbPath = Path.Combine(AppPaths.SnapDir, $"{Sanitize(orgName)}_{DateTime.Now:yyyyMMdd_HHmm}.db");

                using var writer = SnapshotWriter.Create(dbPath);
                var builder = new SnapshotBuilder(service, writer, step => ((IProgress<string>)progress).Report(step));
                var steps = builder.Build(spec);

                writer.SetInfo("org_name", service.ConnectedOrgFriendlyName ?? orgName);
                writer.SetInfo("org_version", service.ConnectedOrgVersion ?? string.Empty);
                writer.SetInfo("org_url", spec.OrgUrl);
                writer.SetInfo("whoami", service.ConnectedOrgUniqueName ?? string.Empty);
                writer.SetInfo("auth_mode", spec.AuthMode.ToString());
                writer.SetInfo("cloud", spec.Cloud.Name);

                var counts = new (string Table, long Rows)[]
                {
                    ("sec_systemuser", writer.Count("sec_systemuser")),
                    ("sec_team", writer.Count("sec_team")),
                    ("sec_role", writer.Count("sec_role")),
                    ("meta_privilege", writer.Count("meta_privilege")),
                    ("sec_roleprivilege", writer.Count("sec_roleprivilege")),
                    ("map_user_role", writer.Count("map_user_role")),
                    ("map_team_role", writer.Count("map_team_role")),
                    ("map_team_member", writer.Count("map_team_member"))
                };

                return (DbPath: dbPath, Steps: steps, Counts: counts);
            });

            AppendLog("── 抽取明细 ────────────────");
            foreach (var step in result.Steps)
                AppendLog($"   {step.Step,-20} {step.Rows,10:N0} 行   {step.Elapsed.TotalMilliseconds,7:F0} ms");
            AppendLog("── 快照行数 ────────────────");
            foreach (var (table, rows) in result.Counts)
                AppendLog($"   {table,-20} {rows,10:N0}");

            AppendLog($"✓ 快照完成：{result.DbPath}");
            _connectStatus.Text = "✓ 快照完成：" + Path.GetFileName(result.DbPath);

            ReloadSnapshots(result.DbPath);
            await QueryAsync();
        });
    }

    private void UseDemoData()
    {
        try
        {
            var path = DemoCommand.CreateDemoSnapshot(Path.Combine(AppPaths.SnapDir, "demo.db"));
            AppendLog($"已生成演示快照：{path}（合成数据，只为看报表格式）");
            ReloadSnapshots(path);
            _connectStatus.Text = "演示快照已就绪，去「② 查报表」看看。";
            if (TabControlOf(this) is { } tabs)
                tabs.SelectedIndex = 1;
            _ = QueryAsync();
        }
        catch (Exception ex)
        {
            ShowError("生成演示数据失败", ErrorFormatter.Describe(ex));
        }
    }

    private ConnectionSpec BuildSpec()
    {
        var auth = _auth.SelectedIndex switch
        {
            0 => "connstring",
            1 => "interactive",
            2 => "clientsecret",
            _ => "devicecode"
        };

        return ConnectionSpec.Create(
            conn: NullIfEmpty(_connString.Text),
            url: NullIfEmpty(_url.Text),
            auth: auth,
            clientId: NullIfEmpty(_clientId.Text),
            clientSecret: NullIfEmpty(_secret.Text),
            tenantId: NullIfEmpty(_tenant.Text),
            username: NullIfEmpty(_username.Text),
            cloud: "auto",
            authority: null,
            requireNewInstance: true);
    }

    // ================= 快照 / 查询 =================

    private void ReloadSnapshots(string? select = null)
    {
        var files = new List<string>();
        foreach (var dir in new[] { AppPaths.SnapDir, Path.Combine(Environment.CurrentDirectory, "snap") })
        {
            if (!Directory.Exists(dir))
                continue;
            files.AddRange(Directory.GetFiles(dir, "*.db").Where(f => !files.Contains(f, StringComparer.OrdinalIgnoreCase)));
        }

        var ordered = files.OrderByDescending(File.GetLastWriteTime).ToList();

        _snapshotCombo.BeginUpdate();
        _snapshotCombo.Items.Clear();
        foreach (var file in ordered)
            _snapshotCombo.Items.Add(new SnapshotItem(file));
        _snapshotCombo.EndUpdate();

        if (ordered.Count == 0)
        {
            _snapshot = null;
            _snapshotInfo.Text = "还没有快照。去「① 连接环境」抽取，或点「先看演示数据」。";
            _grid.DataSource = null;
            return;
        }

        var target = select is not null && ordered.Contains(select) ? select : ordered[0];
        _snapshotCombo.SelectedItem = _snapshotCombo.Items.Cast<SnapshotItem>().First(i => i.Path == target);
    }

    private void BrowseSnapshot()
    {
        using var dialog = new OpenFileDialog
        {
            Filter = "快照数据库 (*.db)|*.db|所有文件 (*.*)|*.*",
            InitialDirectory = AppPaths.SnapDir
        };
        if (dialog.ShowDialog(this) != DialogResult.OK)
            return;

        if (!_snapshotCombo.Items.Cast<SnapshotItem>().Any(i => i.Path == dialog.FileName))
            _snapshotCombo.Items.Add(new SnapshotItem(dialog.FileName));
        _snapshotCombo.SelectedItem = _snapshotCombo.Items.Cast<SnapshotItem>().First(i => i.Path == dialog.FileName);
    }

    private void OnSnapshotChanged()
    {
        _snapshot = (_snapshotCombo.SelectedItem as SnapshotItem)?.Path;
        if (_snapshot is null)
        {
            _snapshotMeta = new Dictionary<string, string>();
            return;
        }

        try
        {
            _snapshotMeta = ReportService.ReadInfo(_snapshot);
            _snapshotInfo.Text = BuildLabel(_snapshot, _snapshotMeta);
            LoadRawTableList();
        }
        catch (Exception ex)
        {
            _snapshotInfo.Text = "读取快照信息失败：" + ex.Message;
        }
    }

    private async Task QueryAsync()
    {
        var spec = CurrentSpec;
        if (spec is null)
            return;

        if (_snapshot is null)
        {
            ShowError("没有快照", "先抽取快照，或点「先看演示数据」。");
            return;
        }

        await RunBusyAsync($"查询 {spec.Name} …", async () =>
        {
            var filter = BuildFilter(spec);
            var watch = Stopwatch.StartNew();
            var table = await Task.Run(() => ReportService.Run(_snapshot!, spec, filter));
            watch.Stop();

            _currentTable = table;
            BindGrid(_grid, PreviewOf(table));

            var note = table.Rows.Count > MaxPreviewRows
                ? $"（表格只预览前 {MaxPreviewRows:N0} 行，导出为全量 {table.Rows.Count:N0} 行）"
                : "（可拖动列宽 / 点列头排序 / Ctrl+C 复制）";
            _gridStatus.Text = $"{spec.Title} — 共 {table.Rows.Count:N0} 行 · {table.Columns.Count} 列 · {watch.ElapsedMilliseconds} ms {note}";
            SetGlobal($"查询完成：{table.Rows.Count:N0} 行");
        });
    }

    private ReportFilter BuildFilter(ReportSpec spec)
    {
        if (!Rules.TryGetValue(spec.Name, out var rule))
            return new ReportFilter();

        return new ReportFilter(
            User: rule.User ? NullIfEmpty(_fUser.Text) : null,
            Role: rule.Role ? NullIfEmpty(_fRole.Text) : null,
            Team: rule.Team ? NullIfEmpty(_fTeam.Text) : null,
            Entity: rule.Entity ? NullIfEmpty(_fEntity.Text) : null,
            BusinessUnit: rule.Bu ? NullIfEmpty(_fBu.Text) : null,
            Rights: rule.Rights ? CheckedRights() : null,
            DepthMin: rule.Depth ? SelectedDepth() : 0,
            ExcludeDefaultTeam: rule.ExcludeDefaultTeam && _excludeDefault.Checked);
    }

    private int[]? CheckedRights()
    {
        var values = _rightChecks.Where(c => c.Checked).Select(c => (int)c.Tag!).ToArray();
        return values.Length == 0 ? null : values;
    }

    private int SelectedDepth() => _depth.SelectedIndex switch
    {
        1 => 1,
        2 => 2,
        3 => 4,
        4 => 8,
        _ => 0
    };

    private void ClearFilters()
    {
        foreach (var box in new[] { _fUser, _fRole, _fTeam, _fEntity, _fBu })
            box.Clear();
        _depth.SelectedIndex = 0;
        _excludeDefault.Checked = false;
        foreach (var check in _rightChecks)
            check.Checked = true;
    }

    // ================= 导出 =================

    private async Task ExportCurrentAsync()
    {
        if (_currentTable is not { } table)
        {
            ShowError("没有可导出的数据", "先查询出结果再导出。");
            return;
        }

        var spec = CurrentSpec;
        var name = spec?.Name ?? "query";

        using var dialog = new SaveFileDialog
        {
            Filter = "Excel 工作簿 (*.xlsx)|*.xlsx",
            FileName = $"dvsec_{name}_{DateTime.Now:yyyyMMdd_HHmm}.xlsx",
            InitialDirectory = AppPaths.OutDir
        };
        if (dialog.ShowDialog(this) != DialogResult.OK)
            return;

        var sheetName = spec?.Sheet ?? "query";
        var title = spec?.Title ?? "查询结果";
        var label = BuildLabel(_snapshot ?? string.Empty, _snapshotMeta);

        await RunBusyAsync("导出中…", async () =>
        {
            await Task.Run(() => XlsxExporter.Write(dialog.FileName, [new XlsxExporter.SheetContent(title, sheetName, table)], label));
            AppendLog($"已导出 {table.Rows.Count:N0} 行 → {dialog.FileName}");
            OfferOpen(dialog.FileName);
        });
    }

    private async Task ExportAllAsync()
    {
        if (_snapshot is null)
        {
            ShowError("没有快照", "先抽取快照，或点「先看演示数据」。");
            return;
        }

        using var dialog = new SaveFileDialog
        {
            Filter = "Excel 工作簿 (*.xlsx)|*.xlsx",
            FileName = $"dvsec_all_{DateTime.Now:yyyyMMdd_HHmm}.xlsx",
            InitialDirectory = AppPaths.OutDir
        };
        if (dialog.ShowDialog(this) != DialogResult.OK)
            return;

        var snapshot = _snapshot;
        var filter = CurrentSpec is { } spec ? BuildFilter(spec) : new ReportFilter();
        var label = BuildLabel(snapshot, _snapshotMeta);

        await RunBusyAsync("导出全部报表中…", async () =>
        {
            var total = await Task.Run(() =>
            {
                var sheets = new List<XlsxExporter.SheetContent>();
                foreach (var item in ReportCatalog.All)
                {
                    var table = ReportService.Run(snapshot, item, filter);
                    sheets.Add(new XlsxExporter.SheetContent(item.Title, item.Sheet, table));
                }
                var written = XlsxExporter.Write(dialog.FileName, sheets, label);
                return (Sheets: written.Worksheets, Rows: written.Rows);
            });

            AppendLog($"已导出 {total.Sheets} 个 Sheet / 共 {total.Rows:N0} 行 → {dialog.FileName}");
            OfferOpen(dialog.FileName);
        });
    }

    private async Task ExportRawAsync()
    {
        if (_rawTable is null)
        {
            ShowError("没有数据", "先加载一张表。");
            return;
        }

        using var dialog = new SaveFileDialog
        {
            Filter = "Excel 工作簿 (*.xlsx)|*.xlsx|CSV 文件 (*.csv)|*.csv",
            FileName = $"dvsec_{_rawTable.TableName}_{DateTime.Now:yyyyMMdd_HHmm}.xlsx",
            InitialDirectory = AppPaths.OutDir
        };
        if (dialog.ShowDialog(this) != DialogResult.OK)
            return;

        var table = _rawTable;
        var label = BuildLabel(_snapshot ?? string.Empty, _snapshotMeta);

        await RunBusyAsync("导出中…", async () =>
        {
            await Task.Run(() =>
            {
                if (dialog.FilterIndex == 2 && dialog.FileName.EndsWith(".csv", StringComparison.OrdinalIgnoreCase))
                    CsvExporter.Write(dialog.FileName, table);
                else
                    XlsxExporter.Write(dialog.FileName, [new XlsxExporter.SheetContent(table.TableName, table.TableName, table)], label);
            });
            AppendLog($"已导出 {table.TableName} {table.Rows.Count:N0} 行 → {dialog.FileName}");
            OfferOpen(dialog.FileName);
        });
    }

    // ================= 原始数据 =================

    private void LoadRawTableList()
    {
        if (_snapshot is null)
            return;

        try
        {
            using var connection = SnapshotWriter.OpenReadOnly(_snapshot);
            using var command = connection.CreateCommand();
            command.CommandText = "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name";
            using var reader = command.ExecuteReader();

            var names = new List<string>();
            while (reader.Read())
                names.Add(reader.GetString(0));

            var previous = _tableCombo.SelectedItem as string;
            _tableCombo.BeginUpdate();
            _tableCombo.Items.Clear();
            foreach (var name in names)
                _tableCombo.Items.Add(name);
            _tableCombo.EndUpdate();

            _tableCombo.SelectedItem = previous is not null && names.Contains(previous)
                ? previous
                : names.FirstOrDefault(n => n == "v_user_entity_priv") ?? names.FirstOrDefault();
        }
        catch (Exception ex)
        {
            AppendLog("读取表清单失败：" + ex.Message);
        }
    }

    private async Task LoadRawTableAsync()
    {
        if (_snapshot is null || _tableCombo.SelectedItem is not string tableName)
            return;

        var limit = (int)_limit.Value;
        await RunBusyAsync($"加载 {tableName} …", async () =>
        {
            var table = await Task.Run(() =>
            {
                using var connection = SnapshotWriter.OpenReadOnly(_snapshot);
                using var command = connection.CreateCommand();
                command.CommandText = $"SELECT * FROM \"{tableName.Replace("\"", "\"\"")}\" LIMIT {limit}";
                using var reader = command.ExecuteReader();
                var data = new DataTable(tableName);
                data.Load(reader);
                return data;
            });

            _rawTable = table;
            BindGrid(_rawGrid, table);
            _rawStatus.Text = $"{tableName} — 显示 {table.Rows.Count:N0} 行（上限 {limit:N0}）· {table.Columns.Count} 列";
            SetGlobal($"{tableName}: {table.Rows.Count:N0} 行");
        });
    }

    // ================= 通用 =================

    /// <summary>超大结果只把前 N 行塞给表格，避免 DataGridView 卡死；导出仍用全量表。</summary>
    private static DataTable PreviewOf(DataTable full)
    {
        if (full.Rows.Count <= MaxPreviewRows)
            return full;

        var preview = full.Clone();
        for (var i = 0; i < MaxPreviewRows; i++)
            preview.ImportRow(full.Rows[i]);
        return preview;
    }

    private void BindGrid(DataGridView grid, DataTable table)
    {
        grid.DataSource = null;
        grid.AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.None;
        grid.DataSource = table;

        var measured = Math.Min(table.Rows.Count, 200);
        foreach (DataGridViewColumn column in grid.Columns)
        {
            column.SortMode = DataGridViewColumnSortMode.Automatic;
            var width = TextRenderer.MeasureText(column.HeaderText, grid.ColumnHeadersDefaultCellStyle.Font).Width + 28;
            for (var r = 0; r < measured; r++)
            {
                var value = table.Rows[r][column.Index];
                if (value is null or DBNull)
                    continue;
                var text = value.ToString() ?? string.Empty;
                if (text.Length > 40)
                    text = text[..40];
                width = Math.Max(width, TextRenderer.MeasureText(text, grid.Font).Width + 18);
            }
            column.Width = Math.Clamp(width, 80, 320);
        }
        grid.ClearSelection();
    }

    private async Task RunBusyAsync(string label, Func<Task> work)
    {
        SetBusy(true, label);
        try
        {
            await work();
        }
        catch (UsageException ex)
        {
            ShowError("参数有问题", ex.Message);
        }
        catch (ConnectionFailedException ex)
        {
            AppendLog("✗ 连接失败：" + ex.Message);
            ShowError("连接失败", ex.Message);
        }
        catch (Microsoft.Data.Sqlite.SqliteException ex)
        {
            AppendLog("✗ 数据库错误：" + ex.Message);
            ShowError("读取快照失败", ex.Message);
        }
        catch (Exception ex)
        {
            var detail = ErrorFormatter.Describe(ex);
            AppendLog("✗ " + detail);
            ShowError("操作失败", detail);
        }
        finally
        {
            SetBusy(false, null);
        }
    }

    private void SetBusy(bool busy, string? label)
    {
        _progress.Visible = busy;
        if (busy)
            _progress.Style = ProgressBarStyle.Marquee;

        foreach (var button in new[] { _testBtn, _snapshotBtn, _demoBtn, _queryBtn, _clearBtn, _exportBtn, _exportAllBtn })
            button.Enabled = !busy;

        Cursor = busy ? Cursors.WaitCursor : Cursors.Default;
        if (busy && label is not null)
        {
            _connectStatus.Text = label;
            SetGlobal(label);
        }
        else if (!busy)
        {
            SetGlobal("就绪");
        }
    }

    private void SetGlobal(string text)
    {
        if (InvokeRequired)
        {
            BeginInvoke(new Action<string>(SetGlobal), text);
            return;
        }
        _globalStatus.Text = text;
    }

    private void AppendLog(string message) => GuiLog.Write(message);

    private void ShowError(string title, string detail)
    {
        AppendLog($"[{title}] {detail}");
        MessageBox.Show(this, detail, title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }

    private void OfferOpen(string path)
    {
        var result = MessageBox.Show(this,
            $"已导出：{path}\n\n现在打开吗？", "完成",
            MessageBoxButtons.YesNo, MessageBoxIcon.Information);

        if (result != DialogResult.Yes)
            return;

        try
        {
            Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
        }
        catch (Exception ex)
        {
            ShowError("打开失败", ex.Message);
        }
    }

    private static void OpenFolder(string path)
    {
        try
        {
            Directory.CreateDirectory(path);
            Process.Start(new ProcessStartInfo("explorer.exe", $"\"{path}\"") { UseShellExecute = true });
        }
        catch
        {
            // 忽略
        }
    }

    private void CopyRow(int rowIndex)
    {
        var row = _grid.Rows[rowIndex];
        var text = string.Join("\t", row.Cells.Cast<DataGridViewCell>().Select(c => c.Value?.ToString() ?? string.Empty));
        if (string.IsNullOrEmpty(text))
            return;
        try
        {
            Clipboard.SetText(text);
            SetGlobal("已复制整行到剪贴板");
        }
        catch
        {
            // 剪贴板被占用时忽略
        }
    }

    private static TabControl? TabControlOf(Control root)
        => root.Controls.OfType<TabControl>().FirstOrDefault()
           ?? root.Controls.Cast<Control>().Select(TabControlOf).FirstOrDefault(c => c is not null);

    private static string BuildLabel(string snapshot, Dictionary<string, string> info)
    {
        var created = info.GetValueOrDefault("createdon", "?");
        var org = info.GetValueOrDefault("org_url", info.GetValueOrDefault("org_name", "?"));
        var demo = info.ContainsKey("demo") ? "（演示数据，非真实环境）" : string.Empty;
        var file = string.IsNullOrEmpty(snapshot) ? "?" : Path.GetFileName(snapshot);
        return $"快照 {file} · 抽取于 {created} · {org}{demo}";
    }

    private static string? NullIfEmpty(string? value)
        => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static string Sanitize(string value)
        => string.Concat(value.Where(ch => char.IsLetterOrDigit(ch) || ch is '_' or '-'));
}
