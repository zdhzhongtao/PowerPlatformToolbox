/**
 * Form Workbench for Dataverse - content script
 *
 * Runs in the isolated world on every top-level page. Detects model-driven
 * app pages (classic Dynamics CRM or Unified Interface), adds the launcher
 * button to the navigation bar, loads the dock markup and asks the background
 * service worker to inject ui/js/pane.js into the page's MAIN world
 * (where Xrm and jQuery are available). Falls back to <script> tags when
 * scripting.executeScript is unavailable.
 */
(function () {
    "use strict";

    if (window.top !== window) {
        // Only handle the top-level frame.
        return;
    }

    if (window.__FORM_WORKBENCH_CONTENT_INIT__) {
        return;
    }
    window.__FORM_WORKBENCH_CONTENT_INIT__ = true;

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
    /* Environment detection                                           */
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
    /* Visibility preferences (chrome.storage -> dock DOM)             */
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
                /* sync unavailable: fall back to local */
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
        var root = document.getElementById("fw-root");
        if (!root || !prefs || typeof prefs !== "object") {
            return;
        }
        try {
            root.setAttribute("data-fw-visibility", JSON.stringify(prefs));
        } catch (e) { /* ignore */ }

        var keys = Object.keys(prefs);
        for (var i = 0; i < keys.length; i++) {
            var id = keys[i];
            var el = document.getElementById(id);
            if (el && el.classList && el.classList.contains("fw-item")) {
                el.classList.toggle("fw-dim", prefs[id] === false);
            }
        }

        try {
            document.dispatchEvent(new CustomEvent("form-workbench:visibility", { detail: prefs }));
        } catch (e) { /* ignore */ }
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
    /* Navigation bar launcher button                                  */
    /* -------------------------------------------------------------- */

    function buildWorkbenchButton() {
        var trigger = document.createElement("span");
        trigger.setAttribute("class", "navTabButton");
        trigger.setAttribute("id", "fw-trigger");
        trigger.setAttribute("title", "Open Form Workbench");

        var linkElement = document.createElement("a");
        linkElement.setAttribute("class", "navTabButtonLink");
        linkElement.setAttribute("title", "");

        var linkImageContainerElement = document.createElement("span");
        linkImageContainerElement.setAttribute("class", "navTabButtonImageContainer");

        var imageElement = document.createElement("img");
        imageElement.setAttribute("src", api.runtime.getURL("img/icon-24.png"));
        imageElement.setAttribute("alt", "Form Workbench");

        if (getApplicationType() === ApplicationType.Dynamics365) {
            trigger.setAttribute("style", "float:left; width:50px; height:48px;cursor:pointer!important");
            linkElement.setAttribute("style", "float:left; width:50px; height:48px;cursor:pointer!important;text-align:center");
            imageElement.setAttribute("style", "padding-top:10px;width:24px;height:24px");
        }

        linkImageContainerElement.appendChild(imageElement);
        linkElement.appendChild(linkImageContainerElement);
        trigger.appendChild(linkElement);

        return trigger;
    }

    function injectWorkbenchButton() {
        if (document.getElementById("fw-trigger")) {
            return true;
        }
        var trigger = buildWorkbenchButton();
        var applicationType = getApplicationType();

        if (applicationType === ApplicationType.DynamicsCRM) {
            var navBar = document.querySelector("#navBar");
            if (navBar) {
                navBar.prepend(trigger);
                return true;
            }
            return false;
        }

        if (applicationType === ApplicationType.Dynamics365) {
            var officeWaffle = document.querySelector("button[data-id=officewaffle]");
            if (officeWaffle) {
                officeWaffle.before(trigger);
                return true;
            }
            return false;
        }

        return false;
    }

    /* -------------------------------------------------------------- */
    /* Dock DOM                                                        */
    /* -------------------------------------------------------------- */

    function loadPaneMarkup() {
        if (document.getElementById("fw-root")) {
            syncVisibilityPreferences();
            return Promise.resolve();
        }
        return fetch(api.runtime.getURL("ui/pane.html"))
            .then(function (response) {
                if (!response.ok) {
                    throw new Error("ui/pane.html load failed, HTTP " + response.status);
                }
                return response.text();
            })
            .then(function (html) {
                if (document.getElementById("fw-root")) {
                    syncVisibilityPreferences();
                    return;
                }
                var content = document.createElement("div");
                content.className = "fw-container";
                content.innerHTML = html;
                var body = getTargetBody();
                if (!body) {
                    throw new Error("page body not found");
                }
                body.appendChild(content);
                syncVisibilityPreferences();
            });
    }

    /* -------------------------------------------------------------- */
    /* Page MAIN-world script injection                                */
    /* -------------------------------------------------------------- */

    function requestPageScriptsInjection() {
        return new Promise(function (resolve) {
            try {
                api.runtime.sendMessage({ type: "form-workbench:inject-scripts" }, function (response) {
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
                reject(new Error(src + " injection blocked (site CSP?)"));
            };
            getTargetBody().appendChild(script);
        });
    }

    function injectPaneScriptTag() {
        // The isolated world cannot see window.__FORM_WORKBENCH_LOADED__, so check the DOM marker.
        if (document.documentElement &&
            document.documentElement.getAttribute("data-fw-loaded") === "1" &&
            document.getElementById("fw-trigger")) {
            return Promise.resolve();
        }

        // Load bundled jQuery first (pages without jQuery), then the workbench script.
        return appendScriptTag("fw-jquery-script", api.runtime.getURL("js/vendor/jquery.min.js"))
            .catch(function (err) {
                console.warn("[Form Workbench] Fallback jQuery tag failed, continuing with pane.js:", err && err.message);
            })
            .then(function () {
                return appendScriptTag("fw-main-script", api.runtime.getURL("ui/js/pane.js"));
            });
    }

    function injectPageScripts() {
        return requestPageScriptsInjection().then(function (result) {
            if (result && result.ok) {
                return true;
            }
            console.warn("[Form Workbench] MAIN-world injection failed, trying <script> tag fallback:", result && result.error);
            return injectPaneScriptTag();
        });
    }

    /* -------------------------------------------------------------- */
    /* Light observer for top bar re-renders (UCI SPA navigation)      */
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
            if (document.getElementById("fw-trigger") && document.getElementById("fw-root")) {
                return;
            }
            if (state.reinjectTimer) {
                return;
            }
            state.reinjectTimer = setTimeout(function () {
                state.reinjectTimer = null;
                if (!document.getElementById("fw-trigger")) {
                    injectWorkbenchButton();
                }
                if (!document.getElementById("fw-root") && !state.injecting) {
                    bootstrap();
                }
            }, 300);
        });
        state.observer.observe(target, { childList: true, subtree: true });
    }

    /* -------------------------------------------------------------- */
    /* Bootstrap & on-demand re-injection                              */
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
                console.error("[Form Workbench] Initialization failed:", error);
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

            // The page structure only appears after a record is opened, so keep
            // retrying until the navigation bar is ready.
            if (!document.getElementById("fw-trigger")) {
                if (!injectWorkbenchButton()) {
                    return;
                }
            }

            if (document.getElementById("fw-root") &&
                document.documentElement &&
                document.documentElement.getAttribute("data-fw-loaded") === "1") {
                clearInterval(state.timer);
                state.timer = null;
                startTopBarObserver();
                return;
            }

            // Only clear the timer after bootstrap() succeeds; on failure keep retrying.
            bootstrap().catch(function () { /* already logged in bootstrap */ });
        }, Settings.IntervalMs);

        // Complete initial load immediately as well (do not wait for the first tick).
        if (getApplicationType()) {
            if (injectWorkbenchButton()) {
                bootstrap().catch(function () { /* ignore */ });
            }
        }
    }

    // Support the toolbar icon clicking to inject the button, dock DOM and MAIN-world script on demand.
    api.runtime.onMessage.addListener(function (message, sender, sendResponse) {
        if (!message || message.type !== "form-workbench:ensure-injected") {
            return;
        }
        if (!getApplicationType()) {
            sendResponse({ ok: false, error: "not a Dynamics CRM / 365 page" });
            return;
        }
        injectWorkbenchButton();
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
