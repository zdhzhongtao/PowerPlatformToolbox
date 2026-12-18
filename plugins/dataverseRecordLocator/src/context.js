'use strict';

/**
 * context.js — carry diagnostic context between the three tools without
 * coupling them. The Power Automate log tool hands over
 * { runId, flowId, environment, table, recordId }; this tool reads it from a
 * CLI flag, a JSON file, or a URL query, and never reaches into the other
 * tool's source.
 */

const fs = require('fs');
const { isGuid } = require('./querySpec');
const errors = require('./errors');

const FIELDS = ['runId', 'flowId', 'environment', 'table', 'tableName', 'recordId', 'timestamp', 'note'];

function pickKnown(obj) {
  const out = {};
  for (const f of FIELDS) {
    if (obj[f] != null && String(obj[f]).trim() !== '') out[f] = String(obj[f]).trim();
  }
  if (out.tableName && !out.table) out.table = out.tableName;
  if (out.tableName) delete out.tableName;
  return out;
}

/**
 * Parse context from one of:
 *   - a JSON string            '{"table":"fep_eventlog","recordId":"..."}'
 *   - a JSON file path         'ctx.json'
 *   - a URL with a query       'http://localhost:3463/?table=...&id=...'
 * Returns {} for empty input.
 */
function parseContext(input) {
  if (input == null) return {};
  let raw = String(input).trim();
  if (!raw) return {};

  if (/^https?:\/\//i.test(raw)) {
    let url;
    try { url = new URL(raw); } catch (e) { throw errors.badRequest(`上下文 URL 无法解析: ${raw}`); }
    const q = url.searchParams;
    const ctx = pickKnown({
      table: q.get('table') || q.get('tableName'),
      recordId: q.get('recordId') || q.get('id'),
      runId: q.get('runId'),
      flowId: q.get('flowId'),
      environment: q.get('environment'),
      note: q.get('note'),
    });
    return validateContext(ctx, { allowPartial: true });
  }

  if (raw.startsWith('@') && fs.existsSync(raw.slice(1))) raw = fs.readFileSync(raw.slice(1), 'utf8');
  else if (fs.existsSync(raw) && fs.statSync(raw).isFile()) raw = fs.readFileSync(raw, 'utf8');

  if (raw.trim().startsWith('{')) {
    let obj;
    try { obj = JSON.parse(raw); } catch (e) { throw errors.badRequest(`上下文 JSON 无法解析: ${e.message}`); }
    // accept {"matchedRuns":[...]} style output too — take the first hit
    if (obj && Array.isArray(obj.matchedRuns) && obj.matchedRuns.length === 1) {
      obj = { ...obj, ...obj.matchedRuns[0], recordId: obj.matchedRuns[0].recordId };
    }
    return validateContext(pickKnown(obj), { allowPartial: true });
  }

  // bare key=value pairs, space or semicolon separated
  if (/=/.test(raw)) {
    const obj = {};
    for (const pair of raw.split(/[;\s]+/)) {
      const i = pair.indexOf('=');
      if (i > 0) obj[pair.slice(0, i)] = pair.slice(i + 1);
    }
    return validateContext(pickKnown(obj), { allowPartial: true });
  }

  throw errors.badRequest(`无法识别的上下文格式: "${raw.slice(0, 60)}"`);
}

/**
 * Validate context values.
 * `allowPartial` keeps whatever is usable and drops the rest — a context that
 * cannot be trusted must never be silently "filled in" with a guess.
 */
function validateContext(ctx, { allowPartial = false } = {}) {
  const out = { ...ctx };
  const dropped = [];
  if (out.recordId && !isGuid(out.recordId)) { dropped.push('recordId'); delete out.recordId; }
  if (out.table && !/^[a-z][a-z0-9_]{0,62}$/.test(out.table)) { dropped.push('table'); delete out.table; }
  if (out.runId) out.runId = String(out.runId);
  if (dropped.length && !allowPartial) {
    throw errors.badRequest(`上下文字段不合法: ${dropped.join(', ')}`);
  }
  if (dropped.length) out.droppedInvalid = dropped;
  return out;
}

/** Context object → query string, for deep-linking into the locator UI. */
function toQueryString(ctx) {
  const q = new URLSearchParams();
  if (ctx.table) q.set('table', ctx.table);
  if (ctx.recordId) q.set('recordId', ctx.recordId);
  if (ctx.runId) q.set('runId', ctx.runId);
  if (ctx.flowId) q.set('flowId', ctx.flowId);
  if (ctx.environment) q.set('environment', ctx.environment);
  return q.toString();
}

/** Merge explicit flags over context (explicit wins). */
function mergeContext(ctx, flags = {}) {
  const out = { ...(ctx || {}) };
  for (const [k, v] of Object.entries(flags)) {
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  return out;
}

module.exports = { parseContext, validateContext, toQueryString, mergeContext, FIELDS };
