'use strict';

/**
 * snapshotAdapter.js
 * Turns whatever JSON the user exported into one internal RunSnapshot model.
 *
 * Supported inputs
 * ----------------
 *  1. standard          { schemaVersion, flowId, runId, status, trigger:{name,inputs,outputs}, actions:[...] }
 *  2. flow-trigger-export
 *                       { flowId, matchedRuns: [ { runId, status, triggerInputs, actions[] | hitActionDetails[] | action } ] }
 *                       (this is what getDataverseFlowTrigger writes with `-o`)
 *  3. flow-trigger-run  a single run object from that export
 *  4. arm-run           the raw Power Automate REST run ({ name, properties:{...} })
 *  5. generic           { actions: [...] } without an explicit trigger
 *
 * Adaptation is explicit per format: every non-obvious decision (picking one
 * run out of a container, missing trigger outputs, actions without payloads)
 * is recorded as a warning that ends up in the report. Nothing is silently
 * converted.
 */

const fs = require('fs');
const path = require('path');
const {
  InputError,
  FORMATS,
  parseJson,
  assertRootObject,
  detectFormat,
  hasComparableContent,
  normalizePortalLink,
  isPlainObject,
} = require('./snapshotValidator');

const DEFAULT_MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB
const SCHEMA_VERSION = '1.0';

function warn(warnings, code, message, level = 'warn') {
  warnings.push({ code, message, level });
}

function pickDefined(...values) {
  for (const v of values) {
    if (v !== undefined) return v;
  }
  return undefined;
}

function setIfPresent(target, key, value) {
  if (value !== undefined) target[key] = value;
  return target;
}

/** Normalise one action record from any of the known shapes. */
function normalizeAction(raw, index, warnings, label) {
  const a = isPlainObject(raw) ? raw : {};
  const props = isPlainObject(a.properties) ? a.properties : {};
  const name = String(a.name || a.actionName || props.name || `action-${index + 1}`);
  const action = {
    name,
    type: a.type || props.type || 'Unknown',
    index,
  };
  setIfPresent(action, 'status', pickDefined(a.status, props.status));
  setIfPresent(action, 'startTime', pickDefined(a.startTime, props.startTime));
  setIfPresent(action, 'inputs', pickDefined(a.inputs, props.inputs));
  setIfPresent(action, 'outputs', pickDefined(a.outputs, props.outputs));
  if (action.inputs === undefined && action.outputs === undefined) {
    warn(
      warnings,
      'ACTION_WITHOUT_PAYLOAD',
      `${label}: Action "${name}" 只含元数据（无 inputs/outputs），参与对齐但不产生字段差异`,
      'info'
    );
  }
  return action;
}

function actionsFromRun(run, warnings, label) {
  let list = null;
  let origin = '';
  if (Array.isArray(run.actions) && run.actions.length) {
    list = run.actions;
    origin = 'actions';
  } else if (Array.isArray(run.hitActionDetails) && run.hitActionDetails.length) {
    list = run.hitActionDetails;
    origin = 'hitActionDetails';
  } else if (isPlainObject(run.action)) {
    list = [run.action];
    origin = 'action';
  } else if (Array.isArray(run.properties?.actions) && run.properties.actions.length) {
    list = run.properties.actions;
    origin = 'properties.actions';
  }

  if (!list) {
    warn(warnings, 'NO_ACTIONS', `${label}: 输入中没有 Action 载荷`, 'info');
    return [];
  }
  if (origin !== 'actions') {
    warn(
      warnings,
      'PARTIAL_ACTIONS',
      `${label}: 只导出了部分 Action（来源 ${origin}，${list.length} 个），未导出的 Action 不参与对比`,
      'warn'
    );
  }
  return list.map((a, i) => normalizeAction(a, i, warnings, label));
}

function pickTriggerPayload(run, warnings, label) {
  const trigger = isPlainObject(run.trigger) ? run.trigger : {};
  const inputs = pickDefined(run.triggerInputs, trigger.inputs, run.triggerInput, run.inputs);
  const outputs = pickDefined(run.triggerOutputs, trigger.outputs, run.triggerOutput);

  const missingLinkedInputs = Boolean(trigger.inputsLink) && inputs === undefined;
  const missingLinkedOutputs = Boolean(trigger.outputsLink) && outputs === undefined;
  if (missingLinkedInputs || missingLinkedOutputs) {
    warn(
      warnings,
      'TRIGGER_LINK_ONLY',
      `${label}: Trigger 含未内联的 inputsLink/outputsLink（SAS 链接），离线快照无法读取其内容`,
      'warn'
    );
  }
  if (inputs === undefined && outputs === undefined) {
    warn(warnings, 'NO_TRIGGER_PAYLOAD', `${label}: 未找到 Trigger inputs/outputs`, 'warn');
  } else if (outputs === undefined && inputs !== undefined) {
    warn(
      warnings,
      'TRIGGER_INPUTS_ONLY',
      `${label}: 只有 Trigger inputs，没有 Trigger outputs（getDataverseFlowTrigger 的 triggerInputs 就是这种形态）`,
      'info'
    );
  }

  const model = {
    name: String(trigger.name || run.triggerName || run.triggerType || 'trigger'),
  };
  setIfPresent(model, 'type', pickDefined(trigger.type, run.triggerType));
  setIfPresent(model, 'status', pickDefined(trigger.status, run.triggerStatus, run.trigger?.properties?.status));
  setIfPresent(model, 'inputs', inputs);
  setIfPresent(model, 'outputs', outputs);
  return model;
}

function portalLinkOf(raw, root) {
  const candidates = [
    raw.portalUrl,
    raw.portalLink,
    raw.runUrl,
    raw.link,
    typeof raw.environmentRunUrl === 'string' ? raw.environmentRunUrl : undefined,
    raw.properties?.link?.href,
    raw.properties?.link,
    root.portalUrl,
    root.portalLink,
  ];
  for (const c of candidates) {
    const link = normalizePortalLink(c);
    if (link) return link;
  }
  return null;
}

function baseSnapshotFields(root, run, label, warnings) {
  const snapshot = {
    schemaVersion: pickDefined(root.schemaVersion, SCHEMA_VERSION),
    source: { path: null, label, format: null },
    actions: [],
  };
  const runId = pickDefined(run.runId, run.runName, run.name, root.runId);
  setIfPresent(snapshot, 'runId', runId ? String(runId) : undefined);
  setIfPresent(snapshot, 'status', pickDefined(run.status, run.properties?.status));
  setIfPresent(snapshot, 'startTime', pickDefined(run.startTime, run.properties?.startTime));
  setIfPresent(snapshot, 'endTime', pickDefined(run.endTime, run.properties?.endTime));
  setIfPresent(snapshot, 'environmentId', pickDefined(root.environmentId, root.environment?.id, run.environmentId));
  setIfPresent(snapshot, 'flowId', pickDefined(root.flowId, root.flow?.id, run.flowId));
  setIfPresent(snapshot, 'flowName', pickDefined(root.flowName, root.flow?.displayName, run.flowName));
  return snapshot;
}

function selectRunFromContainer(root, runId) {
  const runs = (root.matchedRuns || []).filter(isPlainObject);
  if (runs.length === 0) {
    throw new InputError(
      'NO_COMPARABLE_CONTENT',
      'matchedRuns 为空：这个导出文件里没有运行记录',
      '请重新导出包含运行载荷的 JSON（getDataverseFlowTrigger 的 debug 命令）'
    );
  }
  const usable = runs.filter((r) => runCarriesPayload(r));
  if (usable.length === 0) {
    throw new InputError(
      'NO_COMPARABLE_CONTENT',
      'matchedRuns 里只有运行元数据（runId/status/startTime），没有任何 Trigger/Action 载荷',
      'getDataverseFlowTrigger 的 runs 命令只导出运行列表；请用 debug --run-id <id>（可加 --action-name）导出载荷'
    );
  }
  const pool = usable;
  if (runId) {
    const hit = pool.find((r) => String(r.runId || r.name) === String(runId));
    if (!hit) {
      throw new InputError(
        'RUN_NOT_FOUND',
        `导出文件中没有 Run ID = ${runId} 的运行`,
        `可用 Run ID：${pool.map((r) => r.runId || r.name).slice(0, 10).join(', ')}`
      );
    }
    return { run: hit, total: pool.length };
  }
  if (pool.length === 1) return { run: pool[0], total: 1 };
  throw new InputError(
    'AMBIGUOUS_RUN',
    `导出文件包含 ${pool.length} 个运行，无法确定比较哪一个`,
    `请用 --run-id 指定（可选：${pool.map((r) => r.runId || r.name).slice(0, 10).join(', ')}）`
  );
}

/** Does this exported run entry actually carry payload we can diff? */
function runCarriesPayload(run) {
  if (!isPlainObject(run)) return false;
  if (isPlainObject(run.trigger) && ('inputs' in run.trigger || 'outputs' in run.trigger)) return true;
  if (run.triggerInputs !== undefined || run.triggerOutputs !== undefined) return true;
  if (Array.isArray(run.actions) && run.actions.length) return true;
  if (Array.isArray(run.hitActionDetails) && run.hitActionDetails.length) return true;
  if (isPlainObject(run.action)) return true;
  return false;
}

/**
 * Adapt a parsed JSON object into the internal snapshot model.
 *
 * @param {object} root       parsed JSON
 * @param {object} opts       { label, sourcePath, runId }
 * @returns {{ snapshot: object, warnings: Array, format: string }}
 */
function adaptSnapshot(root, opts = {}) {
  const label = opts.label || '输入';
  const warnings = [];
  assertRootObject(root, label);

  const format = detectFormat(root);
  if (format === FORMATS.UNKNOWN) {
    throw new InputError(
      'NO_COMPARABLE_CONTENT',
      `${label}: 无法识别出可比较的 Trigger/Action 载荷`,
      '支持：标准 Run Snapshot、getDataverseFlowTrigger 的 debug 导出、Power Automate 原始 run 对象'
    );
  }
  if (format !== FORMATS.EXPORT_CONTAINER && !hasComparableContent(root)) {
    throw new InputError(
      'NO_COMPARABLE_CONTENT',
      `${label}: 无法识别出可比较的 Trigger/Action 载荷`,
      '支持：标准 Run Snapshot、getDataverseFlowTrigger 的 debug 导出、Power Automate 原始 run 对象'
    );
  }

  let snapshot;
  let selectedRun = root;
  if (format === FORMATS.EXPORT_CONTAINER) {
    const { run, total } = selectRunFromContainer(root, opts.runId);
    selectedRun = run;
    if (!runCarriesPayload(run)) {
      throw new InputError(
        'NO_COMPARABLE_CONTENT',
        `${label}: 选中的运行只有元数据，没有 Trigger/Action 载荷`,
        'getDataverseFlowTrigger 的 runs 命令只导出运行列表；请用 debug --run-id <id> 导出运行载荷'
      );
    }
    if (total > 1) {
      warn(
        warnings,
        'CONTAINER_MULTI_RUN',
        `${label}: 导出文件含 ${total} 个运行，已选择 Run ID = ${run.runId || run.name}`,
        'info'
      );
    }
    snapshot = baseSnapshotFields(root, run, label, warnings);
    snapshot.trigger = pickTriggerPayload(run, warnings, label);
    snapshot.actions = actionsFromRun(run, warnings, label);
    snapshot.source.format = FORMATS.EXPORT_CONTAINER;
  } else if (format === FORMATS.ARM_RUN) {
    const props = root.properties || {};
    const run = { ...root, ...props, runId: root.name || props.runId, name: root.name };
    snapshot = baseSnapshotFields(root, run, label, warnings);
    snapshot.trigger = pickTriggerPayload({ ...props, triggerName: props.trigger?.name }, warnings, label);
    snapshot.actions = actionsFromRun({ ...root, properties: props }, warnings, label);
    snapshot.source.format = FORMATS.ARM_RUN;
  } else if (format === FORMATS.STANDARD || format === FORMATS.GENERIC) {
    snapshot = baseSnapshotFields(root, root, label, warnings);
    if (isPlainObject(root.trigger)) {
      snapshot.trigger = pickTriggerPayload(root, warnings, label);
    } else {
      warn(warnings, 'NO_TRIGGER', `${label}: 没有 Trigger 节点，只比较 Action`, 'info');
    }
    snapshot.actions = actionsFromRun(root, warnings, label);
    snapshot.source.format = format;
  } else {
    // flow-trigger-run
    snapshot = baseSnapshotFields(root, root, label, warnings);
    snapshot.trigger = pickTriggerPayload(root, warnings, label);
    snapshot.actions = actionsFromRun(root, warnings, label);
    snapshot.source.format = FORMATS.EXPORT_RUN;
  }

  snapshot.source.path = opts.sourcePath || null;
  const link = portalLinkOf(selectedRun, root);
  setIfPresent(snapshot, 'portalLink', link === null ? undefined : link);

  if (!snapshot.runId) {
    warn(warnings, 'MISSING_RUN_ID', `${label}: 未识别到 Run ID（不影响字段对比，但报告无法定位运行）`, 'warn');
    snapshot.runId = '(未知)';
  }
  if (!snapshot.environmentId) {
    warn(warnings, 'MISSING_ENVIRONMENT_ID', `${label}: 未识别到 environmentId（不影响字段对比）`, 'info');
  }
  if (!snapshot.flowId) {
    warn(warnings, 'MISSING_FLOW_ID', `${label}: 未识别到 flowId（不影响字段对比）`, 'info');
  }

  snapshot.warnings = warnings;
  return { snapshot, warnings, format };
}

/**
 * Adapt JSON text (used by the HTTP upload path and tests).
 * @param {string} text
 * @param {object} opts { label, sourcePath, runId }
 */
function adaptSnapshotText(text, opts = {}) {
  const label = opts.label || '输入';
  const root = parseJson(text, label);
  return adaptSnapshot(root, opts);
}

/**
 * Read + adapt a snapshot file. Never writes to the file.
 * @param {string} filePath
 * @param {object} opts { runId, maxBytes }
 */
function loadSnapshotFile(filePath, opts = {}) {
  const maxBytes = Number.isFinite(opts.maxBytes) ? opts.maxBytes : DEFAULT_MAX_FILE_BYTES;
  const abs = path.resolve(String(filePath));
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch (e) {
    if (e.code === 'ENOENT') {
      throw new InputError('FILE_NOT_FOUND', `找不到文件: ${abs}`, '请检查路径；中文与带空格路径需要加引号');
    }
    throw new InputError('FILE_READ_ERROR', `无法读取文件: ${abs} (${e.code || e.message})`);
  }
  if (stat.isDirectory()) {
    throw new InputError('PATH_IS_DIRECTORY', `路径是目录而不是文件: ${abs}`);
  }
  if (stat.size === 0) {
    throw new InputError('EMPTY_INPUT', `文件为空: ${abs}`);
  }
  if (stat.size > maxBytes) {
    throw new InputError(
      'FILE_TOO_LARGE',
      `文件过大: ${abs} (${(stat.size / 1024 / 1024).toFixed(1)} MB，上限 ${(maxBytes / 1024 / 1024).toFixed(1)} MB)`,
      '请在导出前缩小范围（例如只导出单个 Action），或用 --max-bytes 提高上限'
    );
  }
  let text;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch (e) {
    throw new InputError('FILE_READ_ERROR', `无法读取文件: ${abs} (${e.code || e.message})`);
  }
  const result = adaptSnapshotText(text, { ...opts, label: path.basename(abs), sourcePath: abs });
  result.bytes = stat.size;
  return result;
}

module.exports = {
  SCHEMA_VERSION,
  DEFAULT_MAX_FILE_BYTES,
  adaptSnapshot,
  adaptSnapshotText,
  loadSnapshotFile,
  normalizeAction,
};
