/**
 * Form Workbench for Dataverse - background service worker (Manifest V3)
 *
 * Permission model (v1.1+): the extension has NO host permissions and NO
 * always-on content scripts. Clicking the toolbar icon grants `activeTab`
 * for the current tab only, and everything is injected on demand:
 *
 *   1. detectHostEnvironment (MAIN world) - is this a CRM page? dock present?
 *   2. syncSettingsInPage    (ISOLATED)   - sync latest preferences to DOM
 *   3. toggleDockInPage      (MAIN world) - show / hide the dock
 *   4. insertDockMarkup      (ISOLATED)   - append the fixed overlay markup
 *   5. js/vendor/jquery.min + ui/js/pane.js (MAIN world)
 *   6. js/bridge.js          (ISOLATED)   - relays custom-command, options,
 *      and live storage change events.
 *
 * Nothing is injected into any page until the user clicks the toolbar icon.
 */

const api = chrome;

const CUSTOM_COMMANDS_KEY = "fw-custom-commands";
const LANG_KEY = "fw-setting-lang";
const THEME_KEY = "fw-setting-theme";
const CLICK_MODE_KEY = "fw-setting-click-mode";
const ENV_RULES_KEY = "fw-env-rules";
const PINNED_KEY = "fw-pinned-actions";
const COLLAPSED_KEY = "fw-collapsed-sections";
const CONTEXT_MENU_SIDEPANEL = "fw-open-sidepanel";

/* ------------------------------------------------------------------ */
/* Functions executed inside the tab (must be self-contained)          */
/* ------------------------------------------------------------------ */

function detectHostEnvironment() {
    var topBar = document.querySelector("div[data-id=topBar]");
    var mainBody = document.querySelectorAll("body[scroll=no]");
    var uciUrl = /\/main\.aspx$/i.test(location.pathname) && /[?&](appid|pagetype|etn)=/i.test(location.search);
    var hasXrm = typeof window.Xrm === "object" && window.Xrm !== null;

    var type = null;
    if (topBar) {
        type = "uci";
    } else if (uciUrl) {
        type = "uci";
    } else if (mainBody && mainBody.length > 0) {
        type = "classic";
    } else if (hasXrm) {
        type = "uci";
    }

    return {
        type: type,
        hasDock: !!document.querySelector(".fw-dock"),
        loaded: !!(window.__FORM_WORKBENCH_LOADED__ ||
            (document.documentElement && document.documentElement.getAttribute("data-fw-loaded") === "1"))
    };
}

function syncSettingsInPage(payload) {
    var root = document.getElementById("fw-root");
    if (!root) {
        return false;
    }
    try {
        root.setAttribute("data-fw-visibility", JSON.stringify(payload.prefs || {}));
    } catch (e) { /* ignore */ }
    try {
        root.setAttribute("data-fw-custom", JSON.stringify(payload.custom || []));
    } catch (e) { /* ignore */ }
    root.setAttribute("data-fw-lang", payload.lang || "en");
    root.setAttribute("data-fw-theme-pref", payload.theme || "auto");
    try {
        root.setAttribute("data-fw-env-rules", JSON.stringify(payload.envRules || []));
    } catch (e) { /* ignore */ }
    try {
        document.dispatchEvent(new Event("form-workbench:settings-updated"));
    } catch (e) { /* ignore */ }
    return true;
}

function toggleDockInPage() {
    var dock = document.querySelector(".fw-dock");
    if (!dock) {
        return { found: false };
    }

    // Keep the dock right under the host top bar (heights vary between builds).
    var top = 48;
    var topBar = document.querySelector("div[data-id=topBar]");
    if (topBar && topBar.getBoundingClientRect) {
        var rect = topBar.getBoundingClientRect();
        if (rect.height > 0 && rect.bottom > 20) {
            top = Math.min(140, Math.round(rect.bottom));
        }
    }
    dock.style.top = top + "px";

    var notifyOpened = function () {
        try {
            document.dispatchEvent(new Event("form-workbench:dock-opened"));
        } catch (e) { /* ignore */ }
        var search = document.getElementById("fw-search");
        if (search) {
            try { search.focus(); } catch (e) { /* ignore */ }
        }
    };

    var jq = window.jQuery;
    if (typeof jq === "function" && jq.fn && typeof jq.fn.stop === "function") {
        var $dock = jq(dock);
        $dock.stop(true, true);
        if ($dock.is(":visible")) {
            $dock.slideUp(220);
        } else {
            $dock.slideDown(220, notifyOpened);
        }
        return { found: true };
    }

    var computed = window.getComputedStyle ? window.getComputedStyle(dock).display : dock.style.display;
    var showing = !!(computed && computed !== "none");
    dock.style.display = showing ? "none" : "block";
    if (!showing) {
        notifyOpened();
    }
    return { found: true };
}

function probeJQuery() {
    return typeof window.jQuery === "function";
}

function probePaneReady() {
    return !!(document.documentElement && document.documentElement.getAttribute("data-fw-ready") === "1");
}

function probePageInfoInPage() {
    var out = { entityName: "", formType: null, pageType: "other", orgName: "", cloudKey: "op", isOnline: false };
    try {
        var xrm = window.Xrm;
        if (xrm && xrm.Page && xrm.Page.data && xrm.Page.data.entity && xrm.Page.data.entity.getEntityName) {
            out.entityName = xrm.Page.data.entity.getEntityName() || "";
            out.pageType = "form";
        }
        if (xrm && xrm.Page && xrm.Page.ui && typeof xrm.Page.ui.getFormType === "function") {
            try { out.formType = xrm.Page.ui.getFormType(); } catch (e) { /* ignore */ }
        }
        if (!out.entityName) {
            var qs = new URLSearchParams(location.search);
            var etn = qs.get("etn");
            var pagetype = qs.get("pagetype") || "";
            if (etn) { out.entityName = etn; }
            out.pageType = /entitylist/i.test(pagetype) ? "view" : (etn ? "form" : "other");
        }
        if (xrm && xrm.Utility && xrm.Utility.getGlobalContext) {
            var gs = xrm.Utility.getGlobalContext().organizationSettings;
            out.orgName = (gs && gs.uniqueName) || "";
        }
        var host = (location.hostname || "").toLowerCase();
        if (/\.dynamics\.cn$/.test(host)) { out.cloudKey = "21v"; out.isOnline = true; }
        else if (/\.microsoftdynamics\.us$/.test(host)) { out.cloudKey = "gcch"; out.isOnline = true; }
        else if (/\.dynamics\.com$/.test(host)) { out.cloudKey = "global"; out.isOnline = true; }
    } catch (e) { /* ignore */ }
    return out;
}

function clickActionInPage(actionId) {
    var el = document.getElementById(actionId);
    if (!el) {
        return false;
    }
    el.click();
    return true;
}

// Compiled and executed inside the page's MAIN world (extension CSP forbids
// new Function in the service worker; the page evaluates it with its own CSP).
// Always returns { __fwOk, value?, error? } so runtime errors propagate cleanly.
function executeCustomCommandInPage(code, context) {
    try {
        var xrm = window.Xrm;
        var formContext = xrm && xrm.Page;
        var runner = new Function("Xrm", "formContext", "context", code);
        var out = runner.call(window, xrm, formContext, context);
        if (out && typeof out.then === "function") {
            return Promise.resolve(out).then(
                function (val) { return { __fwOk: true, value: val }; },
                function (err) { return { __fwOk: false, error: String(err && err.message ? err.message : err) }; }
            );
        }
        return { __fwOk: true, value: out };
    } catch (err) {
        return { __fwOk: false, error: String(err && err.message ? err.message : err) };
    }
}

function insertDockMarkup(payload) {
    if (document.getElementById("fw-root")) {
        return true;
    }
    var host = document.querySelector("body[scroll=no]") || document.body;
    if (!host) {
        return false;
    }
    var wrapper = document.createElement("div");
    wrapper.className = "fw-container";
    wrapper.innerHTML = payload.html;
    host.appendChild(wrapper);

    var root = document.getElementById("fw-root");
    if (root) {
        try {
            root.setAttribute("data-fw-visibility", JSON.stringify(payload.prefs || {}));
        } catch (e) { /* ignore */ }
        try {
            root.setAttribute("data-fw-custom", JSON.stringify(payload.custom || []));
        } catch (e) { /* ignore */ }
        root.setAttribute("data-fw-lang", payload.lang || "en");
        root.setAttribute("data-fw-theme-pref", payload.theme || "auto");
        try {
            root.setAttribute("data-fw-env-rules", JSON.stringify(payload.envRules || []));
        } catch (e) { /* ignore */ }
    }
    return true;
}

/* ------------------------------------------------------------------ */
/* Settings & badge helpers                                            */
/* ------------------------------------------------------------------ */

async function readStoredSettings() {
    let items = {};
    try {
        const synced = await api.storage.sync.get(null);
        if (synced && Object.keys(synced).length > 0) {
            items = synced;
        } else {
            const local = await api.storage.local.get(null);
            items = local || {};
        }
    } catch (error) {
        try {
            items = (await api.storage.local.get(null)) || {};
        } catch (e) {
            items = {};
        }
    }

    const visibility = {};
    Object.keys(items).forEach(function (key) {
        if (key.indexOf("fw-action-") === 0) {
            visibility[key] = items[key] !== false;
        }
    });

    let custom = [];
    const rawCustom = items[CUSTOM_COMMANDS_KEY];
    if (Array.isArray(rawCustom)) {
        custom = rawCustom.filter(function (c) {
            return c && typeof c.name === "string" && typeof c.code === "string" && c.code.trim() !== "";
        }).map(function (c) {
            return { name: c.name.trim() || "Custom command", code: c.code };
        });
    }

    let envRules = [];
    const rawRules = items[ENV_RULES_KEY];
    if (Array.isArray(rawRules)) {
        envRules = rawRules.filter(function (r) {
            return r && typeof r.pattern === "string" && r.pattern.trim() !== "";
        }).map(function (r) {
            return { pattern: r.pattern.trim(), label: String(r.label || "ENV").trim() || "ENV", color: r.color || "#64748b" };
        });
    }

    return {
        visibility: visibility,
        custom: custom,
        lang: items[LANG_KEY] || "auto",
        theme: items[THEME_KEY] || "auto",
        clickMode: items[CLICK_MODE_KEY] || "dock",
        envRules: envRules,
        pinned: Array.isArray(items[PINNED_KEY]) ? items[PINNED_KEY] : []
    };
}

function resolveLang(setting) {
    if (setting === "en" || setting === "zh") {
        return setting;
    }
    let uiLang = "";
    try {
        uiLang = api.i18n.getUILanguage() || "";
    } catch (e) { /* ignore */ }
    if (!uiLang && typeof navigator !== "undefined" && navigator.language) {
        uiLang = navigator.language;
    }
    return String(uiLang).toLowerCase().indexOf("zh") === 0 ? "zh" : "en";
}

function flashUnsupportedBadge(tabId) {
    if (!api.action || !api.action.setBadgeText || tabId === undefined || tabId < 0) {
        return;
    }
    try {
        api.action.setBadgeBackgroundColor({ tabId: tabId, color: "#f59e0b" }, function () {
            void api.runtime.lastError;
        });
        api.action.setBadgeText({ tabId: tabId, text: "!" }, function () {
            void api.runtime.lastError;
        });
        setTimeout(function () {
            try {
                api.action.setBadgeText({ tabId: tabId, text: "" }, function () {
                    void api.runtime.lastError;
                });
            } catch (e) { /* tab may be closed */ }
        }, 2500);
    } catch (e) { /* ignore in environments without badge support */ }
}

async function syncAllTabs() {
    try {
        const tabs = await api.tabs.query({});
        for (const tab of tabs) {
            if (tab && tab.id !== undefined && /^https?:/i.test(tab.url || "")) {
                try {
                    const env = await detectEnvironment(tab.id);
                    if (env && env.type && env.hasDock) {
                        await syncSettingsToTab(tab.id);
                    }
                } catch (e) { /* skip tab */ }
            }
        }
    } catch (e) { /* ignore */ }
}

async function syncSettingsToTab(tabId) {
    const settings = await readStoredSettings();
    const lang = resolveLang(settings.lang);
    await api.scripting.executeScript({
        target: { tabId: tabId },
        func: syncSettingsInPage,
        args: [{
            prefs: settings.visibility,
            custom: settings.custom,
            lang: lang,
            theme: settings.theme,
            envRules: settings.envRules
        }]
    });
}

/* ------------------------------------------------------------------ */
/* On-demand injection                                                 */
/* ------------------------------------------------------------------ */

async function executeToggle(tabId) {
    const res = await api.scripting.executeScript({
        target: { tabId: tabId },
        world: "MAIN",
        func: toggleDockInPage
    });
    return res && res[0] ? res[0].result : null;
}

async function detectEnvironment(tabId) {
    const res = await api.scripting.executeScript({
        target: { tabId: tabId },
        world: "MAIN",
        func: detectHostEnvironment
    });
    return res && res[0] ? res[0].result : null;
}

async function bootstrapDock(tabId) {
    // Run independent setup work concurrently to minimize first-open latency.
    const [html, settings, , hasJQuery] = await Promise.all([
        fetch(api.runtime.getURL("ui/pane.html")).then((r) => r.text()),
        readStoredSettings(),
        api.scripting.insertCSS({
            target: { tabId: tabId },
            files: ["ui/css/pane.css"]
        }),
        api.scripting.executeScript({
            target: { tabId: tabId },
            world: "MAIN",
            func: probeJQuery
        })
    ]);
    const lang = resolveLang(settings.lang);
    const needsJQuery = !(hasJQuery && hasJQuery[0] && hasJQuery[0].result);

    const prepTasks = [
        api.scripting.executeScript({
            target: { tabId: tabId },
            func: insertDockMarkup,
            args: [{
                html: html,
                prefs: settings.visibility,
                custom: settings.custom,
                lang: lang,
                theme: settings.theme,
                envRules: settings.envRules
            }]
        })
    ];
    if (needsJQuery) {
        prepTasks.push(api.scripting.executeScript({
            target: { tabId: tabId },
            world: "MAIN",
            files: ["js/vendor/jquery.min.js"]
        }));
    }
    const [inserted] = await Promise.all(prepTasks);
    if (!(inserted && inserted[0] && inserted[0].result)) {
        throw new Error("dock markup was not inserted");
    }

    await Promise.all([
        api.scripting.executeScript({
            target: { tabId: tabId },
            world: "MAIN",
            files: ["ui/js/fw-lib.js", "ui/js/pane.js", "ui/js/pane-features.js"]
        }),
        // Isolated-world bridge for custom commands, options and live settings sync.
        api.scripting.executeScript({
            target: { tabId: tabId },
            files: ["js/bridge.js"]
        })
    ]);
}

async function toggleDockOnTab(tab) {
    if (!tab || tab.id === undefined || tab.id < 0) {
        return { ok: false, error: "no tab" };
    }
    try {
        const env = await detectEnvironment(tab.id);
        if (!env || !env.type) {
            flashUnsupportedBadge(tab.id);
            return { ok: false, error: "not a Dynamics CRM / Dataverse page" };
        }
        if (env.hasDock) {
            await syncSettingsToTab(tab.id);
            await executeToggle(tab.id);
            return { ok: true, toggled: true };
        }
        await bootstrapDock(tab.id);
        await executeToggle(tab.id);
        return { ok: true, injected: true };
    } catch (error) {
        const message = String(error && error.message ? error.message : error);
        console.warn("[Form Workbench] Could not open the workbench:", message);
        flashUnsupportedBadge(tab.id);
        return { ok: false, error: message };
    }
}

async function handleActionClick(tab) {
    if (!tab || tab.id === undefined || tab.id < 0) {
        return { ok: false, error: "no tab" };
    }

    const settings = await readStoredSettings();
    if (settings.clickMode === "sidepanel" && api.sidePanel && api.sidePanel.open) {
        try {
            const env = await detectEnvironment(tab.id);
            if (!env || !env.type) {
                flashUnsupportedBadge(tab.id);
                return { ok: false, error: "not a Dynamics CRM / Dataverse page" };
            }
            await api.sidePanel.open({ tabId: tab.id });
            return { ok: true, sidepanel: true };
        } catch (e) { /* fall back to dock */ }
    }

    return toggleDockOnTab(tab);
}

api.action.onClicked.addListener(handleActionClick);

/* ------------------------------------------------------------------ */
/* Side panel: run any dock action on the target tab                   */
/* ------------------------------------------------------------------ */

async function resolveTargetTab(message) {
    if (message && typeof message.tabId === "number") {
        try {
            const tab = await api.tabs.get(message.tabId);
            if (tab) {
                return tab;
            }
        } catch (e) { /* fall through to active tab */ }
    }
    const tabs = await api.tabs.query({ active: true, currentWindow: true });
    return tabs && tabs[0] ? tabs[0] : null;
}

async function waitForPaneReady(tabId, timeoutMs) {
    const start = Date.now();
    const limit = timeoutMs || 5000;
    while (Date.now() - start < limit) {
        try {
            const res = await api.scripting.executeScript({
                target: { tabId: tabId },
                world: "MAIN",
                func: probePaneReady
            });
            if (res && res[0] && res[0].result) {
                return true;
            }
        } catch (e) { /* ignore and retry */ }
        await new Promise(function (resolve) { setTimeout(resolve, 120); });
    }
    return false;
}

async function handleSidePanelAction(message) {
    const tab = await resolveTargetTab(message);
    if (!tab || tab.id === undefined) {
        return { ok: false, error: "no active tab" };
    }
    try {
        const env = await detectEnvironment(tab.id);
        if (!env || !env.type) {
            return { ok: false, error: "not a Dynamics CRM / Dataverse page" };
        }
        if (env.hasDock) {
            await syncSettingsToTab(tab.id);
        } else {
            await bootstrapDock(tab.id);
        }
        const ready = await waitForPaneReady(tab.id, 5000);
        if (!ready) {
            return { ok: false, error: "workbench did not become ready on this page" };
        }
        const res = await api.scripting.executeScript({
            target: { tabId: tab.id },
            world: "MAIN",
            func: clickActionInPage,
            args: [message.actionId]
        });
        if (!(res && res[0] && res[0].result)) {
            return { ok: false, error: "action not found: " + message.actionId };
        }
        return { ok: true };
    } catch (error) {
        return { ok: false, error: String(error && error.message ? error.message : error) };
    }
}

/* ------------------------------------------------------------------ */
/* Custom commands (run user-defined JS in the page MAIN world)        */
/* ------------------------------------------------------------------ */

async function runCustomCommand(tabId, index, context) {
    const settings = await readStoredSettings();
    const command = settings.custom[index];
    if (!command) {
        return { ok: false, error: "custom command not found" };
    }

    const safeContext = context && typeof context === "object" ? context : {};
    let code = command.code;
    code = code
        .replace(/\{recordId\}/g, String(safeContext.recordId || ""))
        .replace(/\{entityName\}/g, String(safeContext.entityName || ""))
        .replace(/\{clientUrl\}/g, String(safeContext.clientUrl || ""));

    try {
        const res = await api.scripting.executeScript({
            target: { tabId: tabId },
            world: "MAIN",
            func: executeCustomCommandInPage,
            args: [code, safeContext]
        });
        const outcome = res && res[0] ? res[0].result : undefined;
        if (outcome && outcome.__fwOk === false) {
            return { ok: false, error: outcome.error || "custom command failed" };
        }
        let value = (outcome && outcome.__fwOk === true) ? outcome.value : outcome;
        if (value === undefined) {
            value = null;
        } else if (typeof value === "object") {
            try {
                value = JSON.stringify(value);
            } catch (e) {
                value = String(value);
            }
        }
        return { ok: true, result: value };
    } catch (runError) {
        return { ok: false, error: String(runError && runError.message ? runError.message : runError) };
    }
}

/* ------------------------------------------------------------------ */
/* Side panel + messages                                               */
/* ------------------------------------------------------------------ */

function registerContextMenus() {
    if (!api.contextMenus || !api.contextMenus.create) {
        return;
    }
    try {
        api.contextMenus.removeAll(function () {
            void api.runtime.lastError;
            api.contextMenus.create({
                id: CONTEXT_MENU_SIDEPANEL,
                title: "Open Form Workbench side panel",
                contexts: ["action"]
            }, function () {
                void api.runtime.lastError;
            });
        });
    } catch (e) { /* ignore */ }
}

if (api.runtime.onInstalled) {
    api.runtime.onInstalled.addListener(registerContextMenus);
}
if (api.runtime.onStartup) {
    api.runtime.onStartup.addListener(registerContextMenus);
}

/* Keyboard shortcuts (optional, user-customisable in the browser) */
if (api.commands && api.commands.onCommand) {
    api.commands.onCommand.addListener(function (command) {
        if (command === "open-dock") {
            resolveTargetTab({}).then(function (tab) {
                if (tab) { toggleDockOnTab(tab); }
            });
        } else if (command === "open-sidepanel") {
            resolveTargetTab({}).then(function (tab) {
                if (tab && api.sidePanel && api.sidePanel.open) {
                    api.sidePanel.open({ tabId: tab.id }).catch(function (e) { void e; });
                }
            });
        }
    });
}

if (api.contextMenus && api.contextMenus.onClicked) {
    api.contextMenus.onClicked.addListener(function (info, tab) {
        if (info.menuItemId !== CONTEXT_MENU_SIDEPANEL || !tab || tab.id === undefined) {
            return;
        }
        if (api.sidePanel && api.sidePanel.open) {
            Promise.resolve(api.sidePanel.open({ tabId: tab.id })).catch(function (error) {
                console.warn("[Form Workbench] Could not open the side panel:", error);
            });
        }
    });
}

api.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || typeof message.type !== "string") {
        return;
    }

    if (message.type === "form-workbench:run-custom") {
        const tabId = sender && sender.tab ? sender.tab.id : undefined;
        if (tabId === undefined) {
            sendResponse({ ok: false, error: "no tab id on sender" });
            return;
        }
        runCustomCommand(tabId, message.index, message.context)
            .then(function (result) { sendResponse(result); })
            .catch(function (error) { sendResponse({ ok: false, error: String(error) }); });
        return true;
    }

    if (message.type === "form-workbench:sidepanel-action") {
        handleSidePanelAction(message)
            .then(function (result) { sendResponse(result); })
            .catch(function (error) { sendResponse({ ok: false, error: String(error) }); });
        return true;
    }

    if (message.type === "form-workbench:toggle-active-tab") {
        resolveTargetTab(message)
            .then(function (tab) {
                return toggleDockOnTab(tab).then(function (result) { sendResponse(result || { ok: true }); });
            })
            .catch(function (error) {
                sendResponse({ ok: false, error: String(error) });
            });
        return true;
    }

    if (message.type === "form-workbench:probe-page") {
        resolveTargetTab(message).then(function (tab) {
            if (!tab || tab.id === undefined) {
                sendResponse({ ok: false, error: "no active tab" });
                return;
            }
            return api.scripting.executeScript({
                target: { tabId: tab.id },
                world: "MAIN",
                func: probePageInfoInPage
            }).then(function (res) {
                sendResponse({ ok: true, info: (res && res[0] && res[0].result) || { pageType: "other" } });
            });
        }).catch(function (error) {
            sendResponse({ ok: false, error: String(error && error.message ? error.message : error) });
        });
        return true;
    }

    if (message.type === "form-workbench:save-setting") {
        const payload = {};
        if (typeof message.key === "string" && /^fw-/.test(message.key)) {
            payload[message.key] = message.value;
        }
        if (!Object.keys(payload).length) {
            sendResponse({ ok: false, error: "invalid setting" });
            return;
        }
        const persist = function (area) {
            return new Promise(function (resolve) {
                area.set(payload, function () {
                    void api.runtime.lastError;
                    resolve(true);
                });
            });
        };
        const chain = (api.storage && api.storage.sync)
            ? persist(api.storage.sync).then(function () { return true; }, function () { return persist(api.storage.local); })
            : persist(api.storage.local);
        chain.then(function () {
            return syncAllTabs();
        }).then(function () {
            sendResponse({ ok: true });
        }).catch(function (error) {
            sendResponse({ ok: false, error: String(error) });
        });
        return true;
    }

    if (message.type === "form-workbench:open-options") {
        try {
            if (api.runtime.openOptionsPage) {
                api.runtime.openOptionsPage();
            }
            sendResponse({ ok: true });
        } catch (error) {
            sendResponse({ ok: false, error: String(error && error.message ? error.message : error) });
        }
        return true;
    }
});
