#!/usr/bin/env node
/**
 * End-to-end smoke test + store screenshot generator (v1.1+).
 *
 * Run against an extracted copy of the built package:
 *   FW_EXT_DIR=<temp ext dir> node store/mock/shoot.mjs
 *
 * Notes:
 *  - Production uses activeTab only (granted by a real toolbar click). In the
 *    headless test we drive the real `handleActionClick` handler directly, so
 *    the test copy's manifest gets a localhost host permission (test-only).
 *  - The mock CRM page stubs the Web API (WhoAmI, EntityDefinitions, records,
 *    workflows, custom APIs, ...) so every feature is exercised offline.
 */
import http from "node:http";
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { join, extname, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

if (!process.env.FW_EXT_DIR) {
    console.error("Set FW_EXT_DIR to an extracted copy of the built zip (the test patches that copy's manifest).");
    process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(process.env.FW_EXT_DIR);
const shotsDir = resolve(here, "..", "screenshots");
const BROWSER = (process.env.BROWSER || "edge").toLowerCase();
const DEFAULT_EXT_DIR_PROFILE = process.env.FW_USER_DATA_DIR || "";
const EDGE = BROWSER === "chrome"
    ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
    : "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };

// Test-only: grant localhost access to the extracted test copy (activeTab is not granted without a real UI click).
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

// ---- static server for the mock page --------------------------------------
const server = http.createServer((req, res) => {
    const clean = decodeURIComponent(req.url.split("?")[0]);
    let rel = clean === "/" ? "/crm.html" : clean;
    if (/\/main\.aspx$/i.test(rel)) rel = "/crm.html";
    const file = join(here, rel);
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

async function httpJson(url, init) {
    const r = await fetch(url, init);
    return r.json();
}

function makeEval(cdpClient) {
    return async (expression) => {
        const r = await cdpClient.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error("eval failed: " + JSON.stringify(r.exceptionDetails).slice(0, 600));
        return r.result.value;
    };
}

function makeWaitFor(evaluateFn) {
    return async (expression, label, timeout = 15000) => {
        const start = Date.now();
        while (Date.now() - start < timeout) {
            try {
                if (await evaluateFn(`!!(${expression})`)) return true;
            } catch (e) { /* context may be navigating */ }
            await sleep(150);
        }
        throw new Error("timeout waiting for: " + label);
    };
}

const debugPort = 9300 + Math.floor(Math.random() * 300);
const profile = DEFAULT_EXT_DIR_PROFILE || join(tmpdir(), "fw-edge-" + Date.now());
const browserArgs = [
    "--headless=new", "--disable-gpu", "--hide-scrollbars",
    "--no-first-run", "--no-default-browser-check",
    "--user-data-dir=" + profile,
    "--remote-debugging-port=" + debugPort,
    "--window-size=1280,800",
    "about:blank"
];
if (BROWSER !== "chrome") {
    browserArgs.splice(4, 0, "--disable-features=msEdgeFirstRunExperience,msEdgeSidebarV2", "--disable-extensions-except=" + pluginRoot, "--load-extension=" + pluginRoot);
} else {
    browserArgs.splice(4, 0, "--enable-unsafe-extension-debugging");
}
const edge = spawn(EDGE, browserArgs, { stdio: "ignore" });
if (BROWSER === "chrome") {
    await loadUnpackedInChrome(debugPort, pluginRoot).catch((e) => { console.error("loadUnpacked failed:", e.message); process.exit(1); });
}

let cdp = null;
const consoleErrors = [];
let failed = false;

function cleanup() {
    try { cdp && cdp.ws.close(); } catch (e) {}
    try { server.close(); } catch (e) {}
    try { spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"], { stdio: "ignore" }); } catch (e) {}
    try { rmSync(profile, { recursive: true, force: true }); } catch (e) {}
}

try {
    mkdirSync(shotsDir, { recursive: true });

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

    const evaluate = makeEval(cdp);
    const waitFor = makeWaitFor(evaluate);
    const shot = async (name) => {
        const r = await cdp.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(shotsDir, name), Buffer.from(r.data, "base64"));
        console.log("screenshot ->", name);
    };

    // ---- locate our extension service worker and connect -------------------
    let swTarget = null;
    let extId = null;
    for (let i = 0; i < 60 && !swTarget; i++) {
        try {
            const list = await httpJson(`http://127.0.0.1:${debugPort}/json/list`);
            for (const t of list) {
                if (t.type !== "service_worker") continue;
                const m = /^chrome-extension:\/\/([a-p]+)\/js\/background\.js$/.exec(t.url);
                if (m) { swTarget = t; extId = m[1]; break; }
            }
        } catch (e) { /* retry */ }
        if (!swTarget) await sleep(250);
    }
    if (!swTarget) throw new Error("extension service worker target not found");
    console.log("extension id:", extId);

    const swCdp = new CDP(swTarget.webSocketDebuggerUrl);
    await swCdp.open();
    await swCdp.send("Runtime.enable");
    const swEval = makeEval(swCdp);

    // ---- 1. load mock CRM page: page must stay untouched --------------------
    await cdp.send("Page.navigate", { url: baseUrl + "/crm.html" });
    await waitFor("document.readyState === 'complete'", "page load");
    await sleep(900);
    const before = await evaluate("JSON.stringify({ root: !!document.getElementById('fw-root'), trigger: !!document.getElementById('fw-trigger'), fwNodes: document.querySelectorAll('[id^=\"fw-\"], .fw-container').length })");
    console.log("DOM before first toolbar click:", before);
    if (before !== JSON.stringify({ root: false, trigger: false, fwNodes: 0 })) {
        throw new Error("page was modified before the toolbar icon was clicked: " + before);
    }

    const tabId = await swEval("(async () => { const tabs = await chrome.tabs.query({}); const t = tabs.find(x => (x.url || '').startsWith('http://127.0.0.1')); return t ? t.id : -1; })()");
    if (!tabId || tabId < 0) throw new Error("mock tab not found from service worker");
    const clickToolbar = () => swEval(`handleActionClick({ id: ${tabId} })`);
    const waitOpen = () => waitFor("window.__FORM_WORKBENCH_LOADED__ && document.getElementById('fw-root') && getComputedStyle(document.querySelector('.fw-dock')).display !== 'none' && document.querySelector('.fw-dock').getBoundingClientRect().height > 120", "dock open");
    const waitClosed = () => waitFor("document.querySelector('.fw-dock') && getComputedStyle(document.querySelector('.fw-dock')).display === 'none'", "dock closed");
    const openDock = async () => { await clickToolbar(); await waitOpen(); };

    // ---- 2. toolbar icon toggle: open -> close -> open -> close -> open -----
    await clickToolbar();
    await waitOpen();
    await clickToolbar();
    await waitClosed();
    await clickToolbar();
    await waitOpen();
    await clickToolbar();
    await waitClosed();
    await clickToolbar();
    await waitOpen();
    console.log("toolbar toggle open/close x3: OK");

    const itemCount = await evaluate("document.querySelectorAll('.fw-item').length");
    const sectionCount = await evaluate("document.querySelectorAll('.fw-section').length");
    const hasTrigger = await evaluate("!!document.getElementById('fw-trigger')");
    console.log("items:", itemCount, "sections:", sectionCount, "| in-page trigger present:", hasTrigger);
    if (itemCount !== 80 || sectionCount !== 7) throw new Error(`unexpected item/section count: ${itemCount}/${sectionCount}`);
    if (hasTrigger) throw new Error("in-page trigger should not exist");

    await sleep(400);
    await shot("01-workbench-dock.png");

    await evaluate("window.dispatchEvent(new Event('blur'))");
    await sleep(700);
    const stillOpenAfterBlur = await evaluate("getComputedStyle(document.querySelector('.fw-dock')).display !== 'none' && document.querySelector('.fw-dock').getBoundingClientRect().height > 120");
    if (!stillOpenAfterBlur) throw new Error("dock closed after window blur (toolbar click race)");
    console.log("dock stays open after window blur: true");

    // Add a data-id on phone field so dirty field highlight check can find the DOM element
    await evaluate(`(function(){var labels=document.querySelectorAll('.field label'); for(var i=0;i<labels.length;i++){if(labels[i].textContent.indexOf('Phone')>-1){labels[i].parentElement.setAttribute('data-id','telephone1-FieldSectionItemContainer');}}})()`);

    // ---- 3. action popup: Record URL (output UX + scrollLeft === 0) ---------
    await evaluate("document.getElementById('fw-action-record-url').click()");
    await waitClosed();
    await waitFor("getComputedStyle(document.getElementById('fw-popup')).display !== 'none'", "record url popup");
    await sleep(350);
    const popupInfo = await evaluate(`(function(){
        var inp = document.querySelector('#fw-popup input');
        var cancel = document.getElementById('fw-popup-cancel');
        var copyBtn = document.querySelector('#fw-popup .fw-copy');
        return {
            value: inp.value,
            readOnly: inp.readOnly,
            scrollLeft: inp.scrollLeft,
            cancelHidden: getComputedStyle(cancel).display === 'none',
            hasCopyBtn: !!copyBtn
        };
    })()`);
    if (!popupInfo.value.includes("3f2a9c1e-8b4d-4c2a-9e71-5d0f6a1b2c3d") || !popupInfo.value.includes("main.aspx?etn=account")) {
        throw new Error("record url popup content unexpected: " + popupInfo.value);
    }
    if (!popupInfo.cancelHidden || !popupInfo.readOnly || popupInfo.scrollLeft !== 0 || !popupInfo.hasCopyBtn) {
        throw new Error("record url popup UX unexpected: " + JSON.stringify(popupInfo));
    }
    await shot("02-record-url-popup.png");
    await evaluate("document.getElementById('fw-popup-ok').click()");
    await sleep(350);
    console.log("record url popup UX: OK (readonly, scrollLeft=0, inline copy, cancel hidden)");

    // ---- 3b. Enter-keyup race check on Find Field ---------------------------
    await openDock();
    await evaluate(`(function(){var i=document.getElementById('fw-search'); i.value='find field'; i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await sleep(150);
    await evaluate(`(function(){var i=document.getElementById('fw-search'); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));})()`);
    await waitFor("getComputedStyle(document.getElementById('fw-popup')).display !== 'none'", "find field popup");
    await evaluate("document.getElementById('fw-popup').dispatchEvent(new KeyboardEvent('keyup',{key:'Enter',bubbles:true,cancelable:true}))");
    await sleep(400);
    const stillOpenAfterKeyup = await evaluate("getComputedStyle(document.getElementById('fw-popup')).display !== 'none'");
    if (!stillOpenAfterKeyup) throw new Error("find field popup closed prematurely on Enter keyup");
    await evaluate("document.getElementById('fw-popup-cancel').click()");
    await sleep(300);
    console.log("Enter-keyup race check: OK");

    // ---- 4. search filter + Enter opens FetchXML ---------------------------
    await openDock();
    console.log("toolbar re-open after action: OK");
    await evaluate(`(function(){var i=document.getElementById('fw-search'); i.value='fetchxml runner'; i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await sleep(250);
    const visibleAfterFilter = await evaluate("document.querySelectorAll('.fw-item:not(.fw-filtered)').length");
    if (visibleAfterFilter !== 1) throw new Error("search filter expected 1 visible item, got " + visibleAfterFilter);
    await shot("03-search-filter.png");
    await evaluate("document.getElementById('fw-search').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))");
    await waitFor("getComputedStyle(document.getElementById('fw-fetchxml-popup')).display !== 'none'", "fetchxml modal");
    await sleep(300);

    // format button
    await evaluate(`(function(){var t=document.getElementById('fw-fetchxml-input'); t.value='<fetch top="5"><entity name="account"><attribute name="name"/></entity></fetch>'; document.getElementById('fw-fetchxml-format').click();})()`);
    const formattedInput = await evaluate("document.getElementById('fw-fetchxml-input').value");
    if (formattedInput.indexOf("\n") === -1) throw new Error("fetchxml format did not pretty-print");
    // run query (fake Web API returns 2 accounts)
    await evaluate(`(function(){document.getElementById('fw-fetchxml-input').value='<fetch top="2"><entity name="account"><attribute name="name"/><attribute name="accountnumber"/></entity></fetch>'; document.getElementById('fw-popup-ok-fetch').click();})()`);
    await waitFor("document.getElementById('fw-fetchxml-result').value.indexOf('Contoso Ltd.') > -1", "fetchxml result");
    const resultTabText = await evaluate("document.querySelectorAll('#fw-fetchxml-tabs .fw-tab')[1].textContent");
    const historyCount = await evaluate("document.querySelectorAll('#fw-fetchxml-history option').length");
    console.log("fetchxml result tab:", JSON.stringify(resultTabText), "| history options:", historyCount);
    if (resultTabText !== "Result (2)") throw new Error("fetchxml result count unexpected: " + resultTabText);
    if (historyCount < 2) throw new Error("fetchxml history was not recorded");
    await sleep(250);
    await shot("04-fetchxml-runner.png");
    await evaluate("document.getElementById('fw-popup-cancel-fetch').click()");
    await sleep(300);

    // ---- 5. other actions smoke test ----------------------------------------
    await openDock();
    await evaluate("document.getElementById('fw-action-entity-name').click()");
    await waitFor("getComputedStyle(document.getElementById('fw-popup')).display !== 'none'", "entity popup");
    const entityText = await evaluate("document.getElementById('fw-popup').innerText");
    const entityValues = await evaluate("[...document.querySelectorAll('#fw-popup input')].map(function(i){return i.value;}).join(' | ')");
    if (!entityText.includes("Entity details") || !entityValues.includes("account") || !entityValues.includes("1")) throw new Error("entity popup unexpected: " + entityText + " | " + entityValues);
    await evaluate("document.getElementById('fw-popup-ok').click()");
    await sleep(300);

    await openDock();
    await evaluate("document.getElementById('fw-action-show-field-value').click()");
    await waitFor("getComputedStyle(document.getElementById('fw-popup')).display !== 'none'", "peek field popup");
    await evaluate(`(function(){var i=document.querySelector("#fw-popup input"); i.value='websiteurl'; document.getElementById('fw-popup-ok').click();})()`);
    await sleep(400);
    const peekText = await evaluate("document.getElementById('fw-popup').innerText");
    const peekValues = await evaluate("[...document.querySelectorAll('#fw-popup input')].map(function(i){return i.value;}).join(' | ')");
    if (!peekText.includes("Control") || !peekValues.includes("www.contoso.example")) throw new Error("peek field popup unexpected: " + peekText + " | " + peekValues);
    await evaluate("document.getElementById('fw-popup-ok').click()");
    await sleep(300);

    // ---- 5b. Show Choice Values (UCI API) & Schema Names direct transition --
    await openDock();
    await evaluate("document.getElementById('fw-action-show-optionset-values').click()");
    await sleep(250);
    const choicePrefixed = await evaluate("window.Xrm.Page.getControl('industrycode').getOptions().some(function(o){return o.text.indexOf('#11# ')===0;})");
    if (!choicePrefixed) throw new Error("UCI choice values were not prefixed");
    await openDock();
    await evaluate("document.getElementById('fw-action-show-optionset-values').click()");
    await sleep(250);
    const choiceReverted = await evaluate("window.Xrm.Page.getControl('industrycode').getOptions().every(function(o){return o.text.indexOf('#11# ')!==0;})");
    if (!choiceReverted) throw new Error("UCI choice value prefixes were not reverted");

    await openDock();
    await evaluate("document.getElementById('fw-action-schema-names').click()");
    await sleep(200);
    const lblSchema = await evaluate("window.Xrm.Page.getControl('name').getLabel()");
    await openDock();
    await evaluate("document.getElementById('fw-action-schema-names-in-brackets').click()");
    await sleep(200);
    const lblBracket = await evaluate("window.Xrm.Page.getControl('name').getLabel()");
    await openDock();
    await evaluate("document.getElementById('fw-action-schema-names-in-brackets').click()");
    await sleep(200);
    const lblRestored = await evaluate("window.Xrm.Page.getControl('name').getLabel()");
    if (lblSchema !== "name" || lblBracket !== "Account Name [name]" || lblRestored !== "Account Name") {
        throw new Error("schema label transition unexpected: " + JSON.stringify({ lblSchema, lblBracket, lblRestored }));
    }
    console.log("UCI choice values + schema label transition: OK");

    // ---- 5c. Highlight Dirty Fields toggle ----------------------------------
    await openDock();
    await evaluate("document.getElementById('fw-action-show-dirty-fields').click()");
    await sleep(250);
    const dirtyOn = await evaluate("document.querySelectorAll('[data-fw-dirty-hl=\"1\"]').length");
    if (dirtyOn !== 1) throw new Error("expected 1 highlighted dirty field, got " + dirtyOn);
    await openDock();
    await evaluate("document.getElementById('fw-action-show-dirty-fields').click()");
    await sleep(250);
    const dirtyOff = await evaluate("document.querySelectorAll('[data-fw-dirty-hl=\"1\"]').length");
    if (dirtyOff !== 0) throw new Error("dirty field highlights were not cleared");
    console.log("highlight dirty fields toggle: OK");

    // ---- 6. All Fields (Web API metadata + real OData _lookup_value + sort) -
    await openDock();
    await evaluate("document.getElementById('fw-action-all-fields').click()");
    await waitFor("getComputedStyle(document.getElementById('fw-allfields-popup')).display !== 'none'", "all fields modal");
    const afRows = await evaluate("document.querySelectorAll('#fw-allfields-body tr').length");
    const afCountPill = await evaluate("document.getElementById('fw-allfields-count').textContent");
    const afText = await evaluate("document.getElementById('fw-allfields-popup').innerText");
    console.log("all fields rows:", afRows, "| count pill:", afCountPill);
    if (afRows !== 11) throw new Error("all fields expected 11 rows, got " + afRows);
    if (afCountPill !== "11") throw new Error("all fields count pill expected 11, got " + afCountPill);
    if (!afText.includes("industrycode") || !afText.includes("Technology") || !afText.includes("Maya Chen")) throw new Error("all fields content unexpected");
    const firstBeforeSort = await evaluate("document.querySelector('#fw-allfields-body tr td:nth-child(2)').textContent");
    await evaluate("document.querySelector('#fw-allfields-popup th[data-sort-col=\"1\"]').click()");
    await evaluate("document.querySelector('#fw-allfields-popup th[data-sort-col=\"1\"]').click()");
    const firstAfterSort = await evaluate("document.querySelector('#fw-allfields-body tr td:nth-child(2)').textContent");
    if (firstBeforeSort === firstAfterSort) throw new Error("all fields sort did not reorder rows");
    // Reset sort back to ascending logical name for screenshot
    await evaluate("document.querySelector('#fw-allfields-popup th[data-sort-col=\"1\"]').click()");
    await evaluate(`(function(){var i=document.getElementById('fw-allfields-filter'); i.value='industry'; i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await sleep(200);
    const afVisible = await evaluate("document.querySelectorAll('#fw-allfields-body tr:not(.fw-row-hidden)').length");
    if (afVisible !== 1) throw new Error("all fields filter expected 1 row, got " + afVisible);
    const afFilteredPill = await evaluate("document.getElementById('fw-allfields-count').textContent");
    if (afFilteredPill !== "1 / 11") throw new Error("all fields filtered pill expected '1 / 11', got " + afFilteredPill);
    await evaluate(`(function(){var i=document.getElementById('fw-allfields-filter'); i.value=''; i.dispatchEvent(new Event('input',{bubbles:true})); var t=document.getElementById('fw-toast'); if(t) t.style.display='none';})()`);
    await sleep(200);
    await shot("06-all-fields.png");
    await evaluate("document.getElementById('fw-popup-cancel-allfields').click()");
    await sleep(300);

    // ---- 7. Table Processes (real OData statecode formatted value) ----------
    await openDock();
    await evaluate("document.getElementById('fw-action-table-processes').click()");
    await waitFor("getComputedStyle(document.getElementById('fw-processes-popup')).display !== 'none'", "processes modal");
    const prRows = await evaluate("document.querySelectorAll('#fw-processes-body tr').length");
    const prText = await evaluate("document.getElementById('fw-processes-popup').innerText");
    console.log("table processes rows:", prRows);
    if (prRows !== 8) throw new Error("table processes expected 8 rows, got " + prRows);
    if (!prText.includes("Account Realtime") || !prText.includes("contoso_Approve") || !prText.includes("Business Rule") || !prText.includes("Activated")) {
        throw new Error("table processes content unexpected: " + prText);
    }
    await evaluate("document.getElementById('fw-popup-cancel-processes').click()");
    await sleep(300);

    // ---- 8. Web API endpoint ------------------------------------------------
    await openDock();
    await evaluate("document.getElementById('fw-action-web-api').click()");
    await waitFor("getComputedStyle(document.getElementById('fw-popup')).display !== 'none'", "web api popup");
    const webApiValue = await evaluate("document.querySelector('#fw-popup input').value");
    if (webApiValue !== "https://contoso.crm.dynamics.com/api/data/v9.2/accounts(3f2a9c1e-8b4d-4c2a-9e71-5d0f6a1b2c3d)") throw new Error("web api url unexpected: " + webApiValue);
    await evaluate("document.getElementById('fw-popup-ok').click()");
    await sleep(300);

    // ---- 9. Fill minimum values / refresh subgrids / refresh without save ---
    await openDock();
    await evaluate("document.getElementById('fw-action-fill-min-values').click()");
    await sleep(350);
    const minVals = await evaluate("JSON.stringify(window.__fwMockDefs.filter(function(d){return d.name==='description'||d.name==='emailaddress1';}).map(function(d){return d.value;}))");
    if (minVals !== JSON.stringify(["Test value", "Test value"])) throw new Error("fill minimum values unexpected: " + minVals);

    await openDock();
    await evaluate("document.getElementById('fw-action-refresh-subgrids').click()");
    await sleep(300);
    const subgridCount = await evaluate("window.__fwSubgridRefreshed || 0");
    if (subgridCount !== 1) throw new Error("refresh subgrids expected 1, got " + subgridCount);

    await openDock();
    await evaluate("document.getElementById('fw-action-refresh-no-save').click()");
    await sleep(300);
    const refreshState = await evaluate("JSON.stringify({ arg: window.__fwRefreshArg, hook: typeof window.__fwOnSaveHandler })");
    if (refreshState !== JSON.stringify({ arg: false, hook: "function" })) throw new Error("refresh without save unexpected: " + refreshState);
    console.log("fill min values / refresh subgrids / refresh no save: OK");

    // ---- 10. options page: custom command + language switch -----------------
    const newTarget = await httpJson(`http://127.0.0.1:${debugPort}/json/new?` + encodeURIComponent(`chrome-extension://${extId}/ui/options.html`), { method: "PUT" });
    const cdp2 = new CDP(newTarget.webSocketDebuggerUrl);
    await cdp2.open();
    await cdp2.send("Page.enable");
    await cdp2.send("Runtime.enable");
    await cdp2.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    const evaluate2 = makeEval(cdp2);
    const waitFor2 = makeWaitFor(evaluate2);
    await waitFor2("document.querySelectorAll('.fw-opt-row').length === 80", "options rows");
    await sleep(600);
    const firstGroupTitle = await evaluate2("document.querySelector('.fw-opt-group-title').textContent");
    if (firstGroupTitle !== "Session") throw new Error("options default language unexpected: " + firstGroupTitle);
    const optsShot = await cdp2.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(shotsDir, "05-options.png"), Buffer.from(optsShot.data, "base64"));
    console.log("screenshot -> 05-options.png");

    // uncheck first action, add a custom command, switch language to zh, then save
    await evaluate2(`(function(){
        document.getElementById('fw-action-user-info').checked = false;
        document.getElementById('fw-custom-add').click();
        document.querySelector('.fw-custom-name').value = 'My cmd';
        document.querySelector('.fw-custom-code').value = 'window.__fwCustomTest = context.entityName + ":" + formContext.data.entity.getEntityName(); return "done";';
        document.getElementById('fw-opt-lang').value = 'zh';
        document.getElementById('save').click();
    })()`);
    await waitFor2("document.querySelectorAll('.fw-opt-row').length === 80 && document.querySelector('.fw-opt-group-title') && document.querySelector('.fw-opt-group-title').textContent === '会话'", "options zh reload", 10000);
    await sleep(400);
    const zhState = await evaluate2("JSON.stringify({ lang: document.getElementById('fw-opt-lang').value, firstUnchecked: !document.getElementById('fw-action-user-info').checked, customName: (document.querySelector('.fw-custom-name')||{}).value || '' })");
    console.log("options after zh save:", zhState);
    if (zhState !== JSON.stringify({ lang: "zh", firstUnchecked: true, customName: "My cmd" })) throw new Error("options state unexpected: " + zhState);
    cdp2.ws.close();

    // ---- 11. Chinese UI + saved preference + custom command on CRM page -----
    await cdp.send("Page.navigate", { url: baseUrl + "/crm.html?reload=1" });
    await waitFor("document.readyState === 'complete'", "reload");
    await sleep(700);
    const rootAfterReload = await evaluate("!!document.getElementById('fw-root')");
    if (rootAfterReload) throw new Error("dock was injected automatically after reload (should be on-demand only)");
    await openDock();
    await sleep(300);
    const zhDock = await evaluate("JSON.stringify({ title: document.querySelector('.fw-section-title').textContent, dimmed: document.getElementById('fw-action-user-info').classList.contains('fw-dim'), customItems: document.querySelectorAll('#fw-section-custom .fw-item').length, customText: (document.querySelector('#fw-section-custom .fw-item .fw-txt')||{}).textContent || '' })");
    console.log("zh dock state:", zhDock);
    if (zhDock !== JSON.stringify({ title: "会话", dimmed: true, customItems: 1, customText: "My cmd" })) throw new Error("zh dock state unexpected: " + zhDock);
    await sleep(300);
    await shot("07-zh-dock.png");

    await evaluate("document.getElementById('fw-action-custom-0').click()");
    await waitFor("window.__fwCustomTest === 'account:account'", "custom command executed", 8000);
    await waitFor("getComputedStyle(document.getElementById('fw-toast')).display !== 'none' && document.getElementById('fw-toast').innerText.indexOf('自定义命令执行完成') > -1", "custom command toast", 5000);
    console.log("custom command executed + toast: OK");
    await sleep(300);

    // ---- 11b. side panel hosts the full action catalog and executes on the page ----
    const spTarget = await httpJson(`http://127.0.0.1:${debugPort}/json/new?` + encodeURIComponent(`chrome-extension://${extId}/ui/sidepanel.html?targetTabId=${tabId}`), { method: "PUT" });
    const cdp3 = new CDP(spTarget.webSocketDebuggerUrl);
    await cdp3.open();
    await cdp3.send("Page.enable");
    await cdp3.send("Runtime.enable");
    await cdp3.send("Emulation.setDeviceMetricsOverride", { width: 380, height: 800, deviceScaleFactor: 1, mobile: false });
    const evaluate3 = makeEval(cdp3);
    const waitFor3 = makeWaitFor(evaluate3);
    await waitFor3("document.querySelectorAll('.fw-sp-item').length === 80", "side panel items");
    await sleep(400);
    const spState = await evaluate3("JSON.stringify({ title: document.querySelector('.fw-sp-section-title').querySelector('.fw-sp-title-text').textContent, hasHidden: !!document.querySelector('.fw-sp-item[data-action-id=\"fw-action-user-info\"]'), custom: !!document.querySelector('.fw-sp-item[data-action-id=\"fw-action-custom-0\"]'), lang: document.documentElement.lang })");
    console.log("side panel state:", spState);
    if (spState !== JSON.stringify({ title: "会话", hasHidden: false, custom: true, lang: "zh-CN" })) throw new Error("side panel state unexpected: " + spState);

    await evaluate3(`(function(){var i=document.getElementById('fw-sp-search'); i.value='endpoint'; i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await sleep(200);
    const spFiltered = await evaluate3("document.querySelectorAll('.fw-sp-item:not(.fw-sp-hidden)').length");
    if (spFiltered !== 1) throw new Error("side panel filter expected 1 item, got " + spFiltered);
    await evaluate3(`(function(){var i=document.getElementById('fw-sp-search'); i.value=''; i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await sleep(150);

    // run Record URL straight from the side panel -> dialog appears on the CRM page
    await evaluate3("document.querySelector('.fw-sp-item[data-action-id=\"fw-action-record-url\"] .fw-sp-item-main').click()");
    await waitFor("getComputedStyle(document.getElementById('fw-popup')).display !== 'none'", "popup from side panel action");
    const spPopupValue = await evaluate("document.querySelector('#fw-popup input').value");
    if (!spPopupValue.includes("main.aspx?etn=account")) throw new Error("side panel action popup unexpected: " + spPopupValue);
    await evaluate("document.getElementById('fw-popup-ok').click()");
    await sleep(300);

    // run the custom command from the side panel
    await evaluate("window.__fwCustomTest = null");
    await evaluate3("document.querySelector('.fw-sp-item[data-action-id=\"fw-action-custom-0\"] .fw-sp-item-main').click()");
    await waitFor("window.__fwCustomTest === 'account:account'", "side panel custom command", 8000);
    await sleep(200);
    const spPreview = await cdp3.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(shotsDir, "08-sidepanel.png"), Buffer.from(spPreview.data, "base64"));
    console.log("screenshot -> 08-sidepanel.png");
    console.log("side panel: full action list + search + page execution + custom command OK");
    cdp3.ws.close();

    // ---- 12. clear debug flags ---------------------------------------------
    await cdp.send("Page.navigate", { url: baseUrl + "/crm.html?flags=DisableFormHandlers%3Dtrue&monitor=true" });
    await waitFor("document.readyState === 'complete'", "flags page");
    await openDock();
    await evaluate("document.getElementById('fw-action-clear-debug-flags').click()");
    await waitFor("location.search === ''", "debug flags cleared");
    console.log("clear debug flags: OK");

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
