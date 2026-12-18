'use strict';

/**
 * capabilities.js — resolve the two MCP capabilities this tool needs:
 *   listTables    → table catalogue of an environment
 *   describeTable → column/attribute metadata of one table
 *
 * Same philosophy as the locator: discover, never guess. A missing capability
 * becomes an UNSUPPORTED result in the report, not an empty "no differences"
 * verdict.
 */

const PATTERNS = {
  listTables: [
    /^list[_-]?tables?$/i,
    /get[_-]?tables$/i,
    /tables?[_-]?(list|read|describe)$/i,
    /list[_-]?entities$/i,
    /(?:entity|entities|table|tables)[_-]?list$/i,
    /describe[_-]?(environment|org|metadata)/i,
  ],
  describeTable: [
    /^(describe|get|read)[_-]?table$/i,
    /(?:table|entity)[_-]?(metadata|schema|info|definition)$/i,
    /(get|list)[_-]?(columns|attributes|fields)$/i,
    /^(describe|get)[_-]?entity$/i,
  ],
};

const ARG_PATTERNS = {
  table: /^(table|table_?name|entity|entity_?name|logical_?name|entity_?logical_?name|collection)$/i,
};

function extractArgs(tool) {
  const props = (tool && tool.inputSchema && tool.inputSchema.properties) || {};
  const keys = Object.keys(props);
  const table = keys.find((k) => ARG_PATTERNS.table.test(k)) || null;
  return { table, allProps: props, required: new Set((tool.inputSchema && tool.inputSchema.required) || []) };
}

function resolveCapabilities(tools = [], toolMap = {}) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const out = { missing: [], byName, args: {} };
  for (const cap of Object.keys(PATTERNS)) {
    const pinned = toolMap[cap];
    if (pinned) {
      if (!byName.has(pinned)) {
        out[cap] = null;
        out.missing.push(`${cap}（config 指定 "${pinned}"，服务端无此工具）`);
        continue;
      }
      out[cap] = byName.get(pinned);
      out.args[cap] = extractArgs(out[cap]);
      continue;
    }
    let found = null;
    for (const re of PATTERNS[cap]) {
      found = tools.find((t) => t && typeof t.name === 'string' && re.test(t.name)) || null;
      if (found) break;
    }
    out[cap] = found;
    if (found) out.args[cap] = extractArgs(found);
    else out.missing.push(cap);
  }
  return out;
}

function describeTools(tools = []) {
  return tools.map((t) => ({
    name: t.name,
    description: (t.description || '').split('\n')[0].slice(0, 200),
    args: Object.keys((t.inputSchema && t.inputSchema.properties) || {}),
  }));
}

module.exports = { PATTERNS, ARG_PATTERNS, extractArgs, resolveCapabilities, describeTools };
