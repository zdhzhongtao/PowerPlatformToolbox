/**
 * Form Workbench for Dataverse - isolated-world bridge (injected on demand)
 *
 * pane.js runs in the page's MAIN world and cannot use chrome.runtime or
 * chrome.storage. This bridge relays custom-command requests, open-options
 * requests, live storage changes (theme, language, env rules, visibility) and
 * settings updates (e.g. the dock theme toggle) between the dock and the extension.
 */
(function () {
    "use strict";

    if (window.__FORM_WORKBENCH_BRIDGE__) {
        return;
    }
    window.__FORM_WORKBENCH_BRIDGE__ = true;

    var api = typeof chrome !== "undefined" ? chrome : null;
    var runtime = (api && api.runtime) ? api.runtime : null;
    if (!runtime) {
        return;
    }

    var CUSTOM_KEY = "fw-custom-commands";
    var LANG_KEY = "fw-setting-lang";
    var THEME_KEY = "fw-setting-theme";
    var ENV_RULES_KEY = "fw-env-rules";

    function resolveLang(setting) {
        if (setting === "en" || setting === "zh") {
            return setting;
        }
        var uiLang = "";
        try {
            uiLang = (api.i18n && api.i18n.getUILanguage) ? api.i18n.getUILanguage() : "";
        } catch (e) { /* ignore */ }
        if (!uiLang && typeof navigator !== "undefined" && navigator.language) {
            uiLang = navigator.language;
        }
        return String(uiLang).toLowerCase().indexOf("zh") === 0 ? "zh" : "en";
    }

    function normalizeEnvRules(raw) {
        if (!Array.isArray(raw)) {
            return [];
        }
        return raw.filter(function (r) {
            return r && typeof r.pattern === "string" && r.pattern.trim() !== "";
        }).map(function (r) {
            return { pattern: r.pattern.trim(), label: String(r.label || "ENV").trim() || "ENV", color: r.color || "#64748b" };
        });
    }

    function applySettingsSnapshot(items) {
        var root = document.getElementById("fw-root");
        if (!root) {
            return;
        }
        var map = items && typeof items === "object" ? items : {};
        var visibility = {};
        Object.keys(map).forEach(function (key) {
            if (key.indexOf("fw-action-") === 0) {
                visibility[key] = map[key] !== false;
            }
        });
        var custom = [];
        if (Array.isArray(map[CUSTOM_KEY])) {
            custom = map[CUSTOM_KEY].filter(function (c) {
                return c && typeof c.name === "string" && typeof c.code === "string" && c.code.trim() !== "";
            }).map(function (c) {
                return { name: c.name.trim() || "Custom command", code: c.code };
            });
        }
        try {
            root.setAttribute("data-fw-visibility", JSON.stringify(visibility));
        } catch (e) { /* ignore */ }
        try {
            root.setAttribute("data-fw-custom", JSON.stringify(custom));
        } catch (e) { /* ignore */ }
        root.setAttribute("data-fw-lang", resolveLang(map[LANG_KEY] || "auto"));
        root.setAttribute("data-fw-theme-pref", map[THEME_KEY] || "auto");
        try {
            root.setAttribute("data-fw-env-rules", JSON.stringify(normalizeEnvRules(map[ENV_RULES_KEY])));
        } catch (e) { /* ignore */ }
        try {
            document.dispatchEvent(new Event("form-workbench:settings-updated"));
        } catch (e) { /* ignore */ }
    }

    function syncStorageToDom() {
        if (!api || !api.storage) {
            return;
        }
        try {
            if (api.storage.sync) {
                api.storage.sync.get(null, function (items) {
                    if (runtime.lastError && api.storage.local) {
                        api.storage.local.get(null, function (localItems) {
                            applySettingsSnapshot(localItems);
                        });
                        return;
                    }
                    if (items && Object.keys(items).length > 0) {
                        applySettingsSnapshot(items);
                    } else if (api.storage.local) {
                        api.storage.local.get(null, function (localItems) {
                            applySettingsSnapshot(localItems);
                        });
                    }
                });
            } else if (api.storage.local) {
                api.storage.local.get(null, function (localItems) {
                    applySettingsSnapshot(localItems);
                });
            }
        } catch (e) { /* ignore */ }
    }

    function dispatchResult(index, payload) {
        try {
            var root = document.getElementById("fw-root");
            if (root) {
                root.setAttribute("data-fw-custom-response", JSON.stringify({
                    index: index,
                    ok: !!(payload && payload.ok),
                    result: payload ? payload.result : null,
                    error: payload ? payload.error : "empty response"
                }));
            }
            document.dispatchEvent(new Event("form-workbench:custom-result"));
        } catch (e) { /* ignore */ }
    }

    document.addEventListener("form-workbench:run-custom", function () {
        var root = document.getElementById("fw-root");
        var raw = root ? root.getAttribute("data-fw-custom-request") : "";
        if (root) {
            root.removeAttribute("data-fw-custom-request");
        }
        var request = {};
        try {
            request = raw ? JSON.parse(raw) : {};
        } catch (e) {
            request = {};
        }
        var index = request.index;
        var context = request.context && typeof request.context === "object" ? request.context : {};
        try {
            runtime.sendMessage({ type: "form-workbench:run-custom", index: index, context: context }, function (response) {
                var lastError = runtime.lastError;
                if (lastError) {
                    dispatchResult(index, { ok: false, error: lastError.message });
                    return;
                }
                dispatchResult(index, response || { ok: false, error: "empty response" });
            });
        } catch (e) {
            dispatchResult(index, { ok: false, error: String(e) });
        }
    });

    document.addEventListener("form-workbench:open-options", function () {
        try {
            runtime.sendMessage({ type: "form-workbench:open-options" }, function () {
                void runtime.lastError;
            });
        } catch (e) { /* ignore */ }
    });

    document.addEventListener("form-workbench:set-setting", function (ev) {
        var detail = ev && ev.detail ? ev.detail : {};
        if (typeof detail.key !== "string" || !/^fw-/.test(detail.key)) {
            return;
        }
        var root = document.getElementById("fw-root");
        if (root && detail.key === THEME_KEY) {
            root.setAttribute("data-fw-theme-pref", detail.value || "auto");
        }
        try {
            runtime.sendMessage({ type: "form-workbench:save-setting", key: detail.key, value: detail.value }, function () {
                void runtime.lastError;
            });
        } catch (e) { /* ignore */ }
    });

    if (api && api.storage && api.storage.onChanged) {
        api.storage.onChanged.addListener(function () {
            syncStorageToDom();
        });
    }
})();
