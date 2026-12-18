'use strict';

/**
 * config.js — source/target environment configuration.
 *
 * Two environments, each with its own tenant/authority/scope. Validation is
 * strict on purpose: comparing an environment with itself (or comparing two
 * URLs that differ only by trailing slash) would produce a report full of
 * MATCH rows and no signal, so that is rejected up front.
 */

const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.join(__dirname, '..');
const isPackaged = () => !!process.pkg;
const DATA_DIR = isPackaged() ? path.dirname(process.execPath) : PROJECT_ROOT;
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const CACHE_DIR = path.join(DATA_DIR, '.cache');
const CACHE_FILE = path.join(CACHE_DIR, 'comparer-token-cache.json');

const MCP_SCOPE_SUFFIX = '/api/mcp/mcp.tools';

/** Columns that carry no configuration signal — ignored by default. */
const DEFAULT_IGNORED_ATTRIBUTES = [
  'createdon', 'modifiedon', 'createdby', 'modifiedby', 'overwritetime',
  'ownerid', 'owninguser', 'owningteam', 'owningbusinessunit',
  'statecode', 'statuscode', 'versionnumber', 'importsequencenumber',
  'timezoneruleversionnumber', 'utcconversiontimezonecode', 'solutionid',
  'supportingsolutionid', 'componentstate', 'iscustomizable',
];

/** Column properties compared by default (attribute whitelist). */
const DEFAULT_ATTRIBUTE_WHITELIST = [
  'attributeType', 'requiredLevel', 'maxLength', 'precision', 'minValue',
  'maxValue', 'format', 'isCustomAttribute', 'targets', 'options',
  'isPrimaryId', 'isPrimaryName', 'isValidForCreate', 'isValidForUpdate',
];

/**
 * Table logical-name prefixes that belong to platform/solution plumbing rather
 * than business configuration. They are skipped by default because in a real
 * environment they produce hundreds of ONLY_SOURCE rows that drown the signal.
 *
 * Skipping is never silent: the report lists every skipped table, and setting
 * `compare.tables.ignoreSystemPrefixes: []` in config.json disables the filter.
 */
const DEFAULT_IGNORED_TABLE_PREFIXES = ['adx_', 'mspp_', 'msfp_', 'msdynmkt_', 'msdyn_'];

/** Table-level properties compared once a table exists on both sides. */
const DEFAULT_TABLE_PROPS = ['schemaName', 'displayName', 'isCustom'];

function normalizeEnvUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function buildEnv(raw, key) {
  if (!raw || typeof raw !== 'object') throw new Error(`config.json: environments.${key} 缺失`);
  const environmentUrl = normalizeEnvUrl(raw.environmentUrl);
  if (!environmentUrl) throw new Error(`config.json: environments.${key}.environmentUrl 必填`);
  if (!/^https:\/\/[^\s/]+$/i.test(environmentUrl)) {
    throw new Error(`config.json: environments.${key}.environmentUrl 必须是 https://<org>.<cloud> 形式，实际为 "${raw.environmentUrl}"`);
  }
  return {
    key,
    name: raw.name || key,
    environmentUrl,
    environmentId: raw.environmentId || null,
    tenantId: raw.tenantId || null,
    authority: raw.authority ? String(raw.authority).trim().replace(/\/+$/, '') : null,
    knownAuthorities: Array.isArray(raw.knownAuthorities) ? raw.knownAuthorities.map(String) : null,
    mcpEndpoint: raw.mcpEndpoint || `${environmentUrl}/api/mcp`,
    scopes: Array.isArray(raw.scopes) && raw.scopes.length
      ? raw.scopes.slice()
      : [`${environmentUrl}${MCP_SCOPE_SUFFIX}`, `${environmentUrl}/.default`],
    loginHint: raw.loginHint || '',
    edgeProfileDirectory: raw.edgeProfileDirectory || null,
  };
}

function normalizeConfig(cfg) {
  const out = JSON.parse(JSON.stringify(cfg || {}));
  out.auth = out.auth || {};
  out.auth.authority = (out.auth.authority || 'https://login.microsoftonline.com').replace(/\/+$/, '');
  out.auth.redirectPort = out.auth.redirectPort || 3466;

  const envs = out.environments || {};
  out.environments = {
    source: buildEnv(envs.source, 'source'),
    target: buildEnv(envs.target, 'target'),
  };
  // Fall back to the shared auth block for anything an env did not specify.
  for (const key of ['source', 'target']) {
    const env = out.environments[key];
    if (!env.authority) env.authority = out.auth.authority;
    if (!env.tenantId) env.tenantId = out.auth.tenantId || null;
    if (!env.loginHint) env.loginHint = out.auth.loginHint || '';
    if (!env.edgeProfileDirectory && out.auth.edgeProfileDirectory) {
      env.edgeProfileDirectory = out.auth.edgeProfileDirectory;
    }
    if (!env.knownAuthorities && Array.isArray(out.auth.knownAuthorities)) {
      env.knownAuthorities = out.auth.knownAuthorities.map(String);
    }
    if (!env.scopes.length) env.scopes = [`${env.environmentUrl}${MCP_SCOPE_SUFFIX}`];
  }

  const cmp = out.compare || {};
  const tablesCfg = cmp.tables || {};
  out.compare = {
    attributeWhitelist: Array.isArray(cmp.attributeWhitelist) && cmp.attributeWhitelist.length
      ? cmp.attributeWhitelist.slice()
      : DEFAULT_ATTRIBUTE_WHITELIST.slice(),
    ignoreAttributes: Array.isArray(cmp.ignoreAttributes)
      ? cmp.ignoreAttributes.slice()
      : DEFAULT_IGNORED_ATTRIBUTES.slice(),
    tableProps: Array.isArray(cmp.tableProps) && cmp.tableProps.length
      ? cmp.tableProps.slice()
      : DEFAULT_TABLE_PROPS.slice(),
    tables: {
      include: Array.isArray(tablesCfg.include) ? tablesCfg.include.slice() : [],
      exclude: Array.isArray(tablesCfg.exclude) ? tablesCfg.exclude.slice() : [],
      maxTables: tablesCfg.maxTables || 300,
      // An explicit empty array means "compare everything, filter nothing".
      ignoreSystemPrefixes: Array.isArray(tablesCfg.ignoreSystemPrefixes)
        ? tablesCfg.ignoreSystemPrefixes.map((p) => String(p).toLowerCase()).filter(Boolean)
        : DEFAULT_IGNORED_TABLE_PREFIXES.slice(),
    },
    maxAttributesPerTable: cmp.maxAttributesPerTable || 500,
    timeoutMs: cmp.timeoutMs || 60000,
    optionsCompare: cmp.optionsCompare !== false,
    // 'basic' = value + label; 'full' adds description/color/state.
    optionsCompareDepth: cmp.optionsCompareDepth === 'full' ? 'full' : 'basic',
    concurrency: Math.min(Math.max(Number(cmp.concurrency) || 4, 1), 16),
    cacheTtlMs: cmp.cacheTtlMs === 0 ? 0 : (Number(cmp.cacheTtlMs) || 300000),
  };

  out.mcp = { toolMap: {}, ...(out.mcp || {}) };
  out.server = { port: 3465, ...(out.server || {}) };
  return out;
}

/**
 * Values that are obviously still template text. Comparing against
 * `https://orgXXXXXXXX.crm.dynamics.com` does not fail fast — it fails as a DNS
 * error several minutes in, which reads like "the tool is broken". Detect these
 * up front and say exactly which field to fill.
 */
function detectPlaceholders(cfg) {
  const issues = [];
  const check = (label, value) => {
    const s = String(value == null ? '' : value).trim();
    if (!s) return;
    if (/[Xx]{4,}|[Yy]{4,}/.test(s) || /<[^>]+>/.test(s) || /\bYOUR[_-]?/i.test(s) || /example\.com/i.test(s)) {
      issues.push({ field: label, value: s });
    }
  };
  if (cfg && cfg.auth) {
    check('auth.clientId', cfg.auth.clientId);
    check('auth.tenantId', cfg.auth.tenantId);
  }
  const envs = (cfg && cfg.environments) || {};
  for (const key of ['source', 'target']) {
    const env = envs[key];
    if (!env) continue;
    check(`environments.${key}.environmentUrl`, env.environmentUrl);
    check(`environments.${key}.tenantId`, env.tenantId);
    // A default mcpEndpoint is derived from environmentUrl; reporting both would
    // point at a symptom instead of the field that actually needs editing.
    const derived = env.mcpEndpoint && env.environmentUrl
      && String(env.mcpEndpoint).startsWith(String(env.environmentUrl));
    if (!derived) check(`environments.${key}.mcpEndpoint`, env.mcpEndpoint);
  }
  return issues;
}

/** Structural validation — returns a list of problems, empty when OK. */
function validateConfig(cfg) {
  const problems = [];
  for (const key of ['source', 'target']) {
    const env = cfg.environments && cfg.environments[key];
    if (!env) { problems.push(`environments.${key} 缺失`); continue; }
    if (!env.environmentUrl) problems.push(`environments.${key}.environmentUrl 必填`);
    if (!/^https:\/\//i.test(env.environmentUrl || '')) problems.push(`environments.${key}.environmentUrl 必须是 https`);
    if (!env.tenantId) problems.push(`environments.${key}.tenantId 必填（或设置 auth.tenantId）`);
  }
  if (!cfg.auth || !cfg.auth.clientId) problems.push('auth.clientId 必填');
  if (cfg.auth && /^<.*>$/.test(String(cfg.auth.clientId || ''))) problems.push('auth.clientId 还是占位符');
  const s = cfg.environments && cfg.environments.source;
  const t = cfg.environments && cfg.environments.target;
  if (s && t && s.environmentUrl && t.environmentUrl && s.environmentUrl.toLowerCase() === t.environmentUrl.toLowerCase()) {
    problems.push('源环境与目标环境相同，无法对比');
  }
  if (!cfg.compare || !Array.isArray(cfg.compare.attributeWhitelist) || !cfg.compare.attributeWhitelist.length) {
    problems.push('compare.attributeWhitelist 不能为空（必须有明确的属性白名单）');
  }
  return problems;
}

function loadConfig(file = CONFIG_PATH) {
  if (!fs.existsSync(file)) {
    if (isPackaged()) {
      const embedded = path.join(PROJECT_ROOT, 'config.json');
      if (fs.existsSync(embedded)) fs.writeFileSync(file, fs.readFileSync(embedded));
    }
  }
  if (!fs.existsSync(file)) {
    throw new Error(`config.json not found at ${file} — copy config.example.json to config.json first.`);
  }
  const cfg = normalizeConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
  const problems = validateConfig(cfg);
  if (problems.length) throw new Error(`config.json 校验失败:\n  - ${problems.join('\n  - ')}`);
  return cfg;
}

module.exports = {
  PROJECT_ROOT,
  DATA_DIR,
  CONFIG_PATH,
  CACHE_DIR,
  CACHE_FILE,
  MCP_SCOPE_SUFFIX,
  DEFAULT_IGNORED_ATTRIBUTES,
  DEFAULT_ATTRIBUTE_WHITELIST,
  DEFAULT_IGNORED_TABLE_PREFIXES,
  DEFAULT_TABLE_PROPS,
  normalizeEnvUrl,
  normalizeConfig,
  validateConfig,
  detectPlaceholders,
  loadConfig,
  buildEnv,
};
