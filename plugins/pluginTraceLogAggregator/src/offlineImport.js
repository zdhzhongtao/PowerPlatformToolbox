'use strict';

/**
 * offlineImport.js — 离线 JSON / CSV 解析，与在线查询共用归一化字段。
 *
 * 支持：
 *  - JSON：`{ "value": [...] }`、`[...]`、`{ "records": [...] }`（本插件快照导出）
 *  - CSV：首行表头映射到同一字段名，支持引号、转义引号、嵌入逗号与换行、UTF-8 BOM
 */

const errors = require('./errors');
const recordsMod = require('./records');

function stripBom(text) {
  return String(text == null ? '' : text).replace(/^\uFEFF/, '');
}

/** 解析 CSV 为二维数组（RFC 4180 风格，零依赖状态机）。 */
function parseCsvRows(input) {
  const text = stripBom(input);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 2;
      else i += 1;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function parseCsvTraceRecords(content) {
  const text = stripBom(content);
  if (!text.trim()) throw errors.badRequest('CSV 内容为空');
  const rows = parseCsvRows(text);
  if (!rows.length) throw errors.badRequest('CSV 内容为空');
  let headerIdx = 0;
  while (headerIdx < rows.length && rows[headerIdx].every((c) => String(c).trim() === '')) headerIdx += 1;
  if (headerIdx >= rows.length) throw errors.badRequest('CSV 中未找到表头行');
  const headers = rows[headerIdx].map((h) => String(h == null ? '' : h).trim());
  if (!headers.some(Boolean)) throw errors.badRequest('CSV 表头为空');

  const rawRecords = [];
  let skipped = 0;
  for (let r = headerIdx + 1; r < rows.length; r += 1) {
    const cells = rows[r];
    if (!cells || cells.every((c) => String(c).trim() === '')) continue;
    const obj = {};
    let recognized = false;
    for (let c = 0; c < headers.length; c += 1) {
      const header = headers[c];
      if (!header) continue;
      const mapped = recordsMod.fieldForHeader(header);
      if (mapped) {
        obj[mapped] = cells[c] == null ? '' : cells[c];
        recognized = true;
      } else {
        obj[header] = cells[c] == null ? '' : cells[c];
      }
    }
    if (recognized) rawRecords.push(obj);
    else skipped += 1;
  }
  if (!rawRecords.length) {
    throw errors.badRequest('CSV 中没有可识别的 plugintracelog 字段行（请检查表头）');
  }
  return { rawRecords, skipped };
}

function parseJsonTraceRecords(content) {
  const text = stripBom(content).trim();
  if (!text) throw errors.badRequest('JSON 内容为空');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw errors.badRequest(`JSON 解析失败：${String(e.message || e).slice(0, 200)}`);
  }
  let list = null;
  if (Array.isArray(parsed)) list = parsed;
  else if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.value)) list = parsed.value;
    else if (Array.isArray(parsed.records)) list = parsed.records;
    else if (Array.isArray(parsed.data)) list = parsed.data;
    else {
      // 单个 trace 记录对象
      const hasKnown = Object.keys(parsed).some((k) => recordsMod.fieldForHeader(k));
      if (hasKnown) list = [parsed];
    }
  }
  if (!list) {
    throw errors.badRequest('JSON 中未找到 trace 记录数组（支持数组或 { "value": [...] }）');
  }
  const rawRecords = [];
  let skipped = 0;
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      skipped += 1;
      continue;
    }
    rawRecords.push(item);
  }
  if (!rawRecords.length) throw errors.badRequest('JSON 中没有有效的 trace 记录对象');
  return { rawRecords, skipped };
}

function detectFormat(content, format, filename) {
  const f = String(format || 'auto').trim().toLowerCase();
  if (f === 'json' || f === 'csv') return f;
  const name = String(filename || '').trim().toLowerCase();
  if (name.endsWith('.csv')) return 'csv';
  if (name.endsWith('.json')) return 'json';
  const trimmed = stripBom(content).trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'json';
  return 'csv';
}

/**
 * 解析离线 JSON / CSV 内容并归一化为 trace 记录。
 * @param {string} content 文件文本
 * @param {{ format?: 'auto'|'json'|'csv', filename?: string }} [opts]
 */
function parseOfflineContent(content, opts = {}) {
  if (content == null || String(content) === '') {
    throw errors.badRequest('离线导入内容为空');
  }
  const format = detectFormat(content, opts.format, opts.filename);
  const parsed = format === 'json'
    ? parseJsonTraceRecords(content)
    : parseCsvTraceRecords(content);
  const records = recordsMod.toTraceRecords(parsed.rawRecords);
  if (!records.length) {
    throw errors.badRequest('未解析到任何有效的 trace 记录');
  }
  return {
    format,
    records,
    totalRows: parsed.rawRecords.length,
    skipped: parsed.skipped,
    warnings: parsed.skipped > 0 ? [`已跳过 ${parsed.skipped} 行无法识别的记录`] : [],
  };
}

module.exports = {
  parseCsvRows,
  parseCsvTraceRecords,
  parseJsonTraceRecords,
  detectFormat,
  parseOfflineContent,
};
