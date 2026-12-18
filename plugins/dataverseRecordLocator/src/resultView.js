'use strict';

/**
 * resultView.js — normalise raw MCP tool output into plain records.
 *
 * A CallToolResult is loosely specified: the data may sit in
 * `structuredContent`, or in `content[0].text` as a JSON string, wrapped in
 * `value` / `records` / `items` / `rows`, and each record carries OData
 * annotations (`field@OData.Community.Display.V1.FormattedValue`).
 *
 * Everything downstream (CLI table, UI, JSON export) consumes the shape
 * produced here, so this is the single place that knows about MCP quirks.
 */

const errors = require('./errors');

const ARRAY_KEYS = ['value', 'records', 'items', 'rows', 'data', 'results', 'entities', 'tables', 'attributes', 'columns', 'fields'];
const NEST_KEYS = ['result', 'body', 'payload', 'output'];
const ANNOTATION_RE = /^(.+)@(OData\.Community\.Display\.V1\.FormattedValue|Microsoft\.Dynamics\.CRM\.(lookuplogicalname|associatednavigationproperty))$/;

function textOf(result) {
  if (!result) return '';
  if (Array.isArray(result.content)) {
    return result.content
      .filter((c) => c && (c.type === 'text' || typeof c.text === 'string'))
      .map((c) => c.text)
      .join('\n');
  }
  return '';
}

/** Recursively find the first array of records inside an arbitrary JSON node. */
function asRecordArray(node, depth = 0) {
  if (node == null || depth > 6) return null;
  if (Array.isArray(node)) {
    // array of objects = records; array of scalars = field list, not records
    return node.every((x) => x && typeof x === 'object' && !Array.isArray(x)) ? node : null;
  }
  if (typeof node !== 'object') return null;
  for (const key of ARRAY_KEYS) {
    if (Array.isArray(node[key]) && node[key].every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
      return node[key];
    }
  }
  for (const key of NEST_KEYS) {
    const found = asRecordArray(node[key], depth + 1);
    if (found) return found;
  }
  // A single record object (has an id-ish property) — treat as one-row result.
  const keys = Object.keys(node);
  if (keys.some((k) => /^(_?[a-z0-9_]+id|id)$/i.test(k))) return [node];
  return null;
}

/** Collect every JSON payload carried by a tool result. */
function payloads(result) {
  const out = [];
  if (result && result.structuredContent) out.push(result.structuredContent);
  if (result && Array.isArray(result.content)) {
    for (const c of result.content) {
      if (!c) continue;
      if (typeof c.text === 'string') {
        try { out.push(JSON.parse(c.text)); } catch (e) { /* plain text */ }
      } else if (c.type === 'resource' && c.resource && typeof c.resource.text === 'string') {
        try { out.push(JSON.parse(c.resource.text)); } catch (e) { /* ignore */ }
      }
    }
  }
  return out;
}

/**
 * Extract records from a tools/call result.
 * Throws with the server's message when the tool reported an error — an empty
 * list must never be produced for a failure.
 */
function extractRecords(result) {
  if (!result) throw errors.mcpUnavailable('MCP 工具没有返回任何结果');
  if (result.isError) {
    const errText = textOf(result).trim() || 'MCP 工具调用返回错误';
    throw errors.classify(new Error(errText));
  }
  for (const payload of payloads(result)) {
    const arr = asRecordArray(payload);
    if (arr) return arr;
  }
  // Empty result sets are legitimate: {"value": []} or a "no records" text.
  const texts = textOf(result);
  if (/no (records?|rows?|data)|0 (records?|rows?)|empty/i.test(texts)) return [];
  if (!texts && !(result.content && result.content.length)) return [];
  return [];
}

/** Extract a flat list of names from a metadata/tables response. */
function extractNameList(result, keys = ['logicalName', 'logicalname', 'name', 'entityName', 'tableName']) {
  const out = [];
  for (const payload of payloads(result)) {
    const arr = asRecordArray(payload);
    if (!arr) continue;
    for (const row of arr) {
      for (const k of keys) {
        if (typeof row[k] === 'string' && row[k]) { out.push(row[k]); break; }
        if (row.properties && typeof row.properties[k] === 'string') { out.push(row.properties[k]); break; }
      }
    }
    if (out.length) break;
  }
  return [...new Set(out)];
}

/**
 * Reduce a record to the requested fields, keeping the display value the
 * platform computed (lookups and choices are useless as raw GUIDs/ints).
 */
function pickFields(record, fields) {
  const values = {};
  const display = {};
  const annotations = {};
  if (!record || typeof record !== 'object') return { values, display, annotations };

  for (const [key, value] of Object.entries(record)) {
    const m = ANNOTATION_RE.exec(key);
    if (m) {
      const base = m[1];
      if (m[2].startsWith('OData')) annotations[base] = value;
      continue;
    }
  }

  const wanted = Array.isArray(fields) && fields.length ? fields : null;
  const keys = wanted || Object.keys(record).filter((k) => !k.includes('@'));
  for (const field of keys) {
    if (field in record) {
      values[field] = record[field];
      if (annotations[field] != null) display[field] = annotations[field];
    } else {
      values[field] = null;
    }
  }
  return { values, display, annotations };
}

const KNOWN_FK_ID_FIELDS = new Set([
  'ownerid',
  'transactioncurrencyid',
  'stageid',
  'processid',
  'regardingobjectid',
  'parentcustomerid',
  'parentaccountid',
  'parentcontactid',
  'parentbusinessunitid',
  'masterid',
  'slaid',
  'slainvokedid',
  'entityimageid',
]);

/** Primary key guess for a record of `table`. */
function recordIdOf(record, table, primaryIdField = null) {
  if (!record || typeof record !== 'object') return null;
  if (primaryIdField && typeof record[primaryIdField] === 'string' && record[primaryIdField]) {
    return record[primaryIdField];
  }
  if (table) {
    const pk = `${table}id`;
    if (typeof record[pk] === 'string' && record[pk]) return record[pk];
    const pkLower = pk.toLowerCase();
    const ciHit = Object.keys(record).find((k) => k.toLowerCase() === pkLower && typeof record[k] === 'string' && record[k]);
    if (ciHit) return record[ciHit];
  }
  if (typeof record.activityid === 'string' && record.activityid) return record.activityid;
  if (typeof record.id === 'string' && record.id) return record.id;

  // Fallback: avoid lookup/underscore keys and known foreign-key *id fields.
  const candidates = Object.keys(record).filter((k) => (
    /^[a-z][a-z0-9_]*id$/i.test(k)
    && !KNOWN_FK_ID_FIELDS.has(k.toLowerCase())
    && typeof record[k] === 'string'
    && record[k]
  ));
  if (!candidates.length) return null;
  return record[candidates[0]];
}

/**
 * Turn a tools/call result into the tool's canonical result shape.
 * @returns {{ table, count, records: Array<{id, values, display}>, ids: string[] }}
 */
function summarizeRecords(result, { table, fields = [], primaryIdField = null } = {}) {
  const raw = extractRecords(result);
  const records = raw.map((r) => {
    const picked = pickFields(r, fields);
    return { id: recordIdOf(r, table, primaryIdField), values: picked.values, display: picked.display };
  });
  return {
    table,
    count: records.length,
    records,
    ids: records.map((r) => r.id).filter(Boolean),
  };
}

module.exports = {
  textOf,
  payloads,
  asRecordArray,
  extractRecords,
  extractNameList,
  pickFields,
  recordIdOf,
  summarizeRecords,
};
