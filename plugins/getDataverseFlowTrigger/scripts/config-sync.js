'use strict';

/**
 * config-sync.js
 * The SOURCE config.json next to the source tree is the single source of
 * truth. `dist/config.json` is a build artefact generated from it — never
 * hand-edited. This module owns the load / normalise / diff / write logic so
 * build and verify behave identically.
 */

const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.join(__dirname, '..');
const SOURCE_CONFIG = path.join(PROJECT_ROOT, 'config.json');
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const DIST_CONFIG = path.join(DIST_DIR, 'config.json');
const EXAMPLE_CONFIG = path.join(PROJECT_ROOT, 'config.example.json');

const REQUIRED_KEYS = ['tenantId', 'clientId', 'environment'];
const REQUIRED_CLOUD_KEYS = ['authority', 'resource', 'apiBase'];

/** Defaults that must always exist so consumers never see `undefined`. */
const DEFAULT_DEFAULTS = { top: 5000, status: null, orderBy: 'desc' };

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function loadSourceConfig(file = SOURCE_CONFIG) {
  if (!fs.existsSync(file)) {
    throw new Error(`source config not found: ${file}\nCreate it from config.example.json first.`);
  }
  return readJson(file);
}

/**
 * Fill in structural defaults so a config written before an option existed
 * keeps working — this is what fixes the "dist config lost defaults.orderBy"
 * class of drift.
 */
function normalizeConfig(cfg) {
  const out = { ...cfg };
  out.cloud = { ...(cfg.cloud || {}) };
  out.defaults = { ...DEFAULT_DEFAULTS, ...(cfg.defaults || {}) };
  if (out.defaults.orderBy !== 'asc' && out.defaults.orderBy !== 'desc') out.defaults.orderBy = 'desc';
  if (out.defaults.top == null) out.defaults.top = DEFAULT_DEFAULTS.top;
  if (!out.redirectPort) out.redirectPort = 3456;
  return out;
}

/** Structural validation — placeholders and empty values are rejected. */
function validateConfig(cfg, { allowPlaceholders = false } = {}) {
  const errors = [];
  for (const k of REQUIRED_KEYS) {
    const v = cfg[k];
    if (!v || typeof v !== 'string') { errors.push(`missing or empty "${k}"`); continue; }
    if (!allowPlaceholders && /^<.*>$/.test(v.trim())) errors.push(`"${k}" still holds a placeholder value (${v})`);
  }
  for (const k of REQUIRED_CLOUD_KEYS) {
    const v = cfg.cloud && cfg.cloud[k];
    if (!v || typeof v !== 'string') errors.push(`missing or empty "cloud.${k}"`);
  }
  if (cfg.defaults && cfg.defaults.orderBy && !['asc', 'desc'].includes(cfg.defaults.orderBy)) {
    errors.push(`"defaults.orderBy" must be "asc" or "desc" (got ${cfg.defaults.orderBy})`);
  }
  return errors;
}

/** Compare two config objects on the keys that actually affect behaviour. */
function diffConfigs(a, b) {
  const na = normalizeConfig(a);
  const nb = normalizeConfig(b);
  const diffs = [];
  const flat = (obj, prefix = '') => {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flat(v, key));
      else out[key] = v;
    }
    return out;
  };
  const fa = flat(na);
  const fb = flat(nb);
  for (const key of new Set([...Object.keys(fa), ...Object.keys(fb)])) {
    if (JSON.stringify(fa[key]) !== JSON.stringify(fb[key])) {
      diffs.push({ key, source: fa[key] ?? null, dist: fb[key] ?? null });
    }
  }
  return diffs;
}

/** Write dist/config.json from the normalised source config. */
function writeDistConfig(cfg, distFile = DIST_CONFIG) {
  const dir = path.dirname(distFile);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const body = JSON.stringify(normalizeConfig(cfg), null, 2) + '\n';
  fs.writeFileSync(distFile, body, 'utf8');
  return distFile;
}

module.exports = {
  PROJECT_ROOT,
  SOURCE_CONFIG,
  DIST_DIR,
  DIST_CONFIG,
  EXAMPLE_CONFIG,
  DEFAULT_DEFAULTS,
  readJson,
  loadSourceConfig,
  normalizeConfig,
  validateConfig,
  diffConfigs,
  writeDistConfig,
};
