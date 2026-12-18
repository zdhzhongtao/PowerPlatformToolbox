/**
 * Dynamics 365 Power Pane - content script
 *
 * MV2 -> MV3 迁移点：
 *  1. browser.extension.getURL  ->  chrome.runtime.getURL
 *  2. 用 XMLHttpRequest 读扩展内资源 -> fetch(chrome.runtime.getURL(...))
 *  3. 内容脚本跑在隔离世界，看不到页面里的 Xrm / jQuery，
 *     所以 pane.js 改由后台用 chrome.scripting.executeScript({world:"MAIN"}) 注入；
 *     若该能力不可用，退化为插入 <script src="chrome-extension://..."> 标签的老办法。
 *  4. 原实现把 <link> 的地址写进了 src 属性（不会生效），样式实际来自 manifest 的
 *     content_scripts.css，这里不再重复插入，避免受页面 CSP 影响。
 */
(function () {
    "use strict";

    if (window.top !== window) {
        // 只处理顶层框架（原实现同样注入 window.top）
        return;
    }

    if (window.__CRM_POWER_PANE_CONTENT_INIT__) {
        return;
    }
    window.__CRM_POWER_PANE_CONTENT_INIT__ = true;

    var api = (typeof browser !== "undefined" && browser.runtime) ? browser : chrome;

    var ApplicationType = {
        DynamicsCRM: "Dynamics CRM",
        Dynamics365: "Dynamics 365"
    };

    var Settings = {
        IntervalMs: 1000,
        MaxTryCount: 15
    };

    var state = {
        timer: null,
        tryCount: 0,
        injecting: false,
        bootstrapped: false,
        observer: null,
        reinjectTimer: null
    };

    /* -------------------------------------------------------------- */
    /* 环境探测                                                        */
    /* -------------------------------------------------------------- */

    function getApplicationType() {
        var mainBody = document.querySelectorAll("body[scroll=no]");
        var topBar = document.querySelector("div[data-id=topBar]");

        if (mainBody && mainBody.length > 0) {
            return ApplicationType.DynamicsCRM;
        } else if (topBar) {
            return ApplicationType.Dynamics365;
        }

        return null;
    }

    function getTargetBody() {
        return document.querySelector("body[scroll=no]") || document.body;
    }

    /* -------------------------------------------------------------- */
    /* 选项页可见性配置（从 chrome.storage 读取并同步到面板 DOM）         */
    /* -------------------------------------------------------------- */

    function readVisibilityPreferences(callback) {
        if (!api.storage) {
            callback({});
            return;
        }
        if (api.storage.sync) {
            try {
                api.storage.sync.get(null, function (items) {
                    if (api.runtime && api.runtime.lastError) {
                        api.storage.local.get(null, function (localItems) {
                            callback(localItems || {});
                        });
                        return;
                    }
                    if (items && Object.keys(items).length > 0) {
                        callback(items);
                        return;
                    }
                    if (api.storage.local) {
                        api.storage.local.get(null, function (localItems) {
                            callback(localItems || items || {});
                        });
                    } else {
                        callback(items || {});
                    }
                });
                return;
            } catch (error) {
                /* sync 不可用时回落 local */
            }
        }
        if (api.storage.local) {
            api.storage.local.get(null, function (localItems) {
                callback(localItems || {});
            });
        } else {
            callback({});
        }
    }

    function applyVisibilityToDom(prefs) {
        var pane = document.getElementById("crm-power-pane");
        if (!pane || !prefs || typeof prefs !== "object") {
            return;
        }
        try {
            pane.setAttribute("data-visibility", JSON.stringify(prefs));
        } catch (e) { /* 忽略 */ }

        var keys = Object.keys(prefs);
        for (var i = 0; i < keys.length; i++) {
            var id = keys[i];
            var el = document.getElementById(id);
            if (el && el.classList && el.classList.contains("crm-power-pane-subgroup")) {
                el.style.display = prefs[id] === false ? "none" : "";
            }
        }

        try {
            document.dispatchEvent(new CustomEvent("crm-power-pane:visibility", { detail: prefs }));
        } catch (e) { /* 忽略 */ }
    }

    function syncVisibilityPreferences() {
        readVisibilityPreferences(applyVisibilityToDom);
    }

    if (api.storage && api.storage.onChanged) {
        api.storage.onChanged.addListener(function () {
            syncVisibilityPreferences();
        });
    }

    /* -------------------------------------------------------------- */
    /* 导航栏按钮                                                      */
    /* -------------------------------------------------------------- */

    function buildPowerPaneButton() {
        var powerPaneButton = document.createElement("span");
        powerPaneButton.setAttribute("class", "navTabButton");
        powerPaneButton.setAttribute("id", "crm-power-pane-button");
        powerPaneButton.setAttribute("title", "Show Dynamics CRM Power Pane");

        var linkElement = document.createElement("a");
        linkElement.setAttribute("class", "navTabButtonLink");
        linkElement.setAttribute("title", "");

        var linkImageContainerElement = document.createElement("span");
        linkImageContainerElement.setAttribute("class", "navTabButtonImageContainer");

        var imageElement = document.createElement("img");
        imageElement.setAttribute("src", api.runtime.getURL("img/icon-24.png"));

        if (getApplicationType() === ApplicationType.Dynamics365) {
            powerPaneButton.setAttribute("style", "float:left; width:50px; height:48px;cursor:pointer!important");
            linkElement.setAttribute("style", "float:left; width:50px; height:48px;cursor:pointer!important;text-align:center");
            imageElement.setAttribute("style", "padding-top:10px");
        }

        linkImageContainerElement.appendChild(imageElement);
        linkElement.appendChild(linkImageContainerElement);
        powerPaneButton.appendChild(linkElement);

        return powerPaneButton;
    }

    function injectPowerPaneButton() {
        if (document.getElementById("crm-power-pane-button")) {
            return true;
        }
        var powerPaneButton = buildPowerPaneButton();
        var applicationType = getApplicationType();

        if (applicationType === ApplicationType.DynamicsCRM) {
            var navBar = document.querySelector("#navBar");
            if (navBar) {
                navBar.prepend(powerPaneButton);
                return true;
            }
            return false;
        }

        if (applicationType === ApplicationType.Dynamics365) {
            var officeWaffle = document.querySelector("button[data-id=officewaffle]");
            if (officeWaffle) {
                officeWaffle.before(powerPaneButton);
                return true;
            }
            return false;
        }

        return false;
    }

    /* -------------------------------------------------------------- */
    /* 面板 DOM                                                        */
    /* -------------------------------------------------------------- */

    function loadPaneMarkup() {
        if (document.getElementById("crm-power-pane")) {
            syncVisibilityPreferences();
            return Promise.resolve();
        }
        return fetch(api.runtime.getURL("ui/pane.html"))
            .then(function (response) {
                if (!response.ok) {
                    throw new Error("ui/pane.html 加载失败，HTTP " + response.status);
                }
                return response.text();
            })
            .then(function (html) {
                if (document.getElementById("crm-power-pane")) {
                    syncVisibilityPreferences();
                    return;
                }
                var content = document.createElement("div");
                content.className = "crm-power-pane-container";
                content.innerHTML = html;
                var body = getTargetBody();
                if (!body) {
                    throw new Error("未找到页面 body");
                }
                body.appendChild(content);
                syncVisibilityPreferences();
            });
    }

    /* -------------------------------------------------------------- */
    /* 页面主世界脚本注入                                              */
    /* -------------------------------------------------------------- */

    function requestPageScriptsInjection() {
        return new Promise(function (resolve) {
            try {
                api.runtime.sendMessage({ type: "power-pane:inject-scripts" }, function (response) {
                    if (api.runtime.lastError) {
                        resolve({ ok: false, error: api.runtime.lastError.message });
                        return;
                    }
                    resolve(response || { ok: false, error: "empty response" });
                });
            } catch (error) {
                resolve({ ok: false, error: String(error) });
            }
        });
    }

    function appendScriptTag(id, src) {
        return new Promise(function (resolve, reject) {
            var existing = document.getElementById(id);
            if (existing) {
                resolve();
                return;
            }
            var script = document.createElement("script");
            script.id = id;
            script.setAttribute("type", "text/javascript");
            script.setAttribute("src", src);
            script.onload = function () {
                resolve();
            };
            script.onerror = function () {
                script.remove();
                reject(new Error(src + " 注入被页面拦截（可能是站点 CSP 限制）"));
            };
            getTargetBody().appendChild(script);
        });
    }

    function injectPaneScriptTag() {
        // 隔离世界看不到主世界的 window.__CRM_POWER_PANE_LOADED__，改为检查 DOM 标记与按钮状态
        if (document.documentElement &&
            document.documentElement.getAttribute("data-crm-power-pane-loaded") === "1" &&
            document.getElementById("crm-power-pane-button")) {
            return Promise.resolve();
        }

        // 先注入内置 jQuery 兜底，再加载 pane.js（避免 UCI / 无 jQuery 页面下 $ 未定义）
        return appendScriptTag("crm-power-pane-jquery-script", api.runtime.getURL("js/vendor/jquery.min.js"))
            .catch(function (err) {
                console.warn("[Power Pane] 兜底 jQuery 标签加载失败，继续尝试 pane.js:", err && err.message);
            })
            .then(function () {
                return appendScriptTag("crm-power-pane-main-script", api.runtime.getURL("ui/js/pane.js"));
            });
    }

    function injectPageScripts() {
        return requestPageScriptsInjection().then(function (result) {
            if (result && result.ok) {
                return true;
            }
            console.warn("[Power Pane] 主世界注入失败，尝试 <script> 标签兜底:", result && result.error);
            return injectPaneScriptTag();
        });
    }

    /* -------------------------------------------------------------- */
    /* 顶栏重渲染轻量监听（UCI SPA 路由切换可能重建 topBar）              */
    /* -------------------------------------------------------------- */

    function startTopBarObserver() {
        if (state.observer || typeof MutationObserver === "undefined") {
            return;
        }
        var target = document.querySelector("div[data-id=topBar]") || document.querySelector("#navBar") || document.body;
        if (!target) {
            return;
        }
        state.observer = new MutationObserver(function () {
            if (document.getElementById("crm-power-pane-button") && document.getElementById("crm-power-pane")) {
                return;
            }
            if (state.reinjectTimer) {
                return;
            }
            state.reinjectTimer = setTimeout(function () {
                state.reinjectTimer = null;
                if (!document.getElementById("crm-power-pane-button")) {
                    injectPowerPaneButton();
                }
                if (!document.getElementById("crm-power-pane") && !state.injecting) {
                    bootstrap();
                }
            }, 300);
        });
        state.observer.observe(target, { childList: true, subtree: true });
    }

    /* -------------------------------------------------------------- */
    /* 初始化与按需重新注入                                            */
    /* -------------------------------------------------------------- */

    function bootstrap() {
        if (state.injecting) {
            return Promise.resolve();
        }
        state.injecting = true;

        return loadPaneMarkup()
            .then(injectPageScripts)
            .then(function () {
                state.injecting = false;
                state.bootstrapped = true;
                if (state.timer) {
                    clearInterval(state.timer);
                    state.timer = null;
                }
                startTopBarObserver();
            })
            .catch(function (error) {
                state.injecting = false;
                console.error("[Power Pane] 初始化失败:", error);
                throw error;
            });
    }

    function initialize() {
        state.timer = setInterval(function () {
            if (state.injecting) {
                return;
            }

            state.tryCount++;
            if (state.tryCount > Settings.MaxTryCount) {
                clearInterval(state.timer);
                state.timer = null;
                return;
            }

            // 打开记录后页面结构才出现，所以一直重试到导航栏就绪为止
            if (!document.getElementById("crm-power-pane-button")) {
                if (!injectPowerPaneButton()) {
                    return;
                }
            }

            if (document.getElementById("crm-power-pane") &&
                document.documentElement &&
                document.documentElement.getAttribute("data-crm-power-pane-loaded") === "1") {
                clearInterval(state.timer);
                state.timer = null;
                startTopBarObserver();
                return;
            }

            // 仅在 bootstrap() 成功后才清除定时器，失败时保留定时器继续重试
            bootstrap().catch(function () { /* 已在 bootstrap 内记录日志 */ });
        }, Settings.IntervalMs);
    }

    // 支持点击扩展工具栏图标时按需补齐按钮、面板 DOM 与主世界脚本
    api.runtime.onMessage.addListener(function (message, sender, sendResponse) {
        if (!message || message.type !== "power-pane:ensure-injected") {
            return;
        }
        if (!getApplicationType()) {
            sendResponse({ ok: false, error: "not a Dynamics CRM / 365 page" });
            return;
        }
        injectPowerPaneButton();
        bootstrap()
            .then(function () {
                sendResponse({ ok: true });
            })
            .catch(function (error) {
                sendResponse({ ok: false, error: String(error && error.message ? error.message : error) });
            });
        return true;
    });

    initialize();
})();
