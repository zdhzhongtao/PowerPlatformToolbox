'use strict';

/**
 * recordLinks.js — Dataverse record / table deep links.
 * Pure string work so it is trivially testable.
 */

function encode(value) {
  return encodeURIComponent(String(value == null ? '' : value));
}

/** Canonical record link used by the model-driven app. */
function buildRecordUrl({ environmentUrl, table, recordId }) {
  if (!environmentUrl) throw new Error('buildRecordUrl: environmentUrl is required');
  if (!table) throw new Error('buildRecordUrl: table is required');
  if (!recordId) throw new Error('buildRecordUrl: recordId is required');
  const base = String(environmentUrl).replace(/\/+$/, '');
  return `${base}/main.aspx?pagetype=entityrecord&etn=${encode(table)}&id=${encode(recordId)}`;
}

/** Open the table's default view. */
function buildTableViewUrl({ environmentUrl, table }) {
  const base = String(environmentUrl).replace(/\/+$/, '');
  return `${base}/main.aspx?pagetype=entitylist&etn=${encode(table)}`;
}

/** Advanced-find style filtered view (best effort; Dataverse ignores unknown params). */
function buildFilteredViewUrl({ environmentUrl, table, filter }) {
  const base = String(environmentUrl).replace(/\/+$/, '');
  const q = `?pagetype=entitylist&etn=${encode(table)}`;
  if (!filter) return base + q;
  return `${base}${q}&filter=${encode(filter)}`;
}

module.exports = { buildRecordUrl, buildTableViewUrl, buildFilteredViewUrl };
