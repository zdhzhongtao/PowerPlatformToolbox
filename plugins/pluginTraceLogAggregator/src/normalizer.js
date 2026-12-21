'use strict';

/**
 * normalizer.js — 异常堆栈归一化与签名提取。
 *
 * 做法：
 *  - 取第一个非空行作为“异常类型标题”，提取首行冒号前的类型名；
 *  - 把 GUID、URL、时间戳、纯数字（行号/时长/记录号）替换为占位符；
 *  - 剥离 `at ...` 栈帧中的行号与路径前段，取前 3 个非 System./Microsoft. 框架帧作为签名。
 */

const GUID_RE = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;
const BRACE_GUID_RE = /\{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}/g;
const URL_RE = /\bhttps?:\/\/[^\s"'<>)\]]+/gi;
const ISO_TIME_RE = /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g;
const DATE_RE = /\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g;
const TIME_RE = /\b\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\b/g;
const LONG_HEX_RE = /\b0x[0-9a-fA-F]{4,}\b/g;
const NUMBER_RE = /\b\d+(?:\.\d+)?\b/g;

const FRAMEWORK_PREFIXES = ['system.', 'microsoft.', 'mscorlib.', 'netstandard.', 'microsoft.crm.', 'microsoft.xrm.'];
const FRAMEWORK_EXACT = new Set(['system', 'microsoft', 'mscorlib', 'netstandard', 'lambda_method']);
const FRAME_START_RE = /^(?:at\s+|在\s+)/i;

/** 将一行文本中会随每次执行变化的片段替换为占位符。 */
function normalizeText(text) {
  if (text == null) return '';
  let s = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  s = s.replace(BRACE_GUID_RE, '{GUID}');
  s = s.replace(GUID_RE, 'GUID');
  s = s.replace(URL_RE, 'URL');
  s = s.replace(ISO_TIME_RE, 'TIMESTAMP');
  s = s.replace(DATE_RE, 'DATE');
  s = s.replace(TIME_RE, 'TIME');
  s = s.replace(LONG_HEX_RE, 'HEX');
  s = s.replace(NUMBER_RE, 'N');
  return s;
}

/** 解析一行栈帧：`at Namespace.Type.Method(args) in File:line N`（兼容中文 .NET 堆栈 `在 ... 位置 ...:行号 N`） */
function parseStackFrame(line) {
  const raw = String(line || '').trim();
  if (!raw) return null;
  const isFrame = FRAME_START_RE.test(raw) || /^---\s*End of/i.test(raw);
  let body = raw.replace(FRAME_START_RE, '').trim();
  // 去掉 in File:line N / 位置 File:行号 N 与行号
  body = body.replace(/\s+(?:in|位置)\s+.+$/i, '').trim();
  body = body.replace(/:\s*(?:line|行号)\s+\d+$/i, '').trim();
  body = body.replace(/\(.*\)\s*$/, '').trim();
  // 处理 `Namespace.Type.Method[T](...)` 泛型，保留方法名
  let method = body;
  let type = '';
  const lastDot = body.lastIndexOf('.');
  if (lastDot > 0) {
    type = body.slice(0, lastDot);
    method = body.slice(lastDot + 1);
  }
  let key = raw;
  if (isFrame) {
    // 去掉参数类型列表，仅保留命名空间.类型.方法 与泛型标记
    const noArgs = body.replace(/\[[^\]]*\]/g, '[]');
    const generic = /<[^>]*>/.test(noArgs) ? noArgs.replace(/<[^>]*>/g, '<>') : noArgs;
    key = generic.trim();
  } else {
    key = normalizeText(raw).trim();
  }
  const typeOrMethod = (type || method || body).toLowerCase();
  const isFramework = FRAMEWORK_EXACT.has(typeOrMethod)
    || FRAMEWORK_PREFIXES.some((p) => typeOrMethod.startsWith(p));
  return {
    raw: raw.slice(0, 2000),
    normalized: key,
    type: type || '',
    method: method || '',
    isFramework,
    isFrame,
  };
}

function extractTitleAndMessage(exceptiondetails) {
  const text = String(exceptiondetails || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { title: '', message: '', firstLine: '' };
  const firstLine = lines[0];
  // 典型的 .NET 异常首行：`System.NullReferenceException: Object reference not set to an instance of an object.`
  let title = firstLine;
  let message = '';
  const colonIdx = firstLine.indexOf(':');
  if (colonIdx > 0) {
    const head = firstLine.slice(0, colonIdx).trim();
    // 只有冒号前像类型名（含点号且无空格，或以 Exception/Error 结尾）时才拆分
    if (/^[A-Za-z_][\w.`+]*$/.test(head) && (head.includes('.') || /Exception$|Error$/i.test(head))) {
      title = head;
      message = firstLine.slice(colonIdx + 1).trim();
    }
  }
  // 若首行是 "Inner Exception: ..." 或通用文字，仍保留归一化后的标题
  return { title, message, firstLine };
}

function extractFrames(exceptiondetails) {
  const text = String(exceptiondetails || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = text.split('\n');
  const frames = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (FRAME_START_RE.test(trimmed)) {
      const frame = parseStackFrame(trimmed);
      if (frame) frames.push(frame);
    }
  }
  return frames;
}

function cleanTitle(title) {
  const n = normalizeText(String(title || '').trim());
  // 把归一化后的占位符清理为稳定形式，避免类型名中的数字差异导致分裂
  return n.replace(/\s+/g, ' ');
}

/**
 * 归一化异常详情并提取签名。
 * @returns {{title:string, normalizedTitle:string, message:string, topFrame:string, frames:Array, firstLine:string, normalizedText:string}}
 */
function normalizeException(exceptiondetails) {
  const rawText = String(exceptiondetails || '');
  if (!rawText.trim()) {
    return {
      title: '',
      normalizedTitle: '',
      message: '',
      topFrame: '',
      frames: [],
      firstLine: '',
      normalizedText: '',
    };
  }
  const { title, message, firstLine } = extractTitleAndMessage(rawText);
  const frames = extractFrames(rawText);
  const nonFramework = frames.filter((f) => !f.isFramework);
  const signatureFrames = nonFramework.slice(0, 3);
  const topFrame = signatureFrames[0] ? signatureFrames[0].normalized : '';
  const normalizedTitle = cleanTitle(title);
  const normalizedMessage = normalizeText(message).replace(/\s+/g, ' ').trim();
  const normalizedText = normalizeText(rawText);
  return {
    title: title.trim(),
    normalizedTitle,
    message: normalizedMessage,
    topFrame,
    frames,
    signatureFrames,
    firstLine: normalizeText(firstLine).trim(),
    normalizedText,
  };
}

/** 生成异常签名 key：异常类型 + 首个业务栈帧。 */
function exceptionSignature(exceptiondetails) {
  const norm = normalizeException(exceptiondetails);
  if (!norm.normalizedTitle) return '';
  const framePart = norm.topFrame || norm.normalizedMessage || '';
  return `${norm.normalizedTitle}@@${framePart}`;
}

/** 把堆栈逐帧高亮分段（用于前端/报告；纯文本结构，不含 HTML）。 */
function highlightStackFrames(exceptiondetails) {
  const norm = normalizeException(exceptiondetails);
  return {
    title: norm.title,
    message: norm.message,
    frames: norm.frames.map((f) => ({
      raw: f.raw,
      normalized: f.normalized,
      isFramework: f.isFramework,
    })),
  };
}

module.exports = {
  normalizeText,
  parseStackFrame,
  extractTitleAndMessage,
  extractFrames,
  normalizeException,
  exceptionSignature,
  highlightStackFrames,
};
