'use strict';

/**
 * compare.js — read-only comparison of two Dataverse environments.
 *
 * The single most important rule in this file: a failed or unsupported read is
 * NEVER reported as MATCH. Anything we could not read becomes an UNSUPPORTED row
 * with a reason, and the overall run is downgraded to PARTIAL/UNSUPPORTED so the
 * summary can never be mistaken for "these two environments are identical".
 *
 * Row model
 *   tables[]     one row per table, keyed by logical name (union of both sides)
 *   attributes[] one row per attribute, per table that exists on both sides
 *
 * Both row types carry status in {ONLY_SOURCE, ONLY_TARGET, DIFFERENT, MATCH,
 * UNSUPPORTED}. Attribute rows additionally carry `differences[]`, one entry per
 * differing whitelisted property, so the report can show 源值/目标值 side by side.
 */

const normalize = require('./normalize');

const KINDS = ['ONLY_SOURCE', 'ONLY_TARGET', 'DIFFERENT', 'MATCH', 'UNSUPPORTED'];

const KIND_LABELS = {
  ONLY_SOURCE: '仅源环境有',
  ONLY_TARGET: '仅目标环境有',
  DIFFERENT: '定义不同',
  MATCH: '一致',
  UNSUPPORTED: '未检查 / 无法读取',
};

function emptySummary() {
  return { ONLY_SOURCE: 0, ONLY_TARGET: 0, DIFFERENT: 0, MATCH: 0, UNSUPPORTED: 0 };
}

function bump(summary, kind) {
  if (!KINDS.includes(kind)) throw new Error(`未知差异类型: ${kind}`);
  summary[kind] += 1;
}

function summarize(summary) {
  const total = KINDS.reduce((n, k) => n + summary[k], 0);
  const changed = summary.ONLY_SOURCE + summary.ONLY_TARGET + summary.DIFFERENT;
  return { ...summary, total, changed, identical: changed === 0 && summary.UNSUPPORTED === 0 };
}

/**
 * Compare two normalized column lists.
 * Returns rows sorted by logicalName; summary counts row-level status.
 */
function compareColumns(sourceColumns = [], targetColumns = [], opts = {}) {
  const {
    whitelist = [],
    ignore = new Set(),
    optionsCompare = true,
    optionsCompareDepth = 'basic',
    maxAttributes = 500,
  } = opts;

  const rows = [];
  const summary = emptySummary();

  if (sourceColumns.length > maxAttributes || targetColumns.length > maxAttributes) {
    const reason = `字段数超过上限 compare.maxAttributesPerTable=${maxAttributes}`
      + `（源 ${sourceColumns.length} / 目标 ${targetColumns.length}），未做对比以免截断后产生假一致`;
    rows.push({
      scope: 'attribute', table: opts.table || null, logicalName: null, displayName: null,
      status: 'UNSUPPORTED', differences: [], reason,
      source: { columnCount: sourceColumns.length }, target: { columnCount: targetColumns.length },
    });
    bump(summary, 'UNSUPPORTED');
    return { rows, summary };
  }

  const effectiveWhitelist = optionsCompare ? whitelist : whitelist.filter((k) => k !== 'options');
  const src = new Map();
  const tgt = new Map();
  for (const c of sourceColumns) if (!ignore.has(c.logicalName)) src.set(c.logicalName, c);
  for (const c of targetColumns) if (!ignore.has(c.logicalName)) tgt.set(c.logicalName, c);

  const names = [...new Set([...src.keys(), ...tgt.keys()])].sort((a, b) => a.localeCompare(b));

  for (const name of names) {
    const s = src.get(name) || null;
    const t = tgt.get(name) || null;
    const base = {
      scope: 'attribute',
      table: opts.table || null,
      logicalName: name,
      displayName: (s && s.displayName) || (t && t.displayName) || null,
      schemaName: (s && s.schemaName) || (t && t.schemaName) || null,
      differences: [],
      reason: null,
    };

    if (s && !t) {
      rows.push({ ...base, status: 'ONLY_SOURCE', source: pickView(s, effectiveWhitelist), target: null });
      bump(summary, 'ONLY_SOURCE');
      continue;
    }
    if (!s && t) {
      rows.push({ ...base, status: 'ONLY_TARGET', source: null, target: pickView(t, effectiveWhitelist) });
      bump(summary, 'ONLY_TARGET');
      continue;
    }

    const diffs = diffColumn(s, t, effectiveWhitelist, { optionsCompareDepth });
    const status = diffs.length ? 'DIFFERENT' : 'MATCH';
    rows.push({
      ...base,
      status,
      differences: diffs,
      source: pickView(s, effectiveWhitelist),
      target: pickView(t, effectiveWhitelist),
    });
    bump(summary, status);
  }

  return { rows, summary };
}

/** Whitelisted properties plus display fields the report always shows. */
function pickView(column, whitelist) {
  const view = normalize.pickWhitelisted(column, whitelist);
  view.displayName = column.displayName;
  view.schemaName = column.schemaName;
  return view;
}

/** One entry per differing whitelisted property. */
function diffColumn(sourceCol, targetCol, whitelist, opts = {}) {
  const depth = opts.optionsCompareDepth === 'full' ? 'full' : 'basic';
  const out = [];
  for (const key of whitelist) {
    let a = sourceCol[key] === undefined ? null : sourceCol[key];
    let b = targetCol[key] === undefined ? null : targetCol[key];
    // Option sets are projected down to value+label unless full depth was asked
    // for, so switching depth does not require re-reading metadata.
    if (key === 'options' && depth === 'basic') {
      a = projectOptions(a);
      b = projectOptions(b);
    }
    if (normalize.fingerprint(a) === normalize.fingerprint(b)) continue;
    out.push({ property: key, source: a, target: b });
  }
  return out;
}

function projectOptions(value) {
  if (!Array.isArray(value)) return value;
  return value.map((o) => ({ value: o.value, label: o.label }));
}

/** Table-level properties worth comparing once both sides have the table. */
function diffTable(sourceTable, targetTable, tableProps) {
  const out = [];
  for (const key of tableProps) {
    const a = sourceTable ? sourceTable[key] : null;
    const b = targetTable ? targetTable[key] : null;
    if (normalize.fingerprint(a) === normalize.fingerprint(b)) continue;
    out.push({ property: key, source: a, target: b });
  }
  return out;
}

/**
 * Compare two table catalogues (read results from MetadataReader.readTables()).
 * Returns table rows without attribute detail — call compareTable for tables
 * present on both sides.
 *
 * opts.ignoreTablePrefixes skips platform tables, but the skipped names are
 * returned so the report can list them: a filter must never be invisible.
 */
function compareTableCatalog(sourceRead, targetRead, opts = {}) {
  const {
    tableProps = ['schemaName', 'displayName'],
    tableWhitelist = [],
    ignoreTablePrefixes = [],
    maxTables = 0,
  } = opts;
  const rows = [];
  const summary = emptySummary();
  const unsupported = [];

  const srcOk = sourceRead && sourceRead.status === 'OK';
  const tgtOk = targetRead && targetRead.status === 'OK';

  if (!srcOk || !tgtOk) {
    // At least one catalogue is unreadable: existence cannot be decided.
    const reasons = [];
    if (!srcOk) reasons.push(`源环境表目录不可读（${sourceRead.status}）: ${sourceRead.reason || '未知原因'}`);
    if (!tgtOk) reasons.push(`目标环境表目录不可读（${targetRead.status}）: ${targetRead.reason || '未知原因'}`);
    const reason = reasons.join('；');
    unsupported.push({ scope: 'catalogue', object: '(表目录)', kind: 'UNSUPPORTED', reason });

    const readable = srcOk ? sourceRead.tables : (tgtOk ? targetRead.tables : []);
    const side = srcOk ? 'source' : 'target';
    for (const t of readable) {
      rows.push({
        scope: 'table',
        logicalName: t.logicalName,
        displayName: t.displayName,
        status: 'UNSUPPORTED',
        differences: [],
        source: side === 'source' ? { logicalName: t.logicalName, displayName: t.displayName, schemaName: t.schemaName } : null,
        target: side === 'target' ? { logicalName: t.logicalName, displayName: t.displayName, schemaName: t.schemaName } : null,
        attributeStatus: 'SKIPPED',
        attributeReason: '表目录不完整，未进入字段对比',
        reason,
      });
      bump(summary, 'UNSUPPORTED');
    }
    if (!readable.length) {
      rows.push({
        scope: 'table',
        logicalName: null,
        displayName: null,
        status: 'UNSUPPORTED',
        differences: [],
        source: null,
        target: null,
        attributeStatus: 'SKIPPED',
        attributeReason: '表目录不完整，未进入字段对比',
        reason,
      });
      bump(summary, 'UNSUPPORTED');
    }
    return { rows, summary, status: 'UNSUPPORTED', unsupported, skippedTables: [] };
  }

  const skippedMap = new Map();
  const recordSkipped = (t, side) => {
    const key = String(t.logicalName).toLowerCase();
    const entry = skippedMap.get(key) || {
      logicalName: t.logicalName, displayName: t.displayName || null, sides: [],
    };
    if (!entry.sides.includes(side)) entry.sides.push(side);
    skippedMap.set(key, entry);
  };
  for (const t of (sourceRead.skippedTables || [])) recordSkipped(t, 'source');
  for (const t of (targetRead.skippedTables || [])) recordSkipped(t, 'target');

  const split = (tables, side) => {
    const kept = [];
    for (const t of tables) {
      if (!normalize.isSystemTable(t.logicalName, ignoreTablePrefixes)) { kept.push(t); continue; }
      recordSkipped(t, side);
    }
    return kept;
  };
  const srcTables = split(sourceRead.tables, 'source');
  const tgtTables = split(targetRead.tables, 'target');
  const skippedTables = [...skippedMap.values()];

  const src = new Map(srcTables.map((t) => [String(t.logicalName).toLowerCase(), t]));
  const tgt = new Map(tgtTables.map((t) => [String(t.logicalName).toLowerCase(), t]));
  let names = [...new Set([...src.keys(), ...tgt.keys()])].sort((a, b) => a.localeCompare(b));

  const truncationReasons = [];
  if (sourceRead.truncated) {
    const tr = sourceRead.truncated;
    const reason = `源环境表数超过上限 compare.tables.maxTables=${tr.limit}（共 ${tr.total} 张，未检查 ${tr.dropped} 张）`;
    truncationReasons.push(reason);
    unsupported.push({ scope: 'catalogue', object: '(源环境表上限)', kind: 'UNSUPPORTED', reason });
  }
  if (targetRead.truncated) {
    const tr = targetRead.truncated;
    const reason = `目标环境表数超过上限 compare.tables.maxTables=${tr.limit}（共 ${tr.total} 张，未检查 ${tr.dropped} 张）`;
    truncationReasons.push(reason);
    unsupported.push({ scope: 'catalogue', object: '(目标环境表上限)', kind: 'UNSUPPORTED', reason });
  }
  if (maxTables > 0 && names.length > maxTables) {
    const dropped = names.length - maxTables;
    const reason = `表数超过上限 compare.tables.maxTables=${maxTables}（共 ${names.length} 张，未检查 ${dropped} 张）`;
    truncationReasons.push(reason);
    unsupported.push({ scope: 'catalogue', object: '(表上限截断)', kind: 'UNSUPPORTED', reason });
    names = names.slice(0, maxTables);
  }

  for (const name of names) {
    const s = src.get(name) || null;
    const t = tgt.get(name) || null;
    const base = {
      scope: 'table',
      logicalName: (s && s.logicalName) || (t && t.logicalName) || name,
      displayName: (s && s.displayName) || (t && t.displayName) || null,
      differences: [],
      reason: null,
      attributeStatus: null,
      attributeReason: null,
    };
    if (s && !t) {
      rows.push({
        ...base, status: 'ONLY_SOURCE',
        source: pickView(s, tableWhitelist), target: null,
        attributeStatus: 'SKIPPED', attributeReason: '目标环境无此表，字段无需对比',
      });
      bump(summary, 'ONLY_SOURCE');
      continue;
    }
    if (!s && t) {
      rows.push({
        ...base, status: 'ONLY_TARGET',
        source: null, target: pickView(t, tableWhitelist),
        attributeStatus: 'SKIPPED', attributeReason: '源环境无此表，字段无需对比',
      });
      bump(summary, 'ONLY_TARGET');
      continue;
    }
    const diffs = diffTable(s, t, tableProps);
    rows.push({
      ...base,
      status: diffs.length ? 'DIFFERENT' : 'MATCH',
      differences: diffs,
      source: pickView(s, tableWhitelist),
      target: pickView(t, tableWhitelist),
      attributeStatus: 'PENDING',
    });
    bump(summary, diffs.length ? 'DIFFERENT' : 'MATCH');
  }

  if (truncationReasons.length) {
    rows.push({
      scope: 'table',
      logicalName: null,
      displayName: null,
      status: 'UNSUPPORTED',
      differences: [],
      source: null,
      target: null,
      attributeStatus: 'SKIPPED',
      attributeReason: '超出表数量上限，未进入字段对比',
      reason: truncationReasons.join('；'),
    });
    bump(summary, 'UNSUPPORTED');
  }

  return { rows, summary, status: truncationReasons.length ? 'PARTIAL' : 'OK', unsupported, skippedTables };
}

/**
 * Compare one table's attributes using two readTable() results.
 * A failed read on either side makes every attribute UNSUPPORTED for that table.
 */
function compareTableAttributes(sourceRead, targetRead, table, opts = {}) {
  const tableName = String(table || '').toLowerCase();
  const srcOk = sourceRead && sourceRead.status === 'OK';
  const tgtOk = targetRead && targetRead.status === 'OK';

  if (!srcOk || !tgtOk) {
    const reasons = [];
    if (!srcOk) reasons.push(`源环境字段元数据不可读（${sourceRead.status}）: ${sourceRead.reason || '未知原因'}`);
    if (!tgtOk) reasons.push(`目标环境字段元数据不可读（${targetRead.status}）: ${targetRead.reason || '未知原因'}`);
    const reason = reasons.join('；');
    return {
      status: 'UNSUPPORTED',
      reason,
      rows: [{
        scope: 'attribute',
        table: tableName,
        logicalName: null,
        displayName: null,
        status: 'UNSUPPORTED',
        differences: [],
        reason,
        source: null,
        target: null,
      }],
      summary: { ...emptySummary(), UNSUPPORTED: 1 },
    };
  }

  const result = compareColumns(sourceRead.columns, targetRead.columns, { ...opts, table: tableName });
  if (result.summary.UNSUPPORTED > 0) {
    const unsupRow = result.rows.find((r) => r.status === 'UNSUPPORTED');
    const allUnsupported = result.rows.length > 0 && result.rows.every((r) => r.status === 'UNSUPPORTED');
    return {
      status: allUnsupported ? 'UNSUPPORTED' : 'PARTIAL',
      reason: (unsupRow && unsupRow.reason) || '部分字段未检查',
      ...result,
    };
  }
  return { status: 'OK', reason: null, ...result };
}

/**
 * Full comparison across both environments.
 *
 * opts:
 *   cfg        normalized config
 *   readers    { source: MetadataReader, target: MetadataReader }
 *   tables     optional explicit table list (overrides config include)
 *   onProgress ({ phase, done, total, table })
 */
async function compareEnvironments({ cfg, readers, tables = null, onProgress = null } = {}) {
  if (!cfg) throw new Error('compareEnvironments(): cfg is required');
  if (!readers || !readers.source || !readers.target) {
    throw new Error('compareEnvironments(): readers.source 与 readers.target 必填');
  }

  const startedAt = new Date();
  const progress = typeof onProgress === 'function' ? onProgress : () => {};
  const compareOpts = cfg.compare;
  const tableFilterOpts = {
    tables: Array.isArray(tables) && tables.length ? tables : null,
    include: (compareOpts.tables && compareOpts.tables.include) || [],
    exclude: (compareOpts.tables && compareOpts.tables.exclude) || [],
    maxTables: (compareOpts.tables && compareOpts.tables.maxTables) || 300,
    ignoreSystemPrefixes: (compareOpts.tables && compareOpts.tables.ignoreSystemPrefixes) || [],
  };

  progress({ phase: 'catalogue', done: 0, total: 2 });
  let [sourceCatalog, targetCatalog] = await Promise.all([
    readers.source.readTables(tableFilterOpts),
    readers.target.readTables(tableFilterOpts),
  ]);
  progress({ phase: 'catalogue', done: 2, total: 2 });

  if (Array.isArray(tables) && tables.length) {
    const wanted = new Set(tables.map((t) => String(t).toLowerCase()));
    const narrow = (read) => (read.status === 'OK'
      ? { ...read, tables: read.tables.filter((t) => wanted.has(String(t.logicalName).toLowerCase())) }
      : read);
    sourceCatalog = narrow(sourceCatalog);
    targetCatalog = narrow(targetCatalog);
  }

  const ignore = normalize.noiseSet(compareOpts.ignoreAttributes);
  const whitelist = compareOpts.attributeWhitelist;

  const catalog = compareTableCatalog(sourceCatalog, targetCatalog, {
    tableProps: compareOpts.tableProps || ['schemaName', 'displayName'],
    tableWhitelist: ['displayName', 'schemaName', 'isCustom'],
    ignoreTablePrefixes: tableFilterOpts.tables ? [] : tableFilterOpts.ignoreSystemPrefixes,
    maxTables: tableFilterOpts.maxTables,
  });

  const tableRows = catalog.rows;
  const attributeRows = [];
  const attributeSummary = emptySummary();
  const unsupported = [...catalog.unsupported];
  const skippedTables = catalog.skippedTables || [];

  const toCompare = tableRows.filter((r) => (
    r.status !== 'ONLY_SOURCE'
    && r.status !== 'ONLY_TARGET'
    && r.status !== 'UNSUPPORTED'
    && r.logicalName
  ));
  let done = 0;
  const concurrency = Math.min(Math.max(Number(compareOpts.concurrency) || 4, 1), 16);
  progress({ phase: 'attributes', done, total: toCompare.length });

  // Tables are read with bounded concurrency: a 300-table environment at
  // concurrency 1 spends most of its wall time waiting on round trips.
  await mapLimit(toCompare, concurrency, async (row) => {
    const table = row.logicalName;
    let srcRead;
    let tgtRead;
    try {
      [srcRead, tgtRead] = await Promise.all([
        readers.source.readTable(table, { depth: compareOpts.optionsCompareDepth }),
        readers.target.readTable(table, { depth: compareOpts.optionsCompareDepth }),
      ]);
    } catch (e) {
      srcRead = { status: 'ERROR', columns: [], reason: e.message };
      tgtRead = { status: 'ERROR', columns: [], reason: e.message };
    }

    const res = compareTableAttributes(srcRead, tgtRead, table, {
      whitelist,
      ignore,
      optionsCompare: compareOpts.optionsCompare,
      optionsCompareDepth: compareOpts.optionsCompareDepth,
      maxAttributes: compareOpts.maxAttributesPerTable,
    });

    row.attributeStatus = res.status;
    row.attributeReason = res.reason;
    row.attributeCount = res.rows.filter((r) => r.logicalName).length;
    row.attributeChanged = res.summary.ONLY_SOURCE + res.summary.ONLY_TARGET + res.summary.DIFFERENT;
    row.attributeUnsupported = res.summary.UNSUPPORTED;

    for (const r of res.rows) attributeRows.push(r);
    for (const k of KINDS) attributeSummary[k] += res.summary[k];
    if (res.status !== 'OK') {
      unsupported.push({ scope: 'table-attributes', object: table, kind: 'UNSUPPORTED', reason: res.reason });
    }

    done += 1;
    progress({ phase: 'attributes', done, total: toCompare.length, table });
    return null;
  });

  const finishedAt = new Date();
  const tableSummary = summarize(catalog.summary);
  const attrSummary = summarize(attributeSummary);
  const environment = {
    source: describeEnv(cfg.environments.source),
    target: describeEnv(cfg.environments.target),
  };
  environment.source.catalogStatus = sourceCatalog.status;
  environment.source.catalogReason = sourceCatalog.reason;
  environment.source.tableCount = sourceCatalog.tables.length;
  environment.target.catalogStatus = targetCatalog.status;
  environment.target.catalogReason = targetCatalog.reason;
  environment.target.tableCount = targetCatalog.tables.length;

  let status = 'OK';
  if (environment.source.catalogStatus !== 'OK' || environment.target.catalogStatus !== 'OK') status = 'UNSUPPORTED';
  else if (unsupported.length) status = 'PARTIAL';

  return {
    status,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt - startedAt,
    environments: environment,
    kindLabels: KIND_LABELS,
    summary: {
      tables: tableSummary,
      attributes: attrSummary,
      totals: {
        ONLY_SOURCE: tableSummary.ONLY_SOURCE + attrSummary.ONLY_SOURCE,
        ONLY_TARGET: tableSummary.ONLY_TARGET + attrSummary.ONLY_TARGET,
        DIFFERENT: tableSummary.DIFFERENT + attrSummary.DIFFERENT,
        MATCH: tableSummary.MATCH + attrSummary.MATCH,
        UNSUPPORTED: tableSummary.UNSUPPORTED + attrSummary.UNSUPPORTED,
      },
    },
    tables: tableRows,
    attributes: attributeRows,
    unsupported,
    skipped: {
      prefixes: (compareOpts.tables && compareOpts.tables.ignoreSystemPrefixes) || [],
      tables: skippedTables,
    },
  };
}

/**
 * Bounded-concurrency map. Rejects on the first failure, like Promise.all, but
 * never runs more than `limit` tasks at once.
 */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const size = Math.min(Math.max(Number(limit) || 1, 1), items.length || 1);
  const workers = Array.from({ length: size }, async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

function describeEnv(env) {
  return {
    key: env.key,
    name: env.name,
    environmentUrl: env.environmentUrl,
    environmentId: env.environmentId || null,
    tenantId: env.tenantId || null,
    mcpEndpoint: env.mcpEndpoint,
  };
}

module.exports = {
  KINDS,
  KIND_LABELS,
  emptySummary,
  summarize,
  compareColumns,
  compareTableCatalog,
  compareTableAttributes,
  compareEnvironments,
  diffColumn,
  diffTable,
  projectOptions,
  mapLimit,
};
