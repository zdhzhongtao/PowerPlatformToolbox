'use strict';

/**
 * redact.js
 * Secret masking for anything that leaves the process: CLI stdout, HTML
 * reports, JSON summaries and the Web UI.
 *
 * Two layers:
 *   1. Key based   - a value stored under token/password/secret/... is masked
 *                    regardless of what it looks like.
 *   2. Value based - credential-looking text inside an ordinary field (an
 *                    error message quoting a bearer token, a SAS URL, a
 *                    connection string) is scrubbed.
 *
 * Redaction only ever touches the *output copy*. The files read from disk are
 * never rewritten (see compare.js - it deep-clones before masking).
 */

const MASK = '***';

const SENSITIVE_KEY_RE = new RegExp(
  '(^|[^a-z0-9])(' +
    [
      'authorization',
      'auth',
      'authtoken',
      'accesstoken',
      'access_token',
      'refreshtoken',
      'refresh_token',
      'idtoken',
      'id_token',
      'bearer',
      'token',
      'password',
      'passwd',
      'pwd',
      'secret',
      'clientsecret',
      'client_secret',
      'apikey',
      'api_key',
      'accesskey',
      'access_key',
      'accountkey',
      'account_key',
      'sharedaccesskey',
      'shared_access_key',
      'sharedaccesssignature',
      'sas',
      'signature',
      'cookie',
      'credential',
      'credentials',
      'connectionstring',
      'connection_string',
      'privatekey',
      'private_key',
    ].join('|') +
  ')([^a-z0-9]|$)',
  'i'
);

const SENSITIVE_EXACT = new Set([
  'sig',
  'key',
  'keys',
  'pwd',
  'secret',
  'sv',
  'se',
  'sp',
  'spr',
  'skoid',
  'sktid',
  'skt',
  'ske',
  'sks',
  'skv',
]);

/** Is this object key name a credential container? */
function isSensitiveKey(key) {
  if (typeof key !== 'string' || !key) return false;
  const compact = key.toLowerCase().replace(/[\s_-]/g, '');
  if (SENSITIVE_EXACT.has(compact)) return true;
  if (SENSITIVE_KEY_RE.test(key)) return true;
  // camelCase suffixes: accessToken, refreshToken, clientSecret, apiKey...
  return /(token|secret|password|passwd|apikey|accesskey|privatekey)$/i.test(compact);
}

const VALUE_RULES = [
  // Authorization: Bearer / Basic xxx
  [/(authorization\s*[:=]\s*(?:bearer|basic)\s+)[A-Za-z0-9._~+/-]{4,}=*/gi, `$1${MASK}`],
  [/\bbearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi, `Bearer ${MASK}`],
  // JWT
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, MASK],
  // key=value style secrets inside connection strings / query strings
  [
    /((?:accountkey|sharedaccesskey|sharedaccesssignature|sharedkey|client_secret|clientsecret|password|pwd|sig|api[_-]?key|access[_-]?key)\s*=\s*)[^;&"'\s]+/gi,
    `$1${MASK}`,
  ],
  // "password": "value" style (only when the key is unambiguously a secret)
  [
    /("(?:password|pwd|client_secret|clientSecret|accessToken|refreshToken|apiKey|secret)"\s*:\s*")[^"]*(")/gi,
    `$1${MASK}$2`,
  ],
];

/** Scrub credential-looking text out of a string. */
function redactText(value) {
  if (value == null) return value;
  if (typeof value !== 'string') return value;
  let s = value;
  for (const [re, replacement] of VALUE_RULES) s = s.replace(re, replacement);
  return s;
}

/**
 * Deep-clone `value` with sensitive keys masked and credential-looking
 * strings scrubbed. Never mutates the input.
 * @param {*} value
 * @param {object} opts { enabled }
 */
function redactDeep(value, opts = {}) {
  if (opts.enabled === false) return value;
  const seen = new WeakSet();

  const walk = (node, keyName) => {
    if (keyName != null && isSensitiveKey(keyName)) {
      if (node === null || node === undefined) return node;
      return MASK;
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

/** Render a scalar for display, redacting credential-looking text. */
function redactScalar(value, opts = {}) {
  if (opts.enabled === false) return value;
  if (typeof value === 'string') return redactText(value);
  return value;
}

/** Placeholder shown for a masked secret value. */
function maskPlaceholder() {
  return MASK;
}

module.exports = {
  MASK,
  isSensitiveKey,
  redactText,
  redactDeep,
  redactScalar,
  maskPlaceholder,
};
