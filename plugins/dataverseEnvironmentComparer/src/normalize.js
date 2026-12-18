'use strict';

/**
 * normalize.js — turn raw Dataverse metadata into a stable, comparable shape.
 *
 * Everything that compares two environments depends on these functions, so
 * they are pure and heavily tested. Two rules matter most:
 *   1. Same input shape regardless of MCP response quirks (PascalCase vs
 *      camelCase, `Label.UserLocalizedLabel.Label`, optionsets as arrays or
 *      `{Options:[…]}`).
 *   2. Missing ≠ equal. Anything we cannot read becomes `null` / UNSUPPORTED at
 *      the compare layer — never a silent match.
 */

const { DEFAULT_IGNORED_ATTRIBUTES, DEFAULT_ATTRIBUTE_WHITELIST } = require('./config');

const OPTION_KEYS = ['options', 'Options', 'optionSet', 'OptionSet', 'optionset'];

function pick(obj, ...keys) {
  for (const k of keys) {
    if (obj && obj[k] != null) return obj[k];
    if (obj && obj.properties && obj.properties[k] != null) return obj.properties[k];
  }
  return null;
}

/** Dataverse localized labels arrive in several shapes. */
function labelText(label) {
  if (label == null) return null;
  if (typeof label === 'string') return label;
  if (typeof label === 'number') return String(label);
  if (typeof label === 'object') {
    const direct = pick(label, 'Label', 'label', 'text', 'Text', 'name');
    if (typeof direct === 'string') return direct;
    const local = pick(label, 'UserLocalizedLabel', 'userLocalizedLabel');
    if (local) {
      const inner = pick(local, 'Label', 'label', 'text', 'Text');
      if (typeof inner === 'string') return inner;
    }
    // {"1033":"Account"} style
    const codes = Object.keys(label);
    if (codes.length) {
      const first = label[codes[0]];
      return typeof first === 'string' ? first : labelText(first);
    }
  }
  return null;
}

/** Table-level metadata → { logicalName, schemaName, displayName, isCustom } */
function normalizeTable(raw) {
  const logicalName = pick(raw, 'logicalName', 'LogicalName', 'logicalname', 'name', 'Name');
  const schemaName = pick(raw, 'schemaName', 'SchemaName', 'schemaname');
  const displayName = labelText(pick(raw, 'displayName', 'DisplayName', 'displayname', 'label'));
  const isCustom = pick(raw, 'isCustomEntity', 'IsCustomEntity', 'isCustom', 'IsCustom', 'iscustomentity');
  return {
    logicalName: logicalName ? String(logicalName) : null,
    schemaName: schemaName ? String(schemaName) : null,
    displayName: displayName || null,
    isCustom: booleanish(isCustom),
  };
}

/**
 * Option set metadata → [{ value, label, … }] sorted by value.
 * Accepts arrays, {Options:[…]}, or strings like "1:Active,2:Inactive".
 *
 * opts.depth:
 *   'basic' (default) — value + label only. Description/color differ constantly
 *                        because of localization and would flood the report.
 *   'full'            — also compare description, color and state.
 */
function normalizeOptions(raw, opts = {}) {
  const depth = opts.depth === 'full' ? 'full' : 'basic';
  if (raw == null) return null;
  let list = null;
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string') {
    const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
    const parsed = parts.map((p) => {
      const i = p.indexOf(':');
      if (i < 0) return null;
      return { value: Number(p.slice(0, i)), label: p.slice(i + 1) };
    }).filter(Boolean);
    return parsed.length ? dedupeOptions(parsed) : null;
  } else if (typeof raw === 'object') {
    for (const k of OPTION_KEYS) {
      if (Array.isArray(raw[k])) { list = raw[k]; break; }
      if (raw[k] && Array.isArray(raw[k].Options)) { list = raw[k].Options; break; }
    }
  }
  if (!list) return null;

  const out = list.map((o) => {
    const value = pick(o, 'value', 'Value', 'option', 'Option');
    const label = labelText(pick(o, 'label', 'Label', 'displayName', 'DisplayName', 'name'));
    const base = { value: value == null ? null : Number(value), label: label || null };
    if (depth !== 'full') return base;
    return {
      ...base,
      description: labelText(pick(o, 'description', 'Description', 'hint', 'Hint')) || null,
      color: pick(o, 'color', 'Color') || null,
      state: normalizeOptionState(pick(o, 'state', 'State', 'status', 'Status')),
    };
  }).filter((o) => o.value != null && !Number.isNaN(o.value));
  return out.length ? dedupeOptions(out) : null;
}

/** Option state arrives as 0/1, "Active"/"Inactive", or {Value:…}. */
function normalizeOptionState(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v === 0 ? 'Active' : 'Inactive';
  const inner = pick(v, 'Value', 'value');
  const s = String(inner == null ? v : inner).toLowerCase();
  if (s === '0' || s === 'active') return 'Active';
  if (s === '1' || s === 'inactive') return 'Inactive';
  return String(inner == null ? v : inner);
}

function dedupeOptions(options) {
  const map = new Map();
  for (const o of options) if (!map.has(o.value)) map.set(o.value, o);
  return [...map.values()].sort((a, b) => a.value - b.value);
}

/** Column metadata → the normalized shape compared by compare.js. */
function normalizeColumn(raw, opts = {}) {
  const optionsRaw = pick(raw, ...OPTION_KEYS);
  const targetsRaw = pick(raw, 'targets', 'Targets');
  let targets = null;
  if (Array.isArray(targetsRaw)) {
    targets = targetsRaw.map((t) => (typeof t === 'string' ? t : pick(t, 'logicalName', 'LogicalName', 'name', 'entityName')))
      .filter(Boolean).map((t) => String(t).toLowerCase()).sort();
  } else if (typeof targetsRaw === 'string') {
    targets = targetsRaw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).sort();
  }

  const num = (v) => (v == null || v === '' ? null : (Number.isNaN(Number(v)) ? String(v) : Number(v)));

  return {
    logicalName: String(pick(raw, 'logicalName', 'LogicalName', 'logicalname', 'name', 'Name') || '').toLowerCase() || null,
    schemaName: pick(raw, 'schemaName', 'SchemaName', 'schemaname') || null,
    displayName: labelText(pick(raw, 'displayName', 'DisplayName', 'displayname', 'label')),
    attributeType: pick(raw, 'attributeType', 'AttributeType', 'attributeTypeName', 'type', 'Type') || null,
    requiredLevel: normalizeRequiredLevel(pick(raw, 'requiredLevel', 'RequiredLevel', 'requiredlevel')),
    maxLength: num(pick(raw, 'maxLength', 'MaxLength', 'maxlength')),
    precision: num(pick(raw, 'precision', 'Precision')),
    minValue: num(pick(raw, 'minValue', 'MinValue', 'minvalue')),
    maxValue: num(pick(raw, 'maxValue', 'MaxValue', 'maxvalue')),
    format: pick(raw, 'format', 'Format') || null,
    isCustomAttribute: booleanish(pick(raw, 'isCustomAttribute', 'IsCustomAttribute', 'iscustomattribute')),
    targets,
    options: normalizeOptions(optionsRaw, opts),
    isPrimaryId: booleanish(pick(raw, 'isPrimaryId', 'IsPrimaryId', 'isprimaryid')),
    isPrimaryName: booleanish(pick(raw, 'isPrimaryName', 'IsPrimaryName', 'isprimaryname')),
    isValidForCreate: booleanish(pick(raw, 'isValidForCreate', 'IsValidForCreate', 'isvalidforcreate')),
    isValidForUpdate: booleanish(pick(raw, 'isValidForUpdate', 'IsValidForUpdate', 'isvalidforupdate')),
  };
}

function booleanish(v) {
  if (v == null) return null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    if (/^true$/i.test(v)) return true;
    if (/^false$/i.test(v)) return false;
  }
  if (typeof v === 'number') return v !== 0;
  return null;
}

/** requiredLevel arrives as "None"/"Recommended"/"ApplicationRequired"/"SystemRequired" or {Value:…}. */
function normalizeRequiredLevel(v) {
  if (v == null) return null;
  if (typeof v === 'string') return v;
  const inner = pick(v, 'Value', 'value');
  return typeof inner === 'string' ? inner : String(v);
}

/** System noise that must never show up as a difference. */
function isNoiseAttribute(name, ignoreList = DEFAULT_IGNORED_ATTRIBUTES) {
  const n = String(name || '').toLowerCase();
  if (!n) return true;
  return ignoreList.some((ig) => String(ig).toLowerCase() === n);
}

/** Lowercased set for O(1) ignore lookups. */
function noiseSet(ignoreList = DEFAULT_IGNORED_ATTRIBUTES) {
  return new Set(ignoreList.map((x) => String(x).toLowerCase()));
}

/**
 * True when a table belongs to platform plumbing (adx_/mspp_/msdyn_…).
 * Callers must report what they skipped — filtering must never look like
 * "there were no differences".
 */
function isSystemTable(name, prefixes = []) {
  const n = String(name || '').toLowerCase();
  if (!n) return false;
  return prefixes.some((p) => p && n.startsWith(String(p).toLowerCase()));
}

/**
 * Reduce a normalized column to the whitelisted properties only.
 * Returns a plain object so two environments can be diffed key-by-key.
 */
function pickWhitelisted(column, whitelist = DEFAULT_ATTRIBUTE_WHITELIST) {
  const out = {};
  for (const key of whitelist) {
    if (!(key in column)) continue;
    out[key] = column[key];
  }
  return out;
}

/** Stable JSON for comparison (undefined and null both mean "not set"). */
function fingerprint(value) {
  if (value == null) return 'null';
  if (Array.isArray(value)) return `[${value.map(fingerprint).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${k}:${fingerprint(value[k])}`).join(',')}}`;
  }
  if (typeof value === 'string') return JSON.stringify(value.toLowerCase());
  return JSON.stringify(value);
}

module.exports = {
  pick,
  labelText,
  normalizeTable,
  normalizeOptions,
  normalizeOptionState,
  normalizeColumn,
  normalizeRequiredLevel,
  booleanish,
  isNoiseAttribute,
  noiseSet,
  isSystemTable,
  pickWhitelisted,
  fingerprint,
};
