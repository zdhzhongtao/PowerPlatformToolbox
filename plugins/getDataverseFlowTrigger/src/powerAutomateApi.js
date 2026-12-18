'use strict';

/**
 * powerAutomateApi.js
 * Thin wrapper over the Power Automate China REST API.
 * Base: https://api.powerautomate.cn
 * Only transport + raw endpoints here. Business logic lives in query.js.
 */

const { fetchWithRetry, hostOf } = require('./http');

const API_VERSION = '2016-11-01';

class PowerAutomateApi {
  /**
   * @param {string} token        access token for https://service.powerautomate.cn
   * @param {string} apiBase      e.g. https://api.powerautomate.cn
   * @param {string} environment  environment name, e.g. "Default-xxxx"
   */
  constructor(token, apiBase, environment) {
    this.token = token;
    this.apiBase = apiBase.replace(/\/$/, '');
    this.environment = environment;
    // SAS payload links live on a different host than the ARM API
    // (…environment.api.powerplatform.partner.microsoftonline.cn). When that
    // host is unreachable we still want the run list + log links, so a failed
    // payload is counted here instead of killing the whole query.
    this.payloadErrors = [];
  }

  /** Record a payload fetch failure once per host, so the caller can warn. */
  notePayloadError(url, err) {
    const host = hostOf(url);
    if (!this.payloadErrors.some((p) => p.host === host)) {
      this.payloadErrors.push({ host, message: String((err && err.message) || err) });
    }
  }

  flowBase(flowId) {
    return `${this.apiBase}/providers/Microsoft.ProcessSimple/environments/${this.environment}/flows/${flowId}`;
  }

  async request(url) {
    const res = await fetchWithRetry(url, {
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}\n${body.slice(0, 500)}`);
    }
    return res.json();
  }

  /**
   * Page through a flow's runs, newest first.
   *
   * NOTE (verified empirically against api.powerautomate.cn):
   *   - $orderby is IGNORED server-side — runs always come back newest-first;
   *   - $filter only accepts BARE property names (`status`, `startTime`),
   *     NOT the ARM-style `properties/xxx` prefix (that returns 400);
   *     date literals are unquoted ISO8601, e.g. `startTime ge 2026-05-01T00:00:00Z`.
   *
   * @param {object} opts { pageSize, filter (raw OData $filter), onPage }
   *   onPage(items) is called per page; returning false stops paging.
   */
  async listRuns(flowId, { pageSize = 250, filter = null, onPage } = {}) {
    let url = `${this.flowBase(flowId)}/runs?api-version=${API_VERSION}&$top=${pageSize}`;
    if (filter) url += `&$filter=${encodeURIComponent(filter)}`;
    while (url) {
      const page = await this.request(url);
      const items = page.value || [];
      const cont = await onPage(items);
      if (cont === false) break;
      url = page.nextLink || null;
    }
  }

  async getRun(flowId, runName) {
    return this.request(`${this.flowBase(flowId)}/runs/${encodeURIComponent(runName)}?api-version=${API_VERSION}`);
  }

  /** Flow details (properties.displayName etc.). */
  async getFlow(flowId) {
    return this.request(`${this.flowBase(flowId)}?api-version=${API_VERSION}`);
  }

  /** Environment details (properties.displayName etc.). */
  async getEnvironment() {
    return this.request(`${this.apiBase}/providers/Microsoft.ProcessSimple/environments/${this.environment}?api-version=${API_VERSION}`);
  }

  /** List accessible Power Automate environments for the current account. */
  async listEnvironments() {
    const items = [];
    let url = `${this.apiBase}/providers/Microsoft.ProcessSimple/environments?api-version=${API_VERSION}`;
    while (url) {
      const page = await this.request(url);
      items.push(...(page.value || []));
      url = page.nextLink || null;
    }
    return items;
  }

  /** List flows in the configured environment (capped to avoid runaway pagination). */
  async listFlows({ maxItems = 500 } = {}) {
    const items = [];
    let url = `${this.apiBase}/providers/Microsoft.ProcessSimple/environments/${this.environment}/flows?api-version=${API_VERSION}&$top=250`;
    while (url && items.length < maxItems) {
      const page = await this.request(url);
      items.push(...(page.value || []));
      url = page.nextLink || null;
    }
    return items.slice(0, maxItems);
  }

  /** List all actions (with inputs/outputs links) of a run. */
  async getActions(flowId, runName) {
    const actions = [];
    let url = `${this.flowBase(flowId)}/runs/${encodeURIComponent(runName)}/actions?api-version=${API_VERSION}`;
    while (url) {
      const page = await this.request(url);
      actions.push(...(page.value || []));
      url = page.nextLink || null;
    }
    return actions;
  }

  async getAction(flowId, runName, actionName) {
    return this.request(
      `${this.flowBase(flowId)}/runs/${encodeURIComponent(runName)}/actions/${encodeURIComponent(actionName)}?api-version=${API_VERSION}`
    );
  }

  /**
   * Fetch trigger inputs/outputs. The run's trigger object carries
   * inputsLink / outputsLink with SAS-signed content URLs (no auth needed).
   * Returns { inputs, outputs } — either may be null.
   */
  async getTriggerPayload(flowId, runName) {
    const run = await this.getRun(flowId, runName);
    const trig = run.properties && run.properties.trigger;
    if (!trig) return { inputs: null, outputs: null, trigger: null };

    const [inputs, outputs] = await Promise.all([
      this.fetchLink(trig.inputsLink),
      this.fetchLink(trig.outputsLink),
    ]);
    return { inputs, outputs, trigger: trig };
  }

  /**
   * Download one SAS-signed payload link. Never throws: a payload we cannot
   * read must not erase the run list the user actually came for.
   */
  async fetchLink(link) {
    if (!link || !link.uri) return null;
    try {
      const res = await fetchWithRetry(link.uri, {}, { retries: 2 });
      if (!res.ok) {
        this.notePayloadError(link.uri, new Error(`HTTP ${res.status} ${res.statusText || ''}`.trim()));
        return null;
      }
      const text = await res.text();
      try { return JSON.parse(text); } catch { return text; }
    } catch (e) {
      this.notePayloadError(link.uri, e);
      return null;
    }
  }

  /** Fetch an action's inputs/outputs via its content links. */
  async getActionPayload(action) {
    const props = action.properties || {};
    const [inputs, outputs] = await Promise.all([
      this.fetchLink(props.inputsLink),
      this.fetchLink(props.outputsLink),
    ]);
    return { inputs, outputs };
  }
}

module.exports = { PowerAutomateApi, API_VERSION };
