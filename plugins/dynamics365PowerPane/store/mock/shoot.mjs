#!/usr/bin/env node
/**
 * End-to-end smoke test + store screenshot generator.
 * Launches headless Edge with the unpacked extension loaded, opens a local
 * mock model-driven app page, exercises the workbench and captures 1280x800
 * screenshots into store/screenshots/.
 */
import http from "node:http";
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { join, extname, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = process.env.FW_EXT_DIR ? resolve(process.env.FW_EXT_DIR) : resolve(here, "..", "..");
const shotsDir = resolve(here, "..", "screenshots");
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- static server for the mock page --------------------------------------
const server = http.createServer((req, res) => {
    const clean = decodeURIComponent(req.url.split("?")[0]);
    const file = join(here, clean === "/" ? "crm.html" : clean);
    if (!file.startsWith(here) || !existsSync(file)) {
        res.writeHead(404); res.end("not found"); return;
    }
    res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
    res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

// ---- minimal CDP client ---------------------------------------------------
class CDP {
    constructor(url) {
        this.ws = new WebSocket(url);
        this.seq = 0;
        this.pending = new Map();
        this.handlers = new Map();
        this.ws.addEventListener("message", (ev) => {
            const msg = JSON.parse(ev.data);
            if (msg.id) {
                const p = this.pending.get(msg.id);
                this.pending.delete(msg.id);
                if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
                else p.resolve(msg.result);
            } else if (this.handlers.has(msg.method)) {
                for (const fn of this.handlers.get(msg.method)) fn(msg.params);
            }
        });
    }
    open() {
        return new Promise((res, rej) => {
            this.ws.addEventListener("open", () => res(), { once: true });
            this.ws.addEventListener("error", () => rej(new Error("CDP websocket error")), { once: true });
        });
    }
    send(method, params = {}) {
        const id = ++this.seq;
        return new Promise((res, rej) => {
            this.pending.set(id, { resolve: res, reject: rej });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }
    on(method, fn) {
        if (!this.handlers.has(method)) this.handlers.set(method, []);
        this.handlers.get(method).push(fn);
    }
}

async function httpJson(url) {
    const r = await fetch(url);
    return r.json();
}

const debugPort = 9300 + Math.floor(Math.random() * 300);
const profile = join(tmpdir(), "fw-edge-" + Date.now());
const edge = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars",
    "--no-first-run", "--no-default-browser-check",
    "--disable-features=msEdgeFirstRunExperience,msEdgeSidebarV2",
    "--user-data-dir=" + profile,
    "--disable-extensions-except=" + pluginRoot,
    "--load-extension=" + pluginRoot,
    "--remote-debugging-port=" + debugPort,
    "--window-size=1280,800",
    "about:blank"
], { stdio: "ignore" });

let cdp = null;
const consoleErrors = [];
let failed = false;

function cleanup() {
    try { cdp && cdp.close(); } catch (e) {}
    try { server.close(); } catch (e) {}
    try { spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"], { stdio: "ignore" }); } catch (e) {}
    try { rmSync(profile, { recursive: true, force: true }); } catch (e) {}
}

try {
    // Wait for the page target
    let target = null;
    for (let i = 0; i < 60 && !target; i++) {
        await sleep(250);
        try {
            const list = await httpJson(`http://127.0.0.1:${debugPort}/json/list`);
            target = list.find((t) => t.type === "page");
        } catch (e) { /* not ready */ }
    }
    if (!target) throw new Error("Edge DevTools endpoint not ready");

    cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    cdp.on("Runtime.consoleAPICalled", (p) => {
        if (p.type === "error") consoleErrors.push("console.error: " + p.args.map((a) => a.value || a.description).join(" "));
    });
    cdp.on("Runtime.exceptionThrown", (p) => {
        consoleErrors.push("exception: " + (p.exceptionDetails.exception?.description || p.exceptionDetails.text));
    });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

    const evaluate = async (expression) => {
        const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error("eval failed: " + JSON.stringify(r.exceptionDetails).slice(0, 400));
        return r.result.value;
    };
    const waitFor = async (expression, label, timeout = 15000) => {
        const start = Date.now();
        while (Date.now() - start < timeout) {
            if (await evaluate(`!!(${expression})`)) return true;
            await sleep(150);
        }
        throw new Error("timeout waiting for: " + label);
    };
    const shot = async (name) => {
        const r = await cdp.send("Page.captureScreenshot", { format: "png" });
        const out = join(shotsDir, name);
        writeFileSync(out, Buffer.from(r.data, "base64"));
        console.log("screenshot ->", name);
    };

    mkdirSync(shotsDir, { recursive: true });

    // ---- 1. load mock CRM page & wait for extension injection -------------
    await cdp.send("Page.navigate", { url: baseUrl + "/crm.html" });
    await waitFor("document.readyState === 'complete'", "page load");
    try {
        await waitFor("window.__FORM_WORKBENCH_LOADED__ && document.getElementById('fw-trigger') && document.getElementById('fw-root')", "extension injected", 12000);
    } catch (e) {
        console.log("INJECTION STATE:", await evaluate("JSON.stringify({url:location.href, cw: window.__FORM_WORKBENCH_CONTENT_INIT__, loaded: window.__FORM_WORKBENCH_LOADED__, trigger: !!document.getElementById('fw-trigger'), root: !!document.getElementById('fw-root'), bodyChildren: document.body.children.length})"));
        throw e;
    }
    await sleep(400);

    const itemCount = await evaluate("document.querySelectorAll('.fw-item').length");
    const sectionCount = await evaluate("document.querySelectorAll('.fw-section').length");
    console.log("items:", itemCount, "sections:", sectionCount);
    if (itemCount !== 28 || sectionCount !== 5) throw new Error(`unexpected item/section count: ${itemCount}/${sectionCount}`);

    // ---- 2. open dock screenshot ------------------------------------------
    await evaluate("document.getElementById('fw-trigger').click()");
    await waitFor("getComputedStyle(document.querySelector('.fw-dock')).display !== 'none' && document.querySelector('.fw-dock').getBoundingClientRect().height > 120", "dock open");
    await sleep(450);
    await shot("01-workbench-dock.png");

    // ---- 3. action popup: Record URL --------------------------------------
    await evaluate("document.getElementById('fw-action-record-url').click()");
    await waitFor("getComputedStyle(document.getElementById('fw-popup')).display !== 'none'", "record url popup");
    await sleep(350);
    const popupText = await evaluate("document.getElementById('fw-popup').innerText");
    const popupValue = await evaluate("document.querySelector('#fw-popup input').value");
    if (!popupValue.includes("3f2a9c1e-8b4d-4c2a-9e71-5d0f6a1b2c3d") || !popupValue.includes("main.aspx?etn=account")) {
        throw new Error("record url popup content unexpected: " + popupText + " | " + popupValue);
    }
    await shot("02-record-url-popup.png");
    await evaluate("document.getElementById('fw-popup-cancel').click()");
    await sleep(350);

    // ---- 4. search filter + Enter opens FetchXML ---------------------------
    await evaluate("document.getElementById('fw-trigger').click()");
    await sleep(450);
    await evaluate(`(function(){var i=document.getElementById('fw-search'); i.value='fetch'; i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await sleep(250);
    const visibleAfterFilter = await evaluate("document.querySelectorAll('.fw-item:not(.fw-filtered)').length");
    if (visibleAfterFilter !== 1) throw new Error("search filter expected 1 visible item, got " + visibleAfterFilter);
    await shot("03-search-filter.png");
    await evaluate("document.getElementById('fw-search').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))");
    await waitFor("getComputedStyle(document.getElementById('fw-fetchxml-popup')).display !== 'none'", "fetchxml modal");
    await sleep(300);
    await evaluate(`(function(){
        var t = document.getElementById('fw-fetchxml-input');
        t.value = '<fetch top="5">\\n  <entity name="account">\\n    <attribute name="name" />\\n    <attribute name="accountnumber" />\\n    <order attribute="name" />\\n  </entity>\\n</fetch>';
        var r = document.getElementById('fw-fetchxml-result');
        r.value = '{\\n  "value": [\\n    { "name": "Contoso Ltd.", "accountnumber": "ACC-00142" },\\n    { "name": "Fabrikam, Inc.", "accountnumber": "ACC-00187" }\\n  ]\\n}';
    })()`);
    await evaluate("document.querySelectorAll('#fw-fetchxml-tabs .fw-tab')[1].click()");
    await sleep(250);
    await shot("04-fetchxml-runner.png");
    await evaluate("document.getElementById('fw-popup-cancel-fetch').click()");
    await sleep(300);

    // ---- 5. other actions smoke test (entity details, clone, field peek) ----
    await evaluate("document.getElementById('fw-trigger').click()");
    await sleep(400);
    await evaluate("document.getElementById('fw-action-entity-name').click()");
    await waitFor("getComputedStyle(document.getElementById('fw-popup')).display !== 'none'", "entity popup");
    const entityText = await evaluate("document.getElementById('fw-popup').innerText");
    const entityValues = await evaluate("[...document.querySelectorAll('#fw-popup input')].map(function(i){return i.value;}).join(' | ')");
    if (!entityText.includes("Entity details") || !entityValues.includes("account") || !entityValues.includes("1")) throw new Error("entity popup unexpected: " + entityText + " | " + entityValues);
    await evaluate("document.getElementById('fw-popup-cancel').click()");

    await evaluate("document.getElementById('fw-action-show-field-value').click()");
    await waitFor("getComputedStyle(document.getElementById('fw-popup')).display !== 'none'", "peek field popup");
    await evaluate(`(function(){var i=document.querySelector("#fw-popup input"); i.value='websiteurl'; document.getElementById('fw-popup-ok').click();})()`);
    await sleep(400);
    const peekText = await evaluate("document.getElementById('fw-popup').innerText");
    const peekValues = await evaluate("[...document.querySelectorAll('#fw-popup input')].map(function(i){return i.value;}).join(' | ')");
    if (!peekText.includes("Control") || !peekValues.includes("www.contoso.example")) throw new Error("peek field popup unexpected: " + peekText + " | " + peekValues);
    await evaluate("document.getElementById('fw-popup-cancel').click()");
    await sleep(300);

    // ---- 6. options page ----------------------------------------------------
    let swTarget = null;
    const list = await httpJson(`http://127.0.0.1:${debugPort}/json/list`);
    swTarget = list.find((t) => t.type === "service_worker" && t.url.includes("background.js"));
    const imgSrc = await evaluate("(document.querySelector('#fw-trigger img') || {}).src || ''");
    let extId = (imgSrc.match(/^chrome-extension:\/\/([a-p]+)\//) || [])[1] || null;
    console.log("targets:", list.map((t) => t.type + " " + t.url).join(" ; "));
    console.log("trigger img src:", imgSrc, "| extId:", extId);
    if (!extId) throw new Error("could not determine extension id from injected image src: " + imgSrc);

    // Open the options page in its own tab (web pages cannot navigate to chrome-extension:// URLs).
    const newTarget = await fetch(`http://127.0.0.1:${debugPort}/json/new?` + encodeURIComponent(`chrome-extension://${extId}/ui/options.html`), { method: "PUT" }).then((r) => r.json());
    const cdp2 = new CDP(newTarget.webSocketDebuggerUrl);
    await cdp2.open();
    await cdp2.send("Page.enable");
    await cdp2.send("Runtime.enable");
    await cdp2.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    const evaluate2 = async (expression) => {
        const r = await cdp2.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error("eval2 failed: " + JSON.stringify(r.exceptionDetails).slice(0, 400));
        return r.result.value;
    };
    const waitFor2 = async (expression, label, timeout = 15000) => {
        const start = Date.now();
        while (Date.now() - start < timeout) {
            if (await evaluate2(`!!(${expression})`)) return true;
            await sleep(150);
        }
        throw new Error("timeout waiting for: " + label);
    };
    try {
        await waitFor2("document.querySelectorAll('.fw-opt-row').length === 28", "options rows");
    } catch (e) {
        console.log("OPTIONS DEBUG:", await evaluate2("JSON.stringify({href: location.href, title: document.title, rows: document.querySelectorAll('.fw-opt-row').length, text: document.body.innerText.slice(0,300)})"));
        throw e;
    }
    await sleep(600);
    const optsShot = await cdp2.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(shotsDir, "05-options.png"), Buffer.from(optsShot.data, "base64"));
    console.log("screenshot -> 05-options.png");

    const statusAfterSave = await evaluate2(`(function(){
        var cb = document.querySelector('.fw-opt-row input[type=checkbox]');
        cb.checked = false;
        document.getElementById('save').click();
        return new Promise(function(res){ setTimeout(function(){ res(document.getElementById('status').textContent); }, 300); });
    })()`);
    console.log("options save status:", JSON.stringify(statusAfterSave));
    if (!/saved/i.test(statusAfterSave)) throw new Error("options save failed: " + statusAfterSave);
    cdp2.ws.close();

    // verify preference is applied on the CRM page (first item hidden)
    await cdp.send("Page.navigate", { url: baseUrl + "/crm.html?reload=1" });
    await waitFor("window.__FORM_WORKBENCH_LOADED__ && document.getElementById('fw-trigger') && document.getElementById('fw-root')", "extension re-injected");
    await sleep(900);
    const dimmed = await evaluate("document.getElementById('fw-action-user-info').classList.contains('fw-dim')");
    console.log("preference applied (first item dimmed):", dimmed);
    if (!dimmed) throw new Error("visibility preference was not applied on CRM page");

    if (consoleErrors.length) {
        console.log("CONSOLE ERRORS:"); consoleErrors.forEach((e) => console.log("  " + e));
        failed = true;
    } else {
        console.log("no console errors");
    }
    console.log(failed ? "TEST FINISHED WITH ERRORS" : "ALL CHECKS PASSED");
} catch (err) {
    console.error("FAILED:", err && err.message ? err.message : err);
    if (consoleErrors.length) { console.log("console errors:"); consoleErrors.forEach((e) => console.log("  " + e)); }
    process.exitCode = 1;
} finally {
    cleanup();
}
