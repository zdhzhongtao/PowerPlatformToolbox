'use strict';

/**
 * failures.js
 * Failure extraction + clustering for Power Automate runs.
 *
 * Pure functions (no HTTP) so they can be unit-tested; the single scan
 * function `collectFailures()` takes an api instance and walks a run window.
 *
 * Design notes:
 * - We only surface what is needed for triage: action name, error code,
 *   one-line message. Raw payloads stay out of the summary UI (the CLI can
 *   still dump them) so the main view does not become a JSON wall.
 * - Message normalisation is deliberately conservative: GUIDs / timestamps /
 *   long digit runs are collapsed so the same error clusters, but wording is
 *   preserved. The error code is part of the cluster key, so different codes
 *   never merge.
 */

const { fetchRunsInWindow, mapLimit } = require('./query');

const MAX_MESSAGE_LEN = 240;
const MAX_RUN_IDS_PER_CLUSTER = 50;

/** Safe nested read: dig(obj, ['body','error','code']). */
function dig(obj, pathParts) {
  let cur = obj;
  for (const p of pathParts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

function firstString(...vals) {
  for (const v of vals) {
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number') return String(v);
  }
  return null;
}

/**
 * Pull the most specific error code available for a failed action.
 * Preference order mirrors what Power Automate actually shows in the portal:
 * the connector/service error code first, the engine code as fallback.
 */
function extractErrorCode(action, outputs) {
  const props = (action && action.properties) || {};
  return firstString(
    dig(outputs, ['body', 'error', 'code']),
    dig(outputs, ['error', 'code']),
    dig(outputs, ['body', 'code']),
    dig(outputs, ['code']),
    dig(props, ['error', 'code']),
    dig(outputs, ['body', 'error', 'innererror', 'code']),
    dig(props, ['code'])
  );
}

function extractErrorMessage(action, outputs) {
  const props = (action && action.properties) || {};
  return firstString(
    dig(outputs, ['body', 'error', 'message']),
    dig(outputs, ['error', 'message']),
    dig(outputs, ['body', 'message']),
    dig(outputs, ['message']),
    dig(props, ['error', 'message']),
    dig(outputs, ['body', 'error', 'innererror', 'message'])
  );
}

/**
 * Normalise an error message for clustering.
 * GUIDs, ISO timestamps and long digit runs become placeholders so retries of
 * the same logical error land in one bucket; the wording itself is untouched.
 */
function normalizeMessage(message) {
  if (!message) return '';
  let s = String(message);
  s = s.replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, '<guid>');
  s = s.replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z?\b/g, '<time>');
  // Power Automate request/run tracking ids look like
  //   08584070840623138762527558833CU19
  // They differ on every retry, so they must not split one logical error into
  // a cluster per occurrence (observed against a real environment).
  s = s.replace(/\b\d{10,}[A-Za-z]{1,4}\d{0,6}\b/g, '<trackingid>');
  s = s.replace(/\b[0-9a-fA-F]{16,}\b/g, '<id>');
  s = s.replace(/\b\d{10,}\b/g, '<num>');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > MAX_MESSAGE_LEN) s = s.slice(0, MAX_MESSAGE_LEN) + '…';
  return s;
}

/**
 * Build a failure entry from one run.
 *
 * @param {object} run       raw run resource ({ name, properties })
 * @param {Array}  actions   raw action resources that FAILED (may be empty)
 * @param {Map}    payloads  Map<actionName, {inputs, outputs}>
 */
function buildRunFailure(run, actions, payloads) {
  const props = (run && run.properties) || {};
  const runId = (run && run.name) || null;
  const entries = [];

  for (const action of actions || []) {
    const name = action.name;
    const payload = (payloads && payloads.get(name)) || {};
    const code = extractErrorCode(action, payload.outputs);
    const message = extractErrorMessage(action, payload.outputs);
    entries.push({
      runId,
      runStatus: props.status || null,
      startTime: props.startTime || null,
      endTime: props.endTime || null,
      actionName: name || '(unknown action)',
      errorCode: code || 'UnknownError',
      errorMessage: message || '(no error message returned)',
      normalizedMessage: normalizeMessage(message),
    });
  }

  // No granular failed action (e.g. the run failed before/at the trigger, or
  // the actions list is unavailable) — fall back to run-level error info so the
  // run still shows up in the summary instead of silently disappearing.
  // Only for runs that actually failed: a Succeeded run has no failure to add.
  const runFailed = String(props.status || '').toLowerCase() === 'failed';
  if (!entries.length && runFailed) {
    const code = firstString(dig(props, ['error', 'code']), dig(props, ['code'])) || 'UnknownError';
    const message = firstString(dig(props, ['error', 'message']), dig(props, ['message']));
    entries.push({
      runId,
      runStatus: props.status || null,
      startTime: props.startTime || null,
      endTime: props.endTime || null,
      actionName: '(run level)',
      errorCode: code,
      errorMessage: message || '(no error message returned)',
      normalizedMessage: normalizeMessage(message),
    });
  }
  return entries;
}

function clusterKey(entry) {
  return [entry.actionName, entry.errorCode, entry.normalizedMessage].join('\u0001');
}

/**
 * Group failure entries that share action name + error code + normalised
 * message. Returns clusters sorted by occurrence count (desc), then by most
 * recent occurrence.
 *
 * @param {Array} entries
 * @returns {Array} clusters
 */
function clusterFailures(entries) {
  const buckets = new Map();
  for (const e of entries || []) {
    const key = clusterKey(e);
    let c = buckets.get(key);
    if (!c) {
      c = {
        key,
        actionName: e.actionName,
        errorCode: e.errorCode,
        errorMessage: e.errorMessage,
        normalizedMessage: e.normalizedMessage,
        count: 0,
        firstOccurred: null,
        lastOccurred: null,
        runIds: [],
      };
      buckets.set(key, c);
    }
    c.count += 1;
    const t = e.startTime ? new Date(e.startTime).getTime() : null;
    if (t != null && !Number.isNaN(t)) {
      if (c.firstOccurred == null || t < new Date(c.firstOccurred).getTime()) c.firstOccurred = e.startTime;
      if (c.lastOccurred == null || t > new Date(c.lastOccurred).getTime()) {
        c.lastOccurred = e.startTime;
        // newest wording wins — it is the most likely current one
        c.errorMessage = e.errorMessage;
      }
    }
    if (e.runId && !c.runIds.some((r) => r.runId === e.runId)) {
      if (c.runIds.length < MAX_RUN_IDS_PER_CLUSTER) {
        c.runIds.push({ runId: e.runId, startTime: e.startTime || null });
      }
    }
  }

  const clusters = [...buckets.values()];
  for (const c of clusters) {
    c.runIds.sort((a, b) => {
      const ta = a.startTime ? new Date(a.startTime).getTime() : -Infinity;
      const tb = b.startTime ? new Date(b.startTime).getTime() : -Infinity;
      return tb - ta;
    });
  }
  clusters.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    const ta = a.lastOccurred ? new Date(a.lastOccurred).getTime() : 0;
    const tb = b.lastOccurred ? new Date(b.lastOccurred).getTime() : 0;
    return tb - ta;
  });
  return clusters;
}

/**
 * Walk a run window and build a failure summary.
 *
 * @param {PowerAutomateApi} api
 * @param {object} opts { flowId, top, orderBy, status, from, to, concurrency, onProgress, includeSucceeded }
 */
async function collectFailures(api, {
  flowId, top = 5000, orderBy = 'desc', status = 'Failed', from = null, to = null,
  concurrency = 8, onProgress, signal,
} = {}) {
  const { runs: candidates, seen, cancelled: fetchCancelled } = await fetchRunsInWindow(api, {
    flowId, top, orderBy, status, from, to, onProgress, signal,
  });

  const results = await mapLimit(
    candidates,
    concurrency,
    async (run) => {
      const actions = await api.getActions(flowId, run.name);
      const failed = actions.filter((a) => ((a.properties || {}).status) === 'Failed');
      const payloads = new Map();
      // Fetch payloads only for the actions that actually failed.
      await Promise.all(failed.map(async (a) => {
        try {
          payloads.set(a.name, await api.getActionPayload(a));
        } catch (e) {
          payloads.set(a.name, { inputs: null, outputs: null });
        }
      }));
      return buildRunFailure(run, failed, payloads);
    },
    (done) => { if (onProgress) onProgress({ phase: 'failure-scan', checked: done + 1, total: candidates.length }); },
    { signal }
  );

  const entries = [];
  const runDetails = [];
  let errorCount = 0;
  let sampleError = null;
  results.forEach((r) => {
    if (!r) return;
    if (r.error) {
      errorCount++;
      const msg = r.error && r.error.message ? r.error.message.split('\n')[0] : 'scan failed';
      if (!sampleError) sampleError = msg;
      runDetails.push({ runId: null, error: msg, entries: [] });
      return;
    }
    entries.push(...r.value);
    runDetails.push({ entries: r.value });
  });

  return {
    totalRuns: seen,
    scanned: results.filter(Boolean).length,
    failedRuns: runDetails.filter((d) => d.entries && d.entries.length).length,
    entries,
    clusters: clusterFailures(entries),
    scanErrors: { count: errorCount, sample: sampleError },
    cancelled: Boolean(fetchCancelled || (signal && signal.aborted)),
  };
}

module.exports = {
  dig,
  extractErrorCode,
  extractErrorMessage,
  normalizeMessage,
  buildRunFailure,
  clusterFailures,
  clusterKey,
  collectFailures,
};
