'use strict';

/**
 * aggregator.js — 统一聚合管线：在线查询结果与离线导入结果都走这里。
 * normalizer → cluster → durations → timeline。
 */

const { clusterExceptions, sortClustersByRecent } = require('./cluster');
const { buildDurationRanking, slowestRecords } = require('./durations');
const { sortByCreatedOn, normalizeCorrelationId } = require('./records');
const { normalizeException } = require('./normalizer');

function buildTimelineFromRecords(records, correlationId) {
  const cid = normalizeCorrelationId(correlationId);
  if (!cid) return [];
  const matched = records.filter((r) => normalizeCorrelationId(r && r.correlationid) === cid);
  return sortByCreatedOn(matched, 'asc');
}

function summarize(records, clusters) {
  const withException = records.filter((r) => r.hasException || (r.exceptiondetails && String(r.exceptiondetails).trim())).length;
  const durations = records
    .map((r) => r.performanceexecutionduration)
    .filter((v) => typeof v === 'number' && Number.isFinite(v));
  const totalDuration = durations.reduce((s, n) => s + n, 0);
  return {
    total: records.length,
    withException,
    withoutException: records.length - withException,
    clusters: clusters.length,
    totalDurationMs: Math.round(totalDuration * 100) / 100,
    avgDurationMs: durations.length ? Math.round((totalDuration / durations.length) * 100) / 100 : null,
    maxDurationMs: durations.length ? Math.max(...durations) : null,
    truncation: false,
  };
}

/**
 * @param {Array} records 归一化后的 trace 记录
 * @param {object} [opts] { query, source, truncated, truncatedReason, durationLimit, durationOrder }
 */
function aggregate(records, opts = {}) {
  const list = Array.isArray(records) ? records : [];
  const clusters = clusterExceptions(list);
  const clustersByRecent = sortClustersByRecent(clusters);
  const durationRanking = buildDurationRanking(list, {
    order: opts.durationOrder || 'desc',
    limit: opts.durationLimit || null,
  });
  const slowest = slowestRecords(list, { limit: opts.slowestLimit || 10 });
  const summary = summarize(list, clusters);
  summary.truncation = Boolean(opts.truncated);
  summary.truncatedReason = opts.truncatedReason || null;

  return {
    source: opts.source || 'online',
    generatedAt: new Date().toISOString(),
    query: opts.query || null,
    truncated: Boolean(opts.truncated),
    truncatedReason: opts.truncatedReason || null,
    summary,
    clusters,
    clustersByRecent,
    durationRanking,
    slowest,
    records: list,
  };
}

function representativeStacks(clusters, { limit = 10, redact = true } = {}) {
  const { redactSecrets } = require('./redact');
  return (clusters || []).slice(0, limit).map((c) => {
    const raw = c.sample && c.sample.exceptiondetails ? c.sample.exceptiondetails : '';
    const stack = redactSecrets(raw, redact);
    return {
      key: c.key,
      count: c.count,
      title: redactSecrets(c.title || '', redact),
      signature: redactSecrets(c.signature || '', redact),
      firstSeen: c.firstSeen,
      lastSeen: c.lastSeen,
      entities: c.entities,
      messages: c.messages,
      sampleId: c.sampleId,
      stack,
      normalized: normalizeException(stack).normalizedText.slice(0, 4000),
    };
  });
}

module.exports = {
  aggregate,
  buildTimelineFromRecords,
  representativeStacks,
  summarize,
};
