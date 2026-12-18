/**
 * Dynamics 365 Power Pane - background service worker (Manifest V3)
 *
 * MV2 -> MV3 迁移点：
 *  1. browser.browserAction.onClicked  ->  chrome.action.onClicked
 *  2. browser.tabs.executeScript       ->  chrome.scripting.executeScript
 *  3. 后台由常驻页面变为 service worker，不能再用闭包保存状态，逻辑需自包含。
 *
 * 页面里的 Xrm / jQuery 只存在于页面的"主世界(MAIN world)"，
 * 隔离世界(isolated world)的内容脚本读不到，所以脚本注入必须指定 world: "MAIN"。
 */

const api = chrome;

const MESSAGE_INJECT = "power-pane:inject-scripts";
const MESSAGE_ENSURE = "power-pane:ensure-injected";

/* ------------------------------------------------------------------ */
/* 工具栏图标点击：显示 / 收起面板（按钮缺失时按需重新注入）              */
/* ------------------------------------------------------------------ */

function togglePowerPaneInPage() {
    // 该函数会被序列化后在页面主世界中执行，不能引用外部变量。
    var btn = document.getElementById("crm-power-pane-button");
    var pane = document.querySelector(".crm-power-pane-sections");
    if (!btn || !pane) {
        return { found: false };
    }

    var jq = window.jQuery;
    if (typeof jq === "function" && jq.fn && typeof jq.fn.stop === "function") {
        var $pane = jq(pane);
        $pane.stop(true, true);
        if ($pane.is(":visible")) {
            $pane.slideUp(250);
        } else {
            $pane.slideDown(250);
        }
        return { found: true };
    }

    var computed = window.getComputedStyle ? window.getComputedStyle(pane).display : pane.style.display;
    pane.style.display = (computed && computed !== "none") ? "none" : "block";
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
            func: togglePowerPaneInPage
        });
        return res && res[0] ? res[0].result : null;
    } catch (error) {
        // 极少数情况下 MAIN world 不可用，退化为默认隔离世界执行（DOM 是共享的）
        const fallback = await api.scripting.executeScript({
            target: { tabId: tabId, frameIds: [0] },
            func: togglePowerPaneInPage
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

        // 按钮或面板尚未注入（如 UCI 重渲染顶栏或刷新前打开的标签页），按需触发注入
        let ensured = await sendEnsureInjected(tab.id);
        if (!ensured || !ensured.ok) {
            try {
                await api.scripting.insertCSS({
                    target: { tabId: tab.id, frameIds: [0] },
                    files: ["ui/css/pane.css"]
                });
            } catch (cssErr) {
                /* 忽略样式注入失败，继续尝试脚本 */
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
        console.warn("[Power Pane] 无法切换或按需注入面板:", error);
    }
});

/* ------------------------------------------------------------------ */
/* 内容脚本请求：把 pane.js 注入页面主世界                             */
/* ------------------------------------------------------------------ */

function probePaneLoaded() {
    return !!(window.__CRM_POWER_PANE_LOADED__ ||
        (document.documentElement && document.documentElement.getAttribute("data-crm-power-pane-loaded") === "1"));
}

function probeJQuery() {
    return typeof window.jQuery === "function";
}

async function injectPageScripts(tabId) {
    const target = { tabId: tabId, frameIds: [0] };

    // 1. 已经注入过就不再重复（service worker 可能被多次唤醒）
    const loaded = await api.scripting.executeScript({
        target: target,
        world: "MAIN",
        func: probePaneLoaded
    });
    if (loaded && loaded[0] && loaded[0].result) {
        return true;
    }

    // 2. 页面没有 jQuery 时，注入自带的 jQuery 兜底（CRM 8.2 传统界面通常自带，一般不会走到这里）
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
            console.warn("[Power Pane] 注入兜底 jQuery 失败:", error);
        }
    }

    // 3. 注入面板逻辑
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
            console.warn("[Power Pane] 注入 pane.js 失败:", error);
            sendResponse({ ok: false, error: String(error && error.message ? error.message : error) });
        });

    // 异步 sendResponse 必须返回 true 保持消息通道
    return true;
});
