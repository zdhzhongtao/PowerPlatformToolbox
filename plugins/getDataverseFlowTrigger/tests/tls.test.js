'use strict';

/**
 * tls.test.js — 企业 TLS 拦截下的证书信任接入。
 *
 * 真实现象：Cato / Sangfor 之类的网关把 TLS 链换成自家签发的证书，根证书装在
 * Windows 证书库里。浏览器读系统库所以网页正常；Node 只信任自带的 Mozilla CA
 * 列表，于是报 SELF_SIGNED_CERT_IN_CHAIN。
 *
 * 设计要点（这些用例锁住它们）：
 *   1. 不缓存、不过期 —— 每次启动现读系统证书库，换 VPN 自动跟上；
 *   2. 不挑厂商 —— 只看根证书在不在 Node 自带列表里，不认识任何 VPN 品牌；
 *   3. 不依赖外部进程 —— Node ≥ 24.2 用 tls.getCACertificates('system') 直接读。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tlsGuard = require('../src/tls');
const http = require('../src/http');
const { classifyError } = require('../src/errors');

function pem(tag) {
  return `-----BEGIN CERTIFICATE-----\n${Buffer.from(tag).toString('base64')}\n-----END CERTIFICATE-----`;
}

/**
 * 假 tls 模块。`systemCerts: null` 表示这个 Node 没有 getCACertificates('system')
 * （模拟老版本），此时应该走导出兜底。
 */
function fakeTls({ defaultCerts = [], systemCerts = null } = {}) {
  let store = defaultCerts.slice();
  const api = {
    store,
    getCACertificates(kind) {
      if (kind === 'system') {
        if (systemCerts === null) {
          const e = new Error('unsupported');
          e.code = 'ERR_INVALID_ARG_VALUE';
          throw e;
        }
        return systemCerts.slice();
      }
      return store.slice();
    },
    setDefaultCACertificates(list) { store = list.slice(); api.store = store; },
  };
  return api;
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pa-tls-'));
}

test('parsePems 只挑出证书块，忽略命令行的杂音', () => {
  const text = `warning: something\n${pem('a')}\nnoise\n${pem('b')}\n`;
  assert.equal(tlsGuard.parsePems(text).length, 2);
  assert.deepEqual(tlsGuard.parsePems(''), []);
});

test('mergeCertificates 合并去重，保留原有顺序', () => {
  const a = pem('a');
  const b = pem('b');
  const c = pem('c');
  const merged = tlsGuard.mergeCertificates([a, b], [b, c]);
  assert.equal(merged.length, 3);
  assert.equal(merged[0], a);
  assert.equal(merged[2], c);
});

test('PA_SYSTEM_CA=0 时不接入（想临时对照排查时用）', () => {
  const st = tlsGuard.enableSystemTrust({
    disabled: true,
    tls: fakeTls(),
    exportRoots: () => { throw new Error('不该调用'); },
  });
  assert.equal(st.mode, 'disabled');
});

test('Node 太老（没有 setDefaultCACertificates）时给出可执行的建议', () => {
  const st = tlsGuard.enableSystemTrust({ tls: { getCACertificates: () => [] } });
  assert.equal(st.mode, 'unsupported');
  assert.match(st.note, /use-system-ca|NODE_EXTRA_CA_CERTS/);
});

test('已有 NODE_EXTRA_CA_CERTS 就沿用，不重复读取', () => {
  const old = process.env.NODE_EXTRA_CA_CERTS;
  process.env.NODE_EXTRA_CA_CERTS = 'C:\\some\\bundle.pem';
  try {
    const st = tlsGuard.enableSystemTrust({
      tls: fakeTls({ systemCerts: [pem('sys')] }),
      exportRoots: () => { throw new Error('不该走到导出'); },
    });
    assert.equal(st.mode, 'env');
    assert.equal(st.source, 'C:\\some\\bundle.pem');
  } finally {
    if (old === undefined) delete process.env.NODE_EXTRA_CA_CERTS;
    else process.env.NODE_EXTRA_CA_CERTS = old;
  }
});

test('主路径：直接读系统证书库，不启动任何外部进程', () => {
  const api = fakeTls({
    defaultCerts: [pem('builtin-1'), pem('builtin-2')],
    systemCerts: [pem('gw-root'), pem('builtin-1')],
  });
  const st = tlsGuard.enableSystemTrust({
    tls: api,
    ignoreEnv: true,
    exportRoots: () => { throw new Error('不该调用命令行；系统证书库能直接读'); },
  });
  assert.equal(st.mode, 'system');
  assert.equal(st.source, 'system');
  assert.equal(st.added, 1, '只新增系统库里多出来的那张');
  assert.equal(st.total, 3);
  assert.equal(api.store.length, 3);
});

test('每次调用都重新读系统库：换了 VPN 再调一次就追上，没有过期概念', () => {
  const first = fakeTls({ defaultCerts: [pem('builtin')], systemCerts: [pem('vpn-A-root')] });
  assert.equal(tlsGuard.enableSystemTrust({ tls: first, ignoreEnv: true }).added, 1);

  const second = fakeTls({ defaultCerts: [pem('builtin')], systemCerts: [pem('vpn-B-root')] });
  const st = tlsGuard.enableSystemTrust({ tls: second, ignoreEnv: true });
  assert.equal(st.mode, 'system');
  assert.equal(st.added, 1);
  const bKey = Buffer.from('vpn-B-root').toString('base64');
  assert.ok(second.store.some((c) => c.includes(bKey)), '新网关的根证书要立刻生效');
  assert.equal(second.store.length, 2, '不会把上一个 VPN 的根证书留在里面');
});

test('没有系统库 API 时退化为导出，且不设有效期（每次都现导）', () => {
  const dir = tmpDir();
  let exported = 0;
  for (let i = 0; i < 2; i++) {
    const st = tlsGuard.enableSystemTrust({
      tls: fakeTls({ defaultCerts: [pem('builtin')], systemCerts: null }),
      ignoreEnv: true,
      dataDir: dir,
      exportRoots: () => { exported += 1; return { pems: [pem('gw-root')], via: 'fake' }; },
    });
    assert.equal(st.mode, 'system');
    assert.match(String(st.source), /^export:/);
  }
  assert.equal(exported, 2, '第二次也要重新导出，不能把缓存当有效期用');
});

test('导出也失败时用上次落盘的副本兜底，并说明原因', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, '.cache'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.cache', 'windows-roots.pem'), `${pem('last-good')}\n`, 'utf8');

  const st = tlsGuard.enableSystemTrust({
    tls: fakeTls({ defaultCerts: [pem('builtin')], systemCerts: null }),
    ignoreEnv: true,
    dataDir: dir,
    exportRoots: () => { throw new Error('命令行被安全软件拦截'); },
  });
  assert.equal(st.mode, 'system');
  assert.match(String(st.source), /windows-roots\.pem$/);
  assert.match(st.note, /安全软件拦截/);
});

test('既没有系统库也没有缓存时降级为 failed，而不是抛异常', () => {
  const st = tlsGuard.enableSystemTrust({
    tls: fakeTls({ defaultCerts: [pem('builtin')], systemCerts: null }),
    ignoreEnv: true,
    dataDir: tmpDir(),
    exportRoots: () => { throw new Error('没有 PowerShell'); },
  });
  assert.equal(st.mode, 'failed');
  assert.match(st.note, /没有 PowerShell/);
});

test('describeTrust 能把状态讲人话', () => {
  assert.match(tlsGuard.describeTrust({ mode: 'system', added: 3, total: 9, source: 'system' }), /系统证书库/);
  assert.match(tlsGuard.describeTrust({ mode: 'unsupported', note: 'x' }), /x/);
});

test('isBundledRoot：公网根证书认识，网关自签的不认识（不靠厂商名单）', () => {
  const nodeTls = require('node:tls');
  assert.equal(tlsGuard.isBundledRoot(nodeTls.rootCertificates[0]), true);
  assert.equal(tlsGuard.isBundledRoot(pem('some-gateway-root')), false);
});

test('isCertError 认得出自签名 / 链不完整，不误判普通网络错误', () => {
  const certErr = new TypeError('fetch failed');
  const cause = new Error('self-signed certificate in certificate chain');
  cause.code = 'SELF_SIGNED_CERT_IN_CHAIN';
  certErr.cause = cause;
  assert.equal(http.isCertError(certErr), true);

  const dnsErr = new TypeError('fetch failed');
  const dnsCause = new Error('getaddrinfo ENOTFOUND');
  dnsCause.code = 'ENOTFOUND';
  dnsErr.cause = dnsCause;
  assert.equal(http.isCertError(dnsErr), false);
});

test('证书错误的提示不再让人「关掉代理 / VPN」，而是解释系统证书库差异', () => {
  const cause = new Error('self-signed certificate in certificate chain');
  cause.code = 'SELF_SIGNED_CERT_IN_CHAIN';
  const err = new TypeError('fetch failed');
  err.cause = cause;

  const wrapped = http.wrapFetchError(err, 'https://api.powerautomate.cn/x');
  assert.match(wrapped.hint, /证书链被本地网关替换/);
  assert.doesNotMatch(wrapped.hint, /关掉代理/);

  const classified = classifyError(wrapped);
  assert.equal(classified.kind, 'network');
  assert.equal(classified.status, 502);
  assert.match(classified.hint, /证书链被本地网关替换/);
});

test('MSAL 抛出的纯文本证书错误也能被分类到 network 并给出说明', () => {
  const c = classifyError(new Error('request failed: SELF_SIGNED_CERT_IN_CHAIN'));
  assert.equal(c.kind, 'network');
  assert.match(c.hint, /证书链被本地网关替换/);
});
