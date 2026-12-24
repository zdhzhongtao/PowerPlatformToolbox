/**
 * Form Workbench for Dataverse — shared, dependency-free helpers (FWLib).
 *
 * Loaded in the CRM page (MAIN world, before pane.js) and in extension pages
 * (side panel / options) so JSON viewer, exports, cloud detection and small
 * DOM helpers behave identically everywhere.
 */
(function (global) {
    "use strict";

    if (global.FWLib) {
        return;
    }

    function escapeHtml(str) {
        return String(str == null ? "" : str).replace(/[&<>"']/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c];
        });
    }

    function el(tag, attrs, html) {
        var node = document.createElement(tag);
        if (attrs) {
            Object.keys(attrs).forEach(function (k) {
                if (k === "className") node.className = attrs[k];
                else if (k === "text") node.textContent = attrs[k];
                else if (k === "html") node.innerHTML = attrs[k];
                else if (k.indexOf("on") === 0 && typeof attrs[k] === "function") node.addEventListener(k.slice(2), attrs[k]);
                else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
            });
        }
        if (html !== undefined) node.innerHTML = html;
        return node;
    }

    function copyText(value, onOk, onFail) {
        var text = String(value == null ? "" : value);
        var fallback = function () {
            try {
                var ta = document.createElement("textarea");
                ta.style.position = "fixed";
                ta.style.left = "-9999px";
                ta.value = text;
                document.body.appendChild(ta);
                ta.select();
                var ok = document.execCommand("copy");
                ta.remove();
                if (ok) { if (onOk) onOk(); } else if (onFail) onFail();
            } catch (e) {
                if (onFail) onFail();
            }
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () {
                if (onOk) onOk();
            }, fallback);
        } else {
            fallback();
        }
    }

    function download(filename, content, mime) {
        try {
            var blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
            var url = URL.createObjectURL(blob);
            var a = document.createElement("a");
            a.href = url;
            a.download = filename;
            a.style.display = "none";
            document.body.appendChild(a);
            a.click();
            setTimeout(function () {
                try { a.remove(); URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
            }, 400);
            return true;
        } catch (e) {
            return false;
        }
    }

    function toCsv(rows, columns) {
        var cols = columns || (rows[0] ? Object.keys(rows[0]) : []);
        var esc = function (v) {
            var s = v === null || v === undefined ? "" : String(v);
            return /[",\r\n]/.test(s) ? "\"" + s.replace(/"/g, "\"\"") + "\"" : s;
        };
        var lines = [cols.map(esc).join(",")];
        rows.forEach(function (row) {
            lines.push(cols.map(function (c) { return esc(row[c]); }).join(","));
        });
        return lines.join("\r\n");
    }

    function toMarkdownTable(rows, columns) {
        var cols = columns || (rows[0] ? Object.keys(rows[0]) : []);
        var clean = function (v) {
            return String(v === null || v === undefined ? "" : v).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
        };
        var lines = ["| " + cols.join(" | ") + " |", "| " + cols.map(function () { return "---"; }).join(" | ") + " |"];
        rows.forEach(function (row) {
            lines.push("| " + cols.map(function (c) { return clean(row[c]); }).join(" | ") + " |");
        });
        return lines.join("\n");
    }

    /* ------------------------------------------------------------------ */
    /* Cloud / environment detection                                       */
    /* ------------------------------------------------------------------ */

    function detectCloud(urlOrHost) {
        var host = String(urlOrHost || "").toLowerCase();
        if (host.indexOf("://") > -1) {
            try { host = new URL(host).hostname; } catch (e) { /* keep raw */ }
        }
        host = host.split(":")[0];
        if (!host) {
            try { host = (global.location && global.location.hostname) || ""; } catch (e) { host = ""; }
        }

        if (/(^|\.)crm\d*\.dynamics\.cn$/.test(host) || /\.dynamics\.cn$/.test(host) || /powerapps\.cn$/.test(host)) {
            return {
                cloud: "21Vianet", cloudKey: "21v", isOnline: true,
                makerUrl: "https://make.powerapps.cn",
                adminUrl: "https://admin.powerplatform.microsoft.cn",
                flowUrl: "https://make.powerautomate.cn",
                portalUrl: "https://admin.powerapps.com.cn"
            };
        }
        if (/\.crm\d*\.microsoftdynamics\.us$/.test(host) || /\.appsplatform\.us$/.test(host) || /\.microsoftdynamics\.us$/.test(host)) {
            var dod = /appsplatform\.us$/.test(host);
            return {
                cloud: dod ? "DoD" : "GCC High", cloudKey: "gcch", isOnline: true,
                makerUrl: "https://make.powerapps.us",
                adminUrl: "https://admin.powerplatform.microsoft.us",
                flowUrl: "https://make.powerautomate.us",
                portalUrl: "https://admin.powerapps.us"
            };
        }
        if (/\.crm\d*\.dynamics\.com$/.test(host) || /\.dynamics\.com$/.test(host) || /powerapps\.com$/.test(host)) {
            // GCC (crm9) is Azure Government commercial-cloud region; maker/admin use the commercial URLs.
            var gcc = /(^|\.)crm9\.dynamics\.com$/.test(host);
            return {
                cloud: gcc ? "GCC" : "Global", cloudKey: "global", isOnline: true,
                makerUrl: "https://make.powerapps.com",
                adminUrl: "https://admin.powerplatform.microsoft.com",
                flowUrl: "https://make.powerautomate.com",
                portalUrl: "https://admin.powerapps.com"
            };
        }
        return {
            cloud: "On-Premises", cloudKey: "op", isOnline: false,
            makerUrl: "", adminUrl: "", flowUrl: "", portalUrl: ""
        };
    }

    function matchEnvLabel(hostOrUrl, rules) {
        var host = String(hostOrUrl || "").toLowerCase();
        if (host.indexOf("://") > -1) {
            try { host = new URL(host).hostname; } catch (e) { /* raw */ }
        }
        var list = Array.isArray(rules) ? rules : [];
        for (var i = 0; i < list.length; i++) {
            var r = list[i];
            if (!r || !r.pattern) continue;
            var pat = String(r.pattern).trim();
            var hit = false;
            try {
                if (pat.length > 2 && pat[0] === "/" && pat.lastIndexOf("/") > 0) {
                    var last = pat.lastIndexOf("/");
                    hit = new RegExp(pat.slice(1, last), pat.slice(last + 1) || "i").test(host);
                } else if (/[|^$*+?()[\]{}\\]/.test(pat)) {
                    // Regex-like pattern (e.g. "uat|test", "/dev\d/" style without slashes)
                    hit = new RegExp(pat, "i").test(host);
                } else {
                    hit = host.indexOf(pat.toLowerCase()) > -1;
                }
            } catch (e) {
                hit = host.indexOf(pat.toLowerCase()) > -1;
            }
            if (hit) {
                return { label: String(r.label || "ENV").toUpperCase(), color: r.color || "#64748b", pattern: pat };
            }
        }
        return null;
    }

    /* ------------------------------------------------------------------ */
    /* Copy-ready code export helpers                                      */
    /* ------------------------------------------------------------------ */

    function buildCurl(method, url, headers, body) {
        var parts = ["curl -X " + String(method || "GET").toUpperCase() + " \"" + url + "\""];
        Object.keys(headers || {}).forEach(function (k) {
            parts.push("  -H \"" + k + ": " + String(headers[k]).replace(/"/g, "\\\"") + "\"");
        });
        if (body) {
            parts.push("  -d '" + String(body).replace(/'/g, "'\\''") + "'");
        }
        return parts.join(" \\\n");
    }

    function buildFetchSnippet(method, url, headers, body) {
        var m = String(method || "GET").toUpperCase();
        var lines = ["const response = await fetch(\"" + url + "\", {"];
        lines.push("  method: \"" + m + "\",");
        lines.push("  headers: " + JSON.stringify(Object.assign({ "Accept": "application/json", "OData-MaxVersion": "4.0", "OData-Version": "4.0" }, headers || {}), null, 2).replace(/\n/g, "\n  ") + ",");
        if (body) {
            lines.push("  body: " + JSON.stringify(body) + ",");
        }
        lines.push("  credentials: \"same-origin\"");
        lines.push("});");
        lines.push("const data = await response.json();");
        lines.push("console.log(data);");
        return lines.join("\n");
    }

    /* ------------------------------------------------------------------ */
    /* JSON tree viewer                                                    */
    /* ------------------------------------------------------------------ */

    function syntaxHighlightJson(text) {
        var raw = typeof text === "string" ? text : JSON.stringify(text, null, 2);
        var tokenRe = /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g;
        var out = "";
        var last = 0;
        var m;
        while ((m = tokenRe.exec(raw)) !== null) {
            out += escapeHtml(raw.slice(last, m.index));
            var tok = m[0];
            var cls = "fw-j-num";
            if (/^"/.test(tok)) {
                cls = /:$/.test(tok) ? "fw-j-key" : "fw-j-str";
            } else if (/true|false/.test(tok)) {
                cls = "fw-j-bool";
            } else if (/null/.test(tok)) {
                cls = "fw-j-null";
            }
            out += "<span class=\"" + cls + "\">" + escapeHtml(tok) + "</span>";
            last = m.index + tok.length;
        }
        out += escapeHtml(raw.slice(last));
        return out;
    }

    var JV_I18N = {
        searchPh: ["Search key or value…", "搜索键或值…"],
        searchAria: ["Search JSON", "搜索 JSON"],
        hideNull: ["Hide null", "隐藏 null"],
        hideAnn: ["Hide annotations", "隐藏注解"],
        expandAll: ["Expand all", "全部展开"],
        collapseAll: ["Collapse all", "全部折叠"],
        raw: ["Raw", "原始"],
        tree: ["Tree", "树"],
        copyJson: ["Copy JSON", "复制 JSON"],
        copied: ["Copied ✓", "已复制 ✓"],
        copyPath: ["Copy JSONPath: ", "复制 JSONPath："],
        copyKey: ["Copy key", "复制键"],
        clickCopyVal: ["Click to copy value", "点击复制值"],
        empty: ["(empty)", "（空）"],
        noData: ["(no data)", "（无数据）"],
        emptyObj: ["(empty object)", "（空对象）"]
    };

    function currentLang(opts) {
        var lang = (opts && opts.lang) || global.FWLibLang || "";
        if (!lang) {
            try {
                var rootEl = global.document && global.document.getElementById ? global.document.getElementById("fw-root") : null;
                lang = (rootEl && rootEl.getAttribute("data-fw-lang")) || "";
                if (!lang && global.document && global.document.documentElement) {
                    var html = global.document.documentElement;
                    var attr = html.getAttribute("data-fw-lang");
                    if (attr) { lang = attr; }
                    else if (/^zh/i.test(html.lang || "")) { lang = "zh"; }
                }
            } catch (e) { lang = ""; }
        }
        return lang === "zh" ? "zh" : "en";
    }

    function jt(lang, key) {
        var pair = JV_I18N[key];
        return pair ? pair[lang === "zh" ? 1 : 0] : key;
    }

    function setJsonViewerLang(lang) {
        global.FWLibLang = lang === "zh" ? "zh" : "en";
    }

    /**
     * Create an interactive JSON viewer.
     * options: { toolbar: true (default), height, onChange, rawOnly, lang: "en"|"zh", collapsed }
     * Returns { element, setData(dataOrText), getData(), expandAll(), collapseAll(), setRaw(bool), destroy() }.
     */
    function createJsonViewer(host, options) {
        var opts = options || {};
        var lang = currentLang(opts);
        global.FWLibLang = lang;
        var state = {
            data: undefined,
            text: "",
            hideNull: false,
            hideAnnotations: false,
            raw: false,
            query: "",
            expanded: {},
            openAll: null
        };
        host.innerHTML = "";
        var root = el("div", { className: "fw-jv" });
        root.setAttribute("data-fw-lang", lang);

        var toolbar = null;
        var searchInput = null;
        var chkNull = null;
        var chkAnn = null;
        var btnExpand = null;
        var btnCollapse = null;
        var btnRaw = null;
        if (opts.toolbar !== false) {
            toolbar = el("div", { className: "fw-jv-toolbar" });
            searchInput = el("input", { type: "search", className: "fw-jv-search", placeholder: jt(lang, "searchPh"), "aria-label": jt(lang, "searchAria") });
            chkNull = el("label", { className: "fw-jv-chk" });
            var cbNull = el("input", { type: "checkbox" });
            chkNull.appendChild(cbNull);
            chkNull.appendChild(document.createTextNode(" " + jt(lang, "hideNull")));
            chkAnn = el("label", { className: "fw-jv-chk" });
            var cbAnn = el("input", { type: "checkbox" });
            chkAnn.appendChild(cbAnn);
            chkAnn.appendChild(document.createTextNode(" " + jt(lang, "hideAnn")));
            btnExpand = el("button", { type: "button", className: "fw-jv-btn", text: jt(lang, "expandAll") });
            btnCollapse = el("button", { type: "button", className: "fw-jv-btn", text: jt(lang, "collapseAll") });
            btnRaw = el("button", { type: "button", className: "fw-jv-btn", text: jt(lang, "raw") });
            var btnCopy = el("button", { type: "button", className: "fw-jv-btn", text: jt(lang, "copyJson") });
            btnCopy.addEventListener("click", function () {
                var original = jt(lang, "copyJson");
                var payload = (state.hideNull || state.hideAnnotations) && state.data !== undefined
                    ? JSON.stringify(serializeFiltered(state.data), null, 2)
                    : (state.text || JSON.stringify(state.data, null, 2));
                copyText(payload, function () {
                    btnCopy.textContent = jt(lang, "copied");
                    btnCopy.classList.add("fw-jv-copied");
                    setTimeout(function () {
                        btnCopy.textContent = original;
                        btnCopy.classList.remove("fw-jv-copied");
                    }, 1200);
                }, function () {
                    btnCopy.textContent = "✗";
                    setTimeout(function () { btnCopy.textContent = original; }, 1200);
                });
            });
            [searchInput, chkNull, chkAnn, btnExpand, btnCollapse, btnRaw, btnCopy].forEach(function (n) { toolbar.appendChild(n); });
            var searchTimer = null;
            cbNull.addEventListener("change", function () { state.hideNull = cbNull.checked; render(); });
            cbAnn.addEventListener("change", function () { state.hideAnnotations = cbAnn.checked; render(); });
            searchInput.addEventListener("input", function () {
                var next = searchInput.value.trim().toLowerCase();
                if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
                if (!next) { state.query = ""; render(); return; }
                searchTimer = setTimeout(function () { searchTimer = null; state.query = next; render(); }, 80);
            });
            btnExpand.addEventListener("click", function () { expandAll(); });
            btnCollapse.addEventListener("click", function () { collapseAll(); });
            btnRaw.addEventListener("click", function () {
                state.raw = !state.raw;
                btnRaw.textContent = state.raw ? jt(lang, "tree") : jt(lang, "raw");
                render();
            });
            root.appendChild(toolbar);
        }
        var body = el("div", { className: "fw-jv-body" });
        if (opts.height) {
            body.style.maxHeight = opts.height;
        }
        root.appendChild(body);
        host.appendChild(root);

        function skipKey(k) {
            if (state.hideAnnotations) {
                return k.indexOf("@") === 0 || k.indexOf("@OData") > -1 || k.indexOf("OData.Community") > -1;
            }
            return false;
        }

        function serializeFiltered(value) {
            if (value === null || value === undefined) return value;
            if (Array.isArray(value)) return value.map(serializeFiltered);
            if (typeof value === "object") {
                var out = {};
                Object.keys(value).forEach(function (k) {
                    if (skipKey(k)) return;
                    if (state.hideNull && (value[k] === null || value[k] === undefined)) return;
                    out[k] = serializeFiltered(value[k]);
                });
                return out;
            }
            return value;
        }

        function makePath(parent, key, isIndex) {
            if (isIndex) return parent + "[" + key + "]";
            if (/^[A-Za-z_$][\w$]*$/.test(key)) return parent + "." + key;
            return parent + "['" + String(key).replace(/'/g, "\\'") + "']";
        }

        function valueText(val) {
            if (val === null) return { text: "null", cls: "fw-j-null" };
            if (val === undefined) return { text: "undefined", cls: "fw-j-null" };
            if (typeof val === "string") return { text: JSON.stringify(val), cls: "fw-j-str" };
            if (typeof val === "number") return { text: String(val), cls: "fw-j-num" };
            if (typeof val === "boolean") return { text: String(val), cls: "fw-j-bool" };
            return { text: String(val), cls: "" };
        }

        function matchesSearch(val, key) {
            if (!state.query) return true;
            var q = state.query;
            if (key !== null && String(key).toLowerCase().indexOf(q) > -1) return true;
            if (val !== null && typeof val !== "object") {
                if (String(val).toLowerCase().indexOf(q) > -1) return true;
            }
            return false;
        }

        function subtreeMatches(val) {
            if (matchesSearch(val, null)) return true;
            if (val === null || typeof val !== "object") return false;
            if (Array.isArray(val)) return val.some(subtreeMatches);
            return Object.keys(val).some(function (k) {
                return !skipKey(k) && (String(k).toLowerCase().indexOf(state.query) > -1 || subtreeMatches(val[k]));
            });
        }

        function renderNode(value, key, path, depth, container) {
            var isIndex = typeof key === "number";
            var matches = matchesSearch(value, isIndex ? null : key);
            var isObj = value !== null && typeof value === "object";
            var node = el("div", { className: "fw-jv-node" + (matches && state.query ? " fw-jv-hit" : "") });
            var row = el("div", { className: "fw-jv-row" });

            var keyLabel = isIndex ? "[" + key + "]" : escapeHtml(JSON.stringify(String(key)));
            var copyPathBtn = el("button", { type: "button", className: "fw-jv-cp", title: jt(lang, "copyPath") + path, text: "@" });
            copyPathBtn.addEventListener("click", function (ev) {
                ev.stopPropagation();
                copyText(path);
                copyPathBtn.textContent = "✓";
                setTimeout(function () { copyPathBtn.textContent = "@"; }, 900);
            });
            row.appendChild(copyPathBtn);

            if (isObj) {
                var keys = Array.isArray(value) ? value.map(function (_, i) { return i; }) : Object.keys(value);
                var size = keys.length;
                var defaultOpen = state.openAll !== null ? state.openAll : (!opts.collapsed || depth < 1);
                var isOpen = state.query ? true : (state.expanded[path] !== undefined ? state.expanded[path] : defaultOpen);
                var caret = el("span", { className: "fw-jv-caret", text: isOpen ? "▾" : "▸" });
                var brace = Array.isArray(value) ? "[ ]" : "{ }";
                row.appendChild(caret);
                row.appendChild(el("span", { className: "fw-jv-key", html: keyLabel + ":" }));
                row.appendChild(el("span", { className: "fw-jv-meta", text: (Array.isArray(value) ? "Array(" + size + ")" : brace + " " + size + " keys") }));
                var copyKeyBtn = el("button", { type: "button", className: "fw-jv-cp fw-jv-cp-key", title: jt(lang, "copyKey"), text: "K" });
                copyKeyBtn.addEventListener("click", function (ev) {
                    ev.stopPropagation();
                    copyText(String(key));
                });
                row.appendChild(copyKeyBtn);
                node.appendChild(row);

                var children = el("div", { className: "fw-jv-children" });
                node.appendChild(children);
                var built = false;
                var buildChildren = function () {
                    built = true;
                    children.innerHTML = "";
                    keys.forEach(function (k) {
                        if (!isIndex && skipKey(String(k))) return;
                        var childVal = value[k];
                        if (state.hideNull && (childVal === null || childVal === undefined)) return;
                        if (state.query && !(String(k).toLowerCase().indexOf(state.query) > -1 || subtreeMatches(childVal))) return;
                        renderNode(childVal, k, makePath(path, k, isIndex), depth + 1, children);
                    });
                    if (!children.childNodes.length) {
                        children.appendChild(el("div", { className: "fw-jv-empty", text: jt(lang, "empty") }));
                    }
                };
                if (isOpen) {
                    buildChildren();
                } else {
                    children.style.display = "none";
                }
                row.style.cursor = "pointer";
                row.addEventListener("click", function () {
                    var open = children.style.display === "none";
                    if (open && !built) { buildChildren(); }
                    children.style.display = open ? "" : "none";
                    caret.textContent = open ? "▾" : "▸";
                    state.expanded[path] = open;
                });
            } else {
                var vt = valueText(value);
                row.appendChild(el("span", { className: "fw-jv-spacer" }));
                row.appendChild(el("span", { className: "fw-jv-key", html: keyLabel + ":" }));
                var valSpan = el("span", { className: "fw-jv-val " + vt.cls, text: vt.text });
                valSpan.title = jt(lang, "clickCopyVal");
                valSpan.style.cursor = "copy";
                valSpan.addEventListener("click", function (ev) {
                    ev.stopPropagation();
                    var raw = typeof value === "string" ? value : JSON.stringify(value);
                    copyText(raw);
                    valSpan.classList.add("fw-jv-copied");
                    setTimeout(function () { valSpan.classList.remove("fw-jv-copied"); }, 700);
                });
                valSpan.addEventListener("contextmenu", function (ev) {
                    ev.preventDefault();
                    copyText(path);
                });
                row.appendChild(valSpan);
                node.appendChild(row);
            }
            container.appendChild(node);
        }

        function render() {
            body.innerHTML = "";
            if (state.data === undefined && !state.text) {
                body.appendChild(el("div", { className: "fw-jv-empty", text: jt(lang, "noData") }));
                return;
            }
            if (state.raw) {
                var pre = el("pre", { className: "fw-jv-raw" });
                var rawText = state.text || JSON.stringify(state.data, null, 2);
                // Avoid freezing the UI thread with regex HTML tokenization on huge (>150 KB) payloads.
                if (rawText.length > 150000) {
                    pre.textContent = rawText;
                } else {
                    pre.innerHTML = syntaxHighlightJson(rawText);
                }
                body.appendChild(pre);
                return;
            }
            var filtered = serializeFiltered(state.data);
            var wrapper = el("div", { className: "fw-jv-tree" });
            if (filtered !== null && typeof filtered === "object") {
                var keys = Array.isArray(filtered) ? filtered.map(function (_, i) { return i; }) : Object.keys(filtered);
                keys.forEach(function (k) {
                    renderNode(filtered[k], k, makePath("$", k, Array.isArray(filtered)), 1, wrapper);
                });
                if (!keys.length) wrapper.appendChild(el("div", { className: "fw-jv-empty", text: jt(lang, "emptyObj") }));
            } else {
                renderNode(filtered, "value", "$", 1, wrapper);
            }
            body.appendChild(wrapper);
        }

        function setData(dataOrText) {
            if (typeof dataOrText === "string") {
                var trimmed = dataOrText.trim();
                var parsed;
                var ok = false;
                if (trimmed) {
                    try { parsed = JSON.parse(trimmed); ok = true; } catch (e) { ok = false; }
                }
                if (ok) {
                    state.data = parsed;
                    state.text = JSON.stringify(parsed, null, 2);
                } else {
                    state.data = dataOrText;
                    state.text = String(dataOrText);
                }
            } else {
                state.data = dataOrText;
                try { state.text = JSON.stringify(dataOrText, null, 2); } catch (e) { state.text = String(dataOrText); }
            }
            state.expanded = {};
            state.openAll = null;
            render();
        }

        function expandAll() {
            state.expanded = {};
            state.openAll = true;
            render();
        }

        function collapseAll() {
            state.expanded = {};
            state.openAll = false;
            render();
        }

        return {
            element: root,
            setData: setData,
            getData: function () { return state.data; },
            getText: function () { return state.text; },
            expandAll: expandAll,
            collapseAll: collapseAll,
            render: render,
            search: function (q) { state.query = String(q || "").toLowerCase(); if (searchInput) searchInput.value = q || ""; render(); },
            setTheme: function (theme) { root.setAttribute("data-fw-resolved-theme", theme); }
        };
    }

    /* ------------------------------------------------------------------ */
    /* Theme resolution                                                    */
    /* ------------------------------------------------------------------ */

    function resolveTheme(setting) {
        if (setting === "dark" || setting === "light") return setting;
        try {
            if (global.matchMedia && global.matchMedia("(prefers-color-scheme: dark)").matches) return "dark";
        } catch (e) { /* ignore */ }
        return "light";
    }

    global.FWLib = {
        escapeHtml: escapeHtml,
        el: el,
        copyText: copyText,
        download: download,
        toCsv: toCsv,
        toMarkdownTable: toMarkdownTable,
        detectCloud: detectCloud,
        matchEnvLabel: matchEnvLabel,
        buildCurl: buildCurl,
        buildFetchSnippet: buildFetchSnippet,
        syntaxHighlightJson: syntaxHighlightJson,
        createJsonViewer: createJsonViewer,
        setJsonViewerLang: setJsonViewerLang,
        resolveTheme: resolveTheme
    };
})(typeof window !== "undefined" ? window : this);
