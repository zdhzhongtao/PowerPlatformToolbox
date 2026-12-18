'use strict';

/**
 * tls.js — 让 Node 用系统（Windows）证书库判断 HTTPS 证书是否可信。
 *
 * 现象：浏览器能打开 make.powerapps.cn / api.powerautomate.cn，工具却报
 *   SELF_SIGNED_CERT_IN_CHAIN → 访问 api.powerautomate.cn 时证书校验失败
 * 于是很容易误判成"网络不通 / 代理坏了"，让人去关 VPN —— 方向完全错了。
 *
 * 真实原因：TLS 链被中间人替换了。任何做 TLS 拦截的网关（Cato / Sangfor /
 * Zscaler / 杀软……）都会在中间签发证书，根证书则装在操作系统证书库里：
 *   api.powerautomate.cn ← <网关现场签发> ← <网关根证书（在 Windows 根证书库）>
 * 浏览器读的是系统证书库，所以一点事没有；Node 只信任编译进去的那份 Mozilla
 * CA 列表，于是把它判成"自签名"。
 *
 * 做法（不挑厂商、不缓存、不过期）：
 *   Node ≥ 24.2 提供 tls.getCACertificates('system')，能实时读到系统证书库，
 *   把系统库并进默认 CA 集合即可 —— 约 20ms，不启动任何外部进程。因为是每次
 *   启动现读，换 VPN、换网关、新装根证书都自动跟上。
 *
 *   老版本 Node 没有这个 API 时，退化为用命令行导出系统根证书（每次现导，不设
 *   有效期）；只有导出本身失败（安全软件拦截 / 没有 PowerShell）才用上次落盘的
 *   副本兜底，并在状态里明确告知。
 *
 * 仍然不生效的兜底：启动加 --use-system-ca，或设置 NODE_EXTRA_CA_CERTS。
 */

const tls = require('node:tls');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PEM_RE = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
const PS_TIMEOUT_MS = 25000;

/**
 * Node 编译进去的 Mozilla 根证书（进程启动时的快照，不受我们后续注入影响）。
 * 只用来回答一个问题：这条链的根，是公网 CA 还是本地网关自己签的。
 */
const BUNDLED_ROOT_KEYS = new Set(
  (Array.isArray(tls.rootCertificates) ? tls.rootCertificates : []).map((pem) => certKey(pem))
);

let state = {
  mode: 'init',
  added: 0,
  total: 0,
  source: null,
  note: null,
  at: null,
};

/** 打包成 exe 后 __dirname 在只读快照里，可写数据放到 exe 同级（与 auth.js 一致）。 */
function resolveDataDir() {
  return process.pkg ? path.dirname(process.execPath) : path.join(__dirname, '..');
}

function rootsCachePath(dataDir) {
  return path.join(dataDir || resolveDataDir(), '.cache', 'windows-roots.pem');
}

/** @returns {string[]} 文本里所有 PEM 证书块 */
function parsePems(text) {
  return String(text || '').match(PEM_RE) || [];
}

/** 证书内容归一化（去掉头尾与空白）后作为去重/比对键。 */
function certKey(pemOrBase64) {
  const s = String(pemOrBase64 || '');
  if (s.includes('-----BEGIN')) return s.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  return s.replace(/\s+/g, '');
}

/** 这张根证书是不是 Node 自带的公网根证书（不是 → 多半是本地网关签的）。 */
function isBundledRoot(pemOrBase64) {
  const key = certKey(pemOrBase64);
  return key ? BUNDLED_ROOT_KEYS.has(key) : true;
}

/**
 * 合并 CA 列表并去重（Node 默认集合里已有一批公共根证书，系统库里也有，
 * 不去重会白占内存）。
 */
function mergeCertificates(base, extra) {
  const out = [];
  const seen = new Set();
  for (const raw of [...(base || []), ...(extra || [])]) {
    if (typeof raw !== 'string') continue;
    const hit = raw.match(PEM_RE);
    if (!hit || !hit.length) continue;
    const pem = hit[0];
    const key = certKey(pem);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pem);
  }
  return out;
}

/**
 * 实时读取系统证书库。Node ≥ 24.2 才有；读不到就返回 null，交给兜底路径。
 * @param {object} api  tls 模块（测试可注入）
 * @returns {string[]|null}
 */
function readSystemRoots(api) {
  if (typeof api.getCACertificates !== 'function') return null;
  try {
    const roots = api.getCACertificates('system');
    return Array.isArray(roots) && roots.length ? roots : null;
  } catch (e) {
    return null;
  }
}

const PS_EXPORT_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$sb = New-Object System.Text.StringBuilder',
  "foreach ($store in @('Cert:\\LocalMachine\\Root', 'Cert:\\CurrentUser\\Root')) {",
  '  foreach ($c in Get-ChildItem $store) {',
  "    [void]$sb.AppendLine('-----BEGIN CERTIFICATE-----')",
  '    $b = [Convert]::ToBase64String($c.RawData)',
  '    for ($i = 0; $i -lt $b.Length; $i += 64) { [void]$sb.AppendLine($b.Substring($i, [Math]::Min(64, $b.Length - $i))) }',
  "    [void]$sb.AppendLine('-----END CERTIFICATE-----')",
  '  }',
  '}',
  '[Console]::Out.Write($sb.ToString())',
].join('\n');

/**
 * 兜底：用命令行把系统根证书导成 PEM（只在没有 getCACertificates('system') 时用）。
 * @param {{spawn?:Function}} [opts]
 * @returns {{pems:string[], via:string}}
 */
function exportWindowsRoots({ spawn = execFileSync } = {}) {
  const candidates = process.env.PA_PWSH ? [process.env.PA_PWSH] : ['powershell', 'pwsh'];
  let lastErr = null;
  for (const exe of candidates) {
    try {
      const out = spawn(exe, ['-NoProfile', '-NonInteractive', '-Command', PS_EXPORT_SCRIPT], {
        encoding: 'utf8',
        timeout: PS_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      });
      const pems = parsePems(out);
      if (pems.length) return { pems, via: exe };
      lastErr = new Error(`${exe} 没有返回任何证书`);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('无法执行命令行导出根证书');
}

/** 读上次落盘的副本（只在实时读取失败时兜底，没有有效期概念）。 */
function readCachedRoots({ dataDir } = {}) {
  const file = rootsCachePath(dataDir);
  try {
    const pems = parsePems(fs.readFileSync(file, 'utf8'));
    return pems.length ? { pems, path: file } : null;
  } catch (e) {
    return null;
  }
}

function writeCachedRoots(pems, { dataDir } = {}) {
  const file = rootsCachePath(dataDir);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${pems.join('\n')}\n`, 'utf8');
    return file;
  } catch (e) {
    return null;
  }
}

/**
 * 把系统证书库并进 Node 的默认 CA 集合。
 *
 * 幂等、可重复调用：每次调用都重新读一遍系统库，所以换了 VPN / 网关之后再调
 * 一次就追上了（既不用重启，也没有过期时间）。
 *
 * @param {object} [options]
 * @param {boolean} [options.disabled]     跳过（PA_SYSTEM_CA=0 同效）
 * @param {boolean} [options.ignoreEnv]    即使有 NODE_EXTRA_CA_CERTS 也继续注入
 * @param {string}  [options.dataDir]      兜底缓存目录的父目录
 * @param {object}  [options.tls]          注入假的 tls 模块（测试用）
 * @param {Function}[options.exportRoots]  注入导出函数（测试用）
 * @returns {{mode:string, added:number, total:number, source:string|null, note:string|null, at:string|null}}
 */
function enableSystemTrust(options = {}) {
  const api = options.tls || tls;
  const base = { mode: 'skipped', added: 0, total: 0, source: null, note: null, at: new Date().toISOString() };

  if (options.disabled === true || process.env.PA_SYSTEM_CA === '0') {
    state = { ...base, mode: 'disabled', note: '已按 PA_SYSTEM_CA=0 关闭系统根证书接入' };
    return state;
  }
  if (typeof api.setDefaultCACertificates !== 'function') {
    state = {
      ...base,
      mode: 'unsupported',
      note: '当前 Node 不支持 tls.setDefaultCACertificates（需 ≥ 24.2）：请用 node --use-system-ca 启动，或设置 NODE_EXTRA_CA_CERTS 指向企业根证书',
    };
    return state;
  }
  const envFile = process.env.NODE_EXTRA_CA_CERTS;
  if (envFile && options.ignoreEnv !== true) {
    state = { ...base, mode: 'env', source: envFile, note: '已由 NODE_EXTRA_CA_CERTS 提供额外根证书' };
    return state;
  }

  const current = typeof api.getCACertificates === 'function' ? api.getCACertificates('default') : [];
  let extra = readSystemRoots(api);
  let source = 'system';
  let note = null;

  if (!extra) {
    // 老 Node 兜底：每次现导（不设有效期）；导出失败才用上次落盘的副本。
    try {
      const exported = (options.exportRoots || exportWindowsRoots)();
      extra = exported.pems;
      source = `export:${exported.via}`;
      writeCachedRoots(extra, { dataDir: options.dataDir });
    } catch (e) {
      const cached = readCachedRoots({ dataDir: options.dataDir });
      if (cached) {
        extra = cached.pems;
        source = cached.path;
        note = `本次实时读取系统证书库失败（${e.message}），使用上次缓存的副本`;
      } else {
        state = { ...base, mode: 'failed', note: `读取系统证书库失败：${e.message}` };
        return state;
      }
    }
  }

  try {
    const merged = mergeCertificates(current, extra);
    api.setDefaultCACertificates(merged);
    const total = typeof api.getCACertificates === 'function' ? api.getCACertificates('default').length : merged.length;
    state = { ...base, mode: 'system', added: Math.max(0, merged.length - current.length), total, source, note };
  } catch (e) {
    state = { ...base, mode: 'failed', note: `注入系统根证书失败：${e.message}` };
  }
  return state;
}

/** 上一次 enableSystemTrust 的结果（给 /api/auth/diagnose 用）。 */
function trustState() {
  return { ...state };
}

/** 一句话描述，直接展示给用户。 */
function describeTrust(s = state) {
  switch (s.mode) {
    case 'system':
      return `已接入系统证书库（新增 ${s.added} 张，共 ${s.total} 张，来源 ${s.source}）`
        + (s.note ? `；${s.note}` : '');
    case 'env':
      return `已使用 NODE_EXTRA_CA_CERTS 提供的额外根证书（${s.source}）。`;
    case 'disabled':
      return '系统证书库接入已关闭（PA_SYSTEM_CA=0）：若链被拦截会报 SELF_SIGNED_CERT_IN_CHAIN。';
    case 'unsupported':
      return s.note || '当前 Node 不支持运行时注入根证书。';
    case 'failed':
      return s.note || '接入系统证书库失败。';
    default:
      return s.note || '未初始化。';
  }
}

/**
 * 探测某个域名的证书，用来判断链是不是被本地网关替换了。
 * 只握手、不发业务请求；判断依据是"根证书在不在 Node 自带的公网 CA 列表里"，
 * 不猜是哪家厂商，所以换任何 VPN 都成立。
 *
 * @param {string} host
 * @param {{timeoutMs?:number}} [opts]
 * @returns {Promise<{ok:boolean, host:string, subject?:string|null, issuer?:string|null,
 *   intercepted?:boolean|null, rootIssuer?:string|null, error?:string}>}
 */
function probePeer(host, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let socket = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try { socket && socket.destroy(); } catch (e) { /* ignore */ }
      resolve(value);
    };
    try {
      socket = tls.connect(
        { host, port: 443, servername: host, rejectUnauthorized: false, timeout: timeoutMs },
        () => {
          const leaf = socket.getPeerCertificate(true) || {};
          let root = leaf;
          let guard = 0;
          while (root && root.issuerCertificate && root.issuerCertificate.fingerprint !== root.fingerprint && guard++ < 8) {
            root = root.issuerCertificate;
          }
          const rootB64 = root && root.raw ? root.raw.toString('base64') : null;
          finish({
            ok: true,
            host,
            subject: (leaf.subject && leaf.subject.CN) || null,
            issuer: (leaf.issuer && leaf.issuer.CN) || null,
            rootIssuer: root && root.subject ? root.subject.CN || null : null,
            // 根证书不在 Node 自带列表里 → 链被本地证书替换了（不论哪家 VPN）
            intercepted: rootB64 ? !isBundledRoot(rootB64) : null,
          });
        }
      );
      socket.on('error', (e) => finish({ ok: false, host, error: String((e && (e.code || e.message)) || e) }));
      socket.on('timeout', () => finish({ ok: false, host, error: 'ETIMEDOUT' }));
    } catch (e) {
      finish({ ok: false, host, error: String(e.message || e) });
    }
  });
}

module.exports = {
  enableSystemTrust,
  trustState,
  describeTrust,
  probePeer,
  parsePems,
  mergeCertificates,
  isBundledRoot,
  readSystemRoots,
  exportWindowsRoots,
  readCachedRoots,
  writeCachedRoots,
  rootsCachePath,
  resolveDataDir,
};
