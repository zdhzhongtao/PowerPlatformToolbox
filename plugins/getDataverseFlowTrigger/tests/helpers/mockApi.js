'use strict';

/** Shared mock Power Automate API for unit tests (no network). */

function makeRun(runId, { status = 'Succeeded', startTime = '2026-11-01T00:00:00Z', endTime = null, error = null } = {}) {
  const properties = { status, startTime, endTime, trigger: { name: 'manual' } };
  if (error) properties.error = error;
  return { name: runId, properties };
}

function makeAction(name, status = 'Succeeded') {
  return { name, properties: { status, startTime: '2026-11-01T00:00:01Z' } };
}

/**
 * @param {object} spec
 *   runs           : array of run resources
 *   triggerPayloads: { runId: { inputs, outputs } }
 *   actions        : { runId: [action, ...] }
 *   actionPayloads : { runId: { actionName: { inputs, outputs } } }
 */
function createMockApi(spec = {}) {
  // The real runs API always pages newest-first and ignores $orderby, so the
  // mock must do the same — otherwise window slicing tests prove nothing.
  const byStartDesc = (a, b) => {
    const ta = a.properties && a.properties.startTime ? new Date(a.properties.startTime).getTime() : -Infinity;
    const tb = b.properties && b.properties.startTime ? new Date(b.properties.startTime).getTime() : -Infinity;
    return tb - ta;
  };
  const runs = (spec.runs || []).slice().sort(byStartDesc);
  const triggerPayloads = spec.triggerPayloads || {};
  const actions = spec.actions || {};
  const actionPayloads = spec.actionPayloads || {};
  let currentRun = null;

  const api = {
    calls: { listRuns: 0, getRun: 0, getTriggerPayload: 0, getActions: 0, getActionPayload: 0 },
    async listRuns(flowId, { onPage } = {}) {
      api.calls.listRuns += 1;
      if (onPage) await onPage(runs.slice());
      return runs;
    },
    async getRun(flowId, runName) {
      api.calls.getRun += 1;
      return runs.find((r) => r.name === runName);
    },
    async getTriggerPayload(flowId, runName) {
      api.calls.getTriggerPayload += 1;
      currentRun = runName;
      const v = triggerPayloads[runName] || {};
      return { inputs: v.inputs ?? null, outputs: v.outputs ?? null, trigger: null };
    },
    async getActions(flowId, runName) {
      api.calls.getActions += 1;
      // Tag each action with its run so getActionPayload can resolve payloads
      // without relying on mutable "current run" state (scans run concurrently).
      return (actions[runName] || []).map((a) => ({ ...a, __runId: runName }));
    },
    async getActionPayload(action) {
      api.calls.getActionPayload += 1;
      const perRun = actionPayloads[action.__runId] || {};
      const p = perRun[action.name] || {};
      return { inputs: p.inputs ?? null, outputs: p.outputs ?? null };
    },
    async getFlow() { return { properties: { displayName: 'Mock Flow' } }; },
    async getEnvironment() { return { properties: { displayName: 'Mock Env' } }; },
  };
  return api;
}

module.exports = { createMockApi, makeRun, makeAction };
