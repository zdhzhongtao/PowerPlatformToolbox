/**
 * Form Workbench for Dataverse - background service worker (Manifest V3)
 *
 * Notes on the MV3 design:
 *  1. chrome.action.onClicked toggles the in-page workbench dock.
 *  2. chrome.scripting.executeScript injects the page script into the MAIN
 *     world, where Xrm and jQuery live; isolated content scripts cannot see them.
 *  3. The service worker can be stopped at any time, so no state is kept here.
 */

const api = chrome;

const MESSAGE_INJECT = "form-workbench:inject-scripts";
const MESSAGE_ENSURE = "form-workbench:ensure-injected";

/* ------------------------------------------------------------------ */
/* Toolbar icon click: show / hide the dock (re-inject when missing)   */
/* ------------------------------------------------------------------ */

function toggleWorkbenchInPage() {
    // This function is serialized and executed in the page's MAIN world,
    // so it must not reference any outer-scope variables.
    var trigger = document.getElementById("fw-trigger");
    var dock = document.querySelector(".fw-dock");
    if (!trigger || !dock) {
        return { found: false };
    }

    var jq = window.jQuery;
    if (typeof jq === "function" && jq.fn && typeof jq.fn.stop === "function") {
        var $dock = jq(dock);
        $dock.stop(true, true);
        if ($dock.is(":visible")) {
            $dock.slideUp(250);
        } else {
            $dock.slideDown(250);
        }
        return { found: true };
    }

    var computed = window.getComputedStyle ? window.getComputedStyle(dock).display : dock.style.display;
    dock.style.display = (computed && computed !== "none") ? "none" : "block";
    return { found: true };
}

function sendEnsureInjected(tabId) {
    return new Promise(function (resolve) {
        try {
            api.tabs.sendMessage(tabId, { type: MESSAGE_ENSURE }, function (response) {
                if (api.runtime && api.runtime.lastError) {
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

async function runToggle(tabId) {
    try {
        const res = await api.scripting.executeScript({
            target: { tabId: tabId, frameIds: [0] },
            world: "MAIN",
            func: toggleWorkbenchInPage
        });
        return res && res[0] ? res[0].result : null;
    } catch (error) {
        // Fallback to the default isolated world (the DOM is shared).
        const fallback = await api.scripting.executeScript({
            target: { tabId: tabId, frameIds: [0] },
            func: toggleWorkbenchInPage
        });
        return fallback && fallback[0] ? fallback[0].result : null;
    }
}

api.action.onClicked.addListener(async function (tab) {
    if (!tab || tab.id === undefined || tab.id < 0) {
        return;
    }

    try {
        const result = await runToggle(tab.id);
        if (result && result.found) {
            return;
        }

        // The button or dock is not injected yet (e.g. UCI re-rendered the top
        // bar, or the tab was open before installation): inject on demand.
        let ensured = await sendEnsureInjected(tab.id);
        if (!ensured || !ensured.ok) {
            try {
                await api.scripting.insertCSS({
                    target: { tabId: tab.id, frameIds: [0] },
                    files: ["ui/css/pane.css"]
                });
            } catch (cssErr) {
                /* Ignore style injection failures and keep trying the script. */
            }
            await api.scripting.executeScript({
                target: { tabId: tab.id, frameIds: [0] },
                files: ["js/inject.js"]
            });
            ensured = await sendEnsureInjected(tab.id);
        }

        if (ensured && ensured.ok) {
            await runToggle(tab.id);
        }
    } catch (error) {
        console.warn("[Form Workbench] Could not toggle or inject the workbench:", error);
    }
});

/* ------------------------------------------------------------------ */
/* Content script request: inject pane.js into the page MAIN world     */
/* ------------------------------------------------------------------ */

function probePaneLoaded() {
    return !!(window.__FORM_WORKBENCH_LOADED__ ||
        (document.documentElement && document.documentElement.getAttribute("data-fw-loaded") === "1"));
}

function probeJQuery() {
    return typeof window.jQuery === "function";
}

async function injectPageScripts(tabId) {
    const target = { tabId: tabId, frameIds: [0] };

    // 1. Do not inject twice (the service worker may wake up several times).
    const loaded = await api.scripting.executeScript({
        target: target,
        world: "MAIN",
        func: probePaneLoaded
    });
    if (loaded && loaded[0] && loaded[0].result) {
        return true;
    }

    // 2. If the page has no jQuery, inject the bundled copy as a fallback.
    const hasJQuery = await api.scripting.executeScript({
        target: target,
        world: "MAIN",
        func: probeJQuery
    });
    if (!(hasJQuery && hasJQuery[0] && hasJQuery[0].result)) {
        try {
            await api.scripting.executeScript({
                target: target,
                world: "MAIN",
                files: ["js/vendor/jquery.min.js"]
            });
        } catch (error) {
            console.warn("[Form Workbench] Failed to inject fallback jQuery:", error);
        }
    }

    // 3. Inject the workbench logic.
    await api.scripting.executeScript({
        target: target,
        world: "MAIN",
        files: ["ui/js/pane.js"]
    });

    return true;
}

api.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || message.type !== MESSAGE_INJECT) {
        return;
    }

    const tabId = sender && sender.tab ? sender.tab.id : undefined;
    if (tabId === undefined) {
        sendResponse({ ok: false, error: "no tab id on sender" });
        return;
    }

    injectPageScripts(tabId)
        .then(function () {
            sendResponse({ ok: true });
        })
        .catch(function (error) {
            console.warn("[Form Workbench] Failed to inject pane.js:", error);
            sendResponse({ ok: false, error: String(error && error.message ? error.message : error) });
        });

    // Returning true keeps the message channel open for the async response.
    return true;
});
