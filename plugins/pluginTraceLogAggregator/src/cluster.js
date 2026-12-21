'use strict';

/**
 * cluster.js — 异常聚类与样本选择。
 */

const { normalizeException } = require('./normalizer');
const { createdOnMs, sortByCreatedOn } = require('./records');

function pickNewest(records) {
  let best = null;
  let bestT = -Infinity;
  for (const r of records) {
    const t = createdOnMs(r);
    if (!Number.isFinite(t)) {
      if (!best) best = r;
      continue;
    }
    if (t >= bestT) {
      bestT = t;
      best = r;
    }
  }
  return best || records[0] || null;
}

function pickOldest(records) {
  let best = null;
  let bestT = Infinity;
  for (const r of records) {
    const t = createdOnMs(r);
    if (!Number.isFinite(t)) {
      if (!best) best = r;
      continue;
    }
    if (t < bestT) {
      bestT = t;
      best = r;
    }
  }
  return best || records[0] || null;
}

function sortByTimeDesc(records) {
  return sortByCreatedOn(records, 'desc');
}

function uniqSorted(values) {
  return [...new Set(values.filter((v) => v != null && String(v).trim() !== ''))].sort((a, b) => String(a).localeCompare(String(b)));
}

function minMaxTime(records) {
  let min = null;
  let max = null;
  for (const r of records) {
    const t = createdOnMs(r);
    if (!Number.isFinite(t)) continue;
    const iso = new Date(t).toISOString();
    if (min === null || t < min.t) min = { t, iso };
    if (max === null || t > max.t) max = { t, iso };
  }
  return { firstSeen: min ? min.iso : null, lastSeen: max ? max.iso : null };
}

/**
 * 对带异常的记录做聚类。
 * clusterKey = typename + messagename + normalizedTitle + topFrame
 * @param {Array} records 归一化后的记录
 * @returns {Array<{key, count, firstSeen, lastSeen, entities, messages, typenames, title, signature, sample, sampleId, members}>}
 */
function clusterExceptions(records) {
  const groups = new Map();
  for (const rec of records) {
    if (!rec || !rec.exceptiondetails || !String(rec.exceptiondetails).trim()) continue;
    const norm = normalizeException(rec.exceptiondetails);
    const normalizedTitle = norm.normalizedTitle || '未知异常';
    const topFrame = norm.topFrame || '';
    const discriminator = topFrame || (norm.message ? norm.message.slice(0, 200) : '');
    const key = [rec.typename || '', rec.messagename || '', normalizedTitle, discriminator].join('||');
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        typename: rec.typename || '',
        messagename: rec.messagename || '',
        normalizedTitle,
        title: norm.title || normalizedTitle,
        topFrame,
        message: norm.message || '',
        members: [],
        firstLines: new Map(),
      };
      groups.set(key, g);
    }
    g.members.push(rec);
    g.firstLines.set(rec, normalizedTitle);
  }

  const clusters = [];
  for (const g of groups.values()) {
    const membersByTimeDesc = sortByTimeDesc(g.members);
    const sample = pickNewest(g.members);
    const { firstSeen, lastSeen } = minMaxTime(g.members);
    const sigSuffix = g.topFrame ? ` @ ${g.topFrame}` : (g.message ? `: ${g.message.slice(0, 120)}` : '');
    clusters.push({
      key: g.key,
      count: g.members.length,
      firstSeen,
      lastSeen,
      entities: uniqSorted(g.members.map((m) => m.primaryentity)),
      messages: uniqSorted(g.members.map((m) => m.messagename)),
      typenames: uniqSorted(g.members.map((m) => m.typename)),
      title: g.title,
      normalizedTitle: g.normalizedTitle,
      topFrame: g.topFrame,
      message: g.message,
      signature: `${g.normalizedTitle}${sigSuffix}`,
      sample: sample ? {
        plugintracelogid: sample.plugintracelogid,
        createdon: sample.createdon,
        typename: sample.typename,
        messagename: sample.messagename,
        primaryentity: sample.primaryentity,
        depth: sample.depth,
        performanceexecutionduration: sample.performanceexecutionduration,
        exceptiondetails: sample.exceptiondetails,
        messageblock: sample.messageblock,
        correlationid: sample.correlationid,
      } : null,
      sampleId: sample ? sample.plugintracelogid : '',
      members: membersByTimeDesc.map((m) => ({
        plugintracelogid: m.plugintracelogid,
        createdon: m.createdon,
        typename: m.typename,
        messagename: m.messagename,
        primaryentity: m.primaryentity,
        depth: m.depth,
        performanceexecutionduration: m.performanceexecutionduration,
        correlationid: m.correlationid,
        firstLine: g.firstLines.get(m) || g.normalizedTitle,
      })),
    });
  }

  clusters.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    const at = a.lastSeen ? Date.parse(a.lastSeen) : 0;
    const bt = b.lastSeen ? Date.parse(b.lastSeen) : 0;
    return bt - at;
  });
  return clusters;
}

/** 按最近出现排序的聚类视图。 */
function sortClustersByRecent(clusters) {
  return [...clusters].sort((a, b) => {
    const at = a.lastSeen ? Date.parse(a.lastSeen) : 0;
    const bt = b.lastSeen ? Date.parse(b.lastSeen) : 0;
    if (bt !== at) return bt - at;
    return b.count - a.count;
  });
}

module.exports = {
  clusterExceptions,
  sortClustersByRecent,
  pickNewest,
  pickOldest,
};
