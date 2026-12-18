'use strict';

/**
 * capabilities.js
 * Map abstract needs (list tables / describe a table / query records) onto the
 * tools an MCP server actually exposes.
 *
 * Why discovery instead of hard-coded names: the Dataverse MCP server is a
 * preview surface and its tool names are not guaranteed stable. A tool that
 * silently guessed a name would look like "no data" when the truth is
 * "capability not found" — exactly the failure mode the plan forbids. So we
 * resolve by name pattern + input schema, let config pin exact names, and
 * report anything unresolved as UNSUPPORTED with the real catalogue attached.
 */

const CAPABILITY_PATTERNS = {
  listTables: [
    /^list[_-]?tables?$/i,
    /get[_-]?tables$/i,
    /tables?[_-]?(list|read|describe)$/i,
    /list[_-]?entities$/i,
    /(?:entity|entities|table|tables)[_-]?list$/i,
    /describe[_-]?(environment|org)/i,
  ],
  describeTable: [
    /^(describe|get|read)[_-]?table$/i,
    /(?:table|entity)[_-]?(metadata|schema|info|definition)$/i,
    /(get|list)[_-]?(columns|attributes|fields)$/i,
    /^(describe|get)[_-]?entity$/i,
  ],
  queryRecords: [
    /^(query|search|read|retrieve|list)[_-]?(records?|rows|data|entity)$/i,
    /^(query|search)$/i,
    /^fetch[_-]?xml$/i,
    /^(get|read)[_-]?record$/i,
    /odata[_-]?query/i,
  ],
};

const ARG_PATTERNS = {
  table: /^(table|table_?name|entity|entity_?name|logical_?name|entity_?logical_?name|collection)$/i,
  filter: /^(filter|odata_?filter|query|where|condition|criteria|search|search_?term)$/i,
  select: /^(select|fields|columns|attributes|properties|field_?list)$/i,
  top: /^(top|limit|count|max_?records|page_?size|first|maxrows)$/i,
  id: /^(id|record_?id|guid|row_?id|recordid)$/i,
  orderBy: /^(order_?by|orderby|sort|sort_?by|sortby)$/i,
  fetchXml: /^(fetch_?xml|fetchxml)$/i,
};

function toolLabel(tool) {
  return (tool && (tool.name || tool.title)) || '(unnamed tool)';
}

/** Pick the first tool whose name matches one of the patterns. */
function matchTool(tools, patterns) {
  for (const re of patterns) {
    const hit = tools.find((t) => t && typeof t.name === 'string' && re.test(t.name));
    if (hit) return hit;
  }
  return null;
}

/**
 * Work out which input-schema property carries each needed argument.
 * Returns null for anything the schema does not advertise — callers then omit
 * that argument rather than inventing a name.
 */
function extractArgs(tool) {
  const props = (tool && tool.inputSchema && tool.inputSchema.properties) || {};
  const keys = Object.keys(props);
  const out = {};
  for (const [arg, re] of Object.entries(ARG_PATTERNS)) {
    const key = keys.find((k) => re.test(k));
    out[arg] = key || null;
  }
  out.required = new Set((tool && tool.inputSchema && tool.inputSchema.required) || []);
  out.allProps = props;
  return out;
}

/**
 * @param {Array} tools     tools/list result
 * @param {object} toolMap  optional explicit mapping { listTables: 'name', ... }
 * @returns {{listTables, describeTable, queryRecords, missing: string[], byName: Map}}
 */
function resolveCapabilities(tools = [], toolMap = {}) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const resolved = {};
  const missing = [];

  for (const capability of Object.keys(CAPABILITY_PATTERNS)) {
    const pinned = toolMap[capability];
    if (pinned) {
      if (!byName.has(pinned)) {
        missing.push(`${capability} (config 指定了 "${pinned}"，但服务端没有这个工具)`);
        resolved[capability] = null;
        continue;
      }
      resolved[capability] = byName.get(pinned);
      continue;
    }
    const found = matchTool(tools, CAPABILITY_PATTERNS[capability]);
    resolved[capability] = found;
    if (!found) missing.push(capability);
  }

  resolved.missing = missing;
  resolved.byName = byName;
  resolved.args = {};
  for (const [cap, tool] of Object.entries(resolved)) {
    if (tool && tool.name) resolved.args[cap] = extractArgs(tool);
  }
  return resolved;
}

/** Human readable catalogue, used in UNSUPPORTED messages and `tools` command. */
function describeTools(tools = []) {
  return tools.map((t) => {
    const args = extractArgs(t);
    const argList = Object.keys(t.inputSchema && t.inputSchema.properties || {});
    return {
      name: t.name,
      description: (t.description || '').split('\n')[0].slice(0, 200),
      args: argList,
      capabilityHints: {
        table: args.table, filter: args.filter, select: args.select,
        top: args.top, id: args.id, orderBy: args.orderBy,
      },
    };
  });
}

module.exports = {
  CAPABILITY_PATTERNS,
  ARG_PATTERNS,
  resolveCapabilities,
  extractArgs,
  describeTools,
  toolLabel,
};
