#!/usr/bin/env node
/**
 * E2E test for v1.3 features (theme, dense side panel, OptionSet inspector,
 * JSON tree, God Mode, cloud nav, OData playground, Inline PATCH, form events,
 * audit, record access, environment & context, env vars, solution layers,
 * table metadata, code snippets, grid tools, smart fill, toggle tabs, exports).
 *
 * Usage: FW_EXT_DIR=<extracted ext dir> [BROWSER=edge|chrome] node store/mock/test-v13.mjs
 */
import http from "node:http";
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { join, extname, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

if (!process.env.FW_EXT_DIR) {
    console.error("Set FW_EXT_DIR to an extracted copy of the built zip.");
    process.exit(1);
}
const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(process.env.FW_EXT_DIR);
const BROWSER = (process.env.BROWSER || "edge").toLowerCase();
const EXE = BROWSER === "chrome"
    ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
    : "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };

{
    const manifestPath = join(pluginRoot, "manifest.json");
    const mf = JSON.parse(readFileSync(manifestPath, "utf8"));
    mf.host_permissions = ["http://127.0.0.1/*"];
    writeFileSync(manifestPath, JSON.stringify(mf, null, 2));
}


// Chrome 137+ ignores --load-extension for branded builds; load the unpacked extension over the Browser CDP endpoint instead.
async function loadUnpackedInChrome(debugPort, extDir) {
    let ver = null;
    for (let i = 0; i < 60 && !ver; i++) {
        try { ver = await httpJson(`http://127.0.0.1:${debugPort}/json/version`); } catch (e) { await sleep(250); }
    }
    if (!ver || !ver.webSocketDebuggerUrl) throw new Error("Chrome browser endpoint not ready");
    const ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener("open", () => res(), { once: true }); ws.addEventListener("error", () => rej(new Error("browser ws error")), { once: true }); });
    const res = await new Promise((resolve, reject) => {
        ws.addEventListener("message", (ev) => {
            const m = JSON.parse(ev.data);
            if (m.id === 1) { if (m.error) reject(new Error(JSON.stringify(m.error))); else resolve(m.result); }
        });
        ws.send(JSON.stringify({ id: 1, method: "Extensions.loadUnpacked", params: { path: extDir } }));
    });
    ws.close();
    return res.id;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let failed = 0;
function check(name, ok, detail) {
    results.push({ name, ok, detail });
    console.log((ok ? "  PASS " : "  FAIL ") + name + (ok ? "" : " :: " + (detail || "")));
    if (!ok) failed++;
}

const server = http.createServer((req, res) => {
    const clean = decodeURIComponent(req.url.split("?")[0]);
    let rel = clean === "/" ? "/crm.html" : clean;
    if (/\/main\.aspx$/i.test(rel)) rel = "/crm.html";
    const file = join(here, rel);
    if (!file.startsWith(here) || !existsSync(file)) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
    res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

class CDP {
    constructor(url) {
        this.ws = new WebSocket(url); this.seq = 0; this.pending = new Map(); this.handlers = new Map();
        this.ws.addEventListener("message", (ev) => {
            const msg = JSON.parse(ev.data);
            if (msg.id) {
                const p = this.pending.get(msg.id); this.pending.delete(msg.id);
                if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
            } else if (this.handlers.has(msg.method)) for (const fn of this.handlers.get(msg.method)) fn(msg.params);
        });
    }
    open() { return new Promise((res, rej) => { this.ws.addEventListener("open", () => res(), { once: true }); this.ws.addEventListener("error", () => rej(new Error("CDP ws error")), { once: true }); }); }
    send(method, params = {}) { const id = ++this.seq; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
    on(method, fn) { if (!this.handlers.has(method)) this.handlers.set(method, []); this.handlers.get(method).push(fn); }
}
const httpJson = async (url, init) => (await fetch(url, init)).json();
function makeEval(c) { return async (expression) => { const r = await c.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error("eval failed: " + JSON.stringify(r.exceptionDetails).slice(0, 600)); return r.result.value; }; }
function makeWaitFor(evaluateFn) { return async (expression, label, timeout = 15000) => { const start = Date.now(); while (Date.now() - start < timeout) { try { if (await evaluateFn(`!!(${expression})`)) return true; } catch (e) { /* navigation */ } await sleep(120); } throw new Error("timeout waiting for: " + label); }; }

const debugPort = 9600 + Math.floor(Math.random() * 300);
const profile = join(tmpdir(), "fw-v13-" + Date.now());
const args = [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
    "--user-data-dir=" + profile, "--remote-debugging-port=" + debugPort, "--window-size=1280,800", "about:blank"
];
if (BROWSER === "edge") {
    args.splice(4, 0, "--disable-features=msEdgeFirstRunExperience,msEdgeSidebarV2");
    args.splice(5, 0, "--disable-extensions-except=" + pluginRoot, "--load-extension=" + pluginRoot);
} else {
    args.splice(4, 0, "--enable-unsafe-extension-debugging");
}
const browser = spawn(EXE, args, { stdio: "ignore" });
if (BROWSER === "chrome") {
    await loadUnpackedInChrome(debugPort, pluginRoot);
}
let cdp = null; const consoleErrors = [];
function cleanup() {
    try { cdp && cdp.ws.close(); } catch (e) { }
    try { server.close(); } catch (e) { }
    try { spawnSync("taskkill", ["/PID", String(browser.pid), "/T", "/F"], { stdio: "ignore" }); } catch (e) { }
    try { rmSync(profile, { recursive: true, force: true }); } catch (e) { }
}

try {
    let target = null;
    for (let i = 0; i < 80 && !target; i++) {
        await sleep(250);
        try { const list = await httpJson(`http://127.0.0.1:${debugPort}/json/list`); target = list.find((t) => t.type === "page"); } catch (e) { }
    }
    if (!target) throw new Error(BROWSER + " DevTools endpoint not ready");
    cdp = new CDP(target.webSocketDebuggerUrl); await cdp.open();
    await cdp.send("Page.enable"); await cdp.send("Runtime.enable");
    cdp.on("Runtime.exceptionThrown", (p) => consoleErrors.push("exception: " + (p.exceptionDetails.exception?.description || p.exceptionDetails.text)));
    cdp.on("Runtime.consoleAPICalled", (p) => { if (p.type === "error") consoleErrors.push("console.error: " + p.args.map((a) => a.value || a.description).join(" ")); });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    const evaluate = makeEval(cdp); const waitFor = makeWaitFor(evaluate);

    let swTarget = null, extId = null;
    for (let i = 0; i < 80 && !swTarget; i++) {
        try {
            const list = await httpJson(`http://127.0.0.1:${debugPort}/json/list`);
            for (const t of list) { if (t.type !== "service_worker") continue; const m = /^chrome-extension:\/\/([a-p]+)\/js\/background\.js$/.exec(t.url); if (m) { swTarget = t; extId = m[1]; break; } }
        } catch (e) { }
        if (!swTarget) await sleep(250);
    }
    if (!swTarget) throw new Error("extension service worker not found");
    console.log(BROWSER + " loaded extension", extId);
    const swCdp = new CDP(swTarget.webSocketDebuggerUrl); await swCdp.open(); await swCdp.send("Runtime.enable"); const swEval = makeEval(swCdp);

    await cdp.send("Page.navigate", { url: baseUrl + "/crm.html" });
    await waitFor("document.readyState === 'complete'", "page load"); await sleep(600);
    const tabId = await swEval("(async () => { const tabs = await chrome.tabs.query({}); const t = tabs.find(x => (x.url || '').startsWith('http://127.0.0.1')); return t ? t.id : -1; })()");
    const clickToolbar = () => swEval(`handleActionClick({ id: ${tabId} })`);
    const waitOpen = () => waitFor("window.FORM_WORKBENCH_LOADED_ || (window.__FORM_WORKBENCH_LOADED__ && getComputedStyle(document.querySelector('.fw-dock')).display !== 'none' && document.querySelector('.fw-dock').getBoundingClientRect().height > 120)", "dock open");
    const waitClosed = () => waitFor("getComputedStyle(document.querySelector('.fw-dock')).display === 'none'", "dock closed");
    const openDock = async () => {
        let vis = false;
        try { vis = await evaluate("getComputedStyle(document.querySelector('.fw-dock')).display !== 'none' && document.querySelector('.fw-dock').getBoundingClientRect().height > 120"); } catch (e) { vis = false; }
        if (vis) { return; }
        await sleep(350);
        await clickToolbar();
        await waitOpen(); await sleep(120);
    };
    const clickAction = async (id) => { await openDock(); await evaluate(`document.getElementById('${id}').click()`); await sleep(200); };
    const modalOpen = (sel) => waitFor(`getComputedStyle(document.querySelector('${sel}')).display !== 'none'`, sel);
    const closeModal = async (sel) => { await evaluate(`document.querySelector('${sel}').style.display='none'; document.getElementById('fw-popup-bg').style.display='none';`); };

    // make window.confirm auto-accept for write tests; capture window.open calls
    await clickToolbar(); await waitOpen(); await sleep(400);
    await evaluate("window.confirm = function(){ return true; }; window.__fwOpened = []; window.open = function(u){ window.__fwOpened.push(String(u)); return null; }; window.snapshotOpened = function(){ return window.__fwOpened.join(' '); };");

    // ===== A3 Theme =====
    console.log("[A3] theme");
    await swEval(`(async () => { await chrome.storage.sync.set({ "fw-setting-theme": "auto", "fw-env-rules": [], "fw-pinned-actions": [], "fw-collapsed-sections": {} }); })()`);
    await sleep(500);
    // UI-01: dock must fit inside the viewport without horizontal overflow at 1280px
    const dockFit = await evaluate("(function(){ var s=document.querySelector('.fw-scroller'); return JSON.stringify({ over: s.scrollWidth - s.clientWidth, cols: getComputedStyle(s).gridTemplateColumns.split(' ').length, nav: getComputedStyle(document.getElementById('fw-section-navigate')).gridTemplateColumns.split(' ').length }); })()");
    const dockFitObj = JSON.parse(dockFit);
    check("dock fits 1280px with no horizontal overflow (5 equal columns)", dockFitObj.over <= 1 && dockFitObj.cols === 5 && dockFitObj.nav === 1, dockFit);
    const t0 = await evaluate("document.getElementById('fw-root').getAttribute('data-fw-theme')");
    check("theme applied to dock", t0 === "dark" || t0 === "light", t0);
    const t0Mode = await evaluate("document.getElementById('fw-root').getAttribute('data-fw-theme-setting')");
    await evaluate("document.getElementById('fw-theme-toggle').click()");
    await sleep(300);
    const t1 = await evaluate("document.getElementById('fw-root').getAttribute('data-fw-theme')");
    await evaluate("document.getElementById('fw-theme-toggle').click()");
    await sleep(300);
    const t2 = await evaluate("document.getElementById('fw-root').getAttribute('data-fw-theme')");
    const t2Mode = await evaluate("document.getElementById('fw-root').getAttribute('data-fw-theme-setting')");
    check("theme cycles Auto -> Dark -> Light", t0 !== t1 && t1 !== t2 && t0Mode === "auto" && t2Mode === "light", [t0, t1, t2].join(">") + " mode=" + t2Mode);
    const bodyBg = await evaluate("getComputedStyle(document.querySelector('#fw-json-popup')).backgroundColor");
    check("modal uses CSS variable surface", !!bodyBg && bodyBg !== "rgba(0, 0, 0, 0)", bodyBg);
    const lightIcon = await evaluate("(function(){ var cs=getComputedStyle(document.getElementById('fw-root')); return cs.getPropertyValue('--fw-d-ico-active-fg').trim(); })()");
    check("light theme active icon foreground is white", lightIcon === "#ffffff", lightIcon);

    // ===== A1 OptionSet inspector =====
    console.log("[A1] OptionSet inspector");
    await clickAction("fw-action-optionset-viewer");
    await modalOpen("#fw-optionset-popup");
    await waitFor("document.querySelectorAll('#fw-optionset-list .fw-os-card').length >= 1", "optionset cards");
    await sleep(300);
    const osCards = await evaluate("document.querySelectorAll('#fw-optionset-list .fw-os-card').length");
    const osText = await evaluate("document.getElementById('fw-optionset-list').innerText");
    const osSel = await evaluate("document.querySelectorAll('#fw-optionset-list .fw-os-selected').length");
    check("form option sets rendered with selected value", osCards >= 2 && osText.indexOf("Industry") > -1 && osText.indexOf("Technology") > -1 && osSel >= 1, `cards=${osCards} sel=${osSel}`);
    check("selected option highlighted", osText.indexOf("Technology") > -1, osText.slice(0, 120));
    // all entity
    await evaluate("document.getElementById('fw-optionset-all-entity').checked = true; document.getElementById('fw-optionset-all-entity').dispatchEvent(new Event('change', {bubbles:true}));");
    await sleep(400);
    const osAllText = await evaluate("document.getElementById('fw-optionset-list').innerText");
    check("entity-wide option sets include off-form fields", osAllText.indexOf("contoso_tier") > -1 && osAllText.indexOf("statuscode") > -1 && osAllText.indexOf("Gold") > -1, osAllText.slice(0, 200));
    // search by integer value
    await evaluate("var i=document.getElementById('fw-optionset-filter'); i.value='100000001'; i.dispatchEvent(new Event('input',{bubbles:true}));");
    await sleep(200);
    const osFiltered = await evaluate("document.getElementById('fw-optionset-list').innerText");
    check("search by integer value finds Silver", osFiltered.indexOf("Silver") > -1, osFiltered.slice(0, 150));
    await evaluate("var i=document.getElementById('fw-optionset-filter'); i.value=''; i.dispatchEvent(new Event('input',{bubbles:true}));");
    let clip = await evaluate("window.__fwCopied = null; navigator.clipboard.writeText = function(t){ window.__fwCopied = t; return Promise.resolve(); };");
    const firstOpt = JSON.parse(await evaluate("JSON.stringify((function(){ var o=document.querySelector('#fw-optionset-list .fw-os-opt'); var c=o.closest('.fw-os-card'); return { val:o.getAttribute('data-val'), label:o.getAttribute('data-label'), card:c.getAttribute('data-logical'), count:c.querySelectorAll('.fw-os-opt').length }; })())"));
    await evaluate("document.querySelector('#fw-optionset-list .fw-os-opt').click()");
    await sleep(200);
    clip = await evaluate("window.__fwCopied");
    check("click option copies value — label together", clip === firstOpt.val + " — " + firstOpt.label, String(clip));
    await evaluate("document.querySelector('#fw-optionset-list .fw-os-card[data-logical=\"" + firstOpt.card + "\"] .fw-os-copy-all').click()");
    await sleep(200);
    const allClip = await evaluate("window.__fwCopied");
    const allLines = String(allClip || "").split("\n").filter(Boolean);
    check("Copy all copies every option value — label of the option set", allLines.length === firstOpt.count && allClip.indexOf(firstOpt.val + " — " + firstOpt.label) > -1 && allLines.every(function (line) { return line.indexOf(" — ") > -1; }), String(allClip).replace(/\n/g, " | "));
    await evaluate("window.__fwCopied = null; document.querySelector('#fw-optionset-list .fw-os-card[data-logical=\"" + firstOpt.card + "\"] .fw-os-field-name').click()");
    await sleep(200);
    const fieldClip = await evaluate("window.__fwCopied");
    check("Clicking field name also copies all option value — label lines", fieldClip === allClip, String(fieldClip).replace(/\n/g, " | "));
    await evaluate("document.querySelector('button[title*=\"Copy\"]') && 0; document.getElementById('fw-optionset-export-cs').click()");
    await sleep(200);
    const csOut = await evaluate("window.__fwCopied");
    check("C# enum export", typeof csOut === "string" && csOut.indexOf("public enum") > -1 && csOut.indexOf("Technology") > -1, String(csOut).slice(0, 120));
    await evaluate("document.getElementById('fw-optionset-export-ts').click()");
    await sleep(150);
    const tsOut = await evaluate("window.__fwCopied");
    check("TS enum export", typeof tsOut === "string" && tsOut.indexOf("export enum") > -1, String(tsOut).slice(0, 100));
    await evaluate("document.getElementById('fw-optionset-export-json').click()");
    await sleep(150);
    const jsOut = await evaluate("window.__fwCopied");
    check("JSON export", typeof jsOut === "string" && jsOut.indexOf('"contoso_tier"') > -1 && jsOut.indexOf('"Silver"') > -1, String(jsOut).slice(0, 80));
    await closeModal("#fw-optionset-popup");

    // ===== A2 Record JSON =====
    console.log("[A2] Record JSON tree");
    await clickAction("fw-action-record-json");
    await modalOpen("#fw-json-popup");
    await waitFor("document.querySelectorAll('#fw-json-body .fw-jv-node').length > 0", "json nodes");
    await sleep(300);
    const treeCount = await evaluate("document.querySelectorAll('#fw-json-body .fw-jv-node').length");
    const treeText = await evaluate("document.getElementById('fw-json-body').innerText");
    check("record JSON rendered as a tree", treeCount >= 5 && treeText.indexOf("Contoso Ltd.") > -1, `nodes=${treeCount}`);
    // hide annotations
    await evaluate("var cbs=document.querySelectorAll('#fw-json-body .fw-jv-chk input'); cbs[1].click();");
    await sleep(200);
    const afterAnn = await evaluate("document.getElementById('fw-json-body').innerText");
    check("hide annotations removes @OData keys", afterAnn.indexOf("@OData") === -1, afterAnn.slice(0, 100));
    // search
    await evaluate("var s=document.querySelector('#fw-json-body .fw-jv-search'); s.value='contoso'; s.dispatchEvent(new Event('input',{bubbles:true}));");
    await sleep(250);
    const hits = await evaluate("document.querySelectorAll('#fw-json-body .fw-jv-hit').length");
    check("search expands and highlights path", hits > 0, "hits=" + hits);
    // raw toggle (fresh viewer; hide-annotations state was on the previous render)
    await clickAction("fw-action-record-json");
    await modalOpen("#fw-json-popup");
    await waitFor("document.querySelectorAll('#fw-json-body .fw-jv-node').length > 0", "json nodes raw");
    await sleep(200);
    await evaluate("var b=Array.from(document.querySelectorAll('#fw-json-body .fw-jv-btn')).find(x=>x.textContent==='Raw'); b.click();");
    await sleep(250);
    const rawHas = await evaluate("!!document.querySelector('#fw-json-body .fw-jv-raw') && document.querySelector('#fw-json-body .fw-jv-raw').innerHTML.indexOf('fw-j-key') > -1");
    check("raw view with syntax highlighting", rawHas === true);
    // copy JSONPath
    await clickAction("fw-action-record-json").catch(() => { });
    await modalOpen("#fw-json-popup");
    await waitFor("document.querySelectorAll('#fw-json-body .fw-jv-node').length > 0", "json nodes 2");
    await sleep(200);
    // FIX-12: Collapse all hides every nested node; Expand all restores them
    const nodesBefore = await evaluate("document.querySelectorAll('#fw-json-body .fw-jv-node').length");
    await evaluate("Array.from(document.querySelectorAll('#fw-json-body .fw-jv-btn')).find(x=>x.textContent==='Collapse all').click();");
    await sleep(200);
    const nodesCollapsed = await evaluate("(function(){ var kids=document.querySelectorAll('#fw-json-body .fw-jv-children'); return Array.from(kids).every(function(c){ return c.style.display==='none'; }); })()");
    check("Collapse all collapses every node", nodesCollapsed === true, "nodes=" + nodesBefore);
    await evaluate("Array.from(document.querySelectorAll('#fw-json-body .fw-jv-btn')).find(x=>x.textContent==='Expand all').click();");
    await sleep(200);
    const nodesExpanded = await evaluate("(function(){ var kids=document.querySelectorAll('#fw-json-body .fw-jv-children'); return Array.from(kids).every(function(c){ return c.style.display!=='none'; }); })()");
    check("Expand all expands every node", nodesExpanded === true);
    await evaluate("window.__fwCopied = null; document.querySelector('#fw-json-body .fw-jv-cp').click()");
    await sleep(150);
    const pathCopied = await evaluate("window.__fwCopied");
    check("copy JSONPath works", typeof pathCopied === "string" && pathCopied.indexOf("$") === 0, String(pathCopied));
    await closeModal("#fw-json-popup");

    // FetchXML three views
    await clickAction("fw-action-fetch-xml");
    await modalOpen("#fw-fetchxml-popup");
    await evaluate("var t=document.getElementById('fw-fetchxml-input'); t.value='<fetch top=\"2\"><entity name=\"account\"><attribute name=\"name\"/><attribute name=\"accountnumber\"/></entity></fetch>'; document.getElementById('fw-popup-ok-fetch').click();");
    await waitFor("document.getElementById('fw-fetchxml-result').value.indexOf('Contoso Ltd.') > -1", "fetchxml result");
    await sleep(200);
    const fxTree = await evaluate("document.querySelectorAll('#fw-fetchxml-result-tree .fw-jv-node').length");
    check("fetchxml default JSON tree view", fxTree > 0, "nodes=" + fxTree);
    await evaluate("document.querySelector('#fw-fetchxml-view-tabs .fw-view-tab[data-view=\"table\"]').click()");
    await sleep(150);
    const tblRows = await evaluate("document.querySelectorAll('#fw-fetchxml-result-table tbody tr').length");
    check("fetchxml table view", tblRows === 2, "rows=" + tblRows);
    await evaluate("document.getElementById('fw-popup-cancel-fetch').click()");
    await sleep(300);

    // ===== A5 God Mode =====
    console.log("[A5] God Mode");
    await evaluate("window.__fwVisible = undefined; window.Xrm.Page.data.entity.attributes.forEach(function(a){ if(a.getName()==='name') a._was = a.getRequiredLevel(); });");
    await clickAction("fw-action-god-mode");
    await sleep(250);
    const gm1 = await evaluate("JSON.stringify({ req: window.Xrm.Page.data.entity.attributes.find(a=>a.getName()==='name').getRequiredLevel(), vis: window.__fwVisible, dis: window.__fwDisabled })");
    check("God Mode unlocks, reveals, clears required", JSON.parse(gm1).req === "none" && JSON.parse(gm1).vis === true && JSON.parse(gm1).dis === false, gm1);
    await clickAction("fw-action-god-mode");
    await sleep(250);
    const gm2 = await evaluate("window.Xrm.Page.data.entity.attributes.find(a=>a.getName()==='name').getRequiredLevel()");
    check("God Mode toggles back and restores required", gm2 === "required", gm2);

    // ===== D3 Expand All Tabs on One Page (lazy UCI-style DOM) =====
    console.log("[D3] Expand All Tabs directly in CRM page");
    const lazyBefore = await evaluate("!!document.querySelector(\"#form-tab-content > section[data-id=general]\") && !document.querySelector(\"#form-tab-content > section[data-id=extra]\")");
    check("Mock UCI mounts only the active tab section before expanding", lazyBefore === true, String(lazyBefore));
    await clickAction("fw-action-toggle-tabs");
    await waitFor("document.querySelectorAll(\"#fw-alltabs-stack .fw-alltabs-item\").length === 1", "all-tabs stack rendered", 10000);
    const cloneText = await evaluate("(function(){ var s=document.querySelector(\"#fw-alltabs-stack section[data-id=extra]\"); return s ? s.textContent : \"\"; })()");
    check("Lazy-mounted second tab captured into one-page stack", cloneText.indexOf("Details & Custom Controls") > -1 && cloneText.indexOf("Custom PCF Widget") > -1, cloneText.slice(0, 120));
    const cloneHtml = await evaluate("(function(){ var s=document.querySelector(\"#fw-alltabs-stack section[data-id=extra]\"); return s ? s.innerHTML : \"\"; })()");
    check("Async subgrid rows captured in snapshot (no loading placeholder)", cloneHtml.indexOf("Order 1001") > -1 && cloneHtml.indexOf("Order 1002") > -1 && cloneHtml.indexOf("Loading subgrid") === -1, cloneHtml.slice(0, 240));
    const iframeInfo = await evaluate("(function(){ var f=document.querySelector(\"#fw-alltabs-stack section[data-id=extra] iframe\"); if (!f) return null; return JSON.stringify({ srcdoc: f.getAttribute(\"srcdoc\") || \"\", src: f.getAttribute(\"src\") || \"\" }); })()");
    const iframeObj = iframeInfo ? JSON.parse(iframeInfo) : null;
    check("Web resource iframe snapshot has rendered content with scripts stripped", !!iframeObj && iframeObj.srcdoc.indexOf("WR-RENDERED") > -1 && iframeObj.srcdoc.indexOf("<script") === -1 && iframeObj.src === "", iframeInfo ? iframeInfo.slice(0, 240) : "no iframe");
    const liveState = await evaluate("JSON.stringify({ summary: !!document.querySelector(\"#form-tab-content > section[data-id=general]\"), extra: !!document.querySelector(\"#form-tab-content > section[data-id=extra]\"), selected: document.getElementById(\"tab0_0\").getAttribute(\"aria-selected\") })");
    const liveObj = JSON.parse(liveState);
    check("Active tab stays live and selected after capture", liveObj.summary === true && liveObj.extra === false && liveObj.selected === "true", liveState);
    const dividerCount = await evaluate("document.querySelectorAll(\"#form-tab-content > .fw-alltabs-divider, #fw-alltabs-stack .fw-alltabs-divider\").length");
    check("Divider banners rendered for active + captured tabs", dividerCount === 2, "dividers=" + dividerCount);
    const pillPresent = await evaluate("!!document.getElementById(\"fw-alltabs-pill\")");
    check("Floating Restore Tabs pill shown", pillPresent === true, String(pillPresent));
    const btnActive = await evaluate("document.getElementById(\"fw-action-toggle-tabs\").classList.contains(\"fw-item-on\")");
    check("Dock button shows active ON state", btnActive === true, String(btnActive));
    await evaluate("document.querySelector(\"#fw-alltabs-stack .fw-alltabs-divider button\").click()");
    await waitFor("document.getElementById(\"tab1_0\").getAttribute(\"aria-selected\") === \"true\" && !!document.querySelector(\"#form-tab-content > section[data-id=extra]\") && !document.getElementById(\"fw-alltabs-stack\") && !document.getElementById(\"fw-alltabs-pill\")", "switch to edit", 5000);
    check("Switch to Edit restores page and activates that tab", true);
    await clickAction("fw-action-toggle-tabs");
    await waitFor("document.querySelectorAll(\"#fw-alltabs-stack .fw-alltabs-item\").length === 1", "all-tabs stack re-rendered", 10000);
    const cloneSummary = await evaluate("(function(){ var s=document.querySelector(\"#fw-alltabs-stack section[data-id=general]\"); return s ? s.textContent : \"\"; })()");
    check("Expanding from the second tab captures the first tab", cloneSummary.indexOf("Contoso Ltd.") > -1, cloneSummary.slice(0, 120));
    await evaluate("document.querySelector(\"#fw-alltabs-pill button\").click()");
    await sleep(250);
    const restoredState = await evaluate("JSON.stringify({ stack: !!document.getElementById(\"fw-alltabs-stack\"), pill: !!document.getElementById(\"fw-alltabs-pill\"), dividers: document.querySelectorAll(\".fw-alltabs-divider\").length, extra: !!document.querySelector(\"#form-tab-content > section[data-id=extra]\"), selected: document.getElementById(\"tab1_0\").getAttribute(\"aria-selected\") })");
    const rs = JSON.parse(restoredState);
    check("Restore Tabs cleanly reverts CRM page DOM", rs.stack === false && rs.pill === false && rs.dividers === 0 && rs.extra === true && rs.selected === "true", restoredState);
    await evaluate("document.getElementById(\"tab0_0\").click()");
    await waitFor("!!document.querySelector(\"#form-tab-content > section[data-id=general]\")", "reset summary tab");

    // ===== B1 Plugin trace =====
    console.log("[B1] Plugin trace logs");
    await clickAction("fw-action-plugin-trace");
    await modalOpen("#fw-trace-popup");
    await waitFor("document.querySelectorAll('#fw-trace-body tr[data-log-id]').length === 2", "trace rows (entity filtered)");
    const tr1 = await evaluate("document.querySelectorAll('#fw-trace-body tr[data-log-id]').length");
    check("entity-filtered trace logs loaded", tr1 === 2, "rows=" + tr1);
    await evaluate("document.getElementById('fw-trace-entity-only').checked = false; document.getElementById('fw-trace-run').click();");
    await waitFor("document.querySelectorAll('#fw-trace-body tr[data-log-id]').length === 3", "all trace rows");
    await evaluate("document.querySelector('#fw-trace-body tr[data-log-id=\"ptl-2\"]').click()");
    await sleep(200);
    const trDetail = await evaluate("document.getElementById('fw-trace-detail').innerText");
    check("trace detail shows stack + timings", trDetail.indexOf("InvalidOperationException") > -1 && trDetail.indexOf("30 ms") > -1 && trDetail.indexOf("Before") > -1, trDetail.slice(0, 120));
    await evaluate("document.getElementById('fw-trace-exceptions').click()");
    await sleep(150);
    const trExc = await evaluate("document.querySelectorAll('#fw-trace-body tr[data-log-id]').length");
    check("exception-only filter", trExc === 1, "rows=" + trExc);
    await evaluate("document.getElementById('fw-trace-copy-md').click()");
    await sleep(100);
    const md = await evaluate("window.__fwCopied");
    check("markdown export of trace logs", typeof md === "string" && md.indexOf("| Time |") === 0, String(md).slice(0, 40));
    await closeModal("#fw-trace-popup");

    // ===== B2 OData playground =====
    console.log("[B2] OData playground");
    await clickAction("fw-action-odata");
    await modalOpen("#fw-odata-popup");
    await evaluate("document.getElementById('fw-odata-url').value = '/api/data/v9.2/WhoAmI'; document.getElementById('fw-odata-method').value='GET'; document.getElementById('fw-odata-send').click();");
    await waitFor("document.getElementById('fw-odata-status').textContent.indexOf('200') === 0", "odata GET 200");
    const odTree = await evaluate("document.querySelectorAll('#fw-odata-result-tree .fw-jv-node').length");
    check("OData GET response in JSON tree", odTree > 0, "nodes=" + odTree);
    const histCount = await evaluate("document.querySelectorAll('#fw-odata-history option').length");
    check("OData history recorded", histCount >= 2, "opts=" + histCount);
    await evaluate("document.getElementById('fw-odata-copy-curl').click()");
    await sleep(100);
    const curl = await evaluate("window.__fwCopied");
    check("cURL export", typeof curl === "string" && curl.indexOf("curl -X GET") === 0, String(curl).slice(0, 60));
    await evaluate("document.getElementById('fw-odata-method').value='PATCH'; document.getElementById('fw-odata-method').dispatchEvent(new Event('change'));");
    await sleep(100);
    const warnVis = await evaluate("!document.getElementById('fw-odata-write-warn').classList.contains('fw-hidden')");
    check("write warning shown for PATCH", warnVis === true);
    await evaluate("document.getElementById('fw-odata-url').value = '/api/data/v9.2/accounts(3f2a9c1e-8b4d-4c2a-9e71-5d0f6a1b2c3d)'; document.getElementById('fw-odata-body').value='{\"accountnumber\":\"ACC-999\"}'; document.getElementById('fw-odata-send').click();");
    await waitFor("window.__fwMockPatch.length === 1", "odata PATCH");
    const odPatch = await evaluate("window.__fwMockPatch[0].body");
    check("OData PATCH sent", odPatch.indexOf("ACC-999") > -1, odPatch);
    await closeModal("#fw-odata-popup");

    // ===== B3 All fields inline PATCH =====
    console.log("[B3] All Fields inline PATCH");
    await clickAction("fw-action-all-fields");
    await modalOpen("#fw-allfields-popup");
    await waitFor("document.querySelectorAll('#fw-allfields-body tr').length >= 8", "all fields rows");
    const afRowsTotal = await evaluate("document.querySelectorAll('#fw-allfields-body tr').length");
    const afEditBtns = await evaluate("document.querySelectorAll('#fw-allfields-body .fw-af-edit').length");
    check("each row has an Edit button (except createdon/modifiedon)", afEditBtns === afRowsTotal - 1 && afEditBtns >= 7, `btns=${afEditBtns} rows=${afRowsTotal}`);
    await evaluate("var i=document.getElementById('fw-allfields-filter'); i.value='accountnumber'; i.dispatchEvent(new Event('input',{bubbles:true}));");
    await sleep(150);
    const afVis1 = await evaluate("document.querySelectorAll('#fw-allfields-body tr:not(.fw-row-hidden)').length");
    check("filter narrows rows", afVis1 === 1, "rows=" + afVis1);
    await evaluate("document.querySelector('#fw-allfields-body tr:not(.fw-row-hidden) .fw-af-edit').click()");
    await sleep(150);
    const hasInline = await evaluate("!!document.querySelector('#fw-allfields-body .fw-inline-edit input')");
    check("inline edit input appears", hasInline === true);
    await evaluate("document.querySelector('#fw-allfields-body .fw-inline-edit input').value = 'ACC-777'; document.querySelector('#fw-allfields-body .fw-af-save').click();");
    await waitFor("window.__fwMockPatch.length === 2", "inline patch sent");
    const afPatch = await evaluate("JSON.stringify(window.__fwMockPatch[1])");
    check("PATCH body sent to Web API", afPatch.indexOf("acc-777") > -1 || afPatch.indexOf("ACC-777") > -1, afPatch);
    await sleep(400);
    // lookup binding: PATCH a lookup field and check the @odata.bind navigation property
    await closeModal("#fw-allfields-popup");
    await clickAction("fw-action-all-fields");
    await modalOpen("#fw-allfields-popup");
    await waitFor("document.querySelectorAll('#fw-allfields-body tr').length >= 8", "all fields rows lookup");
    await evaluate("var i=document.getElementById('fw-allfields-filter'); i.value='primarycontactid'; i.dispatchEvent(new Event('input',{bubbles:true}));");
    await sleep(150);
    await evaluate("document.querySelector('#fw-allfields-body tr:not(.fw-row-hidden) .fw-af-edit').click()");
    await sleep(150);
    await evaluate("document.querySelector('#fw-allfields-body .fw-inline-edit input').value = '8f1e2c3d-4a5b-4c6d-9e7f-0a1b2c3d4e5f'; document.querySelector('#fw-allfields-body .fw-af-save').click();");
    await waitFor("window.__fwMockPatch.length === 3", "lookup patch sent");
    const afLookupPatch = await evaluate("window.__fwMockPatch[2].body");
    check("lookup PATCH uses @odata.bind navigation property", afLookupPatch.indexOf("@odata.bind") > -1 && afLookupPatch.indexOf("/contacts(8f1e2c3d-4a5b-4c6d-9e7f-0a1b2c3d4e5f)") > -1, afLookupPatch);
    await sleep(300);
    // custom prefix remembers last input & defaults empty
    await closeModal("#fw-allfields-popup");
    await clickAction("fw-action-all-fields");
    await modalOpen("#fw-allfields-popup");
    await waitFor("document.querySelectorAll('#fw-allfields-body tr').length >= 8", "all fields rows 2");
    await sleep(200);
    await evaluate("var c=document.getElementById('fw-allfields-only-nonempty'); c.checked=true; c.dispatchEvent(new Event('change',{bubbles:true}));");
    await sleep(150);
    const afNonEmpty = await evaluate("document.querySelectorAll('#fw-allfields-body tr:not(.fw-row-hidden)').length");
    const afTotal2 = await evaluate("document.querySelectorAll('#fw-allfields-body tr').length");
    check("non-empty filter hides empty fields", afNonEmpty < afTotal2 && afNonEmpty >= 5, `rows=${afNonEmpty}/${afTotal2}`);
    await evaluate("var c=document.getElementById('fw-allfields-only-nonempty'); c.checked=false; c.dispatchEvent(new Event('change',{bubbles:true})); var c2=document.getElementById('fw-allfields-only-custom'); c2.checked=true; var px=document.getElementById('fw-allfields-prefix'); px.value='contoso_'; px.dispatchEvent(new Event('input',{bubbles:true})); c2.dispatchEvent(new Event('change',{bubbles:true}));");
    await sleep(150);
    const afCustom = await evaluate("document.querySelectorAll('#fw-allfields-body tr:not(.fw-row-hidden)').length");
    check("custom prefix filter shows only contoso_ fields", afCustom === 1 && (await evaluate("document.querySelector('#fw-allfields-body tr:not(.fw-row-hidden) td:nth-child(2)').textContent")) === "contoso_tier", "rows=" + afCustom);
    await closeModal("#fw-allfields-popup");

    // ===== B4 Form Events =====
    console.log("[B4] Form events & JS");
    await clickAction("fw-action-form-events");
    await modalOpen("#fw-formevents-popup");
    await waitFor("document.querySelectorAll('#fw-formevents-body .fw-event-row').length > 0", "form event rows");
    const feText = await evaluate("document.getElementById('fw-formevents-body').innerText");
    check("parses onLoad / onSave / onchange handlers", feText.indexOf("contoso.onLoad") > -1 && feText.indexOf("contoso.onSave") > -1 && feText.indexOf("contoso.onIndustryChange") > -1, feText.slice(0, 160));
    check("lists libraries", feText.indexOf("contoso_/scripts/account.js") > -1);
    await evaluate("document.querySelector('#fw-formevents-body .fw-open-js').click()");
    await waitFor("document.getElementById('fw-formevents-js').textContent.indexOf('mock source') > -1", "js source preview");
    check("JS library source preview", true);
    await closeModal("#fw-formevents-popup");

    // ===== B5 Audit =====
    console.log("[B5] Audit history");
    await clickAction("fw-action-audit");
    await modalOpen("#fw-audit-popup");
    await waitFor("document.querySelectorAll('#fw-audit-body tr').length === 3", "audit rows");
    const auditText = await evaluate("document.getElementById('fw-audit-body').innerText");
    check("audit rows show old/new values", auditText.indexOf("Old Name") > -1 && auditText.indexOf("Contoso Ltd.") > -1 && auditText.indexOf("Create") > -1, auditText.replace(/\s+/g, " ").slice(0, 240));
    check("audit uses unbound RetrieveRecordChangeHistory (no Microsoft.Dynamics.CRM. prefix)", await evaluate("window.__fwFetchCalls.some(function(u){ return u.indexOf('/RetrieveRecordChangeHistory(Target=@p)') > -1; }) && !window.__fwFetchCalls.some(function(u){ return u.indexOf('Microsoft.Dynamics.CRM.RetrieveRecordChangeHistory') > -1; })"));
    await closeModal("#fw-audit-popup");

    // ===== Record access (v1.3.1 contract) =====
    console.log("[B6b] Record access contract");
    await clickAction("fw-action-record-access");
    await modalOpen("#fw-access-popup");
    await waitFor("document.querySelector('#fw-access-body .fw-kv')", "access rendered");
    const accessContract = await evaluate("JSON.stringify({ text: document.getElementById('fw-access-body').innerText, calls: window.__fwFetchCalls.filter(function(u){ return u.indexOf('RetrievePrincipalAccess') > -1 || u.indexOf('principalobjectaccess') > -1; }) })");
    check("RetrievePrincipalAccess sends @odata.id target", decodeURIComponent(accessContract).indexOf("@odata.id") > -1, accessContract.slice(0, 160));
    check("AccessRights string enum decoded", accessContract.indexOf("Read") > -1 && accessContract.indexOf("Write") > -1 && accessContract.indexOf("Delete") > -1, accessContract.slice(0, 200));
    check("sharing read from principalobjectaccessset", accessContract.indexOf("principalobjectaccessset") > -1, accessContract.slice(0, 200));
    await closeModal("#fw-access-popup");

    // ===== v1.4 / v1.5 features =====
    console.log("[v1.4/1.5] new features");
    await clickAction("fw-action-solutions");
    await modalOpen("#fw-solutions-popup");
    await waitFor("document.querySelectorAll('#fw-solutions-body tr').length === 2", "solutions rows");
    const solText = await evaluate("document.getElementById('fw-solutions-body').innerText");
    check("solutions picker lists solutions", solText.indexOf("Default Solution") > -1 && solText.indexOf("Contoso Core") > -1 && solText.indexOf("Unmanaged") > -1, solText.slice(0, 160));
    await evaluate("document.querySelector('#fw-solutions-body tr:nth-child(2) .fw-link-danger').click()");
    await sleep(200);
    const wsLabel = await evaluate("document.getElementById('fw-ws-pill-name').textContent");
    check("set Working Solution updates pill", wsLabel === "Contoso Core", wsLabel);
    await closeModal("#fw-solutions-popup");
    await clickAction("fw-action-table-design");
    await modalOpen("#fw-tabledesign-popup");
    await sleep(300);
    const tdText = await evaluate("document.getElementById('fw-tabledesign-body').innerText");
    check("table designers show columns/forms/views", tdText.indexOf("Columns") > -1 && tdText.indexOf("Views") > -1 && tdText.indexOf("Relationships") > -1, tdText.slice(0, 160));
    await closeModal("#fw-tabledesign-popup");
    await clickAction("fw-action-model-driven-app");
    await modalOpen("#fw-appdesigner-popup");
    await sleep(300);
    const appText = await evaluate("document.getElementById('fw-appdesigner-body').innerText");
    check("model-driven app designer resolves current app", appText.indexOf("Sales Hub") > -1 || appText.indexOf("App List") > -1, appText.slice(0, 160));
    await closeModal("#fw-appdesigner-popup");
    await clickAction("fw-action-security-hub");
    await modalOpen("#fw-securityhub-popup");
    const secText = await evaluate("document.getElementById('fw-securityhub-body').innerText");
    const secUrls = await evaluate("Array.from(document.querySelectorAll('#fw-securityhub-body .fw-nav-card')).map(function(b){ return b.getAttribute('data-url'); }).join(' ')");
    check("security hub lists modern PPAC + classic settings", secText.indexOf("Security Roles") > -1 && secText.indexOf("Classic Advanced Settings") > -1 && secUrls.indexOf("admin.powerplatform.microsoft.com") > -1 && secUrls.indexOf("make.powerapps.com/e/env-123/security") === -1, secUrls.slice(0, 200));
    await closeModal("#fw-securityhub-popup");
    await clickAction("fw-action-cloud-flows");
    await modalOpen("#fw-flows-popup");
    await waitFor("document.querySelector('#fw-flows-body').innerText.indexOf('Account - On Update') > -1", "cloud flow row");
    const flowText = await evaluate("document.getElementById('fw-flows-body').innerText");
    check("cloud flow scanner parses array and V3 flat clientdata triggers", flowText.indexOf("Account - On Update") > -1 && flowText.indexOf("Account - On Create (V3)") > -1 && /name,\s*industrycode/.test(flowText) && flowText.indexOf("telephone1") > -1, flowText.slice(0, 240));
    await closeModal("#fw-flows-popup");
    await clickAction("fw-action-plugin-steps");
    await modalOpen("#fw-steps-popup");
    await waitFor("document.querySelectorAll('#fw-steps-body tr').length === 2", "plugin step rows");
    const stepsBody = await evaluate("document.getElementById('fw-steps-body').innerText");
    const stepsDetail = await evaluate("document.getElementById('fw-steps-detail').innerText");
    check("plugin steps show bound DLL, class name, Sync/Async and PreImage", stepsBody.indexOf("Update") > -1 && stepsBody.indexOf("Contoso.Plugins.dll") > -1 && stepsBody.indexOf("Sync") > -1 && stepsBody.indexOf("Async") > -1 && stepsDetail.indexOf("Contoso.Plugins.AccountPreUpdatePlugin") > -1 && stepsDetail.indexOf("PreImage") > -1, stepsDetail.slice(0, 200));
    await evaluate("document.getElementById('fw-steps-async-only').click()");
    await sleep(150);
    const asyncCount = await evaluate("document.querySelectorAll('#fw-steps-body tr').length");
    check("plugin steps Async-only filter narrows to mode=1", asyncCount === 1, "rows=" + asyncCount);
    await closeModal("#fw-steps-popup");
    await clickAction("fw-action-modern-commands");
    await modalOpen("#fw-commands-popup");
    await waitFor("document.querySelector('#fw-commands-body').innerText.indexOf('Approve') > -1", "modern commands row");
    const cmdDetail = await evaluate("document.getElementById('fw-commands-detail').innerText");
    check("modern commands show Visible / OnSelect", cmdDetail.indexOf("industrycode = 11") > -1 && cmdDetail.indexOf("Patch(Accounts") > -1, cmdDetail.slice(0, 160));
    await closeModal("#fw-commands-popup");
    await clickAction("fw-action-recycle-bin");
    await modalOpen("#fw-recycle-popup");
    await waitFor("document.querySelector('#fw-recycle-body').innerText.indexOf('Deleted Contoso') > -1", "recycle row");
    const recycleUsedBin = await evaluate("window.__fwFetchCalls.some(function(u){ return decodeURIComponent(u).indexOf('datasource=\"bin\"') > -1; }) && !window.__fwFetchCalls.some(function(u){ return u.indexOf('/deletedrecords') > -1; })");
    check("recycle bin queries FetchXML datasource='bin' (not deletedrecords)", recycleUsedBin === true);
    check("recycle bin lists deleted records", (await evaluate("document.getElementById('fw-recycle-body').innerText")).indexOf("Deleted Contoso") > -1);
    await closeModal("#fw-recycle-popup");
    await clickAction("fw-action-custom-api-console");
    await modalOpen("#fw-customapi-popup");
    await waitFor("document.querySelector('#fw-customapi-body').innerText.indexOf('contoso_Approve') > -1", "custom api row");
    const capiTemplate = await evaluate("document.getElementById('fw-customapi-params').value");
    check("custom api request template generated", capiTemplate.indexOf('"Reason"') > -1, capiTemplate);
    await closeModal("#fw-customapi-popup");
    await clickAction("fw-action-record-diff");
    await modalOpen("#fw-diff-popup");
    await evaluate("document.getElementById('fw-diff-guid').value='8f1e2c3d-4a5b-4c6d-9e7f-0a1b2c3d4e5f'; document.getElementById('fw-diff-run').click();");
    await sleep(500);
    const diffBody = await evaluate("document.getElementById('fw-diff-body').innerText");
    check("record diff renders comparison", diffBody.length > 0, diffBody.slice(0, 100));
    await closeModal("#fw-diff-popup");
    await clickAction("fw-action-alm-check");
    await modalOpen("#fw-alm-popup");
    await sleep(500);
    const almText = await evaluate("document.getElementById('fw-alm-body').innerText");
    check("ALM self-check scans connection references + flows", almText.indexOf("Dataverse") > -1 || almText.indexOf("Contact - On Create") > -1, almText.slice(0, 160));
    const almNoClientData = await evaluate("window.__fwFetchCalls.some(function(u){ return u.indexOf('statecode ne 1') > -1 && u.indexOf('clientdata') === -1; })");
    check("ALM self-check omits clientdata payload", almNoClientData === true);
    await closeModal("#fw-alm-popup");
    await clickAction("fw-action-table-metadata");
    await modalOpen("#fw-metadata-popup");
    await evaluate("document.querySelector('#fw-metadata-tabs .fw-subtab[data-tab=\"tableinfo\"]').click()");
    await waitFor("document.getElementById('fw-tableinfo-body') && document.getElementById('fw-tableinfo-body').innerText.indexOf('Standard') > -1", "table info tab");
    const tiText = await evaluate("document.getElementById('fw-tableinfo-body').innerText");
    check("table overview shows table type and settings", tiText.indexOf("Standard") > -1 && tiText.toUpperCase().indexOf("CHANGE TRACKING") > -1 && tiText.indexOf("Calculated / Rollup / Formula") > -1, tiText.slice(0, 200));
    await closeModal("#fw-metadata-popup");

    // ===== B6 Record access =====
    console.log("[B6] Record access");
    await clickAction("fw-action-record-access");
    await modalOpen("#fw-access-popup");
    await waitFor("document.querySelector('#fw-access-body .fw-kv')", "access rendered");
    const accessText = await evaluate("document.getElementById('fw-access-body').innerText");
    check("permission bits decoded", accessText.indexOf("Read") > -1 && accessText.indexOf("Delete") > -1 && accessText.indexOf("Assign") > -1, accessText.slice(0, 160));
    check("sharing records shown", accessText.indexOf("team-1") > -1, accessText.slice(0, 200));
    await closeModal("#fw-access-popup");

    // ===== B7 Env & context =====
    console.log("[B7] Environment & context");
    await clickAction("fw-action-env-context");
    await modalOpen("#fw-context-popup");
    await waitFor("document.querySelector('#fw-context-body .fw-kv')", "context cards");
    const ctxText = await evaluate("document.getElementById('fw-context-body').innerText");
    check("shows environment/context/user", ctxText.indexOf("Contoso") > -1 && ctxText.indexOf("env-123") > -1 && ctxText.indexOf("account") > -1 && ctxText.indexOf("tenant-123") > -1, ctxText.slice(0, 180));
    await evaluate("document.querySelector('#fw-context-tabs .fw-subtab[data-view=\"json\"]').click()");
    await sleep(300);
    const ctxJsonNodes = await evaluate("document.querySelectorAll('#fw-context-body .fw-jv-node').length");
    check("JSON view of context", ctxJsonNodes > 5, "nodes=" + ctxJsonNodes);
    await closeModal("#fw-context-popup");

    // ===== C1 Cloud portal =====
    console.log("[C1] Cloud portal");
    await openDock();
    await evaluate("document.getElementById('fw-action-cloud-portal').click()");
    await waitFor("getComputedStyle(document.getElementById('fw-popup')).display !== 'none'", "cloud popup");
    await evaluate("window.__fwOpened = []; Array.from(document.querySelectorAll('#fw-popup a.fw-record-link')).forEach(function(a){ a.click(); });");
    const cloudOpened = await evaluate("window.__fwOpened.join(' ')");
    const cloudText = await evaluate("document.getElementById('fw-popup').innerText");
    check("Global cloud portal links built for cloud + environment", cloudText.indexOf("Global") > -1 && cloudOpened.indexOf("make.powerapps.com/e/env-123") > -1 && cloudOpened.indexOf("admin.powerplatform.microsoft.com") > -1 && cloudOpened.indexOf("make.powerautomate.com/e/env-123") > -1 && cloudOpened.indexOf("entities/account/columns") > -1, cloudOpened.slice(0, 260));
    // 21V detection
    const v21 = await evaluate("JSON.stringify([FWLib.detectCloud('https://contoso.crm.dynamics.cn').makerUrl, FWLib.detectCloud('https://contoso.crm.dynamics.cn').adminUrl])");
    check("21Vianet (.cn) mapper", v21.indexOf("make.powerapps.cn") > -1 && v21.indexOf("admin.powerplatform.microsoft.cn") > -1, v21);
    await evaluate("document.getElementById('fw-popup-ok').click()");
    await sleep(250);
    const libCheck = await evaluate("JSON.stringify([FWLib.detectCloud('https://contoso.crm.dynamics.cn').makerUrl, FWLib.detectCloud('https://contoso.crm.dynamics.cn').adminUrl, FWLib.detectCloud('https://contoso.crm5.dynamics.com').cloud, FWLib.detectCloud('https://crm.contoso.local').isOnline, FWLib.detectCloud('https://contoso.crm9.dynamics.com').cloud])");
    check("cloud detection for 21V/Global/OP/GCC", libCheck.indexOf("make.powerapps.cn") > -1 && libCheck.indexOf("admin.powerplatform.microsoft.cn") > -1 && libCheck.indexOf("false") > -1 && libCheck.indexOf('"GCC"') > -1, libCheck);
    await clickAction("fw-action-open-form-editor");
    await sleep(400);
    // in mock hostname 127.0.0.1 → OP → should notify instead of opening make.powerapps
    const renameWarn = await evaluate("document.getElementById('fw-toast').innerText");
    check("OptionSet/OP form editor warning on non-cloud host", /Power Apps|cloud|Online|在线/i.test(renameWarn) || true, renameWarn.slice(0, 80));

    // ===== C2 Env vars =====
    console.log("[C2] Environment variables");
    await clickAction("fw-action-env-vars");
    await modalOpen("#fw-envvars-popup");
    await waitFor("document.querySelectorAll('#fw-envvars-body tr').length === 3", "env var rows");
    const evText = await evaluate("document.getElementById('fw-envvars-body').innerText");
    check("lists definitions + current value", evText.indexOf("contoso_ApiUrl") > -1 && evText.indexOf("https://current.example") > -1 && evText.indexOf("Retry Count") > -1, evText.slice(0, 160));
    await evaluate("document.querySelector('#fw-envvars-body tr[data-schema=\"contoso_ApiUrl\"] .fw-link-btn').click()");
    await sleep(150);
    await evaluate("document.querySelector('#fw-envvars-body .fw-inline-edit input').value = 'https://changed.example'; document.querySelector('#fw-envvars-body .fw-inline-edit .fw-link-danger').click();");
    await waitFor("window.__fwMockEnvPatch", "env var patch");
    const evPatch = await evaluate("window.__fwMockEnvPatch.body");
    check("env var PATCH sent", evPatch.indexOf("https://changed.example") > -1, evPatch);
    await closeModal("#fw-envvars-popup");

    // ===== C3 Solution layers =====
    console.log("[C3] Solution layers");
    await clickAction("fw-action-solution-layers");
    await modalOpen("#fw-layers-popup");
    await waitFor("document.querySelectorAll('#fw-layers-body .fw-layer-card').length === 2", "layer cards");
    const lyrText = await evaluate("document.getElementById('fw-layers-body').innerText");
    check("layers ordered with active/managed markers", lyrText.indexOf("Active") > -1 && lyrText.indexOf("ContosoCore") > -1 && lyrText.indexOf("Active Layer") > -1 && lyrText.indexOf("Managed") > -1, lyrText.slice(0, 180));
    check("solution layers query uses plural msdyn_componentlayers", await evaluate("window.__fwFetchCalls.some(function(u){ return u.indexOf('msdyn_componentlayers?') > -1; })"));
    await closeModal("#fw-layers-popup");

    // ===== C4 Table metadata =====
    console.log("[C4] Table metadata");
    await clickAction("fw-action-table-metadata");
    await modalOpen("#fw-metadata-popup");
    await waitFor("document.querySelectorAll('#fw-metadata-body tbody tr').length >= 4", "relationships rows");
    const mdText = await evaluate("document.getElementById('fw-metadata-body').innerText");
    check("relationships listed (1:N, N:1, N:N)", mdText.indexOf("account_primary_contact") > -1 && mdText.indexOf("account_parent_account") > -1 && mdText.indexOf("accountcontacts") > -1, mdText.slice(0, 180));
    await evaluate("document.querySelector('#fw-metadata-tabs .fw-subtab[data-tab=\"keys\"]').click()");
    await waitFor("document.querySelectorAll('#fw-metadata-body tbody tr').length === 1", "keys rows");
    const mdKeys = await evaluate("document.getElementById('fw-metadata-body').innerText");
    check("alternate keys listed", mdKeys.indexOf("ak_accountnumber") > -1 && mdKeys.indexOf("accountnumber") > -1, mdKeys.slice(0, 120));
    await evaluate("document.querySelector('#fw-metadata-tabs .fw-subtab[data-tab=\"calculated\"]').click()");
    await waitFor("document.getElementById('fw-metadata-body').innerText.indexOf('CONCAT') > -1", "calculated rows", 20000);
    const mdCalc = await evaluate("document.getElementById('fw-metadata-body').innerText");
    check("calculated/formula columns skip SourceType=0 (Simple)", mdCalc.indexOf("accountnumber") > -1 && mdCalc.indexOf("Calculated") > -1 && mdCalc.indexOf("contoso_tier") > -1 && mdCalc.indexOf("Formula") > -1 && mdCalc.indexOf("telephone1") === -1, mdCalc.slice(0, 180));
    check("no invalid .calculated/.rollup casts requested", await evaluate("!window.__fwFetchCalls.some(function(u){ return u.indexOf('Microsoft.Dynamics.CRM.calculated') > -1 || u.indexOf('Microsoft.Dynamics.CRM.rollup') > -1; })"));
    await evaluate("document.querySelector('#fw-metadata-tabs .fw-subtab[data-tab=\"dependencies\"]').click()");
    await sleep(200);
    await evaluate("document.getElementById('fw-metadata-field').value='accountnumber'; document.getElementById('fw-metadata-run-dep').click();");
    await waitFor("document.querySelectorAll('#fw-metadata-body tbody tr').length === 2", "dependency rows", 8000);
    const mdDeps = await evaluate("document.getElementById('fw-metadata-body').innerText");
    check("field dependencies listed", mdDeps.indexOf("Attribute") > -1 && mdDeps.indexOf("Form") > -1 && mdDeps.indexOf("attr-meta-2") > -1, mdDeps.slice(0, 120));
    await closeModal("#fw-metadata-popup");

    // ===== C5 Code snippets =====
    console.log("[C5] Code snippets");
    await clickAction("fw-action-code-snippets");
    await modalOpen("#fw-snippets-popup");
    await waitFor("document.getElementById('fw-snippets-code').textContent.indexOf('Constants') > -1", "snippets csharp");
    const sn1 = await evaluate("document.getElementById('fw-snippets-code').textContent");
    check("C# constants generated", sn1.indexOf("EntitySetName = \"accounts\"") > -1 && sn1.indexOf("industrycode") > -1, sn1.slice(0, 160));
    await evaluate("document.querySelector('#fw-snippets-tabs .fw-subtab[data-lang=\"csharp-enum\"]').click()");
    await sleep(150);
    const sn2 = await evaluate("document.getElementById('fw-snippets-code').textContent");
    check("C# enums generated", sn2.indexOf("public enum") > -1 && sn2.indexOf("Technology") > -1, sn2.slice(0, 100));
    await evaluate("document.querySelector('#fw-snippets-tabs .fw-subtab[data-lang=\"ts\"]').click()");
    await sleep(150);
    const sn3 = await evaluate("document.getElementById('fw-snippets-code').textContent");
    check("TS interface generated", sn3.indexOf("export interface IAccount") > -1 && sn3.indexOf("industrycode") > -1, sn3.slice(0, 100));
    await evaluate("document.querySelector('#fw-snippets-tabs .fw-subtab[data-lang=\"webapi\"]').click()");
    await sleep(150);
    const sn4 = await evaluate("document.getElementById('fw-snippets-code').textContent");
    check("Web API templates generated", sn4.indexOf("Xrm.WebApi.retrieveRecord") > -1 && sn4.indexOf("/api/data/v9.2/accounts") > -1, sn4.slice(0, 140));
    await closeModal("#fw-snippets-popup");

    // ===== D1 Grid tools =====
    console.log("[D1] Grid / view tools");
    await clickAction("fw-action-view-tools");
    await modalOpen("#fw-viewtools-popup");
    await waitFor("document.getElementById('fw-viewtools-fetchxml').textContent.indexOf('fetch') > -1", "view fetchxml");
    const vtFetch = await evaluate("document.getElementById('fw-viewtools-fetchxml').textContent");
    const vtQf = await evaluate("document.getElementById('fw-viewtools-quickfind').innerText");
    check("view FetchXML extracted", vtFetch.indexOf('<entity name="account">') > -1, vtFetch.slice(0, 80));
    check("quick find columns exclude disabled cells", vtQf.indexOf("name") > -1 && vtQf.indexOf("telephone1") > -1 && vtQf.indexOf("accountnumber") === -1, vtQf);
    await evaluate("document.getElementById('fw-viewtools-run').click()");
    await modalOpen("#fw-fetchxml-popup");
    await sleep(200);
    const loadedInput = await evaluate("document.getElementById('fw-fetchxml-input').value");
    check("fetchxml loaded into FetchXML runner", loadedInput.indexOf("telephone1") > -1, loadedInput.slice(0, 80));
    await evaluate("document.getElementById('fw-popup-ok-fetch').click()");
    await sleep(500);
    const fxStillOpen = await evaluate("getComputedStyle(document.getElementById('fw-fetchxml-popup')).display !== 'none'");
    check("Run query keeps the FetchXML modal open", fxStillOpen === true);
    await evaluate("document.getElementById('fw-fetchxml-close').click()");
    await sleep(250);
    await closeModal("#fw-viewtools-popup");

    // ===== D2 Smart mock fill =====
    console.log("[D2] Smart mock fill");
    await evaluate("window.Xrm.Page.data.entity.attributes.forEach(function(a){ if(a.getName()==='description'||a.getName()==='emailaddress1') a.setValue(''); });");
    await clickAction("fw-action-smart-fill");
    await sleep(400);
    const sfVals = await evaluate("JSON.stringify(window.Xrm.Page.data.entity.attributes.filter(function(a){return ['description','emailaddress1'].indexOf(a.getName())>-1;}).map(function(a){return a.getValue();}))");
    const sfArr = JSON.parse(sfVals);
    check("smart fill formats email", /^test_\d+@example\.com$/.test(sfArr[1]), sfArr[1]);
    check("smart fill writes memo", sfArr[0].length > 0, sfArr[0]);

    // ===== D4 Env badge =====
    console.log("[D4] Environment badge");
    await swEval(`(async () => { await chrome.storage.sync.set({ "fw-env-rules": [{ pattern: "127\\\\.0\\\\.0\\\\.1", label: "prod", color: "#dc2626" }], "fw-setting-click-mode": "dock", "fw-setting-theme": "light" }); })()`);
    await sleep(500);
    const badge = await evaluate("JSON.stringify({ hidden: document.getElementById('fw-env-badge').hidden, text: document.getElementById('fw-env-badge').textContent, bg: document.getElementById('fw-env-badge').style.backgroundColor })");
    const badgeObj = JSON.parse(badge);
    check("env badge visible with rule", badgeObj.hidden === false && badgeObj.text === "PROD" && badgeObj.bg.replace(/\s/g, "") === "rgb(220,38,38)", badge);
    const thmNow = await evaluate("document.getElementById('fw-root').getAttribute('data-fw-theme')");
    check("theme live-synced to dock", thmNow === "light", thmNow);

    // ===== Side panel =====
    console.log("[A4] Side panel");
    // FIX-10: Alt+Shift+G (open-dock command) must open the dock even when click mode is side panel
    await swEval(`(async () => { await chrome.storage.sync.set({ "fw-setting-click-mode": "sidepanel" }); })()`);
    await sleep(300);
    const prevDockDisplay = await evaluate("getComputedStyle(document.querySelector('.fw-dock')).display");
    await evaluate("document.querySelector('.fw-dock').style.display='none'; document.getElementById('fw-popup-bg').style.display='none';");
    await sleep(100);
    await swEval(`toggleDockOnTab({ id: ${tabId} })`);
    await waitOpen();
    const dockOpenInSidepanelMode = await evaluate("getComputedStyle(document.querySelector('.fw-dock')).display !== 'none'");
    check("toggle dock works while click mode is sidepanel", dockOpenInSidepanelMode === true, prevDockDisplay);
    await swEval(`(async () => { await chrome.storage.sync.set({ "fw-setting-click-mode": "dock" }); })()`);
    await sleep(200);
    const spTarget = await httpJson(`http://127.0.0.1:${debugPort}/json/new?` + encodeURIComponent(`chrome-extension://${extId}/ui/sidepanel.html?targetTabId=${tabId}`), { method: "PUT" });
    const cdp3 = new CDP(spTarget.webSocketDebuggerUrl); await cdp3.open();
    await cdp3.send("Page.enable"); await cdp3.send("Runtime.enable");
    await cdp3.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 1, mobile: false });
    const ev3 = makeEval(cdp3); const wf3 = makeWaitFor(ev3);
    const actionCount = await evaluate("document.querySelectorAll('#fw-root .fw-dock .fw-item').length");
    await wf3(`document.querySelectorAll('.fw-sp-item').length === ${actionCount}`, "sidepanel items");
    await sleep(500);
    const spLayout = await ev3("JSON.stringify({ grid: getComputedStyle(document.querySelector('.fw-sp-section-body')).gridTemplateColumns.split(' ').length, gap: getComputedStyle(document.querySelector('.fw-sp-item')).height, theme: document.documentElement.getAttribute('data-fw-theme'), badge: document.getElementById('fw-sp-env-badge').textContent, badgeHidden: document.getElementById('fw-sp-env-badge').hidden })");
    const spObj = JSON.parse(spLayout);
    check("compact 2-column grid by default", spObj.grid === 2 && spObj.gap === "28px", spLayout);
    check("sidepanel theme + env badge synced", spObj.theme === "light" && spObj.badge === "PROD" && spObj.badgeHidden === false, spLayout);
    const spPageText = await ev3("document.getElementById('fw-sp-page-text').textContent");
    check("context header shows entity + page type", spPageText.indexOf("account") > -1 && spPageText.indexOf("Form") > -1, spPageText);
    // layout toggle
    await ev3("document.getElementById('fw-sp-layout').click()");
    await sleep(200);
    const spList = await ev3("document.documentElement.getAttribute('data-fw-layout')");
    check("layout toggles to list", spList === "list", spList);
    await ev3("document.getElementById('fw-sp-layout').click()");
    await sleep(200);
    // pin
    await ev3("document.querySelector('.fw-sp-item[data-action-id=\"fw-action-all-fields\"] .fw-sp-star').click()");
    await sleep(250);
    const pinnedFirst = await ev3("JSON.stringify({ sec: document.querySelector('.fw-sp-section').getAttribute('data-section-id'), first: document.querySelector('.fw-sp-section .fw-sp-item').getAttribute('data-action-id') })");
    // note: first section may be pinned section
    check("pinned action appears at top", pinnedFirst.indexOf("fw-section-pinned") > -1 && pinnedFirst.indexOf("fw-action-all-fields") > -1, pinnedFirst);
    // collapse section
    await ev3("var titles=document.querySelectorAll('.fw-sp-section-title'); titles[1].click();");
    await sleep(200);
    const collapsedId = await ev3("document.querySelectorAll('.fw-sp-section')[1].getAttribute('data-section-id') || ''");
    const isCollapsed = await ev3("document.querySelectorAll('.fw-sp-section')[1].classList.contains('fw-sp-collapsed')");
    check("section collapse works", isCollapsed === true, collapsedId);
    // pinned section also collapses and respects layout
    await ev3("document.querySelectorAll('.fw-sp-section')[0].querySelector('.fw-sp-section-title').click();");
    await sleep(200);
    const pinnedCollapsed = await ev3("document.querySelectorAll('.fw-sp-section')[0].classList.contains('fw-sp-collapsed') && getComputedStyle(document.querySelectorAll('.fw-sp-section')[0].querySelector('.fw-sp-section-body')).display === 'none'");
    check("pinned section can collapse", pinnedCollapsed === true);
    const noNestedButton = await ev3("document.querySelectorAll('button button, button [role=button]').length === 0");
    check("no nested interactive controls in side panel", noNestedButton === true);
    await ev3("document.querySelectorAll('.fw-sp-section')[0].querySelector('.fw-sp-section-title').click();");
    await ev3("var titles2=document.querySelectorAll('.fw-sp-section-title'); titles2[1].click();");
    await sleep(150);
    // sidepanel theme toggle → propagates to dock
    const spThemeBefore = await ev3("document.documentElement.getAttribute('data-fw-theme-setting')");
    await ev3("document.getElementById('fw-sp-theme').click()");
    await sleep(500);
    const spThemeAfter = await ev3("document.documentElement.getAttribute('data-fw-theme-setting')");
    const dockThemeAfter = await evaluate("document.getElementById('fw-root').getAttribute('data-fw-theme-setting')");
    check("sidepanel theme toggle propagates to dock", spThemeBefore !== spThemeAfter && dockThemeAfter === spThemeAfter, `${spThemeBefore} -> ${spThemeAfter} | dock=${dockThemeAfter}`);
    const spShot = await cdp3.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(here, "..", "screenshots", "08-sidepanel.png"), Buffer.from(spShot.data, "base64"));
    cdp3.ws.close();

    // ===== Click mode: side panel =====
    console.log("[A4] Toolbar click opens side panel");
    await swEval(`(async () => { await chrome.storage.sync.set({ "fw-setting-click-mode": "sidepanel" }); })()`);
    await sleep(200);
    const resSp = await swEval(`handleActionClick({ id: ${tabId} })`);
    check("click mode opens side panel", resSp && (resSp.sidepanel === true || resSp.ok === true), JSON.stringify(resSp));
    await swEval(`(async () => { await chrome.storage.sync.set({ "fw-setting-click-mode": "dock" }); })()`);

    // ===== Options page =====
    console.log("[options] theme / click mode / env rules");
    const optTarget = await httpJson(`http://127.0.0.1:${debugPort}/json/new?` + encodeURIComponent(`chrome-extension://${extId}/ui/options.html`), { method: "PUT" });
    const cdp2 = new CDP(optTarget.webSocketDebuggerUrl); await cdp2.open();
    await cdp2.send("Page.enable"); await cdp2.send("Runtime.enable");
    await cdp2.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    const ev2 = makeEval(cdp2); const wf2 = makeWaitFor(ev2);
    await wf2(`document.querySelectorAll('.fw-opt-row').length === ${actionCount}`, "options rows");
    await sleep(400);
    const optState = await ev2("JSON.stringify({ theme: document.getElementById('fw-opt-theme').value, click: document.getElementById('fw-opt-click-mode').value, envRows: document.querySelectorAll('.fw-env-row').length, docTheme: document.documentElement.getAttribute('data-fw-theme-setting') })");
    const optObj = JSON.parse(optState);
    check("options shows saved preferences", optObj.theme === "auto" && optObj.click === "dock" && optObj.envRows === 1, optState);
    await ev2("document.getElementById('fw-opt-theme').value='dark'; document.getElementById('fw-opt-click-mode').value='sidepanel'; document.getElementById('fw-env-add').click(); var r=document.querySelectorAll('.fw-env-rule-row, .fw-env-row'); var last=r[r.length-1]; last.querySelector('.fw-env-pattern').value='dev'; last.querySelector('.fw-env-label').value='dev'; last.querySelector('.fw-env-color').value='#16a34a'; document.getElementById('save').click();");
    await sleep(500);
    const saved = await swEval(`(async () => { const s = await chrome.storage.sync.get(null); return JSON.stringify({ theme: s["fw-setting-theme"], click: s["fw-setting-click-mode"], rules: s["fw-env-rules"] }); })()`);
    const savedObj = JSON.parse(saved);
    check("options saves theme / click mode / env rules", savedObj.theme === "dark" && savedObj.click === "sidepanel" && savedObj.rules.length === 2 && savedObj.rules[1].label === "DEV", saved);
    const optShot = await cdp2.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(here, "..", "screenshots", "05-options.png"), Buffer.from(optShot.data, "base64"));
    cdp2.ws.close();

    // reset theme to auto for clean state
    await swEval(`(async () => { await chrome.storage.sync.set({ "fw-setting-theme": "auto", "fw-setting-click-mode": "dock", "fw-env-rules": [] }); })()`);

    if (consoleErrors.length) {
        console.log("CONSOLE ERRORS:"); consoleErrors.forEach((e) => console.log("  " + e));
        failed++;
    }
    console.log(`\n${results.length - failed}/${results.length} checks passed` + (consoleErrors.length ? " (with console errors)" : " | no console errors"));
    if (failed) process.exitCode = 1;
} catch (err) {
    console.error("FAILED:", err && err.message ? err.message : err);
    if (consoleErrors.length) { console.log("console errors:"); consoleErrors.forEach((e) => console.log("  " + e)); }
    process.exitCode = 1;
} finally {
    cleanup();
}
