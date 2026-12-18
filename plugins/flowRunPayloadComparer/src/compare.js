'use strict';

/**
 * compare.js
 * The single comparison engine. CLI, HTTP server and tests all call this;
 * there is no second code path that could drift from the tested one.
 */

const pkg = require('../package.json');
const { diffValues, collectStats } = require('./jsonDiff');
const { createMatcher } = require('./ignoreRules');
const { matchActions } = require('./actionMatcher');
const { redactDeep, isSensitiveKey, MASK } = require('./redact');

const TOOL_NAME = 'flow-run-payload-comparer';
const DEFAULT_MAX_NODES_PER_SECTION = 100000;

function emptyStats() {
  return { added: 0, removed: 0, changed: 0, unchanged: 0, ignored: 0, total: 0, diffTotal: 0 };
}

function addStats(target, stats) {
  if (!stats) return target;
  target.added += stats.added;
  target.removed += stats.removed;
  target.changed += stats.changed;
  target.unchanged += stats.unchanged;
  target.ignored += stats.ignored;
  target.total += stats.total;
  target.diffTotal += stats.diffTotal;
  return target;
}

function header(snapshot) {
  if (!snapshot) return null;
  return {
    label: snapshot.source?.label || null,
    path: snapshot.source?.path || null,
    format: snapshot.source?.format || null,
    runId: snapshot.runId || null,
    status: snapshot.status || null,
    startTime: snapshot.startTime || null,
    endTime: snapshot.endTime || null,
    flowId: snapshot.flowId || null,
    flowName: snapshot.flowName || null,
    environmentId: snapshot.environmentId || null,
    portalLink: snapshot.portalLink || null,
    warnings: (snapshot.warnings || []).map((w) => ({ ...w, side: null })),
  };
}

function hasKey(obj, key) {
  return obj != null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
}

/** Walk a diff tree and mask every serialised value. */
function redactTree(node, enabled) {
  if (!node) return node;
  if (!enabled) return node;
  const sensitivePath = Array.isArray(node.segments) && node.segments.some(isSensitiveKey);
  if (node.baseValue !== undefined) {
    node.baseValue = sensitivePath
      ? (node.baseValue === null ? null : MASK)
      : redactDeep(node.baseValue);
  }
  if (node.targetValue !== undefined) {
    node.targetValue = sensitivePath
      ? (node.targetValue === null ? null : MASK)
      : redactDeep(node.targetValue);
  }
  for (const child of node.children || []) redactTree(child, enabled);
  return node;
}

/**
 * Compare two normalised snapshots.
 *
 * @param {object} base    RunSnapshot
 * @param {object} target  RunSnapshot
 * @param {object} options
 *   ignoreRules     [{ id, pattern, note, enabled }]  extra rules (next to defaults)
 *   useDefaultIgnoreRules  false = 只用传入的规则
 *   useIgnoreRules  false = 全部临时关闭
 *   actions         string[] | null  只比较这些 Action（按名称）
 *   maxNodes        per-section node budget
 *   redact          false = 不脱敏（仅调试用）
 * @returns {object} comparison result (see README "结果模型")
 */
function compareSnapshots(base, target, options = {}) {
  if (!base || !target) throw new Error('compareSnapshots(): base 与 target 都是必需的');

  const opts = {
    useDefaultIgnoreRules: options.useDefaultIgnoreRules !== false,
    useIgnoreRules: options.useIgnoreRules !== false,
    actions: Array.isArray(options.actions) && options.actions.length ? options.actions : null,
    maxNodes: Number.isFinite(options.maxNodes) ? options.maxNodes : DEFAULT_MAX_NODES_PER_SECTION,
    redact: options.redact !== false,
    renameDetection: options.renameDetection !== false,
  };

  const matcher = createMatcher({
    rules: options.ignoreRules || [],
    extra: options.extraIgnorePatterns || [],
    useDefaults: opts.useDefaultIgnoreRules,
    disabled: !opts.useIgnoreRules,
  });

  const engineWarnings = [];
  const limits = { maxNodes: opts.maxNodes, limitReached: false, depthLimitReached: false };

  // ---- Trigger ----------------------------------------------------------
  const baseTrigger = base.trigger || null;
  const targetTrigger = target.trigger || null;
  const baseHasInputs = hasKey(baseTrigger, 'inputs');
  const targetHasInputs = hasKey(targetTrigger, 'inputs');
  const baseHasOutputs = hasKey(baseTrigger, 'outputs');
  const targetHasOutputs = hasKey(targetTrigger, 'outputs');

  const triggerSection = {
    name: (targetTrigger && targetTrigger.name) || (baseTrigger && baseTrigger.name) || 'trigger',
    inputs: null,
    outputs: null,
    stats: emptyStats(),
    comparedInputs: baseHasInputs || targetHasInputs,
    comparedOutputs: baseHasOutputs || targetHasOutputs,
  };

  if (triggerSection.comparedInputs) {
    const d = diffValues(baseTrigger && baseTrigger.inputs, targetTrigger && targetTrigger.inputs, {
      matcher,
      path: 'trigger.inputs',
      segments: ['trigger', 'inputs'],
      hasBase: baseHasInputs,
      hasTarget: targetHasInputs,
      maxNodes: opts.maxNodes,
    });
    triggerSection.inputs = d.root;
    addStats(triggerSection.stats, collectStats(d.root));
    limits.limitReached = limits.limitReached || d.limitReached;
    limits.depthLimitReached = limits.depthLimitReached || d.depthLimitReached;
  } else {
    engineWarnings.push({ code: 'NO_TRIGGER_INPUTS', message: '双方都没有 Trigger inputs，跳过该部分' });
  }

  if (triggerSection.comparedOutputs) {
    const d = diffValues(baseTrigger && baseTrigger.outputs, targetTrigger && targetTrigger.outputs, {
      matcher,
      path: 'trigger.outputs',
      segments: ['trigger', 'outputs'],
      hasBase: baseHasOutputs,
      hasTarget: targetHasOutputs,
      maxNodes: opts.maxNodes,
    });
    triggerSection.outputs = d.root;
    addStats(triggerSection.stats, collectStats(d.root));
    limits.limitReached = limits.limitReached || d.limitReached;
    limits.depthLimitReached = limits.depthLimitReached || d.depthLimitReached;
  } else {
    engineWarnings.push({ code: 'NO_TRIGGER_OUTPUTS', message: '双方都没有 Trigger outputs，跳过该部分' });
  }

  // ---- Actions ----------------------------------------------------------
  const alignment = matchActions(base.actions || [], target.actions || [], { renameDetection: opts.renameDetection });

  let pairs = alignment.pairs;
  if (opts.actions) {
    const wanted = new Set(opts.actions.map((a) => String(a)));
    const before = pairs.length;
    pairs = pairs.filter((p) => wanted.has(p.name));
    if (pairs.length === 0) {
      engineWarnings.push({
        code: 'ACTION_FILTER_EMPTY',
        message: `--action 过滤后没有可比较的 Action（过滤前 ${before} 个已配对）。可用名称见报告中的 Action 列表`,
      });
    }
  }

  const actionSection = {
    matched: [],
    baseOnly: alignment.baseOnly.filter((a) => !opts.actions || opts.actions.includes(a.name)),
    targetOnly: alignment.targetOnly.filter((a) => !opts.actions || opts.actions.includes(a.name)),
    warnings: alignment.warnings,
    renameCandidates: alignment.renameCandidates,
    stats: emptyStats(),
  };

  for (const pair of pairs) {
    const suffix = pair.occurrence > 1 ? `#${pair.occurrence}` : '';
    const displayPath = `actions.${pair.name}${suffix}`;
    const prefix = ['actions', `${pair.name}${suffix}`];

    const baseHasIn = hasKey(pair.base, 'inputs');
    const targetHasIn = hasKey(pair.target, 'inputs');
    const baseHasOut = hasKey(pair.base, 'outputs');
    const targetHasOut = hasKey(pair.target, 'outputs');

    const entry = {
      name: pair.name,
      occurrence: pair.occurrence,
      baseIndex: pair.baseIndex,
      targetIndex: pair.targetIndex,
      baseStatus: pair.base.status || null,
      targetStatus: pair.target.status || null,
      baseType: pair.base.type || null,
      targetType: pair.target.type || null,
      alignmentWarnings: pair.alignmentWarnings,
      inputs: null,
      outputs: null,
      stats: emptyStats(),
      comparedInputs: baseHasIn || targetHasIn,
      comparedOutputs: baseHasOut || targetHasOut,
    };

    if (entry.comparedInputs) {
      const d = diffValues(pair.base.inputs, pair.target.inputs, {
        matcher,
        path: `${displayPath}.inputs`,
        segments: prefix.concat('inputs'),
        hasBase: baseHasIn,
        hasTarget: targetHasIn,
        maxNodes: opts.maxNodes,
      });
      entry.inputs = d.root;
      addStats(entry.stats, collectStats(d.root));
      limits.limitReached = limits.limitReached || d.limitReached;
      limits.depthLimitReached = limits.depthLimitReached || d.depthLimitReached;
    }
    if (entry.comparedOutputs) {
      const d = diffValues(pair.base.outputs, pair.target.outputs, {
        matcher,
        path: `${displayPath}.outputs`,
        segments: prefix.concat('outputs'),
        hasBase: baseHasOut,
        hasTarget: targetHasOut,
        maxNodes: opts.maxNodes,
      });
      entry.outputs = d.root;
      addStats(entry.stats, collectStats(d.root));
      limits.limitReached = limits.limitReached || d.limitReached;
      limits.depthLimitReached = limits.depthLimitReached || d.depthLimitReached;
    }
    addStats(actionSection.stats, entry.stats);
    actionSection.matched.push(entry);
  }

  if (limits.limitReached) {
    engineWarnings.push({
      code: 'NODE_LIMIT_REACHED',
      message: `字段节点数超过上限 ${opts.maxNodes}，超出部分未展开（结果可能不完整）。用 --action 缩小范围或提高 --max-nodes`,
    });
  }
  if (limits.depthLimitReached) {
    engineWarnings.push({ code: 'DEPTH_LIMIT_REACHED', message: 'JSON 嵌套过深，超过深度上限的部分未展开' });
  }
  if (!opts.useIgnoreRules) {
    engineWarnings.push({ code: 'IGNORE_RULES_OFF', message: '忽略规则已临时关闭，所有字段差异都被计入' });
  }

  const stats = emptyStats();
  addStats(stats, triggerSection.stats);
  addStats(stats, actionSection.stats);

  const result = {
    tool: TOOL_NAME,
    version: pkg.version,
    generatedAt: new Date().toISOString(),
    base: header(base),
    target: header(target),
    trigger: triggerSection,
    actions: actionSection,
    stats,
    ignoreRules: [],
    warnings: [],
    limits,
    options: {
      ignoreRulesEnabled: opts.useIgnoreRules,
      useDefaultIgnoreRules: opts.useDefaultIgnoreRules,
      actionsFilter: opts.actions,
      redacted: opts.redact,
      renameDetection: opts.renameDetection,
    },
  };

  if (opts.redact) {
    redactTree(result.trigger.inputs, true);
    redactTree(result.trigger.outputs, true);
    for (const entry of result.actions.matched) {
      redactTree(entry.inputs, true);
      redactTree(entry.outputs, true);
    }
    result.actions.baseOnly = result.actions.baseOnly.map((a) => ({
      ...a,
      action: redactDeep(a.action),
    }));
    result.actions.targetOnly = result.actions.targetOnly.map((a) => ({
      ...a,
      action: redactDeep(a.action),
    }));
  }

  // Matched counters are only complete after every section ran.
  result.ignoreRules = matcher.describe();

  const baseWarnings = (base.warnings || []).map((w) => ({ ...w, side: 'base' }));
  const targetWarnings = (target.warnings || []).map((w) => ({ ...w, side: 'target' }));
  result.warnings = [...baseWarnings, ...targetWarnings, ...engineWarnings];

  return result;
}

module.exports = { compareSnapshots, TOOL_NAME, redactTree, emptyStats, addStats };
