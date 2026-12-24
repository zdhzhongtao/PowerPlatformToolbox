/**
 * Form Workbench for Dataverse — v1.4 / v1.5 feature module
 *
 * Loaded in the CRM page (MAIN world, after pane.js). Receives the shared helpers
 * from pane.js through FWFeatures.init(ctx) and wires up the modern maker / ALM /
 * troubleshooting surfaces: Working Solution, Model-Driven App designer, table
 * designer links, Solution switcher + Publish All, Security & PPAC hub, Cloud
 * Flows scanner (clientdata), Plugin Steps & Images, Modern Commands (appactions),
 * Recycle Bin, Custom API console, Record Diff, ALM self-check and the 2025–2026
 * table/column metadata (Elastic / Virtual tables, Formula / Prompt columns).
 */
(function (global) {
    "use strict";

    var ctx = null;
    var $ = null;

    function T(en, zh) { return ctx ? ctx.T(en, zh) : en; }
    function fwEscape(s) { return ctx.fwEscape(s); }
    function fwCopy(v, l) { ctx.fwCopy(v, l); }
    function wb() { return ctx.FormWorkbench; }
    function api(path, opts) { return ctx.FormWorkbench.WebApi.fetchJson(path, opts || { annotations: true }); }
    function notify(msg, kind, time) { ctx.FormWorkbench.UI.ShowNotification(msg, kind || "info", time); }
    function openModal(sel) { ctx.openAdvancedModal(sel); }
    function closeModal(sel) { ctx.closeAdvancedModal(sel); }
    function cloud() { return ctx.fwGetCloud(); }
    function envId() { return ctx.fwGetEnvId(); }
    function clientUrl() { return ctx.fwGetClientUrl(); }

    /* ------------------------------------------------------------------ */
    /* Small rendering helpers                                             */
    /* ------------------------------------------------------------------ */

    function cardGrid(items) {
        var html = "<div class='fw-card-grid'>";
        items.forEach(function (it) {
            html += "<button type='button' class='fw-nav-card' data-url='" + fwEscape(it.url || "") + "' data-copy='" + fwEscape(it.copy || "") + "'" + (it.disabled ? " disabled" : "") + ">";
            html += "<strong>" + fwEscape(it.label) + "</strong>";
            if (it.desc) { html += "<small>" + fwEscape(it.desc) + "</small>"; }
            html += "</button>";
        });
        html += "</div>";
        return html;
    }

    function bindCards(host) {
        host.querySelectorAll(".fw-nav-card").forEach(function (btn) {
            btn.addEventListener("click", function () {
                var url = btn.getAttribute("data-url");
                if (!url) {
                    notify(T("This link is not available in the current environment.", "当前环境不支持该链接。"), "warning");
                    return;
                }
                window.open(url, "_blank", "noopener,noreferrer");
            });
        });
    }

    function e(obj) { return fwEscape(obj === null || obj === undefined ? "" : obj); }

    function debounce(fn, wait) {
        var timer = null;
        return function () {
            var self = this;
            var args = arguments;
            if (timer) { clearTimeout(timer); timer = null; }
            var val = self && typeof self.value === "string" ? self.value : null;
            if (val === "") { fn.apply(self, args); return; }
            timer = setTimeout(function () { timer = null; fn.apply(self, args); }, wait || 80);
        };
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-01 / FEAT-04: Solutions picker + Working Solution + Publish All */
    /* ------------------------------------------------------------------ */

    var solutionsState = { list: [], loaded: false, workspaceFilter: "" };
    var solutionsCallback = null;

    function openSolutions(onPick) {
        solutionsCallback = onPick || null;
        $("#fw-solutions-search").val("");
        $("#fw-solutions-unmanaged-only").prop("checked", false);
        openModal("#fw-solutions-popup");
        loadSolutions(true);
    }

    function loadSolutions(force) {
        if (solutionsState.loaded && !force) {
            renderSolutions();
            return;
        }
        $("#fw-solutions-body").empty().append("<tr><td colspan='6' class='fw-muted-empty'>" + e(T("Loading solutions…", "正在加载解决方案…")) + "</td></tr>");
        // Dataverse `solution` has no `isdefault` column; identify Default Solution via uniquename === "Default".
        api("solutions?$select=solutionid,uniquename,friendlyname,version,ismanaged,isvisible&$expand=publisherid($select=friendlyname,customizationprefix)&$filter=isvisible eq true&$orderby=friendlyname&$top=500")
            .catch(function () {
                return api("solutions?$select=solutionid,uniquename,friendlyname,version,ismanaged&$expand=publisherid($select=friendlyname,customizationprefix)&$orderby=friendlyname&$top=500");
            })
            .then(function (data) {
                solutionsState.list = (data && data.value) || [];
                solutionsState.loaded = true;
                renderSolutions();
            }).catch(function (err) {
                $("#fw-solutions-body").empty().append("<tr><td colspan='6' class='fw-muted-empty fw-err-text'>" + e(T("Could not load solutions: ", "无法加载解决方案：") + (err && err.message ? err.message : err)) + "</td></tr>");
            });
    }

    function renderSolutions() {
        var q = String($("#fw-solutions-search").val() || "").trim().toLowerCase();
        var unmanagedOnly = $("#fw-solutions-unmanaged-only").prop("checked");
        var ws = ctx.readWorkingSolution();
        var wsId = ws ? String(ws.solutionid).replace(/[{}]/g, "") : "";
        var lib = ctx.fwGetLib();
        var list = solutionsState.list.filter(function (s) {
            if (unmanagedOnly && s.ismanaged) { return false; }
            if (!q) { return true; }
            var pub = s.publisherid && s.publisherid.friendlyname ? s.publisherid.friendlyname : "";
            return ((s.friendlyname || "") + " " + (s.uniquename || "") + " " + pub + " " + (s.version || "")).toLowerCase().indexOf(q) > -1;
        });
        var $body = $("#fw-solutions-body").empty();
        if (!list.length) {
            $body.append("<tr><td colspan='6' class='fw-muted-empty'>" + e(T("No solutions match.", "没有匹配的解决方案。")) + "</td></tr>");
        }
        var c = cloud();
        var frag = document.createDocumentFragment();
        list.forEach(function (s) {
            var id = String(s.solutionid || "").replace(/[{}]/g, "");
            var pubName = s.publisherid && s.publisherid.friendlyname ? s.publisherid.friendlyname : "";
            var $tr = $("<tr></tr>");
            var $nameCell = $("<td></td>").attr("title", s.friendlyname || s.uniquename || id);
            $nameCell.append($("<strong></strong>").text(s.friendlyname || s.uniquename || id));
            var isDefaultSol = String(s.uniquename || "").toLowerCase() === "default" || id.toLowerCase() === "fd140aaf-4df4-11dd-bd17-0019b9312238";
            if (isDefaultSol) { $nameCell.append(" ").append($("<span class='fw-type-badge'></span>").text("Default")); }
            if (id === wsId) { $nameCell.append(" ").append($("<span class='fw-status-pill fw-status-active'></span>").text("WS")); }
            $tr.append($nameCell);
            $tr.append($("<td></td>").attr("title", s.uniquename || "").append($("<code class='fw-copyable'></code>").text(s.uniquename || "").on("click", function () { fwCopy(s.uniquename, s.uniquename); })));
            $tr.append($("<td></td>").attr("title", pubName).text(pubName));
            $tr.append($("<td></td>").text(s.version || ""));
            $tr.append($("<td></td>").append($("<span class='fw-type-badge'></span>").text(s.ismanaged ? T("Managed", "托管") : T("Unmanaged", "非托管"))));
            var $actions = $("<td class='fw-row-actions'></td>");
            if (c.isOnline && envId()) {
                $actions.append($("<button type='button' class='fw-link-btn'></button>").text(T("Maker", "Maker 打开")).on("click", function () {
                    window.open(c.makerUrl + "/e/" + encodeURIComponent(envId()) + "/solutions/" + encodeURIComponent(id), "_blank", "noopener,noreferrer");
                }));
            }
            $actions.append($("<button type='button' class='fw-link-btn'></button>").text(T("Classic", "经典界面")).on("click", function () {
                window.open(clientUrl() + "/tools/solution/edit.aspx?id=%7B" + encodeURIComponent(id) + "%7D", "_blank", "noopener,noreferrer");
            }));
            if (!s.ismanaged) {
                $actions.append($("<button type='button' class='fw-link-btn fw-link-danger'></button>")
                    .text(id === wsId ? T("Unset WS", "取消工作") : T("Set WS", "设为工作"))
                    .on("click", function () {
                        if (id === wsId) {
                            ctx.writeWorkingSolution(null);
                            notify(T("Working Solution cleared.", "已清除当前工作 Solution。"), "info");
                        } else {
                            ctx.writeWorkingSolution(s);
                            notify(T("Working Solution set: ", "已设为当前工作 Solution：") + fwEscape(s.friendlyname || s.uniquename), "success");
                        }
                        renderSolutions();
                    }));
            }
            if (solutionsCallback) {
                $actions.append($("<button type='button' class='fw-link-btn'></button>").text(T("Pick", "选择")).on("click", function () {
                    solutionsCallback(s);
                    closeModal("#fw-solutions-popup");
                }));
            }
            $tr.append($actions);
            frag.appendChild($tr[0]);
        });
        if (list.length) { $body[0].appendChild(frag); }
        var countEl = document.getElementById("fw-solutions-count");
        if (countEl) { countEl.textContent = list.length + " / " + solutionsState.list.length; }
        void lib;
    }

    function publishAll() {
        var rules = [];
        try { rules = JSON.parse((document.getElementById("fw-root") || { getAttribute: function () { return "[]"; } }).getAttribute("data-fw-env-rules") || "[]"); } catch (err) { rules = []; }
        var envMatch = ctx.fwGetLib() && ctx.fwGetLib().matchEnvLabel ? ctx.fwGetLib().matchEnvLabel(window.location.hostname, rules) : null;
        var msg = T("Publish ALL customizations in this environment?\n\nThis can take several minutes and affects every user.", "确定发布当前环境的全部自定义项？\n\n该操作可能需要数分钟，并影响所有用户。") + (envMatch ? "\n\n[" + envMatch.label + "]" : "");
        if (!window.confirm(msg)) { return; }
        var $btn = $("#fw-solutions-publish-all").prop("disabled", true).text(T("Publishing…", "发布中…"));
        ctx.fwGetBase().then(function (base) {
            return ctx.FormWorkbench.WebApi.requestRaw(base + "/PublishAllXml", {
                method: "POST",
                headers: { "Content-Type": "application/json" }
            });
        }).then(function (resp) {
            $btn.prop("disabled", false).text(T("Publish All Customizations", "全部发布 (Publish All)"));
            if (resp.ok) {
                notify(T("Publish All completed.", "全部发布已完成。"), "success");
            } else {
                var message = "HTTP " + resp.status;
                try { var p = JSON.parse(resp.text); if (p && p.error && p.error.message) { message = p.error.message; } } catch (err) { /* ignore */ }
                notify(T("Publish All failed: ", "全部发布失败：") + fwEscape(message), "error", 7000);
            }
        }).catch(function (err) {
            $btn.prop("disabled", false).text(T("Publish All Customizations", "全部发布 (Publish All)"));
            notify(T("Publish All failed: ", "全部发布失败：") + fwEscape(err && err.message ? err.message : err), "error", 7000);
        });
    }

    function wireSolutions() {
        $("#fw-solutions-search").on("input", debounce(renderSolutions, 80));
        $("#fw-solutions-unmanaged-only").on("change", renderSolutions);
        $("#fw-solutions-refresh").on("click", function () { loadSolutions(true); });
        $("#fw-solutions-publish-all").on("click", publishAll);
        window.__fwSolutionsPicker = function () { openSolutions(null); };
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-02: Model-Driven App Designer                                  */
    /* ------------------------------------------------------------------ */

    function openAppDesigner() {
        var host = document.getElementById("fw-appdesigner-body");
        var c = cloud();
        if (!c.isOnline) {
            host.innerHTML = "<p class='fw-note'>" + e(T("Online environment only. On-Premises falls back to the classic App / Sitemap designer.", "仅在线环境可用；本地部署环境将回退经典应用 / 站点地图设计器。")) + "</p>"
                + cardGrid([
                    { label: T("Classic App Designer", "经典应用设计器"), desc: "tools/AppModuleContainer/applandingtilepage.aspx", url: clientUrl() + "/tools/AppModuleContainer/applandingtilepage.aspx" },
                    { label: T("Apps (classic list)", "应用列表（经典）"), desc: "appmodule", url: clientUrl() + "/main.aspx?pagetype=entitylist&etn=appmodule" }
                ]);
            bindCards(host);
            openModal("#fw-appdesigner-popup");
            return;
        }
        var appId = ctx.fwGetAppIdFromUrl();
        host.innerHTML = "<p class='fw-note'>" + e(T("Resolving the current app…", "正在解析当前应用…")) + "</p>";
        openModal("#fw-appdesigner-popup");
        var appPromise = appId
            ? api("appmodules(" + appId + ")?$select=appmoduleid,name,uniquename,clienttype").catch(function () { return null; })
            : Promise.resolve(null);
        var solPromise = ctx.fwResolveSolutionId();
        Promise.all([appPromise, solPromise]).then(function (res) {
            var app = res[0];
            var sol = res[1];
            var eId = envId();
            var solId = encodeURIComponent(sol.id || "Default");
            var items = [];
            var appDesc = app ? (app.name || app.uniquename) : T("No appid found in the URL; opening the app list.", "URL 中未找到 appid，将打开应用列表。");
            $("#fw-appdesigner-desc").text(T("Current app: ", "当前应用：") + appDesc + " · " + T("Solution: ", "Solution：") + (sol.name || sol.id));
            if (app && appId && eId) {
                items.push({
                    label: T("Modern App Designer (Edit)", "现代应用设计器（编辑菜单 / 站点地图）"),
                    desc: app.name ? app.name + " · " + app.uniquename : appId,
                    url: c.makerUrl + "/e/" + encodeURIComponent(eId) + "/s/" + solId + "/app/edit/" + encodeURIComponent(appId)
                });
                items.push({
                    label: T("Command Designer", "现代命令栏设计器 (Command Designer)"),
                    desc: T("Edit command bar buttons (Power Fx / JS)", "编辑命令栏按钮（Power Fx / JS）"),
                    url: c.makerUrl + "/e/" + encodeURIComponent(eId) + "/s/" + solId + "/app/edit/" + encodeURIComponent(appId) + "?commandDesigner=true"
                });
            }
            if (eId) {
                items.push({
                    label: T("App List", "应用列表页"),
                    desc: c.makerUrl + "/e/" + encodeURIComponent(eId) + "/apps",
                    url: c.makerUrl + "/e/" + encodeURIComponent(eId) + "/apps"
                });
            }
            items.push({
                label: T("Classic App Designer", "经典应用设计器"),
                desc: clientUrl() + "/tools/AppModuleContainer/applandingtilepage.aspx",
                url: clientUrl() + "/tools/AppModuleContainer/applandingtilepage.aspx"
            });
            items.push({
                label: T("App Modules (classic list)", "应用模块列表（经典）"),
                desc: "appmodule",
                url: clientUrl() + "/main.aspx?pagetype=entitylist&etn=appmodule"
            });
            host.innerHTML = app && appId && eId
                ? cardGrid(items)
                : "<p class='fw-note'>" + e(T("No appid was found on this page (the app list is usually the best entry point).", "当前页面没有 appid 参数（通常从应用列表进入最方便）。")) + "</p>" + cardGrid(items);
            bindCards(host);
        }).catch(function (err) {
            host.innerHTML = "<pre class='fw-code fw-code-err'></pre>";
            host.firstChild.textContent = err && err.message ? err.message : String(err);
        });
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-03: Current table designer links                               */
    /* ------------------------------------------------------------------ */

    function openTableDesigner() {
        var entityName = ctx.fwGetEntityName();
        var host = document.getElementById("fw-tabledesign-body");
        if (!entityName) {
            host.innerHTML = "<p class='fw-note'>" + e(T("Open a record form first.", "请先打开一条记录表单。")) + "</p>";
            openModal("#fw-tabledesign-popup");
            return;
        }
        var c = cloud();
        if (!c.isOnline || !envId()) {
            host.innerHTML = "<p class='fw-note'>" + e(T("Table designers require a Power Apps online environment.", "表设计器仅在 Power Apps 在线环境中可用。")) + "</p>" + cardGrid([
                { label: T("Classic Entity Editor", "经典实体编辑器"), url: clientUrl() + "/tools/solution/edit.aspx?id=%7BFD140AAF-4DF4-11DD-BD17-0019B9312238%7D&def_category=9801&def_type=" + encodeURIComponent(entityName) },
                { label: T("Solutions (classic)", "解决方案（经典）"), url: clientUrl() + "/tools/Solution/home_solution.aspx?etc=7100" }
            ]);
            bindCards(host);
            openModal("#fw-tabledesign-popup");
            return;
        }
        host.innerHTML = "<p class='fw-note'>" + e(T("Resolving the Working Solution…", "正在解析当前工作 Solution…")) + "</p>";
        openModal("#fw-tabledesign-popup");
        ctx.fwResolveSolutionId().then(function (sol) {
            var base = c.makerUrl + "/e/" + encodeURIComponent(envId()) + "/s/" + encodeURIComponent(sol.id || "Default");
            var ent = encodeURIComponent(entityName);
            var appId = ctx.fwGetAppIdFromUrl();
            var formId = ctx.fwGetFormId();
            var surf = function (s, extra) { return base + "/entity/" + ent + "/" + s + (extra ? "/" + extra : ""); };
            $("#fw-tabledesign-desc").text(T("Table: ", "当前表：") + entityName + " · " + T("Working Solution: ", "工作 Solution：") + (sol.isWorking ? (sol.name || sol.id) : (T("Default", "默认") + (sol.name ? " (" + sol.name + ")" : ""))));
            var groups = [
                {
                    title: T("Design surfaces", "设计入口"),
                    items: [
                        { label: T("Columns (fields)", "列（编辑字段）"), desc: entityName, url: surf("columns") },
                        { label: T("Forms", "表单"), desc: formId ? T("Open current form ", "直开当前表单 ") + formId : "forms", url: formId ? surf("form/edit", encodeURIComponent(formId)) : surf("forms") },
                        { label: T("Views", "视图"), desc: "views", url: surf("views") },
                        { label: T("Relationships", "关系"), desc: "relationships", url: surf("relationships") },
                        { label: T("Keys", "键 / 替代键"), desc: "keys", url: surf("keys") },
                        { label: T("Business Rules", "业务规则"), desc: "businessrules", url: surf("businessrules") },
                        { label: T("Commands", "命令栏 / 命令"), desc: "commands", url: appId ? (base + "/app/edit/" + encodeURIComponent(appId) + "?commandDesigner=true") : surf("commands") },
                        { label: T("Data (table records)", "数据（表记录）"), desc: entityName, url: surf("data") },
                        { label: T("Global Choices", "全局选项集 (Global Choices)"), desc: "globaloptionset", url: c.makerUrl + "/e/" + encodeURIComponent(envId()) + "/entities/globaloptionset" }
                    ]
                }
            ];
            var html = "";
            groups.forEach(function (g) {
                html += "<p class='fw-nav-section-title'>" + e(g.title) + "</p>" + cardGrid(g.items);
            });
            host.innerHTML = html;
            bindCards(host);
        }).catch(function (err) {
            host.innerHTML = "<pre class='fw-code fw-code-err'></pre>";
            host.firstChild.textContent = err && err.message ? err.message : String(err);
        });
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-05: Security & PPAC hub                                        */
    /* ------------------------------------------------------------------ */

    function openSecurityHub() {
        var host = document.getElementById("fw-securityhub-body");
        var c = cloud();
        var base = clientUrl();
        var appId = ctx.fwGetAppIdFromUrl();
        var appParam = (appId ? "appid=" + encodeURIComponent(appId) + "&" : "");
        var admin = c.isOnline ? c.adminUrl : "";
        var ppEnv = function (p) {
            if (!admin) { return ""; }
            if (!envId()) { return admin + "/environments"; }
            return admin + "/environments/environment/" + encodeURIComponent(envId()) + (p || "/hub");
        };
        var ppSet = function (sub) {
            if (!admin) { return ""; }
            if (!envId()) { return admin + "/environments"; }
            return admin + "/environments/" + encodeURIComponent(envId()) + "/settings/" + sub;
        };
        var groups = [];
        if (c.isOnline) {
            groups.push({
                title: T("Security (modern, PPAC)", "权限与安全（现代，PPAC）"),
                items: [
                    { label: T("Security Roles", "安全角色编辑器"), desc: T("Modern role editor (PPAC)", "现代角色编辑器（PPAC）"), url: ppSet("SecurityRoles") },
                    { label: T("Users", "用户（含权限诊断）"), desc: T("Users with access diagnostics", "用户与访问诊断"), url: ppSet("Users") },
                    { label: T("Teams", "团队"), desc: "PPAC · Teams", url: ppSet("Teams") },
                    { label: T("Business Units", "业务部门"), desc: "PPAC · Business Units", url: ppSet("BusinessUnits") },
                    { label: T("Column Security Profiles", "列安全配置文件"), desc: "PPAC · Field Security", url: ppSet("FieldSecurityProfiles") },
                    { label: T("Application Users (S2S)", "应用用户（S2S）"), desc: "PPAC · Application Users", url: ppSet("ApplicationUsers") }
                ]
            });
            groups.push({
                title: T("PPAC environment settings", "PPAC 环境 Settings"),
                items: [
                    { label: T("Environment Overview", "环境首页"), desc: T("Power Platform Admin Center", "Power Platform 管理中心"), url: ppEnv("/hub") },
                    { label: T("All Environment Settings", "全部环境设置"), desc: "PPAC · Settings", url: ppEnv("/settings") },
                    { label: T("Features", "功能开关 (Features)"), desc: T("Modern Advanced Find / TDS / Copilot / Recycle Bin / New Look", "现代高级查找 / TDS / Copilot / 回收站 / 新外观"), url: ppSet("Features") },
                    { label: T("Audit Settings & Summary", "审计设置与摘要"), desc: "PPAC · Audit", url: ppSet("AuditSettings") },
                    { label: T("Plugin Trace Log Settings", "插件跟踪日志开关设置"), desc: "PPAC · Plugin Trace Log", url: ppSet("PluginTraceLog") },
                    { label: T("Email / Server-Side Sync", "Email / 服务器端同步"), desc: "PPAC · Email", url: ppSet("EmailSettings") },
                    { label: T("Capacity / Analytics", "容量 / 分析"), desc: T("PPAC capacity & analytics", "PPAC 容量与分析"), url: admin ? (admin + "/analytics/capacity") : "" }
                ]
            });
        }
        groups.push({
            title: T("Classic Advanced Settings (fallback)", "经典高级设置（兜底）"),
            items: [
                { label: T("Classic Advanced Settings", "经典高级设置"), desc: "/main.aspx?settingsonly=true", url: base + "/main.aspx?settingsonly=true" },
                { label: T("Users (classic list)", "用户列表（经典）"), desc: "systemuser", url: base + "/main.aspx?" + appParam + "pagetype=entitylist&etn=systemuser" },
                { label: T("Security Roles (classic list)", "安全角色（经典列表）"), desc: "role", url: base + "/main.aspx?" + appParam + "pagetype=entitylist&etn=role" },
                { label: T("Teams (classic list)", "团队（经典列表）"), desc: "team", url: base + "/main.aspx?" + appParam + "pagetype=entitylist&etn=team" },
                { label: T("Business Units (classic list)", "业务部门（经典列表）"), desc: "businessunit", url: base + "/main.aspx?" + appParam + "pagetype=entitylist&etn=businessunit" },
                { label: T("Audit Summary (classic)", "审计摘要（经典）"), desc: "audit", url: base + "/main.aspx?" + appParam + "pagetype=entitylist&etn=audit" }
            ]
        });
        var html = "";
        groups.forEach(function (g) {
            html += "<p class='fw-nav-section-title'>" + e(g.title) + "</p>" + cardGrid(g.items);
        });
        host.innerHTML = html;
        bindCards(host);
        openModal("#fw-securityhub-popup");
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-06: Cloud Flows scanner (clientdata)                           */
    /* ------------------------------------------------------------------ */

    var flowsState = { entityName: "", rows: [], raw: {}, selected: null };
    var flowsCache = null;

    function parseClientData(raw) {
        if (!raw) { return {}; }
        if (typeof raw === "object") { return raw; }
        try { return JSON.parse(raw); } catch (err) { return {}; }
    }

    function collectFlowTriggers(force) {
        if (flowsCache && !force) {
            return Promise.resolve(flowsCache);
        }
        return api("workflows?$select=workflowid,workflowidunique,name,statecode,statuscode,clientdata,category,primaryentity&$filter=category eq 5&$top=500")
            .catch(function () {
                return api("workflows?$select=workflowid,name,statecode,statuscode,clientdata,category,primaryentity&$filter=category eq 5&$top=500");
            })
            .then(function (data) {
                var list = (data && data.value) || [];
                if (!list.length) {
                    return api("workflows?$select=workflowid,name,statecode,statuscode,clientdata,category,primaryentity&$top=500").then(function (d) {
                        return (d && d.value) || [];
                    }).catch(function () { return []; });
                }
                return list;
            })
            .then(function (list) {
                flowsCache = list;
                return list;
            });
    }

    function extractFlowInfo(flow, entityName) {
        var target = String(entityName || "").toLowerCase();
        // Fast substring pre-check: avoids expensive JSON.parse on unrelated Cloud Flows.
        if (target && typeof flow.clientdata === "string" && flow.clientdata.toLowerCase().indexOf(target) === -1) {
            return {
                id: flow.workflowid,
                uniqueId: flow.workflowidunique || flow.workflowid,
                name: flow.name || flow.workflowid,
                state: flow.statecode === 1 ? T("On", "已开启") : (flow.statecode === 0 ? T("Draft", "草稿") : String(flow.statecode)),
                stateCode: flow.statecode,
                triggers: [],
                actionsTouch: false,
                clientdata: null
            };
        }
        var cd = parseClientData(flow.clientdata);
        var def = cd.properties && cd.properties.definition ? cd.properties.definition : (cd.definition || cd);
        var triggers = [];
        var actionsTouch = false;
        var msgMap = { 1: "Create", 2: "Delete", 3: "Update", 4: "CreateOrUpdate", 5: "CreateOrDelete", 6: "UpdateOrDelete", 7: "CreateOrUpdateOrDelete" };
        var scopeMap = { 1: "User", 2: "BusinessUnit", 3: "ParentChildBU", 4: "Organization" };

        // Trigger definitions live under definition.triggers; action nodes under definition.actions.
        // Real Dataverse V3 webhook triggers encode parameters with flat slash keys
        // ("subscriptionRequest/entityname", "subscriptionRequest/message", ...), while older or
        // custom definitions may use a nested subscriptionRequest object or array.
        var triggerNodes = def && def.triggers && typeof def.triggers === "object" ? def.triggers : {};
        Object.keys(triggerNodes).forEach(function (trigName) {
            var node = triggerNodes[trigName] || {};
            var inp = node.inputs || {};
            var params = inp.parameters || inp || {};
            var subs = [];
            if (Array.isArray(params.subscriptionRequest)) {
                subs = params.subscriptionRequest;
            } else if (params.subscriptionRequest && typeof params.subscriptionRequest === "object") {
                subs = [params.subscriptionRequest];
            } else if (params["subscriptionRequest/entityname"] !== undefined || params["subscriptionRequest/message"] !== undefined) {
                subs = [{
                    entityname: params["subscriptionRequest/entityname"],
                    message: params["subscriptionRequest/message"],
                    filteringattributes: params["subscriptionRequest/filteringattributes"],
                    filterexpression: params["subscriptionRequest/filterexpression"],
                    scope: params["subscriptionRequest/scope"]
                }];
            }
            var ent = params["subscriptionRequest/entityname"] || params.entityName || params.entityname || params.tableName || params.table || "";
            if (!ent && subs.length && subs[0] && (subs[0].entityname || subs[0].entityName)) {
                ent = subs[0].entityname || subs[0].entityName;
            }
            var events = [];
            var filterAttrs = [];
            var filterRows = params["subscriptionRequest/filterexpression"] || params.filterExpression || params.filterexpression || params.filterPolicy || "";
            var rawScope = params["subscriptionRequest/scope"] !== undefined ? params["subscriptionRequest/scope"] : (params.scope !== undefined ? params.scope : (params.scopeName || ""));
            subs.forEach(function (s) {
                if (!s) { return; }
                if (s.message !== undefined && s.message !== null && s.message !== "") {
                    var numMsg = Number(s.message);
                    var msg = !isNaN(numMsg) && msgMap[numMsg] ? msgMap[numMsg] : String(s.message);
                    if (events.indexOf(msg) === -1) { events.push(msg); }
                }
                if (s.filteringattributes) {
                    var fa = s.filteringattributes;
                    (Array.isArray(fa) ? fa : String(fa).split(",")).forEach(function (a) {
                        var t = String(a).trim();
                        if (t && filterAttrs.indexOf(t) === -1) { filterAttrs.push(t); }
                    });
                }
                if (!filterRows && s.filterexpression) { filterRows = s.filterexpression; }
                if (rawScope === "" && s.scope !== undefined) { rawScope = s.scope; }
            });
            var scopeLabel = scopeMap[Number(rawScope)] || (rawScope !== "" && rawScope !== undefined && rawScope !== null ? String(rawScope) : "");
            if (ent && String(ent).toLowerCase() === target) {
                triggers.push({
                    name: trigName,
                    type: node.type || "",
                    entity: ent,
                    events: events.length ? events.join(" / ") : T("Any", "任意"),
                    filteringAttributes: filterAttrs.join(", "),
                    filterRows: filterRows,
                    scope: scopeLabel
                });
            }
        });

        var walkActions = function (node) {
            if (!node || typeof node !== "object") { return; }
            if (node.inputs && node.inputs.parameters) {
                var p = node.inputs.parameters;
                var pe = p.entityName || p.entityname || p.tableName || p["subscriptionRequest/entityname"];
                if (pe && String(pe).toLowerCase() === target) { actionsTouch = true; }
            }
            if (node.actions && typeof node.actions === "object") {
                Object.keys(node.actions).forEach(function (k) { walkActions(node.actions[k]); });
            }
            if (node.else && node.else.actions) { walkActions(node.else); }
            if (Array.isArray(node.cases)) { node.cases.forEach(function (c) { walkActions(c); }); }
            if (node.cases && !Array.isArray(node.cases)) { Object.keys(node.cases).forEach(function (k) { walkActions(node.cases[k]); }); }
            if (node.default && node.default.actions) { walkActions(node.default); }
            if (node.branches) { node.branches.forEach(walkActions); }
        };
        if (def && def.actions) { walkActions(def); }

        return {
            id: flow.workflowid,
            uniqueId: flow.workflowidunique || flow.workflowid,
            name: flow.name || flow.workflowid,
            state: flow.statecode === 1 ? T("On", "已开启") : (flow.statecode === 0 ? T("Draft", "草稿") : String(flow.statecode)),
            stateCode: flow.statecode,
            triggers: triggers,
            actionsTouch: actionsTouch,
            clientdata: cd
        };
    }

    function flowRunHistoryUrl(flow) {
        var c = cloud();
        var env = envId();
        var flowId = flow.uniqueId || flow.id;
        if (c.isOnline && env) {
            return c.flowUrl + "/environments/" + encodeURIComponent(env) + "/flows/" + encodeURIComponent(flowId) + "/runs";
        }
        return clientUrl() + "/main.aspx?pagetype=entitylist&etn=flowrun&viewid=00000000-0000-0000-0000-000000000000";
    }

    function flowEditorUrl(flow) {
        var c = cloud();
        var env = envId();
        var flowId = flow.uniqueId || flow.id;
        if (c.isOnline && env) {
            return c.flowUrl + "/environments/" + encodeURIComponent(env) + "/flows/" + encodeURIComponent(flowId);
        }
        return "";
    }

    function renderFlows() {
        var q = String($("#fw-flows-filter").val() || "").trim().toLowerCase();
        var includeActions = $("#fw-flows-include-actions").prop("checked");
        var list = flowsState.rows.filter(function (f) {
            if (includeActions ? !(f.triggers.length || f.actionsTouch) : !f.triggers.length) { return false; }
            if (!q) { return true; }
            var hay = (f.name + " " + f.state + " " + f.triggers.map(function (t) { return t.events + " " + t.filteringAttributes + " " + t.filterRows + " " + t.scope; }).join(" ")).toLowerCase();
            return hay.indexOf(q) > -1;
        });
        var $body = $("#fw-flows-body").empty();
        if (!list.length) {
            $body.append("<tr><td colspan='5' class='fw-muted-empty'>" + e(T("No cloud flows bound to this table were found.", "未找到绑定到当前表的云流。")) + "</td></tr>");
        }
        var frag = document.createDocumentFragment();
        list.forEach(function (f) {
            var primary = f.triggers[0] || { events: f.actionsTouch ? T("Actions only", "仅 Actions") : "—", filteringAttributes: "" };
            var $tr = $("<tr></tr>").css("cursor", "pointer");
            if (f.id === flowsState.selected) { $tr.addClass("fw-row-selected"); }
            var $name = $("<td></td>").attr("title", f.name);
            $name.append($("<strong class='fw-trunc-line'></strong>").text(f.name));
            if (f.actionsTouch && !f.triggers.length) { $name.append($("<span class='fw-type-badge'></span>").text("Action")); }
            $tr.append($name);
            $tr.append($("<td></td>").append($("<span class='fw-status-pill " + (f.stateCode === 1 ? "fw-status-active" : "fw-status-neutral") + "'></span>").text(f.state)));
            $tr.append($("<td></td>").attr("title", primary.events || "").text(primary.events || ""));
            $tr.append($("<td class='fw-cell-wrap'></td>").attr("title", primary.filteringAttributes || "").append($("<span class='fw-clamp-2'></span>").text(primary.filteringAttributes || "")));
            var $act = $("<td class='fw-row-actions'></td>");
            $act.append($("<button type='button' class='fw-link-btn'></button>").text(T("Runs", "运行历史")).on("click", function (ev) {
                ev.stopPropagation();
                window.open(flowRunHistoryUrl(f), "_blank", "noopener,noreferrer");
            }));
            $act.append($("<button type='button' class='fw-link-btn'></button>").text(T("Edit", "编辑器")).on("click", function (ev) {
                ev.stopPropagation();
                var url = flowEditorUrl(f);
                if (url) { window.open(url, "_blank", "noopener,noreferrer"); }
                else { notify(T("Flow editor requires an online environment.", "Flow 编辑器仅在在线环境可用。"), "warning"); }
            }));
            $act.append($("<button type='button' class='fw-link-btn'></button>").text(T("JSON", "定义 JSON")).on("click", function (ev) {
                ev.stopPropagation();
                flowsState.selected = f.id;
                $("#fw-flows-body tr").removeClass("fw-row-selected");
                $tr.addClass("fw-row-selected");
                renderFlowDetail(f);
            }));
            $tr.append($act);
            $tr.on("click", function () {
                flowsState.selected = f.id;
                $("#fw-flows-body tr").removeClass("fw-row-selected");
                $tr.addClass("fw-row-selected");
                renderFlowDetail(f);
            });
            frag.appendChild($tr[0]);
        });
        if (list.length) { $body[0].appendChild(frag); }
        var countEl = document.getElementById("fw-flows-count");
        if (countEl) { countEl.textContent = list.length + " / " + flowsState.rows.length; }
        if (!flowsState.selected && list.length) { renderFlowDetail(list[0]); }
    }

    function renderFlowDetail(f) {
        var host = document.getElementById("fw-flows-detail");
        if (!f) {
            host.innerHTML = "<p class='fw-note'>" + e(T("Select a flow on the left to inspect Filter Rows, Scope and the full definition.", "选择左侧流程查看 Filter Rows、Scope 与完整定义。")) + "</p>";
            return;
        }
        var html = "<p class='fw-detail-title' title='" + e(f.name) + "'>" + e(f.name) + "</p>";
        f.triggers.forEach(function (t) {
            html += "<div class='fw-event-row'>";
            html += "<span class='fw-type-badge'>" + e(t.type) + "</span>";
            html += "<span class='fw-type-badge'>" + e(t.events) + "</span>";
            if (t.filteringAttributes) { html += "<span class='fw-note'>" + e(T("Attributes: ", "监听列：") + t.filteringAttributes) + "</span>"; }
            if (t.filterRows) { html += "<span class='fw-note'>" + e(T("Filter Rows: ", "Filter Rows：") + t.filterRows) + "</span>"; }
            if (t.scope) { html += "<span class='fw-note'>" + e(T("Scope: ", "Scope：") + t.scope) + "</span>"; }
            html += "</div>";
        });
        html += "<p class='fw-panel-title' style='margin-top:8px;'>" + e(T("Full flow definition", "完整 Flow 定义")) + "</p>";
        html += "<div id='fw-flows-json'></div>";
        host.innerHTML = html;
        var jsonHost = document.getElementById("fw-flows-json");
        if (jsonHost) {
            if (ctx.fwGetLib() && ctx.fwGetLib().createJsonViewer) {
                var viewer = ctx.fwGetLib().createJsonViewer(jsonHost, { toolbar: true, height: "300px" });
                viewer.setData(f.clientdata);
            } else {
                jsonHost.textContent = JSON.stringify(f.clientdata, null, 2);
            }
        }
    }

    function scanFlows(force) {
        var entityName = flowsState.entityName || ctx.fwGetEntityName();
        if (!entityName) {
            $("#fw-flows-body").empty().append("<tr><td colspan='5' class='fw-muted-empty'>" + e(T("Open a record form first.", "请先打开一条记录表单。")) + "</td></tr>");
            return;
        }
        flowsState.entityName = entityName;
        $("#fw-flows-body").empty().append("<tr><td colspan='5' class='fw-muted-empty'>" + e(T("Scanning cloud flows…", "正在扫描云流…")) + "</td></tr>");
        collectFlowTriggers(!!force).then(function (flows) {
            flowsState.rows = flows.filter(function (f) { return Number(f.category) === 5 || f.category === undefined || f.category === null; })
                .map(function (f) { return extractFlowInfo(f, entityName); })
                .filter(function (f) { return f.triggers.length || f.actionsTouch; });
            flowsState.selected = null;
            renderFlows();
            $("#fw-flows-desc").text(T("Parse Cloud Flow clientdata to find flows whose trigger (or actions) are bound to the current table.", "解析 Cloud Flow 的 clientdata，找出触发器（或动作）绑定到当前表的流程。") + " · " + entityName);
        }).catch(function (err) {
            $("#fw-flows-body").empty().append("<tr><td colspan='5' class='fw-muted-empty fw-err-text'>" + e(T("Could not scan flows: ", "无法扫描云流：") + (err && err.message ? err.message : err)) + "</td></tr>");
        });
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-07: Plugin Steps & Images                                      */
    /* ------------------------------------------------------------------ */

    var stepsState = { entityName: "", rows: [], images: {}, selected: null };
    var sdkMessagesCache = null;

    function getSdkMessagesMap() {
        if (sdkMessagesCache) { return Promise.resolve(sdkMessagesCache); }
        return api("sdkmessages?$select=sdkmessageid,name&$top=1000").then(function (d) {
            var map = {};
            ((d && d.value) || []).forEach(function (m) { map[m.sdkmessageid] = m.name; });
            sdkMessagesCache = map;
            return map;
        }).catch(function () { return {}; });
    }

    function loadSteps() {
        var entityName = stepsState.entityName || ctx.fwGetEntityName();
        if (!entityName) {
            $("#fw-steps-body").empty().append("<tr><td colspan='8' class='fw-muted-empty'>" + e(T("Open a record form first.", "请先打开一条记录表单。")) + "</td></tr>");
            return;
        }
        stepsState.entityName = entityName;
        $("#fw-steps-body").empty().append("<tr><td colspan='8' class='fw-muted-empty'>" + e(T("Loading plugin steps…", "正在加载插件步骤…")) + "</td></tr>");
        // In Dataverse, sdkmessageprocessingsteps binds to a table through _sdkmessagefilterid_value
        // (there is no primaryentity column on sdkmessageprocessingsteps).
        var encEntity = entityName.replace(/'/g, "''");
        Promise.all([
            api("sdkmessagefilters?$select=sdkmessagefilterid,primaryobjecttypecode,secondaryobjecttypecode,_sdkmessageid_value,iscustomprocessingstepallowed&$filter=primaryobjecttypecode eq '" + encodeURIComponent(encEntity) + "'&$top=500"),
            getSdkMessagesMap()
        ]).then(function (initRes) {
            var filters = (initRes[0] && initRes[0].value) || [];
            var messages = initRes[1] || {};
            var filterMap = {};
            var filterIds = [];
            filters.forEach(function (f) {
                if (f && f.sdkmessagefilterid) {
                    filterMap[f.sdkmessagefilterid] = f;
                    filterIds.push(f.sdkmessagefilterid);
                }
            });
            if (!filterIds.length) {
                return { steps: [], images: [], messages: messages, filterMap: filterMap };
            }
            var stepSelect = "sdkmessageprocessingstepid,name,description,configuration,stage,mode,rank,filteringattributes,statecode,statuscode,_impersonatinguserid_value,_eventhandler_value,_plugintypeid_value,_sdkmessageid_value,_sdkmessagefilterid_value";
            var stepExpand = "&$expand=plugintypeid($select=typename,friendlyname,assemblyname;$expand=pluginassemblyid($select=name,version,isolationmode))";
            var stepChunks = [];
            for (var i = 0; i < filterIds.length; i += 20) {
                var slice = filterIds.slice(i, i + 20);
                var expr = slice.map(function (fid) { return "_sdkmessagefilterid_value eq " + fid; }).join(" or ");
                var baseStepUrl = "sdkmessageprocessingsteps?$select=" + stepSelect + "&$filter=(" + encodeURIComponent(expr) + ")&$orderby=stage,rank&$top=500";
                stepChunks.push(
                    api(baseStepUrl + stepExpand).catch(function () {
                        return api(baseStepUrl + "&$expand=plugintypeid($select=typename,friendlyname,assemblyname)").catch(function () {
                            return api(baseStepUrl);
                        });
                    })
                );
            }
            return Promise.all(stepChunks).then(function (chunkRes) {
                var steps = [];
                chunkRes.forEach(function (r) { if (r && r.value) { steps = steps.concat(r.value); } });
                steps.sort(function (a, b) { return (Number(a.stage) || 0) - (Number(b.stage) || 0) || (Number(a.rank) || 0) - (Number(b.rank) || 0); });
                if (!steps.length) {
                    return { steps: [], images: [], messages: messages, filterMap: filterMap };
                }
                var imgChunks = [];
                for (var j = 0; j < steps.length; j += 20) {
                    var sSlice = steps.slice(j, j + 20);
                    var sExpr = sSlice.map(function (st) { return "_sdkmessageprocessingstepid_value eq " + st.sdkmessageprocessingstepid; }).join(" or ");
                    imgChunks.push(api("sdkmessageprocessingstepimages?$select=sdkmessageprocessingstepimageid,name,imagetype,attributes,_sdkmessageprocessingstepid_value,messagepropertyname,entityalias&$filter=(" + encodeURIComponent(sExpr) + ")&$orderby=name&$top=500").catch(function () { return { value: [] }; }));
                }
                return Promise.all(imgChunks).then(function (imgRes) {
                    var images = [];
                    imgRes.forEach(function (r) { if (r && r.value) { images = images.concat(r.value); } });
                    return { steps: steps, images: images, messages: messages, filterMap: filterMap };
                });
            });
        }).then(function (res) {
            var steps = res.steps || [];
            var images = res.images || [];
            var messages = res.messages || {};
            var filterMap = res.filterMap || {};
            var imageMap = {};
            images.forEach(function (img) {
                var key = img._sdkmessageprocessingstepid_value || img.sdkmessageprocessingstepid;
                if (!key) { return; }
                if (!imageMap[key]) { imageMap[key] = []; }
                imageMap[key].push(img);
            });
            stepsState.rows = steps.map(function (s) {
                var stage = s.stage === 10 ? "PreValidation" : s.stage === 20 ? "PreOperation" : s.stage === 30 ? "MainOperation" : s.stage === 40 ? "PostOperation" : String(s.stage);
                var msgId = s._sdkmessageid_value || s.sdkmessageid;
                var fltId = s._sdkmessagefilterid_value || s.sdkmessagefilterid;
                var flt = filterMap[fltId];
                var msgName = s["_sdkmessageid_value@OData.Community.Display.V1.FormattedValue"]
                    || messages[msgId]
                    || (flt ? messages[flt._sdkmessageid_value || flt.sdkmessageid] : "")
                    || "";
                var pt = s.plugintypeid || s.eventhandler_plugintype || {};
                var asm = pt.pluginassemblyid || {};
                var pluginType = pt.typename || pt.friendlyname
                    || s["_plugintypeid_value@OData.Community.Display.V1.FormattedValue"]
                    || s["_eventhandler_value@OData.Community.Display.V1.FormattedValue"]
                    || "";
                var shortClass = pluginType ? pluginType.split(".").pop() : "";
                var assemblyName = asm.name || pt.assemblyname || "";
                var assemblyVersion = asm.version || "";
                var isolation = asm["isolationmode@OData.Community.Display.V1.FormattedValue"]
                    || (asm.isolationmode === 2 ? "Sandbox" : asm.isolationmode === 1 ? "None" : "");
                var assemblyDisplay = assemblyName
                    ? (assemblyName + ".dll" + (assemblyVersion ? " (" + assemblyVersion + ")" : ""))
                    : "";
                // Dataverse sdkmessageprocessingstep.mode: 0 = Synchronous, 1 = Asynchronous
                var isAsync = Number(s.mode) === 1;
                var isSync = Number(s.mode) === 0;
                return {
                    id: s.sdkmessageprocessingstepid,
                    name: s.name || s.sdkmessageprocessingstepid,
                    pluginType: pluginType,
                    shortClass: shortClass,
                    assembly: assemblyName,
                    assemblyDisplay: assemblyDisplay,
                    isolation: isolation,
                    configuration: s.configuration || "",
                    description: s.description || "",
                    messageId: msgId,
                    message: msgName,
                    stage: stage,
                    modeCode: Number(s.mode),
                    mode: isSync ? T("Sync", "同步") : isAsync ? T("Async", "异步") : String(s.mode),
                    rank: s.rank == null ? "" : s.rank,
                    filteringAttributes: s.filteringattributes || "",
                    state: s.statecode === 0 ? T("Enabled", "已启用") : (s.statecode === 1 ? T("Disabled", "已禁用") : String(s.statecode)),
                    stateCode: s.statecode,
                    impersonatingUser: s["_impersonatinguserid_value@OData.Community.Display.V1.FormattedValue"] || s._impersonatinguserid_value || "",
                    images: imageMap[s.sdkmessageprocessingstepid] || [],
                    raw: s
                };
            });
            renderSteps();
            $("#fw-steps-desc").text(T("Every plugin step registered on the current table with bound assembly (DLL), plugin class, filtering attributes and Pre/Post images.", "当前表注册的全部插件步骤、绑定程序集（DLL）、插件类名、过滤字段与 Pre/Post Image。") + " · " + entityName);
        }).catch(function (err) {
            $("#fw-steps-body").empty().append("<tr><td colspan='8' class='fw-muted-empty fw-err-text'>" + e(T("Could not load plugin steps: ", "无法加载插件步骤：") + (err && err.message ? err.message : err)) + "</td></tr>");
        });
    }

    function renderSteps() {
        var q = String($("#fw-steps-filter").val() || "").trim().toLowerCase();
        var asyncOnly = $("#fw-steps-async-only").prop("checked");
        var list = stepsState.rows.filter(function (s) {
            if (asyncOnly && s.modeCode !== 1) { return false; }
            if (!q) { return true; }
            var hay = (s.name + " " + s.pluginType + " " + s.assemblyDisplay + " " + s.message + " " + s.stage + " " + s.filteringAttributes + " " + s.images.map(function (img) { return (img.name || "") + " " + (img.attributes || ""); }).join(" ")).toLowerCase();
            return hay.indexOf(q) > -1;
        });
        var $body = $("#fw-steps-body").empty();
        if (!list.length) {
            $body.append("<tr><td colspan='8' class='fw-muted-empty'>" + e(T("No plugin steps match.", "没有匹配的插件步骤。")) + "</td></tr>");
        }
        var frag = document.createDocumentFragment();
        list.forEach(function (s) {
            var $tr = $("<tr></tr>").css("cursor", "pointer");
            if (s.id === stepsState.selected) { $tr.addClass("fw-row-selected"); }
            if (s.stateCode !== 0) { $tr.addClass("fw-row-danger"); }
            $tr.append($("<td></td>").append($("<span class='fw-type-badge'></span>").attr("title", s.message || "").text(s.message || "—")));
            var $pluginCell = $("<td class='fw-cell-wrap'></td>");
            $pluginCell.append($("<strong class='fw-trunc-line'></strong>").text(s.shortClass || s.name).attr("title", s.pluginType || s.name));
            if (s.assemblyDisplay) {
                $pluginCell.append($("<div class='fw-note fw-trunc-line' style='margin:2px 0 0;'></div>").text(s.assemblyDisplay).attr("title", s.assemblyDisplay));
            }
            $tr.append($pluginCell);
            $tr.append($("<td></td>").attr("title", s.stage).text(s.stage));
            $tr.append($("<td></td>").text(s.mode));
            $tr.append($("<td></td>").text(String(s.rank)));
            $tr.append($("<td class='fw-cell-wrap'></td>").attr("title", s.filteringAttributes || "").append($("<span class='fw-clamp-2'></span>").text(s.filteringAttributes || "")));
            $tr.append($("<td></td>").append($("<span class='fw-status-pill " + (s.stateCode === 0 ? "fw-status-active" : "fw-status-neutral") + "'></span>").text(s.state)));
            var $act = $("<td class='fw-row-actions'></td>");
            $act.append($("<button type='button' class='fw-link-btn fw-link-danger'></button>")
                .text(s.stateCode === 0 ? T("Disable", "禁用") : T("Enable", "启用"))
                .on("click", function (ev) {
                    ev.stopPropagation();
                    toggleStepState(s);
                }));
            $tr.append($act);
            $tr.on("click", function () {
                stepsState.selected = s.id;
                $("#fw-steps-body tr").removeClass("fw-row-selected");
                $tr.addClass("fw-row-selected");
                renderStepDetail(s);
            });
            frag.appendChild($tr[0]);
        });
        if (list.length) { $body[0].appendChild(frag); }
        var countEl = document.getElementById("fw-steps-count");
        if (countEl) { countEl.textContent = list.length + " / " + stepsState.rows.length; }
        if (!stepsState.selected && list.length) { renderStepDetail(list[0]); }
    }

    function renderStepDetail(s) {
        var host = document.getElementById("fw-steps-detail");
        if (!host) { return; }
        if (!s) {
            host.innerHTML = "<p class='fw-note'>" + e(T("Select a step on the left to inspect bound DLL/class, Pre/Post images, impersonating user and configuration.", "选择左侧步骤查看绑定的 DLL/类名、Pre/Post Image、模拟用户与完整配置。")) + "</p>";
            return;
        }
        var html = "<p class='fw-detail-title' title='" + e(s.name) + "'>" + e(s.name) + "</p>";
        html += "<div class='fw-kv'>";
        html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + e(T("Assembly (DLL)", "程序集 (DLL)")) + "</span><span class='fw-kv-v'><code class='fw-copyable fw-step-copy' data-copy='" + e(s.assemblyDisplay || s.assembly || "") + "'>" + e(s.assemblyDisplay || "—") + "</code>" + (s.isolation ? " · " + e(s.isolation) : "") + "</span></div>";
        html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + e(T("Plugin Class (TypeName)", "插件类 (TypeName)")) + "</span><span class='fw-kv-v'><code class='fw-copyable fw-step-copy' data-copy='" + e(s.pluginType || "") + "'>" + e(s.pluginType || "—") + "</code></span></div>";
        html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + e(T("Message", "消息")) + "</span><span class='fw-kv-v'>" + e(s.message || "—") + "</span></div>";
        html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + e(T("Stage / Mode / Rank", "阶段 / 模式 / 顺序")) + "</span><span class='fw-kv-v'>" + e(s.stage + " · " + s.mode + " · " + s.rank) + "</span></div>";
        html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + e(T("Impersonating User", "模拟用户")) + "</span><span class='fw-kv-v'>" + e(s.impersonatingUser || "(caller)") + "</span></div>";
        html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + e(T("Filtering Attributes", "过滤字段")) + "</span><span class='fw-kv-v'>" + e(s.filteringAttributes || "(none)") + "</span></div>";
        if (s.description) {
            html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + e(T("Description", "描述")) + "</span><span class='fw-kv-v'>" + e(s.description) + "</span></div>";
        }
        html += "</div>";
        if (s.configuration) {
            html += "<p class='fw-panel-title' style='margin-top:10px;'>" + e(T("Unsecure Configuration", "自定义配置 (Configuration)")) + "</p><pre class='fw-code' style='max-height:110px;'>" + e(s.configuration) + "</pre>";
        }
        html += "<p class='fw-panel-title' style='margin-top:10px;'>" + e(T("Pre / Post Images", "Pre / Post 映像")) + "</p>";
        if (!s.images || !s.images.length) {
            html += "<p class='fw-note'>" + e(T("No step images registered.", "未注册 Step Image。")) + "</p>";
        } else {
            html += "<div class='fw-table-wrap' style='max-height:180px;'><table class='fw-table'><thead><tr><th class='fw-th-plain'>" + e(T("Image", "映像")) + "</th><th class='fw-th-plain'>" + e(T("Type", "类型")) + "</th><th class='fw-th-plain'>" + e(T("Attributes", "字段")) + "</th></tr></thead><tbody>";
            s.images.forEach(function (img) {
                var type = img.imagetype === 0 ? "PreImage" : img.imagetype === 1 ? "PostImage" : img.imagetype === 2 ? "Both" : String(img.imagetype);
                html += "<tr><td title='" + e(img.name) + "'>" + e(img.name) + "</td><td><span class='fw-type-badge'>" + e(type) + "</span></td><td class='fw-cell-wrap' title='" + e(img.attributes || "(all)") + "'><span class='fw-clamp-2'>" + e(img.attributes || "(all)") + "</span></td></tr>";
            });
            html += "</tbody></table></div>";
        }
        html += "<p class='fw-panel-title' style='margin-top:10px;'>" + e(T("Raw step", "步骤原始数据")) + "</p><pre class='fw-code' style='max-height:140px;'>" + e(JSON.stringify(s.raw, null, 2)) + "</pre>";
        host.innerHTML = html;
        host.querySelectorAll(".fw-step-copy").forEach(function (el) {
            el.addEventListener("click", function () {
                var val = el.getAttribute("data-copy");
                if (val) { fwCopy(val, val); }
            });
        });
    }

    function toggleStepState(s) {
        var rules = [];
        try { rules = JSON.parse((document.getElementById("fw-root") || { getAttribute: function () { return "[]"; } }).getAttribute("data-fw-env-rules") || "[]"); } catch (err) { rules = []; }
        var envMatch = ctx.fwGetLib() && ctx.fwGetLib().matchEnvLabel ? ctx.fwGetLib().matchEnvLabel(window.location.hostname, rules) : null;
        if (/prod/i.test(envMatch ? envMatch.label : "") || /production/i.test(window.location.hostname)) {
            notify(T("Disabled in production environments.", "生产环境禁止切换插件步骤状态。"), "warning");
            return;
        }
        var target = s.stateCode === 0 ? 1 : 0;
        var statusTarget = target === 0 ? 1 : 2;
        var msg = (target === 0 ? T("Enable", "启用") : T("Disable", "禁用")) + " \"" + s.name + "\"?\n\n" + (envMatch ? "[" + envMatch.label + "]\n" : "") + T("This changes server-side processing for the whole environment.", "该操作会改变整个环境的服务端处理行为。");
        if (!window.confirm(msg)) { return; }
        api("sdkmessageprocessingsteps(" + s.id + ")", {
            method: "PATCH",
            headers: { "Content-Type": "application/json", "If-Match": "*" },
            body: JSON.stringify({ statecode: target, statuscode: statusTarget })
        }).then(function () {
            s.stateCode = target;
            s.state = target === 0 ? T("Enabled", "已启用") : T("Disabled", "已禁用");
            notify(target === 0 ? T("Step enabled.", "步骤已启用。") : T("Step disabled.", "步骤已禁用。"), "success");
            loadSteps();
        }).catch(function (err) {
            notify(T("Update failed: ", "更新失败：") + fwEscape(err && err.message ? err.message : err), "error", 7000);
        });
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-08: Modern Commands (appactions)                               */
    /* ------------------------------------------------------------------ */

    var commandsState = { entityName: "", appId: "", rows: [], selected: null };

    function loadCommands() {
        var entityName = commandsState.entityName || ctx.fwGetEntityName();
        var appId = commandsState.appId || ctx.fwGetAppIdFromUrl();
        commandsState.entityName = entityName;
        commandsState.appId = appId;
        if (!entityName && !appId) {
            $("#fw-commands-body").empty().append("<tr><td colspan='4' class='fw-muted-empty'>" + e(T("Open a record form first.", "请先打开一条记录表单。")) + "</td></tr>");
            return;
        }
        $("#fw-commands-body").empty().append("<tr><td colspan='4' class='fw-muted-empty'>" + e(T("Loading modern commands…", "正在加载现代命令…")) + "</td></tr>");
        var filterClauses = [];
        if (entityName) { filterClauses.push("contextentity eq '" + entityName.replace(/'/g, "''") + "'"); }
        if (appId) { filterClauses.push("_appmoduleid_value eq " + appId); }
        var selectCols = "appactionid,name,uniquename,location,type,buttonlabeltext,fonticon,isgrouptype,statecode,statuscode,hidden,visibilitytype,visibilityformulacomponentname,onclickeventtype,onclickeventjavascriptfunctionname,onclickeventjavascriptparameters,onclickeventformulacomponentname,contextentity,_appmoduleid_value,context";
        var query = "appactions?$select=" + selectCols + (filterClauses.length ? "&$filter=(" + encodeURIComponent(filterClauses.join(" or ")) + ")" : "") + "&$top=500";
        api(query).catch(function () {
            // Fall back to unfiltered column set so older / custom schemas still succeed.
            return api("appactions?$top=500");
        }).then(function (data) {
            var all = (data && data.value) || [];
            var matched = all.filter(function (a) {
                var ent = a.contextentity || a.entitylogicalname || "";
                var appRef = a._appmoduleid_value || a.parentappmoduleid || a.appmoduleid || "";
                if (entityName && String(ent).toLowerCase() === entityName.toLowerCase()) { return true; }
                if (appId && String(appRef).toLowerCase() === String(appId).toLowerCase()) { return true; }
                if (entityName && !ent && String(a.context || "").toLowerCase().indexOf(entityName.toLowerCase()) > -1) { return true; }
                return !entityName && !appId;
            });
            commandsState.rows = matched.map(function (a) {
                var vis = a.visible || a.visibilityformulacomponentname || a["visibilitytype@OData.Community.Display.V1.FormattedValue"] || "";
                var onsel = a.onselect || a.onclickeventformulacomponentname || "";
                if (!onsel && a.onclickeventjavascriptfunctionname) {
                    onsel = "JS: " + a.onclickeventjavascriptfunctionname + (a.onclickeventjavascriptparameters ? "(" + a.onclickeventjavascriptparameters + ")" : "()");
                } else if (!onsel && a["onclickeventtype@OData.Community.Display.V1.FormattedValue"]) {
                    onsel = a["onclickeventtype@OData.Community.Display.V1.FormattedValue"];
                }
                try {
                    var cv = JSON.parse(vis);
                    if (cv && typeof cv === "object") { vis = cv.name || cv.expression || JSON.stringify(cv); } else if (cv !== null) { vis = String(cv); }
                } catch (err) { /* raw */ }
                try {
                    var co = JSON.parse(onsel);
                    if (co && typeof co === "object") { onsel = co.name || co.expression || co.script || JSON.stringify(co); } else if (co !== null) { onsel = String(co); }
                } catch (err) { /* raw */ }
                var binding = a.contextentity || a.entitylogicalname || a["_appmoduleid_value@OData.Community.Display.V1.FormattedValue"] || a._appmoduleid_value || a.parentappmoduleid || "";
                var locLabel = a["location@OData.Community.Display.V1.FormattedValue"] || (a.location != null ? String(a.location) : "");
                var typeLabel = a["type@OData.Community.Display.V1.FormattedValue"]
                    || (a.type === 0 ? "Button" : a.type === 1 ? "Dropdown" : a.type === 2 ? "SplitButton" : a.type === 3 ? "Group" : String(a.type));
                return {
                    id: a.appactionid,
                    name: a.buttonlabeltext || a.name || a.uniquename || a.appactionid,
                    uniqueName: a.uniquename || a.name || "",
                    location: locLabel,
                    type: typeLabel,
                    binding: binding,
                    visible: vis,
                    onselect: onsel,
                    raw: a
                };
            });
            renderCommands();
            $("#fw-commands-desc").text(T("Buttons configured in the modern Command Designer for this table/app: location, Power Fx visibility and OnSelect formula or JS.", "当前表/应用在现代 Command Designer 中配置的按钮、位置、Power Fx 可见性公式与 OnSelect 公式/JS。") + (entityName ? " · " + entityName : "") + (appId ? " · app " + appId : ""));
        }).catch(function (err) {
            $("#fw-commands-body").empty().append("<tr><td colspan='4' class='fw-muted-empty fw-err-text'>" + e(T("Could not load modern commands: ", "无法加载现代命令：") + (err && err.message ? err.message : err)) + "</td></tr>");
        });
    }

    function renderCommands() {
        var q = String($("#fw-commands-filter").val() || "").trim().toLowerCase();
        var list = commandsState.rows.filter(function (c) {
            if (!q) { return true; }
            return (c.name + " " + c.uniqueName + " " + c.location + " " + c.type + " " + c.binding + " " + c.onselect + " " + c.visible).toLowerCase().indexOf(q) > -1;
        });
        var $body = $("#fw-commands-body").empty();
        if (!list.length) {
            $body.append("<tr><td colspan='4' class='fw-muted-empty'>" + e(T("No modern commands found for this table / app.", "未找到当前表/应用的现代命令。")) + "</td></tr>");
        }
        list.forEach(function (c) {
            var $tr = $("<tr></tr>").css("cursor", "pointer");
            if (c.id === commandsState.selected) { $tr.addClass("fw-row-selected"); }
            $tr.append($("<td></td>").append($("<strong class='fw-trunc-line'></strong>").attr("title", c.name).text(c.name)).append($("<div class='fw-note fw-trunc-line' style='margin:2px 0 0;'></div>").attr("title", c.uniqueName).text(c.uniqueName)));
            $tr.append($("<td></td>").attr("title", c.location).text(c.location));
            $tr.append($("<td></td>").append($("<span class='fw-type-badge'></span>").text(c.type)));
            $tr.append($("<td></td>").attr("title", c.binding).text(c.binding));
            $tr.on("click", function () {
                commandsState.selected = c.id;
                $("#fw-commands-body tr").removeClass("fw-row-selected");
                $tr.addClass("fw-row-selected");
                renderCommandDetail(c);
            });
            $body.append($tr);
        });
        var countEl = document.getElementById("fw-commands-count");
        if (countEl) { countEl.textContent = list.length + " / " + commandsState.rows.length; }
        if (!commandsState.selected && list.length) { renderCommandDetail(list[0]); }
    }

    function renderCommandDetail(c) {
        var host = document.getElementById("fw-commands-detail");
        if (!host) { return; }
        if (!c) {
            host.innerHTML = "<p class='fw-note'>" + e(T("Select a command on the left to inspect its Visible and OnSelect formulas.", "选择左侧命令查看 Visible 与 OnSelect 公式。")) + "</p>";
            return;
        }
        var html = "<p class='fw-detail-title' title='" + e(c.name + (c.uniqueName ? " · " + c.uniqueName : "")) + "'>" + e(c.name) + "</p>";
        if (c.uniqueName) {
            html += "<p class='fw-note' style='margin-top:-4px;margin-bottom:8px;'><code class='fw-copyable'>" + e(c.uniqueName) + "</code></p>";
        }
        html += "<p class='fw-panel-title'>" + e(T("Visible (Power Fx)", "可见性公式 (Power Fx)")) + "</p><pre class='fw-code'>" + e(c.visible || "(empty)") + "</pre>";
        html += "<p class='fw-panel-title' style='margin-top:8px;'>" + e(T("OnSelect (Power Fx / JS)", "OnSelect 公式 / JS")) + "</p><pre class='fw-code'>" + e(c.onselect || "(empty)") + "</pre>";
        html += "<p class='fw-panel-title' style='margin-top:8px;'>" + e(T("Raw appaction", "原始 appaction")) + "</p><pre class='fw-code' style='max-height:120px;'>" + e(JSON.stringify(c.raw, null, 2)) + "</pre>";
        host.innerHTML = html;
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-09: Recycle Bin (FetchXML datasource="bin" + Restore)          */
    /* ------------------------------------------------------------------ */

    var recycleState = { entityName: "", primaryIdAttr: "", primaryNameAttr: "", rows: [], selected: null };

    function loadRecycle() {
        var entityName = recycleState.entityName || ctx.fwGetEntityName();
        if (!entityName) {
            $("#fw-recycle-body").empty().append("<tr><td colspan='4' class='fw-muted-empty'>" + e(T("Open a record form first.", "请先打开一条记录表单。")) + "</td></tr>");
            return;
        }
        recycleState.entityName = entityName;
        $("#fw-recycle-body").empty().append("<tr><td colspan='4' class='fw-muted-empty'>" + e(T("Loading deleted records…", "正在加载已删除记录…")) + "</td></tr>");
        // Official Dataverse Recycle Bin Web API uses FetchXML with datasource="bin" on the table's EntitySetName
        // (there is no `deletedrecords` entity set in Dataverse Web API).
        api("EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')?$select=EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute")
            .catch(function () {
                return ctx.fwGetEntitySetName(entityName).then(function (set) {
                    return { EntitySetName: set, PrimaryIdAttribute: entityName + "id", PrimaryNameAttribute: "name" };
                });
            })
            .then(function (meta) {
                var setName = (meta && meta.EntitySetName) || (entityName + "s");
                var idAttr = (meta && meta.PrimaryIdAttribute) || (entityName + "id");
                var nameAttr = (meta && meta.PrimaryNameAttribute) || "name";
                recycleState.primaryIdAttr = idAttr;
                recycleState.primaryNameAttr = nameAttr;
                var fetchOrdered = "<fetch top=\"100\" datasource=\"bin\"><entity name=\"" + entityName + "\"><all-attributes/><order attribute=\"modifiedon\" descending=\"true\"/></entity></fetch>";
                var fetchSimple = "<fetch top=\"100\" datasource=\"bin\"><entity name=\"" + entityName + "\"><all-attributes/></entity></fetch>";
                return api(encodeURIComponent(setName) + "?fetchXml=" + encodeURIComponent(fetchOrdered), { annotations: true })
                    .catch(function () {
                        return api(encodeURIComponent(setName) + "?fetchXml=" + encodeURIComponent(fetchSimple), { annotations: true });
                    });
            })
            .then(function (data) {
                var rows = (data && data.value) || [];
                var idAttr = recycleState.primaryIdAttr || (entityName + "id");
                var nameAttr = recycleState.primaryNameAttr || "name";
                recycleState.rows = rows.map(function (r) {
                    var recId = r[idAttr] || r[entityName + "id"] || "";
                    var deletedOn = r["modifiedon@OData.Community.Display.V1.FormattedValue"] || r.modifiedon || r["createdon@OData.Community.Display.V1.FormattedValue"] || r.createdon || "";
                    var deletedBy = r["_modifiedby_value@OData.Community.Display.V1.FormattedValue"] || r._modifiedby_value || "";
                    return {
                        id: recId,
                        name: r[nameAttr] || r.name || r.fullname || r.subject || r.title || recId || "(unnamed)",
                        deletedOn: deletedOn,
                        deletedBy: deletedBy,
                        recordId: recId,
                        parent: "",
                        raw: r
                    };
                });
                renderRecycle();
                $("#fw-recycle-desc").text(T("Recently soft-deleted records of the current table (FetchXML datasource='bin'); preview the payload and restore in one click.", "当前表最近软删除的记录（FetchXML datasource='bin'）；可预览内容并一键恢复。") + " · " + entityName);
            }).catch(function (err) {
                $("#fw-recycle-body").empty().append("<tr><td colspan='4' class='fw-muted-empty fw-err-text'>" + e(T("Could not load the Recycle Bin (enable \"Keep deleted Dataverse records\" in PPAC Settings > Product > Features and verify permissions).", "无法加载回收站（请在 PPAC「设置 → 产品 → 功能」开启回收站，并确认当前表支持且具备权限）。") + " " + (err && err.message ? err.message : err)) + "</td></tr>");
            });
    }

    function renderRecycle() {
        var q = String($("#fw-recycle-filter").val() || "").trim().toLowerCase();
        var list = recycleState.rows.filter(function (r) {
            if (!q) { return true; }
            return (r.name + " " + r.deletedBy + " " + r.recordId + " " + r.parent).toLowerCase().indexOf(q) > -1;
        });
        var $body = $("#fw-recycle-body").empty();
        if (!list.length) {
            $body.append("<tr><td colspan='4' class='fw-muted-empty'>" + e(T("No deleted records found in the Recycle Bin.", "回收站中未找到已删除记录。")) + "</td></tr>");
        }
        var frag = document.createDocumentFragment();
        list.forEach(function (r) {
            var $tr = $("<tr></tr>").css("cursor", "pointer");
            if (r.id === recycleState.selected) { $tr.addClass("fw-row-selected"); }
            $tr.append($("<td></td>").attr("title", r.name).text(r.name));
            $tr.append($("<td></td>").attr("title", r.deletedOn).text(r.deletedOn));
            $tr.append($("<td></td>").attr("title", r.deletedBy).text(r.deletedBy));
            var $act = $("<td class='fw-row-actions'></td>");
            $act.append($("<button type='button' class='fw-link-btn fw-link-danger'></button>").text(T("Restore", "恢复")).on("click", function (ev) {
                ev.stopPropagation();
                restoreRecord(r);
            }));
            $tr.append($act);
            $tr.on("click", function () {
                recycleState.selected = r.id;
                $("#fw-recycle-body tr").removeClass("fw-row-selected");
                $tr.addClass("fw-row-selected");
                var host = document.getElementById("fw-recycle-preview");
                host.innerHTML = "<p class='fw-detail-title' title='" + e(r.name) + "'>" + e(r.name) + "</p><div id='fw-recycle-json'></div>";
                ctx.fwRenderJsonInto(document.getElementById("fw-recycle-json"), r.raw, { height: "280px" });
            });
            frag.appendChild($tr[0]);
        });
        if (list.length) { $body[0].appendChild(frag); }
        var countEl = document.getElementById("fw-recycle-count");
        if (countEl) { countEl.textContent = list.length + " / " + recycleState.rows.length; }
    }

    function restoreRecord(r) {
        var rules = [];
        try { rules = JSON.parse((document.getElementById("fw-root") || { getAttribute: function () { return "[]"; } }).getAttribute("data-fw-env-rules") || "[]"); } catch (err) { rules = []; }
        var envMatch = ctx.fwGetLib() && ctx.fwGetLib().matchEnvLabel ? ctx.fwGetLib().matchEnvLabel(window.location.hostname, rules) : null;
        if (!window.confirm(T("Restore deleted record \"", "确定恢复已删除记录 \"") + r.name + "\"?\n\n" + (envMatch ? "[" + envMatch.label + "]\n" : "") + T("The record will be recreated in the table.", "该记录将在表中重新创建。"))) {
            return;
        }
        var targetId = String(r.recordId || r.id).replace(/[{}]/g, "");
        var idAttr = recycleState.primaryIdAttr || (recycleState.entityName + "id");
        var targetObj = { "@odata.type": "Microsoft.Dynamics.CRM." + recycleState.entityName };
        targetObj[idAttr] = targetId;
        ctx.fwGetBase().then(function (base) {
            return ctx.FormWorkbench.WebApi.requestRaw(base + "/Restore", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ Target: targetObj })
            });
        }).then(function (resp) {
            if (!resp.ok) {
                throw new Error(resp.text ? (JSON.parse(resp.text).error && JSON.parse(resp.text).error.message) || resp.text : "HTTP " + resp.status);
            }
            notify(T("Record restored.", "记录已恢复。"), "success");
            loadRecycle();
            try {
                if (global.Xrm && global.Xrm.Page && global.Xrm.Page.data && global.Xrm.Page.data.refresh) {
                    global.Xrm.Page.data.refresh(true).catch(function () { });
                }
            } catch (err) { /* ignore */ }
        }).catch(function (err) {
            notify(T("Restore failed: ", "恢复失败：") + fwEscape(err && err.message ? err.message : err), "error", 7000);
        });
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-10: Custom API / Low-Code Plugin console                       */
    /* ------------------------------------------------------------------ */

    var customApiState = { entityName: "", rows: [], params: {}, selected: null };

    function loadCustomApis() {
        var entityName = customApiState.entityName || ctx.fwGetEntityName();
        customApiState.entityName = entityName;
        $("#fw-customapi-body").empty().append("<tr><td colspan='2' class='fw-muted-empty'>" + e(T("Loading Custom APIs…", "正在加载 Custom API…")) + "</td></tr>");
        var q = entityName
            ? "customapis?$select=customapiid,uniquename,displayname,description,bindingtype,boundentitylogicalname,executeprivilegename&$filter=boundentitylogicalname eq '" + encodeURIComponent(entityName) + "' or boundentitylogicalname eq null&$top=300"
            : "customapis?$select=customapiid,uniquename,displayname,description,bindingtype,boundentitylogicalname,executeprivilegename&$top=300";
        Promise.all([
            api(q).catch(function () { return { value: [] }; }),
            entityName ? api("fxexpressions?$select=fxexpressionid,name,uniquename,category,statecode,entitylogicalname,messagename,expression,parameters,ismanaged&$filter=entitylogicalname eq '" + encodeURIComponent(entityName) + "'&$top=200").catch(function () { return { value: [] }; }) : Promise.resolve({ value: [] })
        ]).then(function (initRes) {
            var apis = (initRes[0] && initRes[0].value) || [];
            var lowCode = (initRes[1] && initRes[1].value) || [];
            if (!apis.length) {
                return [apis, [], lowCode];
            }
            var paramChunks = [];
            for (var i = 0; i < apis.length; i += 20) {
                var slice = apis.slice(i, i + 20);
                var expr = slice.map(function (a) { return "_customapiid_value eq " + a.customapiid; }).join(" or ");
                paramChunks.push(api("customapirequestparameters?$select=customapirequestparameterid,uniquename,displayname,description,type,isoptional,logicalentityname,_customapiid_value&$filter=(" + encodeURIComponent(expr) + ")&$top=500").catch(function () { return { value: [] }; }));
            }
            return Promise.all(paramChunks).then(function (chunks) {
                var params = [];
                chunks.forEach(function (c) { if (c && c.value) { params = params.concat(c.value); } });
                return [apis, params, lowCode];
            });
        }).then(function (res) {
            var apis = res[0] || [];
            var params = res[1] || [];
            var lowCode = res[2] || [];
            var paramMap = {};
            params.forEach(function (p) {
                var apiId = p._customapiid_value || p.customapiid;
                if (apiId) { (paramMap[apiId] = paramMap[apiId] || []).push(p); }
            });
            customApiState.rows = apis.map(function (a) {
                var bt = Number(a.bindingtype);
                return {
                    id: a.customapiid,
                    kind: "customapi",
                    name: a.uniquename || a.displayname || a.customapiid,
                    display: a.displayname || "",
                    bindingType: isNaN(bt) ? 0 : bt,
                    binding: bt === 0 ? T("Global", "全局") : bt === 1 ? T("Entity", "实体") : bt === 2 ? T("EntityCollection", "实体集合") : String(a.bindingtype),
                    params: paramMap[a.customapiid] || []
                };
            });
            lowCode.forEach(function (f) {
                var p = [];
                customApiState.rows.push({
                    id: f.fxexpressionid,
                    kind: "lowcode",
                    name: f.name || f.uniquename || f.fxexpressionid,
                    display: f["category@OData.Community.Display.V1.FormattedValue"] || f.messagename || (f.category != null ? String(f.category) : ""),
                    binding: T("Low-Code Plugin", "Low-Code 插件"),
                    params: p,
                    raw: f
                });
            });
            renderCustomApis();
            $("#fw-customapi-desc").text(T("List Custom APIs and Low-Code Plugins for this table, generate a request template and invoke them.", "列出当前表的 Custom API 与 Low-Code Plugin，按请求参数生成模板并一键调用。") + (entityName ? " · " + entityName : ""));
        }).catch(function (err) {
            $("#fw-customapi-body").empty().append("<tr><td colspan='2' class='fw-muted-empty fw-err-text'>" + e(T("Could not load Custom APIs: ", "无法加载 Custom API：") + (err && err.message ? err.message : err)) + "</td></tr>");
        });
    }

    function buildApiTemplate(a) {
        var tmpl = {};
        // Dataverse CustomAPIRequestParameter.Type:
        // 0=Boolean, 1=DateTime, 2=Decimal, 3=Entity, 4=EntityCollection, 5=EntityReference,
        // 6=Float, 7=Integer, 8=Money, 9=Picklist, 10=String, 11=StringArray, 12=Guid
        (a.params || []).forEach(function (p) {
            if (/^Target$/i.test(p.uniquename || "") && a.bindingType === 1) { return; }
            var type = Number(p.type);
            var sample;
            if (type === 0) { sample = true; }
            else if (type === 1) { sample = "2026-01-01T00:00:00Z"; }
            else if (type === 2 || type === 6 || type === 8) { sample = 0.0; }
            else if (type === 3 || type === 5) { sample = { "@odata.type": "Microsoft.Dynamics.CRM." + (p.logicalentityname || "account") }; }
            else if (type === 4) { sample = []; }
            else if (type === 7 || type === 9) { sample = 0; }
            else if (type === 11) { sample = ["value"]; }
            else if (type === 12) { sample = "00000000-0000-0000-0000-000000000000"; }
            else { sample = T("value", "文本"); }
            tmpl[p.uniquename] = sample;
        });
        return tmpl;
    }

    function renderCustomApis() {
        var q = String($("#fw-customapi-filter").val() || "").trim().toLowerCase();
        var list = customApiState.rows.filter(function (a) {
            if (!q) { return true; }
            return (a.name + " " + a.display + " " + a.binding).toLowerCase().indexOf(q) > -1;
        });
        var $body = $("#fw-customapi-body").empty();
        if (!list.length) {
            $body.append("<tr><td colspan='2' class='fw-muted-empty'>" + e(T("No Custom APIs or Low-Code Plugins found for this table.", "未找到当前表的 Custom API 或 Low-Code Plugin。")) + "</td></tr>");
        }
        list.forEach(function (a) {
            var $tr = $("<tr></tr>").css("cursor", "pointer");
            if (a.id === customApiState.selected) { $tr.addClass("fw-row-selected"); }
            $tr.append($("<td></td>").append($("<strong class='fw-trunc-line'></strong>").attr("title", a.name).text(a.name)).append($("<div class='fw-note fw-trunc-line' style='margin:2px 0 0;'></div>").attr("title", a.display).text(a.display)));
            $tr.append($("<td></td>").append($("<span class='fw-type-badge'></span>").text(a.binding)));
            $tr.on("click", function () {
                customApiState.selected = a.id;
                $("#fw-customapi-body tr").removeClass("fw-row-selected");
                $tr.addClass("fw-row-selected");
                selectCustomApi(a);
            });
            $body.append($tr);
        });
        var countEl = document.getElementById("fw-customapi-count");
        if (countEl) { countEl.textContent = list.length + " / " + customApiState.rows.length; }
        if (!customApiState.selected && list.length) {
            selectCustomApi(list[0]);
            $("#fw-customapi-body tr").first().addClass("fw-row-selected");
        }
    }

    function selectCustomApi(a) {
        customApiState.current = a;
        var selEl = document.getElementById("fw-customapi-selected");
        if (selEl) {
            selEl.textContent = a.name;
            selEl.setAttribute("title", a.name);
        }
        var template = a.kind === "customapi" ? buildApiTemplate(a) : (a.raw && a.raw.parammapping ? a.raw.parammapping : {});
        document.getElementById("fw-customapi-params").value = JSON.stringify(template, null, 2);
        document.getElementById("fw-customapi-result").innerHTML = "";
        document.getElementById("fw-customapi-result").textContent = a.params && a.params.length ? T("Request parameters generated. Edit and click Invoke.", "已生成请求参数模板，修改后点击「调用」。") : T("No visible request parameters.", "没有可用的请求参数。");
    }

    function invokeCustomApi() {
        var a = customApiState.current;
        if (!a) { return; }
        var raw = document.getElementById("fw-customapi-params").value;
        var params = {};
        try { params = raw && raw.trim() ? JSON.parse(raw) : {}; } catch (err) {
            notify(T("Request parameters are not valid JSON.", "请求参数不是有效的 JSON。"), "error");
            return;
        }
        if (a.kind === "lowcode") {
            notify(T("Low-Code Plugin invocation requires Power Fx runtime; use the action from a cloud flow or canvas app.", "Low-Code 插件需在 Power Fx 运行时中调用（如云流 / Canvas 应用）。"), "info");
            return;
        }
        var host = document.getElementById("fw-customapi-result");
        host.innerHTML = "<p class='fw-note'>" + e(T("Invoking…", "调用中…")) + "</p>";
        var base = ctx.fwGetBase();
        var recordId = ctx.fwGetRecordId();
        base.then(function (b) {
            if (a.bindingType === 1) {
                if (!recordId) {
                    throw new Error(T("Entity-bound Custom API requires an open record.", "绑定到实体的 Custom API 需要先打开一条记录。"));
                }
                return ctx.fwGetEntitySetName(customApiState.entityName).then(function (set) {
                    return b + "/" + encodeURIComponent(set) + "(" + recordId + ")/Microsoft.Dynamics.CRM." + a.name;
                });
            }
            if (a.bindingType === 2) {
                return ctx.fwGetEntitySetName(customApiState.entityName).then(function (set) {
                    return b + "/" + encodeURIComponent(set) + "/Microsoft.Dynamics.CRM." + a.name;
                });
            }
            // Unbound (Global) Custom APIs are invoked directly at {base}/{uniquename} (no Microsoft.Dynamics.CRM. prefix).
            return b + "/" + a.name;
        }).then(function (url) {
            return ctx.FormWorkbench.WebApi.requestRaw(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(params)
            });
        }).then(function (resp) {
            var parsed = null;
            var text = resp.text || "";
            try { parsed = text ? JSON.parse(text) : null; } catch (err) { parsed = null; }
            if (parsed !== null && parsed !== undefined) {
                host.innerHTML = "";
                ctx.fwRenderJsonInto(host, parsed, { height: "240px" });
            } else {
                host.textContent = text || (resp.ok ? T("(empty response — HTTP " + resp.status + ")", "（空响应 — HTTP " + resp.status + "）") : "HTTP " + resp.status);
            }
            if (resp.ok) { notify(T("Custom API executed.", "Custom API 已执行。"), "success"); }
            else { notify(T("Custom API failed: HTTP ", "Custom API 调用失败：HTTP ") + resp.status, "error"); }
        }).catch(function (err) {
            host.textContent = err && err.message ? err.message : String(err);
            notify(T("Custom API failed: ", "Custom API 调用失败：") + fwEscape(err && err.message ? err.message : err), "error");
        });
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-11: Modern table types & Formula / Prompt columns              */
    /* ------------------------------------------------------------------ */

    var tableInfoState = { entityName: "", loaded: false };

    function loadTableInfo() {
        var entityName = tableInfoState.entityName || ctx.fwGetEntityName();
        var host = document.getElementById("fw-tableinfo-body");
        if (!host) { return; }
        if (!entityName) {
            host.innerHTML = "<p class='fw-note'>" + e(T("Open a record form first.", "请先打开一条记录表单。")) + "</p>";
            return;
        }
        host.innerHTML = "<p class='fw-note'>" + e(T("Loading table metadata…", "正在加载表元数据…")) + "</p>";
        function boolProp(v) {
            if (v && typeof v === "object" && "Value" in v) { return !!v.Value; }
            return !!v;
        }
        api("EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')?$select=LogicalName,DisplayName,MetadataId,EntitySetName,IsAuditEnabled,ChangeTrackingEnabled,IsActivity,IsCustomEntity,IsManaged,IsValidForAdvancedFind,TableType,EntityColor,DataSourceId,IsKnowledgeManagementEnabled,IsConnectionsEnabled,IsValidForQueue,IsOptimisticConcurrencyEnabled,HasNotes,HasActivities").catch(function () {
            return api("EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')?$select=LogicalName,MetadataId,EntitySetName,IsAuditEnabled,ChangeTrackingEnabled,IsCustomEntity,IsManaged,TableType").catch(function () {
                return api("EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')?$select=LogicalName,MetadataId,EntitySetName,IsAuditEnabled,ChangeTrackingEnabled,IsCustomEntity,IsManaged");
            });
        }).then(function (meta) {
            meta = meta || {};
            var tableType = meta.TableType;
            var tableTypeLabel = tableType === "Standard" ? "Standard" : tableType === "Elastic" ? "Elastic" : tableType === "Virtual" ? "Virtual" : (tableType || T("Unknown", "未知"));
            var auditOn = boolProp(meta.IsAuditEnabled);
            var advFindOn = meta.IsValidForAdvancedFind === undefined ? true : boolProp(meta.IsValidForAdvancedFind);
            var html = "<div class='fw-kv' style='margin-bottom:10px;'>";
            var kv = [
                [T("Table Logical Name", "表逻辑名"), meta.LogicalName || entityName],
                [T("Table Type", "表类型"), tableTypeLabel],
                [T("Entity Set Name", "集合名"), meta.EntitySetName || ""],
                [T("Change Tracking", "更改跟踪"), boolProp(meta.ChangeTrackingEnabled) ? T("Enabled", "已启用") : T("Disabled", "未启用")],
                [T("Audit", "审计"), auditOn ? T("Enabled", "已开启") : T("Disabled", "未启用")],
                [T("Notes / Activities", "注释 / 活动"), (boolProp(meta.HasNotes) ? T("Notes", "注释") : "—") + " · " + (boolProp(meta.HasActivities) ? T("Activities", "活动") : "—")],
                [T("Advanced Find", "高级查找"), advFindOn ? T("Yes", "是") : T("No", "否")],
                [T("Managed", "托管"), boolProp(meta.IsManaged) ? T("Managed", "托管") : T("Unmanaged", "非托管")],
                [T("Custom Table", "自定义表"), boolProp(meta.IsCustomEntity) ? T("Yes", "是") : T("No", "否")]
            ];
            kv.forEach(function (pair) {
                html += "<div class='fw-kv-item'><span class='fw-kv-k'>" + e(pair[0]) + "</span><span class='fw-kv-v'>" + e(pair[1]) + "</span></div>";
            });
            html += "</div>";
            html += "<p class='fw-note'>" + e(T("Calculated, rollup, Formula and AI Prompt columns are listed on the Calculated / Rollup / Formula tab.", "计算列、汇总列、Formula 与 AI Prompt 列请在「计算/汇总/公式列」页签查看。")) + "</p>";
            host.innerHTML = html;
            tableInfoState.loaded = true;
        }).catch(function (err) {
            host.innerHTML = "<pre class='fw-code fw-code-err'></pre>";
            host.firstChild.textContent = err && err.message ? err.message : String(err);
        });
    }

    // NOTE: metadata tab switching is wired from pane.js (which dispatches tableinfo to loadTableInfo).
    // Keep a defensive binding here too in case the init order changes.
    function injectTableInfoTab() {
        var tabs = document.getElementById("fw-metadata-tabs");
        if (!tabs || tabs.querySelector("[data-tab='tableinfo']")) { return; }
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "fw-subtab";
        btn.setAttribute("data-tab", "tableinfo");
        btn.textContent = T("Table Overview", "表概览");
        tabs.appendChild(btn);
        btn.addEventListener("click", function () {
            var entityName = ctx.fwGetEntityName();
            tableInfoState.entityName = entityName;
            $("#fw-metadata-tabs .fw-subtab").removeClass("fw-subtab-active");
            btn.classList.add("fw-subtab-active");
            var host = document.getElementById("fw-metadata-body");
            host.innerHTML = "<div id='fw-tableinfo-body'></div>";
            loadTableInfo();
        });
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-13: Record Diff                                                */
    /* ------------------------------------------------------------------ */

    var diffState = { entityName: "", recordId: "", otherId: "", rows: [] };

    function recentRecordsKey() { return "fw.recent.records." + (window.location.hostname || "default"); }
    function readRecentRecords() {
        try {
            var parsed = JSON.parse(window.localStorage.getItem(recentRecordsKey()) || "[]");
            return Array.isArray(parsed) ? parsed : [];
        } catch (err) { return []; }
    }
    var lastRememberedKey = "";
    function rememberRecord(entityName, recordId, label) {
        if (!entityName || !recordId) { return; }
        var id = String(recordId).replace(/[{}]/g, "");
        var key = entityName + ":" + id + ":" + (label || "");
        if (key === lastRememberedKey) { return; }
        lastRememberedKey = key;
        var list = readRecentRecords().filter(function (r) { return !(r.entity === entityName && r.id === id); });
        list.unshift({ entity: entityName, id: id, label: label || "", at: Date.now() });
        try { window.localStorage.setItem(recentRecordsKey(), JSON.stringify(list.slice(0, 20))); } catch (err) { /* ignore */ }
    }
    function openRecordInTab(entityName, recordId) {
        var appId = ctx.fwGetAppIdFromUrl();
        var url = clientUrl() + "/main.aspx?" + (appId ? "appid=" + encodeURIComponent(appId) + "&" : "") + "pagetype=entityrecord&etn=" + encodeURIComponent(entityName) + "&id=%7B" + encodeURIComponent(recordId) + "%7D";
        window.open(url, "_blank", "noopener,noreferrer");
    }

    function openDiff() {
        var entityName = ctx.fwGetEntityName();
        var recordId = ctx.fwGetRecordId();
        diffState = { entityName: entityName, recordId: recordId, otherId: "", rows: [] };
        $("#fw-diff-guid").val("");
        $("#fw-diff-only-diff").prop("checked", false);
        $("#fw-diff-summary").text("");
        $("#fw-diff-body").empty();
        var recent = readRecentRecords().filter(function (r) { return r.entity === entityName && r.id !== recordId; });
        var $sel = $("#fw-diff-recent").empty().append($("<option></option>").val("").text(T("Recent records…", "最近打开的记录…")));
        recent.forEach(function (r) {
            $sel.append($("<option></option>").val(r.id).text((r.label ? r.label + " — " : "") + r.id));
        });
        openModal("#fw-diff-popup");
        if (entityName && recordId) {
            rememberRecord(entityName, recordId, "");
            // Seed the history list with the current record's recent siblings on first use.
            if (!recent.length) {
                ctx.fwGetEntitySetName(entityName).then(function (set) {
                    return api(encodeURIComponent(set) + "?$select=" + encodeURIComponent(entityName + "id") + "&$top=5").catch(function () { return null; });
                }).then(function (d) {
                    if (!d || !d.value) { return; }
                    d.value.forEach(function (r) { var id = r[entityName + "id"]; if (id && id !== recordId) { rememberRecord(entityName, id, ""); } });
                }).catch(function () { /* ignore */ });
            }
        }
    }

    function runDiff() {
        var otherId = String($("#fw-diff-guid").val() || "").trim().replace(/[{}]/g, "");
        if (!otherId) { notify(T("Enter the GUID of another record to compare.", "请输入要对比的另一条记录 GUID。"), "warning"); return; }
        var entityName = diffState.entityName;
        var recordId = diffState.recordId;
        if (!entityName || !recordId || !otherId) { return; }
        diffState.otherId = otherId;
        $("#fw-diff-summary").text(T("Loading records…", "正在加载记录…"));
        ctx.fwGetEntitySetName(entityName).then(function (set) {
            var enc = encodeURIComponent(set);
            return Promise.all([
                api(enc + "(" + encodeURIComponent(recordId) + ")", { annotations: true }),
                api(enc + "(" + encodeURIComponent(otherId) + ")", { annotations: true })
            ]);
        }).then(function (res) {
            var a = res[0] || {};
            var b = res[1] || {};
            var keys = {};
            Object.keys(a).concat(Object.keys(b)).forEach(function (k) {
                if (k.indexOf("@") > -1) { return; }
                keys[k] = true;
            });
            var rows = [];
            Object.keys(keys).sort().forEach(function (k) {
                var av = a[k];
                var bv = b[k];
                var aText = a[k + "@OData.Community.Display.V1.FormattedValue"] !== undefined ? String(a[k + "@OData.Community.Display.V1.FormattedValue"]) : (av === null || av === undefined ? "" : (typeof av === "object" ? JSON.stringify(av) : String(av)));
                var bText = b[k + "@OData.Community.Display.V1.FormattedValue"] !== undefined ? String(b[k + "@OData.Community.Display.V1.FormattedValue"]) : (bv === null || bv === undefined ? "" : (typeof bv === "object" ? JSON.stringify(bv) : String(bv)));
                rows.push({ field: k, a: aText, b: bText, changed: aText !== bText });
            });
            diffState.rows = rows;
            var changedCount = rows.filter(function (r) { return r.changed; }).length;
            $("#fw-diff-col-a").text(T("Current", "当前") + " (" + recordId.slice(0, 8) + ")");
            $("#fw-diff-col-b").text(T("Other", "对比") + " (" + otherId.slice(0, 8) + ")");
            $("#fw-diff-summary").text(T("Changed fields: ", "差异字段：") + changedCount + " / " + rows.length);
            renderDiff();
            rememberRecord(entityName, otherId, "");
        }).catch(function (err) {
            $("#fw-diff-summary").text(T("Could not load records: ", "无法加载记录：") + (err && err.message ? err.message : err));
        });
    }

    function renderDiff() {
        var onlyDiff = $("#fw-diff-only-diff").prop("checked");
        var $body = $("#fw-diff-body").empty();
        var list = diffState.rows.filter(function (r) { return !onlyDiff || r.changed; });
        if (!list.length) {
            $body.append("<tr><td colspan='3' class='fw-muted-empty'>" + e(T("No differences to show. Click Compare to load records.", "没有可显示的差异。点击「对比」加载记录。")) + "</td></tr>");
            return;
        }
        var frag = document.createDocumentFragment();
        list.forEach(function (r) {
            var $tr = $("<tr></tr>").toggleClass("fw-diff-changed", r.changed);
            $tr.append($("<td></td>").append($("<code class='fw-copyable'></code>").text(r.field).on("click", function () { fwCopy(r.field, r.field); })));
            $tr.append($("<td class='fw-cell-wrap'></td>").text(r.a));
            $tr.append($("<td class='fw-cell-wrap'></td>").text(r.b));
            frag.appendChild($tr[0]);
        });
        $body[0].appendChild(frag);
    }

    /* ------------------------------------------------------------------ */
    /* FEAT-14: Connection References & Flow state self-check              */
    /* ------------------------------------------------------------------ */

    function loadAlmCheck() {
        var host = document.getElementById("fw-alm-body");
        host.innerHTML = "<p class='fw-note'>" + e(T("Scanning connection references and cloud flows…", "正在扫描 Connection Reference 与云流…")) + "</p>";
        // Filter server-side and omit clientdata (which can be tens of MB across an enterprise org).
        Promise.all([
            api("connectionreferences?$select=connectionreferenceid,connectionreferencelogicalname,connectionreferencedisplayname,connectorid,connectionid,statecode,statuscode,ismanaged&$filter=connectionid eq null and statecode ne 1&$top=500")
                .catch(function () { return api("connectionreferences?$select=connectionreferenceid,connectionreferencelogicalname,connectionreferencedisplayname,connectorid,connectionid,statecode,statuscode,ismanaged&$top=500"); })
                .catch(function () { return { value: [], __err: true }; }),
            api("workflows?$select=workflowid,workflowidunique,name,statecode,statuscode,category&$filter=category eq 5 and statecode ne 1&$top=500")
                .catch(function () { return api("workflows?$select=workflowid,name,statecode,statuscode,category&$filter=category eq 5 and statecode ne 1&$top=500"); })
                .catch(function () { return { value: [], __err: true }; })
        ]).then(function (res) {
            var crs = (res[0] && res[0].value) || [];
            var flows = (res[1] && res[1].value) || [];
            var unbound = crs.filter(function (c) { return !c.connectionid && c.statecode !== 1; });
            var offFlows = flows.filter(function (f) { return f.statecode !== 1 && (Number(f.category) === 5 || f.category === undefined); });
            var html = "";
            html += "<p class='fw-nav-section-title'>" + e(T("Unbound connection references", "未绑定连接的 Connection References")) + " (" + unbound.length + ")</p>";
            if (!unbound.length) {
                html += "<p class='fw-note fw-ok-text'>" + e(res[0] && res[0].__err ? T("Could not read connection references.", "无法读取 Connection Reference。") : T("All connection references are bound.", "所有 Connection Reference 均已绑定连接。")) + "</p>";
            } else {
                html += "<div class='fw-table-wrap' style='max-height:220px;'><table class='fw-table'><thead><tr><th class='fw-th-plain'>" + e(T("Display Name", "显示名称")) + "</th><th class='fw-th-plain'>" + e(T("Logical Name", "逻辑名")) + "</th><th class='fw-th-plain'>" + e(T("Connector", "连接器")) + "</th><th class='fw-th-plain'>" + e(T("State", "状态")) + "</th></tr></thead><tbody>";
                unbound.forEach(function (c) {
                    html += "<tr class='fw-row-warn'><td title='" + e(c.connectionreferencedisplayname || "") + "'>" + e(c.connectionreferencedisplayname || "") + "</td><td title='" + e(c.connectionreferencelogicalname || "") + "'><code>" + e(c.connectionreferencelogicalname || "") + "</code></td><td class='fw-cell-wrap' title='" + e(c.connectorid || "") + "'><span class='fw-clamp-2'>" + e(c.connectorid || "") + "</span></td><td>" + e(c["statecode@OData.Community.Display.V1.FormattedValue"] || c.statecode) + "</td></tr>";
                });
                html += "</tbody></table></div>";
            }
            html += "<p class='fw-nav-section-title'>" + e(T("Cloud flows that are Off or Draft", "处于关闭 / 草稿状态的 Cloud Flows")) + " (" + offFlows.length + ")</p>";
            if (!offFlows.length) {
                html += "<p class='fw-note fw-ok-text'>" + e(res[1] && res[1].__err ? T("Could not read cloud flows.", "无法读取云流。") : T("All cloud flows are turned on.", "所有云流均已开启。")) + "</p>";
            } else {
                html += "<div class='fw-table-wrap' style='max-height:220px;'><table class='fw-table'><thead><tr><th class='fw-th-plain'>" + e(T("Flow", "流程")) + "</th><th class='fw-th-plain'>" + e(T("State", "状态")) + "</th><th class='fw-th-plain'>" + e(T("Actions", "操作")) + "</th></tr></thead><tbody>";
                offFlows.forEach(function (f) {
                    html += "<tr class='fw-row-warn'><td title='" + e(f.name || f.workflowid) + "'>" + e(f.name || f.workflowid) + "</td><td><span class='fw-status-pill fw-status-neutral'>" + e(f.statecode === 0 ? T("Draft/Off", "草稿 / 关闭") : f.statecode) + "</span></td><td class='fw-td-actions'><button type='button' class='fw-link-btn fw-alm-open-flow' data-id='" + e(f.workflowidunique || f.workflowid) + "'>" + e(T("Open editor", "打开编辑器")) + "</button></td></tr>";
                });
                html += "</tbody></table></div>";
            }
            var total = unbound.length + offFlows.length;
            host.innerHTML = html;
            host.querySelectorAll(".fw-alm-open-flow").forEach(function (b) {
                b.addEventListener("click", function () {
                    var c = cloud();
                    var url = c.isOnline && envId() ? c.flowUrl + "/environments/" + encodeURIComponent(envId()) + "/flows/" + encodeURIComponent(b.getAttribute("data-id")) : "";
                    if (url) { window.open(url, "_blank", "noopener,noreferrer"); }
                    else { notify(T("Flow editor requires an online environment.", "Flow 编辑器仅在在线环境可用。"), "warning"); }
                });
            });
            var countEl = document.getElementById("fw-alm-count");
            if (countEl) { countEl.textContent = total + " " + T("issue(s)", "项待处理"); }
            $("#fw-alm-desc").text(T("Scan unbound Connection References and Cloud Flows that are Off or Draft.", "扫描未绑定连接的 Connection Reference 与处于关闭/草稿状态的 Cloud Flows。") + " · " + clientUrl());
        }).catch(function (err) {
            host.innerHTML = "<pre class='fw-code fw-code-err'></pre>";
            host.firstChild.textContent = err && err.message ? err.message : String(err);
        });
    }

    /* ------------------------------------------------------------------ */
    /* Wiring / public API                                                 */
    /* ------------------------------------------------------------------ */

    function init(context) {
        ctx = context;
        $ = global.jQuery || global.$;
        // Form Events modal ships statically in pane.html; wire its close buttons here.
        $("#fw-formevents-close, #fw-formevents-close-btn").on("click", function () { closeModal("#fw-formevents-popup"); });
        // Table info tab must exist before the metadata modal handler reads it.
        injectTableInfoTab();

        // --- Solutions picker + Publish All (FEAT-01 / FEAT-04)
        wireSolutions();
        ctx.openSolutionsPicker = function () { openSolutions(null); };

        // --- Model-Driven App designer (FEAT-02)
        $("#fw-action-model-driven-app").on("click", openAppDesigner);

        // --- Table designers (FEAT-03)
        $("#fw-action-table-design").on("click", openTableDesigner);

        // --- Security & PPAC hub (FEAT-05)
        $("#fw-action-security-hub").on("click", openSecurityHub);
        // Redirect entity-list style security shortcut to the hub when the user clicks the hub only.
        // (The original Security action keeps its direct user-list behaviour.)

        // --- Cloud flows scanner (FEAT-06)
        $("#fw-action-cloud-flows").on("click", function () {
            flowsState = { entityName: ctx.fwGetEntityName(), rows: [], raw: {}, selected: null };
            $("#fw-flows-filter").val("");
            $("#fw-flows-include-actions").prop("checked", false);
            $("#fw-flows-detail").html("<p class='fw-note'>" + e(T("Select a flow on the left to inspect Filter Rows, Scope and the full definition.", "选择左侧流程查看 Filter Rows、Scope 与完整定义。")) + "</p>");
            openModal("#fw-flows-popup");
            scanFlows();
        });
        $("#fw-flows-filter").on("input", debounce(renderFlows, 80));
        $("#fw-flows-include-actions").on("change", renderFlows);
        $("#fw-flows-refresh").on("click", function () { scanFlows(true); });

        // --- Plugin steps & images (FEAT-07)
        $("#fw-action-plugin-steps").on("click", function () {
            stepsState = { entityName: ctx.fwGetEntityName(), rows: [], images: {}, selected: null };
            $("#fw-steps-filter").val("");
            $("#fw-steps-async-only").prop("checked", false);
            $("#fw-steps-detail").html("<p class='fw-note'>" + e(T("Select a step on the left to inspect Pre/Post images, impersonating user and configuration.", "选择左侧步骤查看 Pre/Post Image、模拟用户与完整配置。")) + "</p>");
            openModal("#fw-steps-popup");
            loadSteps();
        });
        $("#fw-steps-filter").on("input", debounce(renderSteps, 80));
        $("#fw-steps-async-only").on("change", renderSteps);
        $("#fw-steps-refresh").on("click", loadSteps);

        // --- Modern commands (FEAT-08)
        $("#fw-action-modern-commands").on("click", function () {
            commandsState = { entityName: ctx.fwGetEntityName(), appId: ctx.fwGetAppIdFromUrl(), rows: [], selected: null };
            $("#fw-commands-filter").val("");
            $("#fw-commands-detail").html("<p class='fw-note'>" + e(T("Select a command on the left to inspect its Visible and OnSelect formulas.", "选择左侧命令查看 Visible 与 OnSelect 公式。")) + "</p>");
            openModal("#fw-commands-popup");
            loadCommands();
        });
        $("#fw-commands-filter").on("input", debounce(renderCommands, 80));
        $("#fw-commands-refresh").on("click", loadCommands);
        $("#fw-commands-ribbondebug").on("click", function () {
            ctx.addUrlParamAndNavigate("ribbondebug", "true");
        });

        // --- Recycle bin (FEAT-09)
        $("#fw-action-recycle-bin").on("click", function () {
            recycleState = { entityName: ctx.fwGetEntityName(), rows: [], selected: null };
            $("#fw-recycle-filter").val("");
            $("#fw-recycle-preview").html("<p class='fw-note'>" + e(T("Select a deleted record on the left to preview its payload.", "选择左侧记录预览被删记录内容。")) + "</p>");
            openModal("#fw-recycle-popup");
            loadRecycle();
        });
        $("#fw-recycle-filter").on("input", debounce(renderRecycle, 80));
        $("#fw-recycle-refresh").on("click", loadRecycle);

        // --- Custom API console (FEAT-10)
        $("#fw-action-custom-api-console").on("click", function () {
            customApiState = { entityName: ctx.fwGetEntityName(), rows: [], params: {}, selected: null, current: null };
            $("#fw-customapi-filter").val("");
            $("#fw-customapi-selected").text("—");
            $("#fw-customapi-params").val("");
            $("#fw-customapi-result").empty();
            openModal("#fw-customapi-popup");
            loadCustomApis();
        });
        $("#fw-customapi-filter").on("input", debounce(renderCustomApis, 80));
        $("#fw-customapi-invoke").on("click", invokeCustomApi);
        $("#fw-customapi-copy").on("click", function () {
            fwCopy($("#fw-customapi-params").val(), T("Request template", "请求参数模板"));
        });

        // --- Record diff (FEAT-13)
        $(document).on("click", ".fw-item, .fw-btn", function () {
            if (ctx.fwGetEntityName() && ctx.fwGetRecordId()) {
                rememberRecord(ctx.fwGetEntityName(), ctx.fwGetRecordId(), "");
            }
        });
        $("#fw-action-record-diff").on("click", openDiff);
        $("#fw-diff-guid").on("keydown", function (ev) { if (ev.key === "Enter") { ev.preventDefault(); runDiff(); } });
        $("#fw-diff-run").on("click", runDiff);
        $("#fw-diff-only-diff").on("change", renderDiff);
        $("#fw-diff-recent").on("change", function () {
            if (this.value) { $("#fw-diff-guid").val(this.value); }
        });

        // --- ALM self-check (FEAT-14)
        $("#fw-action-alm-check").on("click", function () {
            openModal("#fw-alm-popup");
            loadAlmCheck();
        });
        $("#fw-alm-refresh").on("click", loadAlmCheck);

        // Expose for E2E tests / debugging.
        global.FWFeatures.api = {
            parseClientData: parseClientData,
            extractFlowInfo: extractFlowInfo,
            openSolutions: openSolutions,
            openAppDesigner: openAppDesigner,
            openTableDesigner: openTableDesigner,
            openSecurityHub: openSecurityHub,
            loadTableInfo: loadTableInfo,
            loadAlmCheck: loadAlmCheck
        };
    }

    global.FWFeatures = { init: init };
})(typeof window !== "undefined" ? window : this);
