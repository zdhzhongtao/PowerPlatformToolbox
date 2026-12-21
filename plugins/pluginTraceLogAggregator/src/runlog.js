'use strict';

/**
 * runlog.js — optional JSONL run log.
 *
 * Only logs query summaries, record counts, durations and error summaries.
 * NEVER writes exceptiondetails / messageblock full text or credentials.
 * Enabled with PTLA_LOG_JSONL=<path> (or =1 for ./logs/run.jsonl).
 */

const fs = require('fs');
const path = require('path');

function resolveTarget() {
  const raw = process.env.PTLA_LOG_JSONL;
  if (!raw || raw === '0' || raw === 'false') return null;
  if (raw === '1' || raw === 'true') return path.join(process.cwd(), 'logs', 'run.jsonl');
  return path.resolve(raw);
}

function createRunLog({ file = resolveTarget(), app = 'pluginTraceLogAggregator' } = {}) {
  if (!file) {
    return { enabled: false, file: null, event() {} };
  }
  const dir = path.dirname(file);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    return { enabled: false, file: null, event() {}, error: e.message };
  }

  function event(name, data = {}) {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      app,
      event: name,
      ...data,
    });
    try {
      fs.appendFileSync(file, `${line}\n`, 'utf8');
    } catch (e) {
      // Logging is best-effort; never surface a write failure to the caller.
    }
  }

  return { enabled: true, file, event };
}

module.exports = { createRunLog };
