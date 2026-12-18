'use strict';

/**
 * errors.js — classify failures into actionable kinds.
 *
 * Comparison results already capture read failures as UNSUPPORTED rows; this
 * module exists for the failures that stop the tool outright (config, auth,
 * MCP handshake, network). Each kind maps to a concrete next step so the user
 * is never told only "something failed".
 */

const KINDS = ['auth', 'permission', 'network', 'not_found', 'bad_request', 'server', 'unsupported', 'config', 'unknown'];

const HINTS = {
  auth: '需要重新登录：node src/cli.js login（仔细核对租户与环境 URL 是否匹配）',
  permission: '账号缺少该环境的读取权限，请联系环境管理员授予最小只读角色（如 System Customizer / 只读自定义角色）',
  network: '网络不可达：确认能访问该环境域名，或在公司网络 / VPN 内重试',
  not_found: '对象不存在：核对表逻辑名、环境 URL 是否填错',
  bad_request: '请求参数不被接受：检查表名 / 字段名 / 过滤条件是否符合 Dataverse 命名规则',
  server: '服务端错误：稍后重试；持续出现请联系环境管理员',
  unsupported: 'MCP 未提供所需能力：在 config.json 的 mcp.toolMap 中显式指定工具名，或确认 MCP 服务版本',
  config: '配置有误：对照 config.example.json 修正 config.json',
  unknown: '未知错误：请保留完整输出以便排查',
};

function classify(err) {
  const msg = String((err && (err.message || err)) || '');
  const code = err && err.code ? String(err.code) : '';

  // Callers that already know the kind (placeholder check, capability
  // resolution) must not be overruled by message pattern matching.
  if (err && err.kind && KINDS.includes(err.kind)) return err.kind;

  if (/AADSTS\d+/.test(msg) || /invalid_grant|interaction_required|login_required|consent_required/i.test(msg)) return 'auth';
  if (/\b401\b|unauthorized|token.*expired|invalid_token/i.test(msg)) return 'auth';
  if (/\b403\b|forbidden|not authorized|insufficient privilege|privilege.*missing/i.test(msg)) return 'permission';
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|network|fetch failed|timeout/i.test(msg) || /ENOTFOUND|ETIMEDOUT/.test(code)) return 'network';
  if (/\b404\b|not found|does not exist/i.test(msg)) return 'not_found';
  if (/\b400\b|bad request|invalid.*(name|property|filter|parameter)/i.test(msg)) return 'bad_request';
  if (/\b5\d\d\b|internal server error|service unavailable|gateway/i.test(msg)) return 'server';
  if (/UNSUPPORTED|未提供.*能力|toolMap/i.test(msg)) return 'unsupported';
  if (/config\.json|配置.*失败|校验失败/i.test(msg)) return 'config';
  return 'unknown';
}

function describe(err) {
  const kind = classify(err);
  // Keep the full message: a multi-line message here is usually a list of
  // concrete fields to fix, and truncating it to one line hides the fix.
  const msg = String((err && err.message) || err || '');
  const hint = (err && err.hint) || HINTS[kind];
  return `[${kind}] ${msg}\n  提示: ${hint}`;
}

module.exports = { KINDS, HINTS, classify, describe };
