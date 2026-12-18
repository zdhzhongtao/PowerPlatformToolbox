'use strict';

/**
 * runlog.js — optional JSONL run log.
 *
 * Off by default: a local helper tool should not litter the disk. Turn it on
 * with PP_LOG_JSONL=<path> (or PP_LOG_JSONL=1 for ./logs/run.jsonl) when you
 * need to answer "how long did that comparison take" or "which call failed".
 *
 * One JSON object per line, append-only, no credentials — only route names,
 * counts, durations and error kinds.
 */

const fs = require('fs');
const path = require('path');

function resolveTarget() {
  const raw = process.env.PP_LOG_JSONL;
  if (!raw || raw === '0' || raw === 'false') return null;
  if (raw === '1' || raw === 'true') return path.join(process.cwd(), 'logs', 'run.jsonl');
  return path.resolve(raw);
}

function createRunLog({ file = resolveTarget(), app = 'dataverseEnvironmentComparer' } = {}) {
  if (!file) {
    return { enabled: false, file: null, event() {} };
  }
  const dir = path.dirname(file);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    // A log directory we cannot create must not break the tool.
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
