'use strict';

/**
 * portalLink.js
 * Extract the ids a run-payload search needs from a Power Automate / Power
 * Apps portal URL, so the user can paste a link instead of hunting for GUIDs.
 *
 * Recognised shapes (China cloud and global both work — the host is not
 * validated, only the path):
 *
 *   https://make.powerapps.cn/environments/<env>/solutions/<sol>/objects/cloudflows/<flow>/view
 *   https://make.powerautomate.cn/environments/<env>/flows/<flow>
 *   https://make.powerautomate.cn/environments/<env>/flows/<flow>/runs/<runId>
 *   https://flow.microsoft.com/manage/environments/<env>/flows/<flow>
 *   https://admin.powerplatform.microsoft.com/environments/<env>/...     (env only)
 *
 * Pure function, no I/O: easy to unit test, no state to leak between calls.
 */

const GUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const PATTERNS = {
  // /environments/<guid>  — the run API keys on this, not the display name
  environment: new RegExp(`/environments/(${GUID})`, 'i'),
  // solution-aware flows live under objects/cloudflows, plain flows under /flows
  flow: new RegExp(`/(?:objects/cloudflows|flows)/(${GUID})`, 'i'),
  solution: new RegExp(`/solutions/(${GUID})`, 'i'),
  // run names are not GUIDs: 08584230123456789012CU12
  run: /\/runs\/([0-9a-z._-]{6,})/i,
};

function looksLikeUrl(text) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
}

/**
 * @param {string} input raw text from the clipboard
 * @returns {{ok:true, environment:string|null, flowId:string|null,
 *            solutionId:string|null, runId:string|null, host:string|null,
 *            kind:'run'|'flow'|'environment'|'unknown', url:string}
 *          | {ok:false, error:string}}
 */
function parsePortalLink(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return { ok: false, error: '请先粘贴一个门户链接' };

  const candidate = looksLikeUrl(raw) ? raw : `https://${raw}`;
  let url;
  try {
    url = new URL(candidate);
  } catch (e) {
    return { ok: false, error: '不是有效的链接（无法解析成 URL）' };
  }
  if (!url.hostname.includes('.')) {
    return { ok: false, error: `不是有效的链接：${raw.slice(0, 40)}` };
  }

  // Query strings sometimes carry the ids (?environmentId=...) — keep a fallback.
  const scope = `${url.pathname}${url.search}`;
  const pick = (pattern) => {
    const m = scope.match(pattern);
    return m ? m[1].toLowerCase() : null;
  };

  const environment = pick(PATTERNS.environment);
  const flowId = pick(PATTERNS.flow);
  const solutionId = pick(PATTERNS.solution);
  const runMatch = url.pathname.match(PATTERNS.run);
  const runId = runMatch ? runMatch[1] : null;

  if (!environment && !flowId) {
    return {
      ok: false,
      error: '链接里既没有环境 ID（/environments/<guid>），也没有 Flow ID（/flows/<guid> 或 /objects/cloudflows/<guid>）。'
        + '请打开具体某个 Flow 的页面再复制地址栏。',
    };
  }
  if (!flowId) {
    return {
      ok: true,
      environment,
      flowId: null,
      solutionId,
      runId: null,
      host: url.host,
      kind: 'environment',
      url: url.href,
      warning: '只解析到环境 ID：这条链接指向环境级页面，没有 Flow ID，请打开具体 Flow 再复制一次。',
    };
  }

  return {
    ok: true,
    environment,
    flowId,
    solutionId,
    runId,
    host: url.host,
    kind: runId ? 'run' : 'flow',
    url: url.href,
    warning: environment ? null : '链接里没有环境 ID（/environments/<guid>），请手动补一下环境。',
  };
}

/** Human-readable summary used by the UI hint under the paste box. */
function describeParse(result) {
  if (!result || !result.ok) return (result && result.error) || '解析失败';
  const bits = [];
  if (result.environment) bits.push(`环境 ${result.environment}`);
  if (result.flowId) bits.push(`Flow ${result.flowId}`);
  if (result.runId) bits.push(`Run ${result.runId}`);
  return bits.join('　·　') + (result.host ? `　（来自 ${result.host}）` : '');
}

module.exports = { parsePortalLink, describeParse, PATTERNS };
