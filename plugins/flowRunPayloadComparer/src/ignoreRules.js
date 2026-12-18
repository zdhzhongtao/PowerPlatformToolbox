'use strict';

/**
 * ignoreRules.js
 * Path-pattern based noise filtering for the comparer.
 *
 * Path model
 * ----------
 * Every compared value has a segment list. Object keys and array indexes are
 * both single segments:
 *
 *   trigger.outputs.body.items.0.id      (object.keys / array[0].id)
 *
 * Patterns use the same dot notation, with two wildcards:
 *   *   exactly one segment
 *   **  zero or more segments
 *
 * Examples:
 *   **.correlationId
 *   trigger.outputs.headers.*
 *   actions.Update_record.inputs.host.instanceName
 *
 * Deliberately NOT supported: value-based matching, regex, or ignoring whole
 * categories such as "all timestamps". Defaults stay narrow so business
 * differences are never swallowed by accident.
 */

const { InputError } = require('./snapshotValidator');

/** Built-in defaults: transport metadata only, never business fields. */
const DEFAULT_RULES = [
  {
    id: 'transport-correlation-id',
    pattern: '**.correlationId',
    note: '传输层关联 ID，每次运行都会变化',
  },
  {
    id: 'transport-client-tracking-id',
    pattern: '**.clientTrackingId',
    note: '引擎侧跟踪 ID，每次运行都会变化',
  },
  {
    id: 'transport-x-correlation-id',
    pattern: '**.headers.X-Correlation-Id',
    note: 'HTTP 请求头中的关联 ID',
  },
];

/**
 * Normalise a user supplied pattern into segments.
 * Accepts `$..foo`, `$.foo`, `trigger.outputs.items[0].id` and plain dot paths.
 * @returns {string[]}
 */
function compilePattern(pattern) {
  if (typeof pattern !== 'string' || !pattern.trim()) {
    throw new InputError('INVALID_IGNORE_RULE', 'ignore pattern 必须是非空字符串');
  }
  let p = pattern.trim();
  // JSONPath flavoured sugar -> dot notation
  p = p.replace(/^\$\.\./, '**.').replace(/^\$\./, '');
  // array index sugar -> plain segment
  p = p.replace(/\[(\d+)\]/g, '.$1');
  p = p.replace(/^\.+/, '').replace(/\.+$/, '');
  if (!p) throw new InputError('INVALID_IGNORE_RULE', `ignore pattern 无效: "${pattern}"`);
  const parts = p.split(/\.+/).filter((s) => s.length > 0);
  const collapsed = [];
  for (const seg of parts) {
    if (seg === '**' && collapsed[collapsed.length - 1] === '**') continue;
    collapsed.push(seg);
  }
  return collapsed;
}

function matchFrom(pattern, pIdx, segments, sIdx) {
  if (pIdx === pattern.length) return sIdx === segments.length;
  let token = pattern[pIdx];
  if (token === '**') {
    while (pIdx + 1 < pattern.length && pattern[pIdx + 1] === '**') pIdx += 1;
    for (let k = sIdx; k <= segments.length; k += 1) {
      if (matchFrom(pattern, pIdx + 1, segments, k)) return true;
    }
    return false;
  }
  if (sIdx >= segments.length) return false;
  if (token === '*' || token === segments[sIdx]) {
    return matchFrom(pattern, pIdx + 1, segments, sIdx + 1);
  }
  return false;
}

/** Does `segments` match `pattern` (a string or pre-compiled array)? */
function matchPattern(pattern, segments) {
  const compiled = Array.isArray(pattern) ? pattern : compilePattern(pattern);
  return matchFrom(compiled, 0, segments, 0);
}

class IgnoreMatcher {
  /**
   * @param {object} opts
   *   rules        [{ id, pattern, note, enabled }]
   *   useDefaults  include DEFAULT_RULES (default true)
   *   extra        additional patterns/rule objects
   *   disabled     true = keep rules for display but match nothing
   */
  constructor(opts = {}) {
    const useDefaults = opts.useDefaults !== false;
    const byId = new Map();
    this.rules = [];

    const addOrUpdate = (entry, isDefault) => {
      let rule = entry;
      if (typeof rule === 'string') {
        rule = { pattern: rule };
      }
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
        throw new InputError('INVALID_IGNORE_RULE', '忽略规则必须是对象或非空字符串');
      }

      const explicitId = typeof rule.id === 'string' && rule.id.trim() ? rule.id.trim() : null;
      const existing = explicitId ? byId.get(explicitId) : null;

      if (existing && !isDefault) {
        // User rule with the same id as an existing rule overrides/disables it.
        if (rule.pattern !== undefined) {
          let compiled;
          try {
            compiled = compilePattern(rule.pattern);
          } catch (e) {
            throw new InputError('INVALID_IGNORE_RULE', `忽略规则 "${explicitId}" 无效: ${e.message}`);
          }
          existing.pattern = rule.pattern;
          existing.segments = compiled;
        }
        if (rule.note !== undefined) existing.note = String(rule.note || '');
        if (rule.enabled !== undefined) existing.enabled = rule.enabled !== false;
        return;
      }

      const pattern = rule.pattern;
      let compiled;
      try {
        compiled = compilePattern(pattern);
      } catch (e) {
        throw new InputError('INVALID_IGNORE_RULE', `忽略规则 "${explicitId || pattern}" 无效: ${e.message}`);
      }
      const id = explicitId || pattern;
      if (byId.has(id)) {
        if (!isDefault) {
          const prev = byId.get(id);
          prev.pattern = pattern;
          prev.segments = compiled;
          if (rule.note !== undefined) prev.note = String(rule.note || '');
          if (rule.enabled !== undefined) prev.enabled = rule.enabled !== false;
        }
        return;
      }
      const record = {
        id,
        pattern,
        note: rule.note || '',
        enabled: rule.enabled !== false,
        builtin: Boolean(explicitId && DEFAULT_RULES.some((d) => d.id === explicitId)),
        segments: compiled,
        matched: 0,
      };
      byId.set(id, record);
      this.rules.push(record);
    };

    if (useDefaults) {
      for (const d of DEFAULT_RULES) addOrUpdate(d, true);
    }
    if (Array.isArray(opts.rules)) {
      for (const r of opts.rules) addOrUpdate(r, false);
    }
    if (Array.isArray(opts.extra)) {
      for (const e of opts.extra) addOrUpdate(e, false);
    }

    this.disabled = opts.disabled === true;
    this._matchCache = new Map();
  }

  /** Turn every rule off without losing the list (UI "复核" mode). */
  setDisabled(disabled) {
    this.disabled = disabled === true;
    this.resetCounters();
  }

  resetCounters() {
    for (const r of this.rules) r.matched = 0;
    this._matchCache.clear();
  }

  /**
   * @returns {{id:string, pattern:string}|null} first matching enabled rule
   */
  match(segments) {
    if (this.disabled) return null;
    const key = segments.join('\u0000');
    if (this._matchCache.has(key)) return this._matchCache.get(key);
    let hit = null;
    for (const rule of this.rules) {
      if (!rule.enabled) continue;
      if (matchPattern(rule.segments, segments)) {
        hit = { id: rule.id, pattern: rule.pattern };
        break;
      }
    }
    this._matchCache.set(key, hit);
    return hit;
  }

  /** Count suppressed differences for a rule (drives the "ignored" number). */
  countHit(id, count = 1) {
    const rule = this.rules.find((r) => r.id === id);
    if (rule) rule.matched += count;
  }

  /** Serialisable snapshot for reports. */
  describe() {
    return this.rules.map((r) => ({
      id: r.id,
      pattern: r.pattern,
      note: r.note,
      enabled: !this.disabled && r.enabled,
      builtin: r.builtin,
      matched: r.matched,
    }));
  }
}

function createMatcher(opts = {}) {
  return new IgnoreMatcher(opts);
}

module.exports = {
  DEFAULT_RULES,
  IgnoreMatcher,
  createMatcher,
  compilePattern,
  matchPattern,
};
