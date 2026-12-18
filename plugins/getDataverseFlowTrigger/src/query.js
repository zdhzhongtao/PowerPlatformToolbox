'use strict';

/**
 * query.js
 * Business-level search logic over flow runs.
 * Pure functions + an api instance; no auth / HTTP details here.
 */

/** Case-insensitive "does this JSON contain the text anywhere" check. */
function jsonContains(obj, text) {
  if (obj == null) return false;
  const needle = String(text).toLowerCase();
  return JSON.stringify(obj).toLowerCase().includes(needle);
}

/**
 * Parse a user-supplied time string into a Date.
 * Accepted forms:
 *   ISO with timezone  : 2026-08-09T11:20:00+08:00 / 2026-08-09T03:20:00Z
 *   ISO no timezone    : 2026-08-09 11:20  -> treated as Beijing time (UTC+8)
 *   Compact            : 20260809 1120 / 20260809 11:20 / 202608091120 -> Beijing time
 * Returns null when unparseable.
 */
function parseTimeInput(s) {
  if (!s) return null;
  s = String(s).trim();

  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})\s*$/i.test(s);
  if (hasTz) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }

  // compact: 20260809 1120 / 202608091120 / 20260809 11:20:05
  let m = s.match(/^(\d{4})(\d{2})(\d{2})[\sT\-]*(\d{1,2})?:?(\d{2})?:?(\d{2})?$/);
  if (m) {
    const [, y, mo, d, h, mi, se] = m;
    // Beijing = UTC+8, so subtract 8h to get UTC
    return new Date(Date.UTC(+y, +mo - 1, +d, +(h || 0), +(mi || 0), +(se || 0)) - 8 * 3600 * 1000);
  }

  // bare date: 2026-08-09 -> Beijing 00:00:00 (consistent with compact 20260809)
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const [, y, mo, d] = m;
    return new Date(Date.UTC(+y, +mo - 1, +d, 0, 0, 0) - 8 * 3600 * 1000);
  }

  // iso-ish: 2026-08-09 11:20 / 2026-08-09T11:20:00
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})[\sT](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const [, y, mo, d, h, mi, se] = m;
    return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +(se || 0)) - 8 * 3600 * 1000);
  }

  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

/** Validate optional from/to strings; returns { ok, error?, fromDate, toDate }. */
function validateTimeRange({ from, to } = {}) {
  const fromDate = from ? parseTimeInput(from) : null;
  if (from && !fromDate) {
    return { ok: false, error: `开始时间无法解析：${from}` };
  }
  const toDate = to ? parseTimeInput(to) : null;
  if (to && !toDate) {
    return { ok: false, error: `结束时间无法解析：${to}` };
  }
  if (fromDate && toDate && fromDate.getTime() >= toDate.getTime()) {
    return { ok: false, error: '开始时间必须早于结束时间（当前相同或顺序颠倒，必然 0 结果）' };
  }
  return { ok: true, fromDate, toDate };
}

/**
 * One run -> the flat shape the UI / CLI / reports all consume.
 *
 * Only fields the runs API really returns are used (checked against a live
 * run resource): name, properties.{startTime,endTime,status,isAborted,
 * correlation.clientTrackingId,trigger.{name,status,inputsLink,outputsLink}}.
 * Nothing is invented — if a field is missing upstream it stays null and the
 * UI shows "-".
 */
function runSummary(run) {
  const p = run.properties || {};
  const trigger = p.trigger || {};
  const startMs = p.startTime ? Date.parse(p.startTime) : NaN;
  const endMs = p.endTime ? Date.parse(p.endTime) : NaN;
  const sizeOf = (link) => (link && typeof link.contentSize === 'number' ? link.contentSize : null);
  return {
    runId: run.name,
    status: p.status,
    startTime: p.startTime,
    endTime: p.endTime,
    // 耗时：Running / 未结束的 run 没有 endTime，留 null 让界面显示 "-"
    durationMs: Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : null,
    triggerName: trigger.name || null,
    triggerStatus: trigger.status || null,
    isAborted: p.isAborted === true,
    trackingId: (p.correlation && p.correlation.clientTrackingId) || null,
    // 载荷大小（字节）：用来判断这次 run 到底带了多少数据，不用点开日志
    payloadSize: {
      inputs: sizeOf(trigger.inputsLink),
      outputs: sizeOf(trigger.outputsLink),
    },
  };
}

/** Run a fn over items with limited concurrency, preserving order of completion. */
async function mapLimit(items, limit, fn, onItem, { signal } = {}) {
  const results = new Array(items.length);
  let cursor = 0;
  let completed = 0;
  const worker = async () => {
    while (true) {
      if (signal && signal.aborted) return;
      const i = cursor++;
      if (i >= items.length) return;
      const item = items[i];
      try {
        results[i] = { value: await fn(item, i) };
      } catch (e) {
        results[i] = { error: e };
      }
      completed++;
      if (onItem) onItem(completed - 1);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}

/** Summarise per-item errors from mapLimit so callers never silently hide total failures. */
function summarizeScanErrors(results) {
  let count = 0;
  let sample = null;
  for (const r of results || []) {
    if (r && r.error) {
      count++;
      if (!sample) sample = String((r.error && r.error.message) || r.error).split('\n')[0];
    }
  }
  return { count, sample };
}

/** Filter runs by optional time window + status before scanning. */
function filterRuns(runs, { status, from, to } = {}) {
  const fromD = from ? parseTimeInput(from) : null;
  const toD = to ? parseTimeInput(to) : null;
  const fromT = fromD ? fromD.getTime() : null;
  const toT = toD ? toD.getTime() : null;
  return runs.filter((r) => {
    const p = r.properties || {};
    if (status && p.status !== status) return false;
    const t = p.startTime ? new Date(p.startTime).getTime() : null;
    if (t != null) {
      if (fromT != null && t < fromT) return false;
      if (toT != null && t > toT) return false;
    }
    return true;
  });
}

/**
 * Build the OData $filter string accepted by the runs API.
 * Only BARE property names (`status`, `startTime`) are supported; the ARM
 * `properties/xxx` prefix is rejected. Dates are unquoted ISO8601 UTC.
 * Returns null when nothing to filter on.
 */
function buildRunsFilter({ status, from, to } = {}) {
  const parts = [];
  if (status) parts.push(`status eq '${status}'`);
  const fromT = from ? parseTimeInput(from) : null;
  const toT = to ? parseTimeInput(to) : null;
  if (fromT) parts.push(`startTime ge ${fromT.toISOString()}`);
  if (toT) parts.push(`startTime le ${toT.toISOString()}`);
  return parts.length ? parts.join(' and ') : null;
}

/**
 * Fetch runs inside the optional status + time window, capped at `top`.
 *
 * The runs API pages strictly newest-first and ignores $orderby server-side,
 * so we page newest → oldest through the $filter-narrowed window and slice
 * locally:
 *   orderBy 'desc' → newest `top` runs in the window (stop once found)
 *   orderBy 'asc'  → oldest `top` runs in the window (must walk the whole
 *                    window, i.e. until we pass `from` / history ends)
 * Returns { runs, seen } — `runs` sorted by startTime in the requested
 * direction, `seen` = total runs examined while covering the window.
 */
async function fetchRunsInWindow(api, {
  flowId, top = 5000, orderBy = 'desc', status = null, from = null, to = null, onProgress, signal,
} = {}) {
  const asc = orderBy === 'asc';
  const fromT = from ? parseTimeInput(from) : null;
  const toT = to ? parseTimeInput(to) : null;
  const qualified = []; // traversal order: newest → oldest
  let seen = 0;
  let cancelled = false;

  await api.listRuns(flowId, {
    pageSize: 250,
    filter: buildRunsFilter({ status, from, to }),
    onPage: (items) => {
      if (signal && signal.aborted) { cancelled = true; return false; }
      let stop = false;
      for (const run of items) {
        if (signal && signal.aborted) { cancelled = true; stop = true; break; }
        seen++;
        const p = run.properties || {};
        const t = p.startTime ? new Date(p.startTime).getTime() : null;

        // Passed the window's lower bound → everything older is outside.
        if (fromT && t != null && t < fromT.getTime()) { stop = true; break; }

        // Belt-and-suspenders re-check on top of the server-side $filter.
        if (status && p.status !== status) continue;
        if (t != null) {
          if (fromT && t < fromT.getTime()) continue;
          if (toT && t > toT.getTime()) continue;
        }

        if (asc) {
          qualified.push(run);
          if (qualified.length >= top * 2) qualified.splice(0, qualified.length - top);
        } else {
          qualified.push(run);
          if (qualified.length >= top) { stop = true; break; }
        }
      }
      if (onProgress) onProgress(seen);
      return !stop;
    },
  });

  if (asc && qualified.length > top) qualified.splice(0, qualified.length - top); // keep oldest `top`
  const ts = (r) => {
    const v = (r.properties || {}).startTime;
    return v ? new Date(v).getTime() : NaN;
  };
  qualified.sort((a, b) => {
    const ta = ts(a);
    const tb = ts(b);
    if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
    if (Number.isNaN(ta)) return 1; // 无开始时间的排最后
    if (Number.isNaN(tb)) return -1;
    return asc ? ta - tb : tb - ta;
  });
  return { runs: qualified, seen, cancelled };
}

/**
 * Scan one run's action payloads for `text`.
 * Returns the hit actions (name + status + payloads) — empty array when no hit.
 */
async function scanRunActions(api, { flowId, runName, text }) {
  const actions = await api.getActions(flowId, runName);
  const hitActions = [];
  for (const action of actions) {
    const metaHit = jsonContains(action, text);
    const { inputs, outputs } = await api.getActionPayload(action);
    if (metaHit || jsonContains(inputs, text) || jsonContains(outputs, text)) {
      hitActions.push({ name: action.name, status: (action.properties || {}).status, inputs, outputs });
    }
  }
  return hitActions;
}

/**
 * Find runs where a value appears in the run payload.
 *
 * IMPORTANT — this searches the FLOW RUN PAYLOADS fetched from the Power
 * Automate runs API. It is NOT a Dataverse query and cannot answer "what is
 * in this record" — use dataverseRecordLocator for that.
 *
 * `scope` decides where we look:
 *   'trigger' — trigger inputs/outputs only. Dataverse-triggered flows put the
 *               record id there.
 *   'action'  — action inputs/outputs only. Recurrence-triggered flows carry
 *               the record id inside e.g. a "List rows" action.
 *   'both'    — union of the two (default for the CLI/UI `recordId` entry
 *               point). One pass over the run window; a run that already
 *               matched on the trigger short-circuits the (much more
 *               expensive) action scan unless `deepBoth` is set.
 *
 * @param {PowerAutomateApi} api
 * @param {object} opts { flowId, recordId, scope, deepBoth, top, orderBy, status, from, to, concurrency, onProgress }
 */
async function findRunsByRecordId(api, {
  flowId, recordId, scope = 'trigger', deepBoth = false,
  top = 5000, orderBy = 'desc', status = null, from = null, to = null,
  concurrency = 8, onProgress, signal,
}) {
  if (!recordId) throw new Error('findRunsByRecordId(): recordId is required');
  if (!['trigger', 'action', 'both'].includes(scope)) {
    throw new Error(`findRunsByRecordId(): unknown scope "${scope}" (expected trigger | action | both)`);
  }
  const scanTrigger = scope === 'trigger' || scope === 'both';
  const scanAction = scope === 'action' || scope === 'both';

  const { runs: candidates, seen, cancelled: fetchCancelled } = await fetchRunsInWindow(api, {
    flowId, top, orderBy, status, from, to, onProgress, signal,
  });

  const results = await mapLimit(
    candidates,
    concurrency,
    async (run) => {
      const sources = [];
      let triggerHit = false;
      let hitActions = [];

      if (scanTrigger) {
        const { inputs, outputs } = await api.getTriggerPayload(flowId, run.name);
        triggerHit = jsonContains(inputs, recordId) || jsonContains(outputs, recordId);
        if (triggerHit) sources.push('trigger');
      }
      const needActionScan = scanAction && (deepBoth || !triggerHit);
      if (needActionScan) {
        hitActions = await scanRunActions(api, { flowId, runName: run.name, text: recordId });
        if (hitActions.length) sources.push('action');
      }
      return { run, sources, hitActions };
    },
    (done) => { if (onProgress) onProgress({ phase: scope === 'both' ? 'record-scan' : `${scope}-scan`, checked: done + 1, total: candidates.length }); },
    { signal }
  );

  const scannedCount = results.filter(Boolean).length;
  const matched = results
    .filter((r) => r && r.value && r.value.sources.length > 0)
    .map((r) => ({
      ...runSummary(r.value.run),
      matchSource: r.value.sources,
      hitActions: r.value.hitActions.map((a) => a.name),
      hitActionDetails: r.value.hitActions,
    }));
  return {
    totalRuns: seen,
    scanned: scannedCount,
    matched,
    scanErrors: summarizeScanErrors(results),
    cancelled: Boolean(fetchCancelled || (signal && signal.aborted)),
  };
}

/**
 * Find runs whose trigger payload contains ALL of the given values
 * (AND semantics). For manual triggers, the user-supplied TableName /
 * TableId land in trigger outputs body (e.g. body.text / body.text_1),
 * so plain text matching over the full trigger payload is the right fit.
 *
 * @param {PowerAutomateApi} api
 * @param {object} opts { flowId, values: [..], top, orderBy, status, from, to, concurrency, onProgress }
 */
async function findRunsByTriggerValues(api, {
  flowId, values = [], top = 5000, orderBy = 'desc', status = null, from = null, to = null,
  concurrency = 8, onProgress, signal,
}) {
  const { runs: candidates, seen, cancelled: fetchCancelled } = await fetchRunsInWindow(api, {
    flowId, top, orderBy, status, from, to, onProgress, signal,
  });

  const results = await mapLimit(
    candidates,
    concurrency,
    async (run) => {
      const { inputs, outputs } = await api.getTriggerPayload(flowId, run.name);
      const all = [inputs, outputs];
      const hit = values.every((v) => all.some((o) => jsonContains(o, v)));
      // manual triggers: user-filled params land in outputs.body.
      // internal keys (text, text_1...) are mapped to their schema titles
      // (TableName, TableId...) via the schema embedded in trigger inputs.
      let triggerInputs = (outputs && outputs.body) || (inputs && inputs.body) || inputs || null;
      const schemaProps = inputs && inputs.schema && inputs.schema.properties;
      if (schemaProps && triggerInputs && typeof triggerInputs === 'object') {
        const titleMap = {};
        for (const [key, def] of Object.entries(schemaProps)) {
          if (def && def.title) titleMap[key] = def.title;
        }
        const renamed = {};
        for (const [k, v] of Object.entries(triggerInputs)) renamed[titleMap[k] || k] = v;
        triggerInputs = renamed;
      }
      return { run, hit, triggerInputs };
    },
    (done) => { if (onProgress) onProgress({ phase: 'trigger-scan', checked: done + 1, total: candidates.length }); },
    { signal }
  );

  const scannedCount = results.filter(Boolean).length;
  const matched = results
    .filter((r) => r && r.value && r.value.hit)
    .map((r) => ({ ...runSummary(r.value.run), triggerInputs: r.value.triggerInputs }));
  return {
    totalRuns: seen,
    scanned: scannedCount,
    matched,
    scanErrors: summarizeScanErrors(results),
    cancelled: Boolean(fetchCancelled || (signal && signal.aborted)),
  };
}

/**
 * Find runs where ANY action's inputs/outputs contain the given text
 * (e.g. a record id appearing mid-flow). This is the primary path for
 * Recurrence-triggered flows (no record id in trigger payload).
 */
async function findRunsByActionText(api, {
  flowId, text, top = 5000, orderBy = 'desc', status = null, from = null, to = null,
  concurrency = 8, onProgress, signal,
}) {
  const { runs: candidates, seen, cancelled: fetchCancelled } = await fetchRunsInWindow(api, {
    flowId, top, orderBy, status, from, to, onProgress, signal,
  });

  const results = await mapLimit(
    candidates,
    concurrency,
    async (run) => {
      const hitActions = await scanRunActions(api, { flowId, runName: run.name, text });
      return { run, hitActions };
    },
    (done) => { if (onProgress) onProgress({ phase: 'action-scan', checked: done + 1, total: candidates.length }); },
    { signal }
  );

  const scannedCount = results.filter(Boolean).length;
  const matched = results
    .filter((r) => r && r.value && r.value.hitActions.length > 0)
    .map((r) => ({
      ...runSummary(r.value.run),
      hitActions: r.value.hitActions.map((a) => a.name),
      hitActionDetails: r.value.hitActions,
    }));
  return {
    totalRuns: seen,
    scanned: scannedCount,
    matched,
    scanErrors: summarizeScanErrors(results),
    cancelled: Boolean(fetchCancelled || (signal && signal.aborted)),
  };
}

/** Find actions within a run whose payload contains the text. */
async function findActionsByText(api, { flowId, runId, text }) {
  const actions = await api.getActions(flowId, runId);
  const hits = [];
  for (const action of actions) {
    const { inputs, outputs } = await api.getActionPayload(action);
    if (jsonContains(action, text) || jsonContains(inputs, text) || jsonContains(outputs, text)) {
      hits.push({ name: action.name, status: (action.properties || {}).status, inputs, outputs });
    }
  }
  return hits;
}

/**
 * Get the Nth action (by start order) of a run, with full payload.
 * index is 1-based to match the designer's visual order roughly.
 */
async function getNthAction(api, { flowId, runId, index }) {
  const actions = await api.getActions(flowId, runId);
  const sorted = actions
    .filter((a) => a.properties && a.properties.startTime)
    .sort((a, b) => new Date(a.properties.startTime) - new Date(b.properties.startTime));
  const action = sorted[index - 1];
  if (!action) return null;
  const { inputs, outputs } = await api.getActionPayload(action);
  return {
    name: action.name,
    status: action.properties.status,
    startTime: action.properties.startTime,
    inputs,
    outputs,
  };
}

/** Get one action by name with full payload. */
async function getActionByName(api, { flowId, runId, name }) {
  const action = await api.getAction(flowId, runId, name);
  const { inputs, outputs } = await api.getActionPayload(action);
  return {
    name: action.name,
    status: (action.properties || {}).status,
    inputs,
    outputs,
  };
}

/**
 * Time/status-only listing: every run in the window, WITHOUT reading any
 * payload. This is the "just give me that run's log" path — the run resource
 * already carries the id + timestamps needed to build the portal deep link,
 * so payload requests would only add latency.
 *
 * @returns {{totalRuns:number, scanned:number, matched:object[]}}
 */
async function listRunsInWindow(api, opts = {}) {
  const { runs, seen, cancelled } = await fetchRunsInWindow(api, opts);
  return { totalRuns: seen, scanned: 0, matched: runs.map(runSummary), cancelled };
}

/**
 * Inspect a single run end-to-end: summary, trigger payload, and all actions
 * (sorted by startTime). Emits a schemaVersion "1.0" snapshot that can be
 * dropped straight into flowRunPayloadComparer.
 */
async function getRunDetail(api, {
  flowId, runId, includeActionPayloads = true, concurrency = 8,
} = {}) {
  if (!flowId) throw new Error('getRunDetail(): flowId is required');
  if (!runId) throw new Error('getRunDetail(): runId is required');

  const run = await api.getRun(flowId, runId);
  const summary = runSummary(run);
  const p = run.properties || {};
  const trig = p.trigger || {};
  const [trigInputs, trigOutputs] = await Promise.all([
    api.fetchLink(trig.inputsLink),
    api.fetchLink(trig.outputsLink),
  ]);

  let rawActions = [];
  let actionsError = null;
  try {
    rawActions = await api.getActions(flowId, runId);
  } catch (e) {
    actionsError = String((e && e.message) || e).split('\n')[0];
  }

  rawActions.sort((a, b) => {
    const ta = (a.properties && a.properties.startTime) ? Date.parse(a.properties.startTime) : Infinity;
    const tb = (b.properties && b.properties.startTime) ? Date.parse(b.properties.startTime) : Infinity;
    return ta - tb;
  });

  const payloadMap = new Map();
  if (includeActionPayloads && rawActions.length) {
    await mapLimit(rawActions, concurrency, async (act) => {
      payloadMap.set(act.name, await api.getActionPayload(act));
    });
  }

  const actions = rawActions.map((act, index) => {
    const ap = act.properties || {};
    const sMs = ap.startTime ? Date.parse(ap.startTime) : NaN;
    const eMs = ap.endTime ? Date.parse(ap.endTime) : NaN;
    const pl = payloadMap.get(act.name);
    const out = {
      name: act.name,
      type: act.type || ap.type || 'Unknown',
      index,
      status: ap.status || null,
      code: ap.code || null,
      startTime: ap.startTime || null,
      endTime: ap.endTime || null,
      durationMs: Number.isFinite(sMs) && Number.isFinite(eMs) ? Math.max(0, eMs - sMs) : null,
      error: ap.error || null,
    };
    if (pl) {
      out.inputs = pl.inputs;
      out.outputs = pl.outputs;
    }
    return out;
  });

  return {
    schemaVersion: '1.0',
    flowId,
    ...summary,
    runError: p.error || null,
    trigger: {
      name: trig.name || null,
      status: trig.status || null,
      startTime: trig.startTime || null,
      endTime: trig.endTime || null,
      inputs: trigInputs,
      outputs: trigOutputs,
    },
    actions,
    actionsError,
  };
}

module.exports = {
  jsonContains,
  runSummary,
  filterRuns,
  parseTimeInput,
  validateTimeRange,
  buildRunsFilter,
  mapLimit,
  summarizeScanErrors,
  fetchRunsInWindow,
  listRunsInWindow,
  scanRunActions,
  findRunsByRecordId,
  findRunsByTriggerValues,
  findRunsByActionText,
  findActionsByText,
  getNthAction,
  getActionByName,
  getRunDetail,
};
