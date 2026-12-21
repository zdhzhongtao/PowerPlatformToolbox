'use strict';

/**
 * redact.js — 常见密钥形态掩码（默认开启，可通过开关关闭）。
 */

const SECRET_KEY_NAMES = 'password|passwd|pwd|client[_-]?secret|app[_-]?secret|secret|api[_-]?key|apikey|access[_-]?key|accountkey|sharedaccesskey|sharedaccesssignature|sas|access[_-]?token|refresh[_-]?token|id[_-]?token|token';

const RULES = [
  // Authorization Bearer / Basic token
  { re: /(\bBearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, rep: '$1******' },
  { re: /(\bBasic\s+)[A-Za-z0-9+/]+=*/gi, rep: '$1******' },
  // JWT 形态
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, rep: '******' },
  // key="value" / key: "value"（引号内允许含空格/分号等）
  {
    re: new RegExp(`((?:["']?)(?:${SECRET_KEY_NAMES})(?:["']?)\\s*[:=]\\s*)(["'])((?:\\\\.|(?!\\2)[^\\r\\n])+?)\\2`, 'gi'),
    rep: '$1$2******$2',
  },
  // key=value / key: value（无引号）
  {
    re: new RegExp(`((?:["']?)(?:${SECRET_KEY_NAMES})(?:["']?)\\s*[:=]\\s*)([^"'\\s;&,}\\r\\n]+)`, 'gi'),
    rep: '$1******',
  },
];

/**
 * @param {string} text
 * @param {{ enabled?: boolean }|boolean} [opts]
 */
function redactSecrets(text, opts = true) {
  const enabled = typeof opts === 'boolean' ? opts : (opts && opts.enabled !== false);
  if (text == null) return '';
  const str = String(text);
  if (!enabled || !str) return str;
  let out = str;
  for (const rule of RULES) {
    out = out.replace(rule.re, rule.rep);
  }
  return out;
}

/** 对记录中可能夹带密钥的长文本字段做掩码（返回新对象）。 */
function redactRecord(record, opts = true) {
  const enabled = typeof opts === 'boolean' ? opts : (opts && opts.enabled !== false);
  if (!record || typeof record !== 'object') return record;
  const out = { ...record };
  for (const key of ['exceptiondetails', 'messageblock', 'exceptionDetails', 'messageBlock']) {
    if (typeof out[key] === 'string') out[key] = redactSecrets(out[key], enabled);
  }
  return out;
}

/** 深度遍历任意对象，对字符串值做掩码（用于 JSON 报告）。 */
function redactDeep(value, opts = true) {
  const enabled = typeof opts === 'boolean' ? opts : (opts && opts.enabled !== false);
  if (!enabled) return value;
  if (typeof value === 'string') return redactSecrets(value, true);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, true));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, true);
    return out;
  }
  return value;
}

module.exports = { redactSecrets, redactRecord, redactDeep };
