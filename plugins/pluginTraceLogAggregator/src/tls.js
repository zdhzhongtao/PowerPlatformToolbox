'use strict';

/**
 * tls.js — 沿用现有插件约定：让 Node 使用系统根证书库（Node ≥ 24.2 支持运行时注入）。
 * 插件在线请求统一走 Toolbox.Host 网关，网关侧已处理证书信任；此模块用于独立 CLI 场景兜底。
 */

const tls = require('node:tls');

let lastState = { mode: 'init', added: 0, total: 0, note: null };

function enableSystemTrust(api = tls) {
  if (process.env.PA_SYSTEM_CA === '0') {
    lastState = { mode: 'disabled', added: 0, total: 0, note: '已按 PA_SYSTEM_CA=0 关闭系统根证书接入' };
    return { ...lastState };
  }
  if (typeof api.getCACertificates !== 'function' || typeof api.setDefaultCACertificates !== 'function') {
    lastState = {
      mode: 'unsupported',
      added: 0,
      total: 0,
      note: '当前 Node 不支持运行时注入系统根证书；可选用 node --use-system-ca 或 NODE_EXTRA_CA_CERTS',
    };
    return { ...lastState };
  }
  try {
    const current = api.getCACertificates('default') || [];
    const system = api.getCACertificates('system') || [];
    const seen = new Set(current);
    const merged = [...current];
    for (const cert of system) {
      if (cert && !seen.has(cert)) {
        seen.add(cert);
        merged.push(cert);
      }
    }
    api.setDefaultCACertificates(merged);
    lastState = { mode: 'system', added: Math.max(0, merged.length - current.length), total: merged.length, note: null };
  } catch (e) {
    lastState = { mode: 'failed', added: 0, total: 0, note: `注入系统根证书失败：${e.message}` };
  }
  return { ...lastState };
}

function describeTrust() {
  if (lastState.mode === 'system') return `已接入系统证书库（新增 ${lastState.added} 张，共 ${lastState.total} 张）`;
  if (lastState.mode === 'disabled') return '系统证书库接入已关闭（PA_SYSTEM_CA=0）';
  if (lastState.mode === 'unsupported') return lastState.note;
  if (lastState.mode === 'failed') return lastState.note;
  return '未初始化';
}

module.exports = { enableSystemTrust, describeTrust };
