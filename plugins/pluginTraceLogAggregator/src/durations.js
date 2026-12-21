'use strict';

/**
 * durations.js — 耗时分位数统计（按“插件类型名 + 消息”分组）。
 */

const NUMERIC_FIELDS = new Set([
  'depth',
  'performanceexecutionduration',
  'performanceconstructorduration',
]);

function percentile(sortedAsc, p) {
  const n = sortedAsc.length;
  if (!n) return null;
  if (n === 1) return sortedAsc[0];
  const rank = (p / 100) * (n - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return sortedAsc[low];
  const weight = rank - low;
  const value = sortedAsc[low] + (sortedAsc[high] - sortedAsc[low]) * weight;
  return Math.round(value * 10000) / 10000;
}

function round2(v) {
  return v == null ? null : Math.round(v * 100) / 100;
}

function summarizeDurations(values, field = 'performanceexecutionduration') {
  const nums = values
    .map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null))
    .filter((v) => v !== null)
    .sort((a, b) => a - b);
  const count = nums.length;
  if (!count) {
    return { field, count: 0, avg: null, p50: null, p95: null, max: null, min: null, total: null };
  }
  const total = nums.reduce((s, n) => s + n, 0);
  return {
    field,
    count,
    avg: round2(total / count),
    p50: round2(percentile(nums, 50)),
    p95: round2(percentile(nums, 95)),
    max: round2(nums[count - 1]),
    min: round2(nums[0]),
    total: round2(total),
  };
}

/**
 * 按 dtype + messagename 分组统计执行次数、平均、P95、最大耗时。
 * @param {Array} records
 * @param {{ field?: string, order?: 'desc'|'asc', limit?: number }} [opts]
 */
function buildDurationRanking(records, opts = {}) {
  const field = opts.field || 'performanceexecutionduration';
  const order = String(opts.order || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
  const limit = Number.isInteger(Number(opts.limit)) && Number(opts.limit) > 0 ? Number(opts.limit) : null;

  const groups = new Map();
  for (const rec of records) {
    if (!rec) continue;
    const typename = rec.typename || '(未知类型)';
    const messagename = rec.messagename || '(未知消息)';
    const key = `${typename}||${messagename}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, typename, messagename, durations: [], records: [] };
      groups.set(key, g);
    }
    g.records.push(rec);
    const v = rec[field];
    if (typeof v === 'number' && Number.isFinite(v)) g.durations.push(v);
  }

  const rows = [];
  for (const g of groups.values()) {
    const stats = summarizeDurations(g.durations, field);
    const constructorStats = summarizeDurations(
      g.records.map((r) => r.performanceconstructorduration),
      'performanceconstructorduration',
    );
    const slowest = g.records
      .filter((r) => typeof r[field] === 'number' && Number.isFinite(r[field]))
      .sort((a, b) => b[field] - a[field])[0] || null;
    rows.push({
      key: g.key,
      typename: g.typename,
      messagename: g.messagename,
      count: g.records.length,
      durationCount: stats.count,
      avg: stats.avg,
      p50: stats.p50,
      p95: stats.p95,
      max: stats.max,
      min: stats.min,
      total: stats.total,
      constructorAvg: constructorStats.avg,
      constructorP95: constructorStats.p95,
      constructorMax: constructorStats.max,
      slowestRecordId: slowest ? slowest.plugintracelogid : '',
      slowestCreatedOn: slowest ? slowest.createdon : '',
    });
  }

  rows.sort((a, b) => {
    const aHas = a.p95 != null;
    const bHas = b.p95 != null;
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas && bHas && a.p95 !== b.p95) {
      return order === 'asc' ? a.p95 - b.p95 : b.p95 - a.p95;
    }
    const aMaxHas = a.max != null;
    const bMaxHas = b.max != null;
    if (aMaxHas !== bMaxHas) return aMaxHas ? -1 : 1;
    if (aMaxHas && bMaxHas && a.max !== b.max) {
      return order === 'asc' ? a.max - b.max : b.max - a.max;
    }
    if (a.count !== b.count) return b.count - a.count;
    return String(a.key).localeCompare(String(b.key));
  });

  return limit ? rows.slice(0, limit) : rows;
}

/** 单条最慢记录列表（按耗时降序）。 */
function slowestRecords(records, { limit = 10, field = 'performanceexecutionduration' } = {}) {
  const n = Number.isInteger(Number(limit)) && Number(limit) > 0 ? Number(limit) : 10;
  return records
    .filter((r) => r && typeof r[field] === 'number' && Number.isFinite(r[field]))
    .sort((a, b) => {
      if (b[field] !== a[field]) return b[field] - a[field];
      const at = Date.parse(a.createdon || '');
      const bt = Date.parse(b.createdon || '');
      return (Number.isFinite(bt) ? bt : 0) - (Number.isFinite(at) ? at : 0);
    })
    .slice(0, n)
    .map((r) => ({
      plugintracelogid: r.plugintracelogid,
      createdon: r.createdon,
      typename: r.typename,
      messagename: r.messagename,
      primaryentity: r.primaryentity,
      depth: r.depth,
      duration: r[field],
      performanceexecutionduration: r.performanceexecutionduration,
      performanceconstructorduration: r.performanceconstructorduration,
      correlationid: r.correlationid,
      hasException: Boolean(r.exceptiondetails && r.exceptiondetails.trim()),
    }));
}

module.exports = {
  NUMERIC_FIELDS,
  percentile,
  summarizeDurations,
  buildDurationRanking,
  slowestRecords,
};
