'use strict';

/**
 * actionMatcher.js
 * Aligns the action lists of two runs.
 *
 * Strategy
 * --------
 * 1. Group by action name, pair the Nth occurrence on the base side with the
 *    Nth occurrence on the target side. Name + occurrence order survives
 *    reordering, retries and duplicated names (loops), which raw array
 *    indexes do not.
 * 2. Anything left over is reported as base-only / target-only. It is never
 *    force-paired with a neighbour, because a wrong pairing produces a
 *    confidently misleading diff.
 * 3. Possible renames are *suggested* (same type, same position, overlapping
 *    payload) but still listed as unmatched. The operator decides.
 */

const { deepEqual, isPlainObject } = require('./jsonDiff');

const RENAME_THRESHOLD = 0.7;

function groupByName(actions = []) {
  const map = new Map();
  actions.forEach((action, index) => {
    const name = String(action.name || `(未命名 ${index + 1})`);
    if (!map.has(name)) map.set(name, []);
    map.get(name).push({ action, index, occurrence: map.get(name).length + 1 });
  });
  return map;
}

const MAX_FLATTEN_DEPTH = 40;

/** Flatten a payload to path -> JSON string, for rename similarity only. */
function flattenLeaves(value, path = '', out = new Map(), depth = 0, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') {
    out.set(path || '$', JSON.stringify(value));
    return out;
  }
  if (depth >= MAX_FLATTEN_DEPTH) {
    out.set(path || '$', '[max-depth]');
    return out;
  }
  if (seen.has(value)) {
    out.set(path || '$', '[circular]');
    return out;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, i) => flattenLeaves(item, `${path}[${i}]`, out, depth + 1, seen));
    seen.delete(value);
    return out;
  }
  for (const [k, v] of Object.entries(value)) {
    flattenLeaves(v, path ? `${path}.${k}` : k, out, depth + 1, seen);
  }
  seen.delete(value);
  return out;
}

function hasKnownType(type) {
  if (typeof type !== 'string') return false;
  const normalized = type.trim().toLowerCase();
  return Boolean(normalized && normalized !== 'unknown');
}

function payloadSimilarity(a, b) {
  if (a === undefined || b === undefined) return 0;
  const la = flattenLeaves(a);
  const lb = flattenLeaves(b);
  if (la.size === 0 || lb.size === 0) return 0;
  let same = 0;
  for (const [k, v] of la) {
    if (lb.has(k) && lb.get(k) === v) same += 1;
  }
  const union = new Set([...la.keys(), ...lb.keys()]).size;
  return union === 0 ? 0 : same / union;
}

function renameScore(baseEntry, targetEntry) {
  const b = baseEntry.action;
  const t = targetEntry.action;
  const sim = payloadSimilarity(b.inputs, t.inputs);
  // Require non-empty payload similarity evidence so two payload-less / Unknown actions
  // at the same index are never falsely flagged as a rename.
  if (sim <= 0) {
    return { score: 0, reasons: [], similarity: 0 };
  }
  let score = 0;
  const reasons = [];
  if (hasKnownType(b.type) && hasKnownType(t.type) && String(b.type).toLowerCase() === String(t.type).toLowerCase()) {
    score += 0.4;
    reasons.push(`类型相同 (${b.type})`);
  }
  if (baseEntry.index === targetEntry.index) {
    score += 0.2;
    reasons.push('位置相同');
  }
  score += sim * 0.4;
  if (sim >= 0.6) reasons.push(`inputs 相似度 ${(sim * 100).toFixed(0)}%`);
  return { score, reasons, similarity: sim };
}

/**
 * @param {Array} baseActions
 * @param {Array} targetActions
 * @param {object} opts { renameDetection: boolean }
 */
function matchActions(baseActions = [], targetActions = [], opts = {}) {
  const detectRenames = opts.renameDetection !== false;
  const baseGroups = groupByName(baseActions);
  const targetGroups = groupByName(targetActions);
  const warnings = [];
  const pairs = [];
  const baseOnly = [];
  const targetOnly = [];

  const names = [...baseGroups.keys()];
  for (const name of targetGroups.keys()) {
    if (!baseGroups.has(name)) names.push(name);
  }

  for (const name of names) {
    const baseList = baseGroups.get(name) || [];
    const targetList = targetGroups.get(name) || [];
    const shared = Math.min(baseList.length, targetList.length);

    if (baseList.length > 1 || targetList.length > 1) {
      warnings.push({
        code: 'DUPLICATE_ACTION_NAME',
        message: `Action "${name}" 重名：基准 ${baseList.length} 个 / 目标 ${targetList.length} 个，按同名出现次序对齐${shared ? '' : '（无法配对）'}`,
        action: name,
      });
    }

    for (let i = 0; i < shared; i += 1) {
      const b = baseList[i];
      const t = targetList[i];
      const pairWarnings = [];
      if (b.index !== t.index) {
        pairWarnings.push({
          code: 'ACTION_INDEX_SHIFT',
          message: `Action "${name}" 位置变化：基准 #${b.index + 1} → 目标 #${t.index + 1}（按名称对齐，不是按位置）`,
        });
      }
      if (b.action.type && t.action.type && String(b.action.type) !== String(t.action.type)) {
        pairWarnings.push({
          code: 'ACTION_TYPE_CHANGED',
          message: `Action "${name}" 类型变化：${b.action.type} → ${t.action.type}`,
        });
      }
      pairs.push({
        name,
        occurrence: i + 1,
        baseIndex: b.index,
        targetIndex: t.index,
        base: b.action,
        target: t.action,
        alignmentWarnings: pairWarnings,
      });
    }
    for (let i = shared; i < baseList.length; i += 1) {
      baseOnly.push({ name, occurrence: i + 1, index: baseList[i].index, action: baseList[i].action });
    }
    for (let i = shared; i < targetList.length; i += 1) {
      targetOnly.push({ name, occurrence: i + 1, index: targetList[i].index, action: targetList[i].action });
    }
  }

  // Did the relative order of matched actions change?
  const orderedBase = [...pairs].sort((a, b) => a.baseIndex - b.baseIndex);
  const targetSeq = orderedBase.map((p) => p.targetIndex);
  let inversions = 0;
  for (let i = 0; i < targetSeq.length; i += 1) {
    for (let j = i + 1; j < targetSeq.length; j += 1) {
      if (targetSeq[i] > targetSeq[j]) inversions += 1;
    }
  }
  if (inversions > 0) {
    warnings.push({
      code: 'ACTION_ORDER_CHANGED',
      message: `Action 顺序发生变化（${inversions} 处逆序），已按名称+次序对齐，未按数组下标错配`,
    });
  }

  // Rename suggestions (never auto-applied).
  const renameCandidates = [];
  if (detectRenames && baseOnly.length && targetOnly.length) {
    const usedTargets = new Set();
    for (const b of baseOnly) {
      let best = null;
      for (const t of targetOnly) {
        if (usedTargets.has(t)) continue;
        const { score, reasons, similarity } = renameScore(b, t);
        if (!best || score > best.score) best = { t, score, reasons, similarity };
      }
      if (best && best.score >= RENAME_THRESHOLD) {
        usedTargets.add(best.t);
        renameCandidates.push({
          baseName: b.name,
          targetName: best.t.name,
          confidence: Number(best.score.toFixed(2)),
          similarity: Number(best.similarity.toFixed(2)),
          reason: best.reasons.join('，'),
        });
      }
    }
    for (const c of renameCandidates) {
      warnings.push({
        code: 'POSSIBLE_RENAME',
        message: `可能改名：基准 "${c.baseName}" ↔ 目标 "${c.targetName}"（置信度 ${c.confidence}，${c.reason}）。未自动对齐，请人工确认`,
        action: c.baseName,
      });
    }
  }

  if (baseOnly.length || targetOnly.length) {
    warnings.push({
      code: 'UNMATCHED_ACTIONS',
      message: `未匹配 Action：仅基准 ${baseOnly.length} 个，仅目标 ${targetOnly.length} 个（列入未匹配项，未强行配对）`,
    });
  }

  return { pairs, baseOnly, targetOnly, warnings, renameCandidates };
}

/** Quick helper for the UI tree: does this action pair contain any difference? */
function pairHasPayload(entry) {
  return isPlainObject(entry) && (entry.inputs !== undefined || entry.outputs !== undefined);
}

/** Structural equality of two action input payloads (used by rename heuristics + tests). */
function sameInputs(a, b) {
  return deepEqual(a, b);
}

module.exports = {
  RENAME_THRESHOLD,
  matchActions,
  groupByName,
  payloadSimilarity,
  pairHasPayload,
  sameInputs,
};
