'use strict';

/**
 * redact.js
 * Secret masking for reports, CLI output and the Web UI.
 *
 * Policy: environment variable values are never printed. A configured value is
 * reported as "已配置", a missing one as "未配置" - regardless of whether the
 * definition is marked sensitive, because a release report is a document that
 * gets attached to tickets and chats.
 *
 * Free text (error messages coming from the environment) additionally gets
 * credential-looking substrings scrubbed.
 */

const MASK = '***';

const SENSITIVE_KEY_RE = new RegExp(
  '(authorization|token|secret|password|passwd|pwd|apikey|api_key|accesskey|accountkey|sharedaccesskey|connectionstring|connection_string|credential|privatekey|clientsecret)',
  'i'
);

const VALUE_RULES = [
  [/(authorization\s*[:=]\s*bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, `$1${MASK}`],
  [/\bbearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi, `Bearer ${MASK}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, MASK],
  [
    /((?:accountkey|sharedaccesskey|sharedaccesssignature|sharedkey|client_secret|clientsecret|password|pwd|sig|api[_-]?key|access[_-]?key)\s*=\s*)[^;&"'\s]+/gi,
    `$1${MASK}`,
  ],
];

function isSensitiveKey(key) {
  return typeof key === 'string' && key.length > 0 && SENSITIVE_KEY_RE.test(key);
}

function redactText(value) {
  if (typeof value !== 'string') return value;
  let s = value;
  for (const [re, replacement] of VALUE_RULES) s = s.replace(re, replacement);
  return s;
}

/** "已配置 / 未配置" instead of the value itself. */
function describeConfigured(hasValue) {
  return hasValue ? '已配置' : '未配置';
}

/**
 * Deep clone with sensitive keys masked and credential-looking text scrubbed.
 * @param {*} value
 * @param {object} opts { enabled, extraKeys: string[] }
 */
function redactDeep(value, opts = {}) {
  if (opts.enabled === false) return value;
  const extra = Array.isArray(opts.extraKeys) ? opts.extraKeys.map((k) => String(k).toLowerCase()) : [];
  const seen = new WeakSet();

  const walk = (node, keyName) => {
    if (keyName != null) {
      const lower = String(keyName).toLowerCase();
      if (isSensitiveKey(lower) || extra.includes(lower)) return MASK;
    }
    if (typeof node === 'string') return redactText(node);
    if (node === null || typeof node !== 'object') return node;
    if (seen.has(node)) return '[circular]';
    seen.add(node);

    if (Array.isArray(node)) {
      const out = node.map((item) => walk(item, null));
      seen.delete(node);
      return out;
    }
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = walk(v, k);
    seen.delete(node);
    return out;
  };

  return walk(value, null);
}

module.exports = { MASK, isSensitiveKey, redactText, redactDeep, describeConfigured };
