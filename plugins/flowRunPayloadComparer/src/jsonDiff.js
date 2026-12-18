'use strict';

/**
 * jsonDiff.js
 * Recursive, presence-aware JSON comparison.
 *
 * Why not JSON.stringify equality? Because the whole point of this tool is to
 * tell the operator *where* two runs diverged, and because "key missing",
 * "key: null", "key: ''" and "key: []" mean different things in Power
 * Automate payloads (a missing output vs an explicitly empty one).
 *
 * Status model
 * ------------
 *   ADDED      present only in target
 *   REMOVED    present only in base
 *   CHANGED    present in both, value or type differs
 *   UNCHANGED  equal
 *   IGNORED    differs but suppressed by an explicit ignore rule
 *
 * Arrays are compared by index. We never guess a business key for object
 * arrays; guessing produces confidently wrong diffs, which is worse than
 * noisy ones.
 */

const STATUS = {
  ADDED: 'ADDED',
  REMOVED: 'REMOVED',
  CHANGED: 'CHANGED',
  UNCHANGED: 'UNCHANGED',
  IGNORED: 'IGNORED',
};

const DEFAULT_MAX_NODES = 100000;
const DEFAULT_MAX_DEPTH = 120;

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sortedKeys(obj) {
  return Object.keys(obj).sort();
}

/** Structural equality (key order insensitive). */
function deepEqual(a, b) {
  if (a === b) return true;
  const ta = typeOf(a);
  const tb = typeOf(b);
  if (ta !== tb) return false;
  if (ta === 'array') {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (ta === 'object') {
    const ka = sortedKeys(a);
    const kb = sortedKeys(b);
    if (ka.length !== kb.length) return false;
    for (let i = 0; i < ka.length; i += 1) {
      if (ka[i] !== kb[i]) return false;
      if (!deepEqual(a[ka[i]], b[kb[i]])) return false;
    }
    return true;
  }
  // number / string / boolean / null / undefined
  return false;
}

function appendKey(path, key) {
  if (!path) return key;
  // Numeric-looking keys are still object keys; only arrays produce `[n]`.
  return `${path}.${key}`;
}

function appendIndex(path, index) {
  return `${path}[${index}]`;
}

function newNode(fields) {
  return {
    path: '',
    segments: [],
    status: STATUS.UNCHANGED,
    kind: 'scalar',
    baseType: 'absent',
    targetType: 'absent',
    hasBase: false,
    hasTarget: false,
    baseValue: undefined,
    targetValue: undefined,
    children: [],
    baseLength: undefined,
    targetLength: undefined,
    ignoredBy: null,
    ignoredLeafCount: 0,
    truncated: false,
    ...fields,
  };
}

function aggregateChildren(children) {
  let anyDiff = false;
  for (const child of children) {
    if (child.status !== STATUS.UNCHANGED) {
      anyDiff = true;
      break;
    }
  }
  return anyDiff ? STATUS.CHANGED : STATUS.UNCHANGED;
}

/** Count differing leaves beneath a node (used for IGNORED bookkeeping). */
function countDiffs(node) {
  if (node.truncated) return 0;
  if (!node.children || node.children.length === 0) {
    return node.status === STATUS.UNCHANGED ? 0 : 1;
  }
  let n = 0;
  for (const child of node.children) n += countDiffs(child);
  return n;
}

/**
 * @param {object} ctx  { matcher, maxNodes, maxDepth, nodes, limitReached, depthLimitReached }
 */
function diffNode(baseValue, targetValue, hasBase, hasTarget, path, segments, ctx, depth, suppressIgnore = false) {
  ctx.nodes += 1;
  if (ctx.nodes > ctx.maxNodes) {
    ctx.limitReached = true;
    return newNode({
      path,
      segments,
      status: STATUS.UNCHANGED,
      kind: 'truncated',
      hasBase,
      hasTarget,
      truncated: true,
    });
  }
  if (depth > ctx.maxDepth) {
    ctx.depthLimitReached = true;
    return newNode({
      path,
      segments,
      status: STATUS.UNCHANGED,
      kind: 'truncated',
      hasBase,
      hasTarget,
      truncated: true,
    });
  }

  const baseType = hasBase ? typeOf(baseValue) : 'absent';
  const targetType = hasTarget ? typeOf(targetValue) : 'absent';

  if (!hasBase && !hasTarget) {
    return newNode({ path, segments, status: STATUS.UNCHANGED, hasBase, hasTarget, baseType, targetType });
  }

  // Check ignore rules on this node BEFORE recursing into children so child
  // ignore rules are never double-counted when the parent subtree is ignored.
  const parentHit = !suppressIgnore && ctx.matcher ? ctx.matcher.match(segments) : null;
  const childSuppress = suppressIgnore || Boolean(parentHit);

  if (!hasBase) {
    const node = newNode({
      path, segments, status: STATUS.ADDED, kind: targetType,
      hasBase, hasTarget, baseType, targetType,
      targetLength: Array.isArray(targetValue) ? targetValue.length : undefined,
    });
    // Recurse so the report is field-level, not "one added blob".
    if (targetType === 'array') {
      for (let i = 0; i < targetValue.length; i += 1) {
        node.children.push(diffNode(
          undefined, targetValue[i], false, true,
          appendIndex(path, i), segments.concat(String(i)), ctx, depth + 1, childSuppress
        ));
      }
      if (targetValue.length === 0) node.targetValue = [];
    } else if (targetType === 'object') {
      const keys = Object.keys(targetValue);
      for (const key of keys) {
        node.children.push(diffNode(
          undefined, targetValue[key], false, true,
          appendKey(path, key), segments.concat(key), ctx, depth + 1, childSuppress
        ));
      }
      if (keys.length === 0) node.targetValue = {};
    } else {
      node.targetValue = targetValue;
    }
    return applyIgnore(node, parentHit, baseValue, targetValue, ctx);
  }
  if (!hasTarget) {
    const node = newNode({
      path, segments, status: STATUS.REMOVED, kind: baseType,
      hasBase, hasTarget, baseType, targetType,
      baseLength: Array.isArray(baseValue) ? baseValue.length : undefined,
    });
    if (baseType === 'array') {
      for (let i = 0; i < baseValue.length; i += 1) {
        node.children.push(diffNode(
          baseValue[i], undefined, true, false,
          appendIndex(path, i), segments.concat(String(i)), ctx, depth + 1, childSuppress
        ));
      }
      if (baseValue.length === 0) node.baseValue = [];
    } else if (baseType === 'object') {
      const keys = Object.keys(baseValue);
      for (const key of keys) {
        node.children.push(diffNode(
          baseValue[key], undefined, true, false,
          appendKey(path, key), segments.concat(key), ctx, depth + 1, childSuppress
        ));
      }
      if (keys.length === 0) node.baseValue = {};
    } else {
      node.baseValue = baseValue;
    }
    return applyIgnore(node, parentHit, baseValue, targetValue, ctx);
  }

  // Present on both sides.
  if (baseType !== targetType) {
    const node = newNode({
      path, segments, status: STATUS.CHANGED, kind: 'type-change',
      hasBase, hasTarget, baseType, targetType,
      baseValue, targetValue,
    });
    return applyIgnore(node, parentHit, baseValue, targetValue, ctx);
  }

  if (baseType === 'null') {
    return newNode({
      path, segments, status: STATUS.UNCHANGED, kind: 'null',
      hasBase, hasTarget, baseType, targetType,
      baseValue: null, targetValue: null,
    });
  }

  if (baseType === 'array') {
    const children = [];
    const len = Math.max(baseValue.length, targetValue.length);
    for (let i = 0; i < len; i += 1) {
      children.push(
        diffNode(
          baseValue[i], targetValue[i],
          i < baseValue.length, i < targetValue.length,
          appendIndex(path, i), segments.concat(String(i)),
          ctx, depth + 1, childSuppress
        )
      );
    }
    const node = newNode({
      path, segments, kind: 'array', hasBase, hasTarget, baseType, targetType,
      children,
      baseLength: baseValue.length,
      targetLength: targetValue.length,
      baseValue: baseValue.length === 0 ? [] : undefined,
      targetValue: targetValue.length === 0 ? [] : undefined,
      status: aggregateChildren(children),
    });
    if (baseValue.length !== targetValue.length) node.lengthChanged = true;
    return applyIgnore(node, parentHit, baseValue, targetValue, ctx);
  }

  if (baseType === 'object') {
    const baseKeys = Object.keys(baseValue);
    const targetKeys = Object.keys(targetValue);
    const allKeys = baseKeys.concat(targetKeys.filter((k) => !Object.prototype.hasOwnProperty.call(baseValue, k)));
    const children = allKeys.map((key) =>
      diffNode(
        baseValue[key], targetValue[key],
        Object.prototype.hasOwnProperty.call(baseValue, key),
        Object.prototype.hasOwnProperty.call(targetValue, key),
        appendKey(path, key), segments.concat(key),
        ctx, depth + 1, childSuppress
      )
    );
    const node = newNode({
      path, segments, kind: 'object', hasBase, hasTarget, baseType, targetType,
      children,
      baseValue: baseKeys.length === 0 ? {} : undefined,
      targetValue: targetKeys.length === 0 ? {} : undefined,
      status: aggregateChildren(children),
    });
    return applyIgnore(node, parentHit, baseValue, targetValue, ctx);
  }

  // Scalars.
  const equal = deepEqual(baseValue, targetValue);
  const scalarNode = newNode({
    path, segments,
    status: equal ? STATUS.UNCHANGED : STATUS.CHANGED,
    kind: 'scalar',
    hasBase, hasTarget, baseType, targetType,
    baseValue, targetValue,
  });
  return applyIgnore(scalarNode, parentHit, baseValue, targetValue, ctx);
}

function applyIgnore(node, hit, baseValue, targetValue, ctx) {
  if (node.status === STATUS.UNCHANGED || !hit) return node;
  node.ignoredBy = hit;
  node.ignoredLeafCount = countDiffs(node);
  node.status = STATUS.IGNORED;
  if (node.hasBase && node.baseValue === undefined) node.baseValue = baseValue;
  if (node.hasTarget && node.targetValue === undefined) node.targetValue = targetValue;
  const weight = Math.max(node.ignoredLeafCount || 0, 1);
  if (ctx.matcher && typeof ctx.matcher.countHit === 'function') ctx.matcher.countHit(hit.id, weight);
  return node;
}

/**
 * Diff two JSON values.
 *
 * @param {*} base
 * @param {*} target
 * @param {object} opts { matcher, maxNodes, maxDepth, path, segments }
 * @returns {{ root: object, nodes: number, limitReached: boolean, depthLimitReached: boolean }}
 */
function diffValues(base, target, opts = {}) {
  const ctx = {
    matcher: opts.matcher || null,
    maxNodes: Number.isFinite(opts.maxNodes) ? opts.maxNodes : DEFAULT_MAX_NODES,
    maxDepth: Number.isFinite(opts.maxDepth) ? opts.maxDepth : DEFAULT_MAX_DEPTH,
    nodes: 0,
    limitReached: false,
    depthLimitReached: false,
  };
  const root = diffNode(
    base, target,
    opts.hasBase !== false, opts.hasTarget !== false,
    opts.path || '', opts.segments || [],
    ctx, 0
  );
  return {
    root,
    nodes: ctx.nodes,
    limitReached: ctx.limitReached,
    depthLimitReached: ctx.depthLimitReached,
  };
}

/** Aggregate leaf counts. IGNORED nodes count their suppressed leaves. */
function collectStats(root) {
  const stats = { added: 0, removed: 0, changed: 0, unchanged: 0, ignored: 0, total: 0 };
  const walk = (node) => {
    if (node.truncated) return;
    if (node.status === STATUS.IGNORED) {
      stats.ignored += Math.max(node.ignoredLeafCount || 0, 1);
      return;
    }
    if (node.children && node.children.length) {
      for (const child of node.children) walk(child);
      return;
    }
    switch (node.status) {
      case STATUS.ADDED: stats.added += 1; break;
      case STATUS.REMOVED: stats.removed += 1; break;
      case STATUS.CHANGED: stats.changed += 1; break;
      default: stats.unchanged += 1; break;
    }
  };
  walk(root);
  stats.total = stats.added + stats.removed + stats.changed;
  stats.diffTotal = stats.total;
  return stats;
}

/** Flatten a diff tree into displayable rows (skips UNCHANGED by default). */
function flatten(node, out = [], opts = {}) {
  const includeUnchanged = opts.includeUnchanged === true;
  if (node.status === STATUS.IGNORED) {
    out.push(node);
    return out;
  }
  if (node.children && node.children.length) {
    if (includeUnchanged || node.status !== STATUS.UNCHANGED) {
      for (const child of node.children) flatten(child, out, opts);
    }
    return out;
  }
  if (includeUnchanged || node.status !== STATUS.UNCHANGED) out.push(node);
  return out;
}

/** Find the first node at an exact path (used by tests / UI deep links). */
function findByPath(node, path) {
  if (node.path === path) return node;
  for (const child of node.children || []) {
    const hit = findByPath(child, path);
    if (hit) return hit;
  }
  return null;
}

module.exports = {
  STATUS,
  DEFAULT_MAX_NODES,
  DEFAULT_MAX_DEPTH,
  diffValues,
  collectStats,
  flatten,
  findByPath,
  deepEqual,
  typeOf,
  isPlainObject,
};
