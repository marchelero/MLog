'use strict';
/*
 * MLog runtime hook (clean-room, zero dependencies).
 * Usage: NODE_OPTIONS="--require /path/to/hook.cjs" node app.js
 * Env:
 *   MLOG_HOME     override ~/.mlog
 *   MLOG_LOG      explicit JSONL output file
 *   MLOG_PROJECT  project label/path (default process.cwd())
 *   MLOG_TOOL     tool label (default 'node')
 *   MLOG_DISABLED set to 1 to disable capture
 */
(function initMLog() {
  if (globalThis.__mlog_installed) return;
  globalThis.__mlog_installed = true;
  if (process.env.MLOG_DISABLED === '1' || process.env.MLOG_DISABLED === '1') return;

  let fs, os, path, crypto, url;
  try {
    fs = require('fs');
    os = require('os');
    path = require('path');
    crypto = require('crypto');
    url = require('url');
  } catch (_) {
    return;
  }

  const VERSION = '0.2.0';
  const HOOK_FILE = __filename;
  const HOME_DIR = process.env.MLOG_HOME || process.env.MLOG_HOME || path.join(os.homedir(), '.mlog');
  const PROJECT = path.resolve(process.env.MLOG_PROJECT || process.env.MLOG_PROJECT || process.cwd());
  const TOOL = process.env.MLOG_TOOL || process.env.MLOG_TOOL || 'node';
  const PROJECT_ID = crypto.createHash('sha1').update(PROJECT).digest('hex').slice(0, 16);
  const LOG_FILE = process.env.MLOG_LOG || process.env.MLOG_LOG || path.join(HOME_DIR, 'projects', PROJECT_ID + '.jsonl');
  const REGISTER_FILE = path.join(HOME_DIR, 'hostRegister.json');
  // Lazy activation: skip processes whose entry script lives outside the project.
  try {
    if (process.env.MLOG_LAZY !== '0') {
      const entry = process.argv[1];
      if (entry && path.isAbsolute(entry)) {
        const rp = path.resolve(entry);
        if (rp !== HOOK_FILE && rp.indexOf(PROJECT + path.sep) !== 0 && /node_modules|\.nvm|\.bun|\.deno|\.volta|\.fnm/.test(rp)) return;
      }
    }
  } catch (_) {}
  const SESSION_ID = crypto.randomBytes(4).toString('hex');
  const START_TS = Date.now();

  const LIMITS = {
    depth: 6,
    props: 100,
    items: 100,
    string: 10000,
    totalString: 200000,
    stack: 12000
  };

  const CONFIG = (function () {
    try {
      const raw = process.env.MLOG_CONFIG || process.env.MLOG_CONFIG;
      if (raw) return JSON.parse(raw) || {};
    } catch (_) {}
    return {};
  })();
  const IGNORE_FILES = (Array.isArray(CONFIG.ignoreFiles) ? CONFIG.ignoreFiles : [])
    .map((x) => {
      try {
        return new RegExp(String(x), 'i');
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean);
  const IGNORE_LEVELS = new Set((Array.isArray(CONFIG.ignoreLevels) ? CONFIG.ignoreLevels : []).map((x) => String(x).toLowerCase()));
  const MAX_TEXT = Math.max(50, Number(CONFIG.maxTextLength) || 60000);
  const MAX_LOG_BYTES = Math.max(1024 * 1024, Number(CONFIG.maxLogBytes) || 50 * 1024 * 1024);
  if (Number(CONFIG.maxStringLength) > 0) {
    LIMITS.string = Math.min(200000, Math.max(256, Number(CONFIG.maxStringLength)));
  }
  const REDACT_ENABLED = CONFIG.redact !== false && process.env.MLOG_REDACT !== '0';
  const REDACT_EMAILS = CONFIG.redactEmails !== false;
  const REDACT_PATTERNS = (Array.isArray(CONFIG.redactPatterns) ? CONFIG.redactPatterns : [])
    .map(function (p) {
      try {
        if (typeof p === 'string') return { re: new RegExp(p, 'g'), replacement: '[REDACTED]' };
        if (p && typeof p === 'object' && p.regex) {
          return { re: new RegExp(String(p.regex), String(p.flags || 'g')), replacement: String(p.replacement || '[REDACTED]') };
        }
      } catch (_) {}
      return null;
    })
    .filter(Boolean);
  const REDACT_KEYS = new Set((Array.isArray(CONFIG.redactKeys) ? CONFIG.redactKeys : []).map(function (k) { return String(k).toLowerCase(); }));
  const REDACT_PATHS = (Array.isArray(CONFIG.redactPaths) ? CONFIG.redactPaths : []).map(String);
  const OTLP_ENDPOINT = process.env.MLOG_OTLP_ENDPOINT || process.env.MLOG_OTLP_ENDPOINT || CONFIG.otlpEndpoint || '';
  const SAMPLE_RATE = (function () {
    const v = CONFIG.sampleRate === undefined ? 1 : Number(CONFIG.sampleRate);
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
  })();
  const MAX_PER_SEC = Math.max(0, Number(CONFIG.maxPerSecond) || 0);
  let currentTestName = null;
  let threadInfo = { isMainThread: true, threadId: 0 };
  try {
    const wt = require('worker_threads');
    threadInfo = { isMainThread: wt.isMainThread, threadId: wt.threadId || 0 };
  } catch (_) {}
  globalThis.__mlog_setTest = function (name) {
    try {
      currentTestName = name ? String(name).slice(0, 300) : null;
    } catch (_) {}
  };

  let busy = false;
  let stringBudget = LIMITS.totalString;
  let lastRegisterTs = 0;
  let writeCount = 0;
  let groupDepth = 0;

  function ensureDir(dir) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(dir, 0o700); } catch (_) {}
    } catch (_) {}
  }

  function safeStringify(obj) {
    try {
      return JSON.stringify(obj);
    } catch (_) {
      return '{"v":1,"kind":"log","level":"log","text":"[MLog: unserializable entry]","args":[],"ts":' + Date.now() + '}';
    }
  }

  function truncate(str, max) {
    if (typeof str !== 'string') str = String(str);
    if (str.length <= max) return str;
    return str.slice(0, max) + '… [truncated ' + (str.length - max) + ' chars]';
  }

  function decodeFile(file) {
    if (!file) return file;
    try {
      if (file.startsWith('file://')) return url.fileURLToPath(file);
    } catch (_) {}
    try {
      return decodeURIComponent(file);
    } catch (_) {
      return file;
    }
  }

  function isInternalFrame(file) {
    if (!file) return true;
    if (file === HOOK_FILE) return true;
    if (file.startsWith('node:')) return true;
    if (file.startsWith('internal/')) return true;
    return false;
  }

  function parseStack(stack) {
    const frames = [];
    if (!stack) return frames;
    const lines = String(stack).split('\n');
    const re = /^\s*at\s+(?:(.*?)\s+\()?((?:file:\/\/)?[^()\s]+):(\d+):(\d+)\)?\s*$/;
    for (const line of lines) {
      const m = re.exec(line);
      if (!m) continue;
      const file = decodeFile(m[2]);
      const lineNo = parseInt(m[3], 10);
      const col = parseInt(m[4], 10);
      if (!Number.isFinite(lineNo)) continue;
      frames.push({ fn: m[1] || null, file, line: lineNo, column: col, internal: isInternalFrame(file) });
    }
    return frames;
  }

  function captureStackRaw() {
    const prev = Error.stackTraceLimit;
    try {
      Error.stackTraceLimit = 40;
    } catch (_) {}
    const stack = new Error().stack || '';
    try {
      Error.stackTraceLimit = prev;
    } catch (_) {}
    return stack;
  }

  function captureCallsite() {
    const frames = parseStack(captureStackRaw());
    for (const f of frames) {
      if (f.internal) continue;
      return { file: f.file, line: f.line, column: f.column };
    }
    return { file: null, line: null, column: null };
  }

  function userStack(stack) {
    const frames = parseStack(stack).filter((f) => !f.internal);
    if (!frames.length) return '';
    return frames
      .slice(0, 25)
      .map((f) => '    at ' + (f.fn ? f.fn + ' (' : '') + f.file + ':' + f.line + ':' + f.column + (f.fn ? ')' : ''))
      .join('\n');
  }

  function isProjectFile(file) {
    if (!file) return true;
    if (process.env.MLOG_CAPTURE_ALL === '1') return true;
    let rel;
    try {
      rel = path.relative(PROJECT, path.resolve(file));
    } catch (_) {
      return false;
    }
    if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      if (process.env.MLOG_CAPTURE_NODE_MODULES === '1') return true;
      return !path.resolve(file).split(path.sep).includes('node_modules');
    }
    return false;
  }

  function isIgnoredFile(file) {
    if (!file || !IGNORE_FILES.length) return false;
    for (const re of IGNORE_FILES) {
      try {
        if (re.test(file)) return true;
      } catch (_) {}
    }
    return false;
  }

  function insideProject(p) {
    try {
      const rp = path.resolve(p);
      return rp === PROJECT || rp.indexOf(PROJECT + path.sep) === 0;
    } catch (_) {
      return false;
    }
  }
  function browserUrlToLocal(u) {
    if (!u || typeof u !== 'string') return null;
    try {
      let out = null;
      if (u.startsWith('file://')) {
        out = url.fileURLToPath(u.split('?')[0]);
      } else {
        const m = /^https?:\/\/[^/]+(\/[^?#]*)/.exec(u);
        if (!m) return null;
        let p = decodeURIComponent(m[1]);
        if (p.startsWith('/@fs/')) {
          p = p.slice(4);
          if (p.startsWith('//')) p = p.slice(1);
          out = path.resolve(p);
        } else if (p.startsWith('/@id/') || p.startsWith('/_next/') || p.startsWith('/@vite/') || p.startsWith('/__')) {
          return null;
        } else {
          out = path.resolve(PROJECT, '.' + p);
        }
      }
      return insideProject(out) ? out : null;
    } catch (_) {
      return null;
    }
  }

  function hasProjectFrame(stack) {
    const frames = parseStack(stack);
    if (!frames.length) return true;
    for (const f of frames.slice(0, 25)) {
      if (f.internal) continue;
      if (isProjectFile(f.file)) return true;
    }
    return false;
  }

  function serialize(value, depth, seen) {
    if (stringBudget <= 0) return '[budget exceeded]';
    const t = typeof value;
    if (value === null) return null;
    if (t === 'string') {
      stringBudget -= value.length;
      return value.length > LIMITS.string ? truncate(value, LIMITS.string) : value;
    }
    if (t === 'number') return Number.isFinite(value) ? value : { t: 'number', v: String(value) };
    if (t === 'boolean') return value;
    if (t === 'undefined') return { t: 'undefined' };
    if (t === 'bigint') return { t: 'bigint', v: value.toString() };
    if (t === 'symbol') return { t: 'symbol', v: String(value) };
    if (t === 'function') {
      let name = '';
      try {
        name = value.name || '';
      } catch (_) {}
      return { t: 'function', v: name ? '[Function: ' + name + ']' : '[Function (anonymous)]' };
    }
    if (depth > LIMITS.depth) return '[MaxDepth]';

    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    try {
      if (value instanceof Error) {
        const props = {};
        for (const k of Object.keys(value)) {
          if (k === 'stack') continue;
          props[k] = serialize(value[k], depth + 1, seen);
        }
        return {
          t: 'error',
          name: value.name,
          message: truncate(String(value.message || ''), 4000),
          stack: value.stack ? truncate(String(value.stack), LIMITS.stack) : undefined,
          props: Object.keys(props).length ? props : undefined
        };
      }
      if (value instanceof Date) {
        return { t: 'date', v: isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString() };
      }
      if (value instanceof RegExp) return { t: 'regexp', v: String(value) };
      if (typeof Buffer !== 'undefined' && Buffer.isBuffer && Buffer.isBuffer(value)) {
        return { t: 'buffer', bytes: value.length, preview: value.slice(0, 24).toString('hex') };
      }
      if (ArrayBuffer.isView(value)) {
        return { t: 'typedarray', ctor: (value.constructor && value.constructor.name) || 'TypedArray', bytes: value.byteLength };
      }
      if (value instanceof Map) {
        const entries = [];
        let i = 0;
        for (const [k, v] of value) {
          if (i++ >= LIMITS.items) {
            entries.push(['…', '[MaxItems]']);
            break;
          }
          entries.push([serialize(k, depth + 1, seen), serialize(v, depth + 1, seen)]);
        }
        return { t: 'map', size: value.size, entries };
      }
      if (value instanceof Set) {
        const items = [];
        let i = 0;
        for (const v of value) {
          if (i++ >= LIMITS.items) {
            items.push('[MaxItems]');
            break;
          }
          items.push(serialize(v, depth + 1, seen));
        }
        return { t: 'set', size: value.size, items };
      }
      if (Array.isArray(value)) {
        const items = [];
        const len = Math.min(value.length, LIMITS.items);
        for (let i = 0; i < len; i++) {
          items.push(serialize(value[i], depth + 1, seen));
        }
        return { t: 'array', length: value.length, items, truncated: value.length > len };
      }
      if (value instanceof Promise) return { t: 'promise' };
      if (value instanceof WeakMap || value instanceof WeakSet) return { t: value.constructor.name };
      const ctorName = value.constructor && value.constructor !== Object && value.constructor.name ? value.constructor.name : null;
      const keys = Object.keys(value);
      const props = {};
      let count = 0;
      let truncatedProps = false;
      for (const k of keys) {
        if (count >= LIMITS.props) {
          truncatedProps = true;
          break;
        }
        count++;
        let v;
        try {
          v = value[k];
        } catch (err) {
          props[k] = '[Getter threw: ' + (err && err.message ? err.message : String(err)) + ']';
          continue;
        }
        props[k] = serialize(v, depth + 1, seen);
      }
      return { t: 'object', ctor: ctorName, props, truncatedProps: truncatedProps || undefined };
    } catch (err) {
      return '[Unserializable: ' + (err && err.message ? err.message : String(err)) + ']';
    } finally {
      seen.delete(value);
    }
  }

  function quote(str) {
    return "'" + str.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t') + "'";
  }

  function format(ser, nested, depth) {
    depth = depth || 0;
    if (ser === null) return 'null';
    if (typeof ser === 'string') return nested ? quote(ser) : ser;
    if (typeof ser === 'number' || typeof ser === 'boolean') return String(ser);
    if (Array.isArray(ser)) return ser.map((x) => format(x, true, depth)).join(', ');
    if (typeof ser !== 'object') return String(ser);
    switch (ser.t) {
      case 'undefined':
        return 'undefined';
      case 'number':
      case 'bigint':
      case 'symbol':
      case 'function':
        return ser.v;
      case 'error': {
        let out = (ser.name || 'Error') + (ser.message ? ': ' + ser.message : '');
        if (ser.props && depth < 2) {
          const p = Object.keys(ser.props).map((k) => k + ': ' + format(ser.props[k], true, depth + 1));
          if (p.length) out += ' { ' + p.join(', ') + ' }';
        }
        return out;
      }
      case 'date':
      case 'regexp':
        return ser.v;
      case 'buffer':
        return '<Buffer length=' + ser.bytes + ' ' + ser.preview + '>';
      case 'typedarray':
        return ser.ctor + '(' + ser.bytes + ' bytes)';
      case 'map':
        return 'Map(' + ser.size + ') {' + ser.entries.map(([k, v]) => format(k, true, depth + 1) + ' => ' + format(v, true, depth + 1)).join(', ') + '}';
      case 'set':
        return 'Set(' + ser.size + ') {' + ser.items.map((v) => format(v, true, depth + 1)).join(', ') + '}';
      case 'array': {
        const body = ser.items.map((x) => format(x, true, depth + 1)).join(', ');
        return '[' + body + (ser.truncated ? ', … ' + ser.length + ' items' : '') + ']';
      }
      case 'promise':
        return 'Promise {}';
      case 'object': {
        if (depth > 3 && ser.props && Object.keys(ser.props).length > 6) return (ser.ctor ? ser.ctor + ' ' : '') + '{…}';
        const keys = Object.keys(ser.props || {});
        const body = keys.map((k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : quote(k)) + ': ' + format(ser.props[k], true, depth + 1)).join(', ');
        const prefix = ser.ctor ? ser.ctor + ' ' : '';
        return prefix + '{' + body + (ser.truncatedProps ? ', …' : '') + '}';
      }
      default:
        return String(ser);
    }
  }

  function serializeArgs(args) {
    stringBudget = LIMITS.totalString;
    const seen = new Set();
    const out = [];
    for (let i = 0; i < args.length; i++) out.push(serialize(args[i], 0, seen));
    return out;
  }

  function buildText(serializedArgs) {
    return serializedArgs.map((a) => format(a, false, 0)).join(' ');
  }

  function register(active) {
    if (process.env.MLOG_NO_REGISTER === '1') return;
    try {
      ensureDir(HOME_DIR);
      let reg = { version: 1, entries: [] };
      try {
        const raw = fs.readFileSync(REGISTER_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.entries)) reg = parsed;
      } catch (_) {}
      const now = Date.now();
      reg.entries = reg.entries.filter((e) => e && e.pid !== process.pid);
      if (active) {
        reg.entries.push({
          pid: process.pid,
          sessionId: SESSION_ID,
          project: PROJECT,
          projectId: PROJECT_ID,
          logFile: LOG_FILE,
          tool: TOOL,
          version: VERSION,
          startTs: START_TS,
          lastActiveInEditorTs: now
        });
      }
      // drop dead entries
      reg.entries = reg.entries.filter((e) => {
        if (!e || typeof e.pid !== 'number') return false;
        if (e.pid === process.pid) return true;
        try {
          process.kill(e.pid, 0);
          return true;
        } catch (err) {
          return !!(err && err.code === 'EPERM');
        }
      });
      reg.updatedAt = now;
      const tmp = REGISTER_FILE + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(reg, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, REGISTER_FILE);
      try { fs.chmodSync(REGISTER_FILE, 0o600); } catch (_) {}
      lastRegisterTs = now;
    } catch (_) {}
  }

  function redactString(str) {
    if (!REDACT_ENABLED || typeof str !== 'string') return str;
    let out = str;
    try {
      out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]{6,}=*/gi, '$1[REDACTED]');
      out = out.replace(/(Basic\s+)[A-Za-z0-9+\/=]{6,}/gi, '$1[REDACTED]');
      out = out.replace(
        /((?:["']?)(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|authorization|access[_-]?token|refresh[_-]?token|cookie|set-cookie|session[_-]?id|client[_-]?secret)(?:["']?)\s*[:=]\s*["']?)([^\s"'`,;}\]]{2,})/gi,
        '$1[REDACTED]'
      );
      out = out.replace(/\b((?:x-api-key|x-auth-token|proxy-authorization|x-access-token|x-session-id|x-csrf-token|x-xsrf-token|set-cookie|cookie|x-amz-security-token)\s*[:=]\s*["']?)([^\s"',;}\]]{2,})/gi, '$1[REDACTED]');
      out = out.replace(/([?&](?:token|access_token|refresh_token|api_key|apikey|key|secret|password|pwd|auth|signature|sig|session|sessionid)=)[^&#\s"']+/gi, '$1[REDACTED]');
      if (REDACT_EMAILS) out = out.replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g, '$1***@$2');
      for (const rp of REDACT_PATTERNS) {
        try { out = out.replace(rp.re, rp.replacement); } catch (_) {}
      }
    } catch (_) {}
    return out;
  }
  function redactDeep(v, depth) {
    if (!REDACT_ENABLED) return v;
    if (depth > 8) return v;
    if (typeof v === 'string') return redactString(v);
    if (Array.isArray(v)) return v.map(function (x) { return redactDeep(x, depth + 1); });
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v)) {
        if (REDACT_KEYS.has(String(k).toLowerCase()) || /^(authorization|proxy-authorization|password|passwd|pwd|secret|token|api[-_]?key|apikey|x-api-key|x-auth-token|x-access-token|cookie|set-cookie|session[-_]?id|x-session-id|csrf|x-csrf-token|access[-_]?token|refresh[-_]?token|client[-_]?secret|x-amz-security-token)$/i.test(k)) {
          out[k] = '[REDACTED]';
        } else {
          out[k] = redactDeep(v[k], depth + 1);
        }
      }
      return out;
    }
    return v;
  }
  function applyRedactPaths(obj, paths, replaced) {
    if (!obj || typeof obj !== 'object' || !paths || !paths.length) return;
    for (const p of paths) {
      let segs;
      try {
        segs = String(p).replace(/^\$\.?/, '').replace(/\[(\d+|\*)\]/g, '.$1').split('.').filter(Boolean);
      } catch (_) { continue; }
      const walk = function (cur, idx) {
        if (!cur || typeof cur !== 'object' || idx >= segs.length) return;
        const seg = segs[idx];
        const keys = seg === '*' ? Object.keys(cur) : [seg];
        for (const k of keys) {
          if (!(k in cur)) continue;
          const next = cur[k];
          if (idx === segs.length - 1) {
            if (replaced && cur[k] !== undefined && cur[k] !== null) {
              const sv = String(typeof cur[k] === 'object' ? JSON.stringify(cur[k]) : cur[k]);
              if (sv.length >= 2) replaced.push(sv);
            }
            cur[k] = '[REDACTED]';
            continue;
          }
          if (seg === '*' && Array.isArray(next)) next.forEach(function (item) { walk(item, idx + 1); });
          else walk(next, idx + 1);
        }
      };
      try { walk(obj, 0); } catch (_) {}
    }
  }
  function redactEntry(full) {
    if (!REDACT_ENABLED) return full;
    try {
      if (typeof full.text === 'string') full.text = redactString(full.text);
      if (typeof full.message === 'string') full.message = redactString(full.message);
      if (typeof full.stack === 'string') full.stack = redactString(full.stack);
      if (Array.isArray(full.args)) full.args = redactDeep(full.args, 0);
      if (full.network && typeof full.network === 'object') full.network = redactDeep(full.network, 0);
      if (full.request && typeof full.request === 'object') full.request = redactDeep(full.request, 0);
      if (full.db && typeof full.db === 'object') full.db = redactDeep(full.db, 0);
      if (REDACT_PATHS.length) {
        const replaced = [];
        applyRedactPaths(full.network, REDACT_PATHS, replaced);
        applyRedactPaths(full.request, REDACT_PATHS, replaced);
        applyRedactPaths(full.db, REDACT_PATHS, replaced);
        applyRedactPaths(full, REDACT_PATHS, replaced);
        if (replaced.length) {
          const scrub = function (txt) { let o = txt; for (const v of replaced) { try { o = o.split(v).join('[REDACTED]'); } catch (_) {} } return o; };
          if (typeof full.text === 'string') full.text = scrub(full.text);
          if (typeof full.message === 'string') full.message = scrub(full.message);
          if (typeof full.stack === 'string') full.stack = scrub(full.stack);
        }
      }
      if (full.network && typeof full.network === 'object' && full.network.responseBody) full.network.responseBody = redactString(String(full.network.responseBody));
    } catch (_) {}
    return full;
  }
  let requestAls = null;
  let requestSeq = 0;
  function getRequestAls() {
    try {
      if (!requestAls) {
        const ah = require('async_hooks');
        if (ah && ah.AsyncLocalStorage) requestAls = new ah.AsyncLocalStorage();
      }
    } catch (_) {}
    return requestAls;
  }
  function currentRequestId() {
    try {
      const als = getRequestAls();
      const st = als && als.getStore ? als.getStore() : null;
      return st && st.id ? st.id : null;
    } catch (_) {
      return null;
    }
  }
  function setupRequestContext() {
    if (process.env.MLOG_REQUESTS === '0') return;
    const als = getRequestAls();
    if (!als) return;
    let httpMod;
    try { httpMod = require('http'); } catch (_) { return; }
    const proto = httpMod.Server && httpMod.Server.prototype;
    if (!proto || typeof proto.emit !== 'function' || proto.emit.__clPatched) return;
    const origEmit = proto.emit;
    function patchedEmit(event, req, res) {
      if (event !== 'request' || !req || !res) return origEmit.apply(this, arguments);
      const hdr = req.headers && (req.headers['x-request-id'] || req.headers['x-correlation-id']);
      const id = String(hdr || 'req-' + (++requestSeq)).slice(0, 80);
      const info = { id: id, method: req.method || 'GET', url: req.url || '', start: Date.now() };
      try {
        const tp = req.headers && req.headers.traceparent;
        const m = typeof tp === 'string' && /^[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/i.exec(tp.trim());
        if (m) { info.traceId = m[1].toLowerCase(); info.spanId = m[2].toLowerCase(); }
        else if (req.headers && req.headers['x-trace-id']) info.traceId = String(req.headers['x-trace-id']).slice(0, 64);
      } catch (_) {}
      try {
        res.once('finish', function () {
          try {
            const ms = Date.now() - info.start;
            let pathUrl = info.url;
            try {
              const u = new URL(info.url, 'http://localhost');
              pathUrl = u.pathname + (u.search || '');
            } catch (_) {}
            const status = res.statusCode || 0;
            const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
            let route = '';
            try {
              const r = req.route && (req.route.path || req.route.url);
              if (r) route = (req.baseUrl && req.baseUrl !== '/' ? req.baseUrl : '') + (String(r).charAt(0) === '/' ? r : '/' + r);
              if (!route && req.routerPath) route = String(req.routerPath);
              if (!route && req.routeOptions && req.routeOptions.url) route = String(req.routeOptions.url);
            } catch (_) {}
            const text = '→ ' + info.method + ' ' + pathUrl + (route && route !== pathUrl ? ' [' + route + ']' : '') + ' ' + status + ' ' + ms + 'ms';
            const reqObj = { id: id, method: info.method, url: pathUrl, status: status, durationMs: ms };
            if (route) reqObj.route = route;
            if (info.traceId) reqObj.traceId = info.traceId;
            if (info.spanId) reqObj.spanId = info.spanId;
            const rEntry = {
              kind: 'log',
              level: level,
              category: 'request',
              text: truncate(text, 2000),
              args: [text],
              file: null,
              line: null,
              column: null,
              requestId: id,
              request: reqObj
            };
            if (route) rEntry.route = route;
            if (info.traceId) rEntry.traceId = info.traceId;
            if (info.spanId) rEntry.spanId = info.spanId;
            writeEntry(rEntry);
          } catch (_) {}
        });
      } catch (_) {}
      const self = this;
      const args = arguments;
      return als.run(info, function () { return origEmit.apply(self, args); });
    }
    patchedEmit.__clPatched = true;
    proto.emit = patchedEmit;
  }
  let writeQueue = [];
  let flushTimer = null;
  function flushQueue() {
    if (!writeQueue.length) return;
    const data = writeQueue.join('');
    writeQueue = [];
    try {
      ensureDir(path.dirname(LOG_FILE));
      fs.appendFileSync(LOG_FILE, data, { mode: 0o600 });
      try { fs.chmodSync(LOG_FILE, 0o600); } catch (_) {}
      writeCount += (data.match(/\n/g) || []).length;
      if (writeCount % 100 < 10 || writeCount > 0 && writeCount % 100 === 0) {
        try {
          const st = fs.statSync(LOG_FILE);
          if (st.size > MAX_LOG_BYTES) {
            try { fs.unlinkSync(LOG_FILE + '.1'); } catch (_) {}
            fs.renameSync(LOG_FILE, LOG_FILE + '.1');
          }
        } catch (_) {}
      }
    } catch (_) {}
  }
  function scheduleFlush(immediate) {
    if (immediate) {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      flushQueue();
      return;
    }
    if (flushTimer) return;
    flushTimer = setTimeout(function () { flushTimer = null; flushQueue(); }, 25);
    if (flushTimer && typeof flushTimer.unref === 'function') flushTimer.unref();
  }
  let otlpQueue = [];
  let otlpTimer = null;
  function flushOtlp() {
    if (!otlpQueue.length || !OTLP_ENDPOINT) return;
    const batch = otlpQueue.splice(0, 100);
    const endpoint = /\/v1\/(logs|traces|metrics)/.test(OTLP_ENDPOINT) ? OTLP_ENDPOINT : OTLP_ENDPOINT.replace(/\/$/, '') + '/v1/logs';
    let lib;
    try { lib = endpoint.indexOf('https:') === 0 ? require('https') : require('http'); } catch (_) { return; }
    const payload = JSON.stringify({
      resourceLogs: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: TOOL } }, { key: 'mlog.project', value: { stringValue: PROJECT } }] },
        scopeLogs: [{ scope: { name: 'mlog', version: VERSION }, logRecords: batch.map(function (e) {
          const attrs = [];
          for (const k of ['file', 'line', 'category', 'requestId', 'traceId', 'spanId', 'route', 'testName']) {
            if (e[k] !== undefined && e[k] !== null && e[k] !== '') attrs.push({ key: 'mlog.' + k, value: { stringValue: String(e[k]) } });
          }
          return {
            timeUnixNano: String(e.ts * 1000000),
            severityText: String(e.kind === 'error' ? 'ERROR' : e.level || 'INFO').toUpperCase(),
            body: { stringValue: truncate(String(e.text || e.message || ''), 4000) },
            attributes: attrs,
            traceId: e.traceId || undefined,
            spanId: e.spanId || undefined
          };
        }) }] }]
    });
    try {
      const u = new URL(endpoint);
      const req = lib.request({ hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } }, function (res) { try { res.resume(); } catch (_) {} });
      req.on('error', function () {});
      req.end(payload);
    } catch (_) {}
  }
  function queueOtlp(full) {
    if (!OTLP_ENDPOINT) return;
    try {
      otlpQueue.push(full);
      if (otlpQueue.length >= 20) { if (otlpTimer) { clearTimeout(otlpTimer); otlpTimer = null; } flushOtlp(); return; }
      if (!otlpTimer) {
        otlpTimer = setTimeout(function () { otlpTimer = null; flushOtlp(); }, 2000);
        if (otlpTimer && otlpTimer.unref) otlpTimer.unref();
      }
    } catch (_) {}
  }
  function writeEntry(entry) {
    if (busy) return;
    busy = true;
    try {
      ensureDir(path.dirname(LOG_FILE));
      const full = Object.assign(
        {
          v: 1,
          ts: Date.now(),
          project: PROJECT,
          projectId: PROJECT_ID,
          pid: process.pid,
          tool: TOOL,
          sessionId: SESSION_ID
        },
        entry
      );
      const reqId = full.requestId || currentRequestId();
      if (reqId) full.requestId = reqId;
      try {
        const st = getRequestAls() && getRequestAls().getStore ? getRequestAls().getStore() : null;
        if (st) {
          if (st.traceId && !full.traceId) full.traceId = st.traceId;
          if (st.spanId && !full.spanId) full.spanId = st.spanId;
          if (st.route && !full.route) full.route = st.route;
        }
      } catch (_) {}
      if (currentTestName) full.testName = currentTestName;
      if (!threadInfo.isMainThread) {
        full.worker = true;
        full.threadId = threadInfo.threadId;
      }
      redactEntry(full);
      writeQueue.push(safeStringify(full) + '\n');
      scheduleFlush(full.kind === 'error' || full.level === 'error');
      queueOtlp(full);
      if (Date.now() - lastRegisterTs > 2000) register(true);
    } catch (_) {
    } finally {
      busy = false;
    }
  }

  let burstSec = 0;
  let burstCount = 0;
  function sampledOut(level) {
    if (level === 'error' || level === 'warn') return false;
    if (SAMPLE_RATE < 1 && Math.random() > SAMPLE_RATE) return true;
    if (MAX_PER_SEC > 0) {
      const sec = Math.floor(Date.now() / 1000);
      if (sec !== burstSec) {
        burstSec = sec;
        burstCount = 0;
      }
      burstCount++;
      if (burstCount > MAX_PER_SEC) return true;
    }
    return false;
  }
  function record(level, args, extra) {
    if (busy) return;
    const t0 = process.hrtime.bigint();
    let callsite = { file: null, line: null, column: null };
    try {
      callsite = captureCallsite();
    } catch (_) {}
    if (callsite.file && !isProjectFile(callsite.file)) return;
    if (callsite.file && isIgnoredFile(callsite.file)) return;
    if (IGNORE_LEVELS.has(String(level).toLowerCase())) return;
    if (sampledOut(level)) return;
    const serialized = serializeArgs(args);
    const entry = {
      kind: 'log',
      level,
      text: truncate(buildText(serialized), MAX_TEXT),
      args: serialized,
      file: callsite.file,
      line: callsite.line,
      column: callsite.column
    };
    if (extra && typeof extra === 'object') Object.assign(entry, extra);
    try {
      entry.overheadUs = Number((Number(process.hrtime.bigint() - t0) / 1000).toFixed(1));
    } catch (_) {}
    writeEntry(entry);
  }

  function recordError(err, origin, extra) {
    if (busy) return;
    let callsite = { file: null, line: null, column: null };
    try {
      callsite = captureCallsite();
    } catch (_) {}
    let message, stack, serialized;
    try {
      if (err instanceof Error) {
        message = err.name + ': ' + err.message;
        stack = err.stack || '';
        serialized = serialize(err, 0, new Set());
      } else {
        message = typeof err === 'string' ? err : safeStringify(err);
        stack = '';
        serialized = serialize(err, 0, new Set());
      }
    } catch (_) {
      message = String(err);
      stack = '';
      serialized = String(err);
    }
    const frames = parseStack(stack);
    const first = frames.find((f) => !f.internal);
    if (stack && !hasProjectFrame(stack)) return;
    writeEntry(
      Object.assign(
        {
          kind: 'error',
          level: 'error',
          text: truncate(message, 4000),
          message: truncate(message, 4000),
          stack: truncate(stack, LIMITS.stack),
          origin: origin || 'uncaughtException',
          args: [serialized],
          file: first ? first.file : callsite.file,
          line: first ? first.line : callsite.line,
          column: first ? first.column : callsite.column
        },
        extra || {}
      )
    );
  }

  const originalConsole = {};
  function invokeOriginal(fn, args) {
    busy = true;
    try {
      return fn.apply(console, args);
    } finally {
      busy = false;
    }
  }
  const methods = ['log', 'info', 'warn', 'error', 'debug', 'dir', 'table'];
  for (const method of methods) {
    const orig = console[method];
    if (typeof orig !== 'function') continue;
    originalConsole[method] = orig.bind(console);
    console[method] = function mlogWrapper() {
      const args = Array.prototype.slice.call(arguments);
      try {
        record(method === 'dir' || method === 'table' ? 'log' : method, args);
      } catch (_) {}
      return invokeOriginal(originalConsole[method], args);
    };
  }

  if (typeof console.trace === 'function') {
    const origTrace = console.trace.bind(console);
    originalConsole.trace = origTrace;
    console.trace = function mlogTrace() {
      const args = Array.prototype.slice.call(arguments);
      try {
        record('trace', args.length ? args : ['[trace]'], { stack: truncate(userStack(captureStackRaw()), LIMITS.stack) });
      } catch (_) {}
      return invokeOriginal(origTrace, args);
    };
  }

  if (typeof console.assert === 'function') {
    const origAssert = console.assert.bind(console);
    originalConsole.assert = origAssert;
    console.assert = function mlogAssert(condition) {
      const args = Array.prototype.slice.call(arguments);
      if (!condition) {
        try {
          record('error', ['Assertion failed' + (args.length > 1 ? ':' : '')].concat(args.slice(1)));
        } catch (_) {}
      }
      return invokeOriginal(origAssert, args);
    };
  }

  function wrapConsole(method, handler) {
    const orig = console[method];
    if (typeof orig !== 'function') return;
    originalConsole[method] = orig.bind(console);
    console[method] = function mlogCustomWrapper() {
      const args = Array.prototype.slice.call(arguments);
      try {
        handler(args);
      } catch (_) {}
      return invokeOriginal(originalConsole[method], args);
    };
  }

  wrapConsole('group', function (args) {
    record('log', ['▶ ' + (args.length ? args.join(' ') : 'group')]);
    groupDepth++;
  });
  wrapConsole('groupCollapsed', function (args) {
    record('log', ['▶ ' + (args.length ? args.join(' ') : 'group')]);
    groupDepth++;
  });
  wrapConsole('groupEnd', function () {
    groupDepth = Math.max(0, groupDepth - 1);
    record('log', ['◀ groupEnd']);
  });
  wrapConsole('dirxml', function (args) {
    record('log', args);
  });
  const counterCounts = new Map();
  wrapConsole('count', function (args) {
    const key = args[0] === undefined ? 'default' : String(args[0]);
    const n = (counterCounts.get(key) || 0) + 1;
    counterCounts.set(key, n);
    record('log', [key + ': ' + n]);
  });
  wrapConsole('countReset', function (args) {
    const key = args[0] === undefined ? 'default' : String(args[0]);
    counterCounts.delete(key);
    record('log', [key + ': 0']);
  });

  function setupPerformanceCapture() {
    if (process.env.MLOG_PERFORMANCE === '0') return;
    try {
      const perf = globalThis.performance;
      if (!perf || typeof perf.mark !== 'function' || typeof perf.measure !== 'function') return;
      if (perf.mark.__mlogPatched) return;
      const origMark = perf.mark.bind(perf);
      const origMeasure = perf.measure.bind(perf);
      const patchedMark = function mlogMark(name, options) {
        try {
          const callsite = captureCallsite();
          writeEntry({
            kind: 'log',
            level: 'info',
            category: 'performance',
            text: 'performance.mark ' + String(name),
            args: [String(name)],
            file: callsite.file,
            line: callsite.line,
            column: callsite.column
          });
        } catch (_) {}
        return origMark(name, options);
      };
      patchedMark.__mlogPatched = true;
      perf.mark = patchedMark;
      const patchedMeasure = function mlogMeasure(name, startOrOptions, endMark) {
        let callsite = { file: null, line: null, column: null };
        try {
          callsite = captureCallsite();
        } catch (_) {}
        const entry = arguments.length >= 3 ? origMeasure(name, startOrOptions, endMark) : origMeasure(name, startOrOptions);
        try {
          const ms = entry && entry.duration;
          writeEntry({
            kind: 'log',
            level: 'info',
            category: 'performance',
            text: 'performance.measure ' + String(name) + (ms != null ? ' = ' + Number(ms).toFixed(3) + 'ms' : ''),
            args: [String(name), ms],
            durationMs: ms != null ? Number(ms) : undefined,
            file: callsite.file,
            line: callsite.line,
            column: callsite.column
          });
        } catch (_) {}
        return entry;
      };
      patchedMeasure.__mlogPatched = true;
      perf.measure = patchedMeasure;
    } catch (_) {}
  }

  const timers = new Map();
  if (typeof console.time === 'function') {
    const origTime = console.time.bind(console);
    originalConsole.time = origTime;
    console.time = function mlogTime(label) {
      const key = label === undefined ? 'default' : String(label);
      try {
        timers.set(key, process.hrtime.bigint());
        record('time', ['timer ' + key + ' started']);
      } catch (_) {}
      return invokeOriginal(origTime, arguments);
    };
  }
  if (typeof console.timeEnd === 'function') {
    const origTimeEnd = console.timeEnd.bind(console);
    originalConsole.timeEnd = origTimeEnd;
    console.timeEnd = function mlogTimeEnd(label) {
      const key = label === undefined ? 'default' : String(label);
      try {
        const start = timers.get(key);
        timers.delete(key);
        if (start !== undefined) {
          const ms = Number(process.hrtime.bigint() - start) / 1e6;
          record('time', ['timer ' + key + ': ' + ms.toFixed(3) + 'ms'], { durationMs: Number(ms.toFixed(3)) });
        } else {
          record('time', ['timer ' + key + ' ended (not started)']);
        }
      } catch (_) {}
      return invokeOriginal(origTimeEnd, arguments);
    };
  }

  // ---- Browser log collector (for Vite / browser hook injection) ----
  function setupBrowserCollector() {
    if (process.env.MLOG_BROWSER === '0') return;
    let http;
    try {
      http = require('http');
    } catch (_) {
      return;
    }
    const browserFile = path.join(HOME_DIR, 'projects', PROJECT_ID + '.browser.json');
    const token = crypto.randomBytes(16).toString('hex');
    const allowedLevels = new Set(['log', 'info', 'warn', 'error', 'debug', 'trace', 'time']);
    const bindHost = process.env.MLOG_BIND_HOST || '127.0.0.1';
    const publicHost = process.env.MLOG_PUBLIC_HOST || (bindHost === '0.0.0.0' ? '127.0.0.1' : bindHost);
    const allowedHosts = String(process.env.MLOG_ALLOWED_HOSTS || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    function corsHeaders(req) {
      const origin = (req && req.headers && req.headers.origin) || '';
      let allow = '';
      if (!origin) {
        allow = '*';
      } else if (allowedHosts.length) {
        try {
          const host = new URL(origin).hostname;
          allow = allowedHosts.includes(host) || allowedHosts.includes('*') ? origin : '';
        } catch (_) {
          allow = '';
        }
      } else {
        try {
          const host = new URL(origin).hostname;
          const local = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
          allow = local ? origin : '';
        } catch (_) {
          allow = '';
        }
      }
      return {
        'Access-Control-Allow-Origin': allow,
        'Vary': 'Origin',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type'
      };
    }
    const server = http.createServer(function (req, res) {
      const cors = corsHeaders(req);
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors);
        res.end();
        return;
      }
      if (req.method !== 'POST' || req.url !== '/collect') {
        res.writeHead(404, cors);
        res.end('not found');
        return;
      }
      let body = '';
      let size = 0;
      req.on('data', function (chunk) {
        size += chunk.length;
        if (size > 512 * 1024) {
          req.destroy();
          return;
        }
        body += chunk.toString('utf8');
      });
      req.on('end', function () {
        try {
          const payload = JSON.parse(body || '{}');
          if (!payload || payload.token !== token || !Array.isArray(payload.entries)) {
            res.writeHead(403, cors);
            res.end('forbidden');
            return;
          }
          for (const raw of payload.entries.slice(0, 200)) {
            if (!raw || typeof raw !== 'object') continue;
            const kind = raw.kind === 'error' ? 'error' : 'log';
            const level = allowedLevels.has(raw.level) ? raw.level : kind === 'error' ? 'error' : 'log';
            const file = browserUrlToLocal(raw.fileUrl);
            const entry = {
              kind: kind,
              level: level,
              text: truncate(String(raw.text || raw.message || ''), 8000),
              args: Array.isArray(raw.args) ? raw.args.slice(0, 50) : [],
              file: file,
              line: Number.isFinite(raw.line) ? raw.line : null,
              column: Number.isFinite(raw.column) ? raw.column : null,
              tool: 'browser',
              source: 'browser'
            };
            if (raw.stack) entry.stack = truncate(String(raw.stack), LIMITS.stack);
            if (kind === 'error') entry.origin = 'browser';
            if (raw.category === 'network' && raw.network) {
              entry.category = 'network';
              entry.network = raw.network;
            }
            if (raw.logpoint) entry.logpoint = raw.logpoint;
            if (raw.testName) entry.testName = truncate(String(raw.testName), 300);
            if (raw.snapshot) entry.snapshot = truncate(String(raw.snapshot), 20000);
            if (raw.componentStack) entry.componentStack = truncate(String(raw.componentStack), 6000);
            writeEntry(entry);
          }
          res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors));
          res.end('{"ok":true}');
        } catch (err) {
          res.writeHead(400, cors);
          res.end('bad request');
        }
      });
    });
    server.on('error', function () {});
    server.listen(0, bindHost, function () {
      try {
        const port = server.address().port;
        ensureDir(path.dirname(browserFile));
        fs.writeFileSync(browserFile, JSON.stringify({ port: port, token: token, host: publicHost, project: PROJECT, updatedAt: Date.now() }), { mode: 0o600 });
        try { fs.chmodSync(browserFile, 0o600); } catch (_) {}
        process.on('exit', function () {
          try {
            const cur = JSON.parse(fs.readFileSync(browserFile, 'utf8'));
            if (cur.token === token) fs.unlinkSync(browserFile);
          } catch (_) {}
        });
      } catch (_) {}
    });
    if (typeof server.unref === 'function') server.unref();
  }

  // ---- Network request logging (Node http/https/fetch) ----
  function isCdpDiscoveryUrl(u) {
    const cdpSet = process.env.MLOG_CDP || process.env.MLOG_CDP;
    if (!u || cdpSet === '0') return false;
    const m = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):(\d+)(\/json\/(list|version)(\?.*)?)$/i.exec(String(u));
    if (!m) return false;
    const ports = new Set([9222, 9223]);
    const envPort = cdpSet;
    if (envPort && /^\d+$/.test(envPort)) ports.add(parseInt(envPort, 10));
    return ports.has(parseInt(m[2], 10));
  }
  function setupNetworkCapture() {
    if (process.env.MLOG_NETWORK === '0') return;
    function netRecord(level, text, info) {
      if (info && info.file && !isProjectFile(info.file)) return;
      if (info && isCdpDiscoveryUrl(info.url || (info.network && info.network.url))) return;
      if (info && OTLP_ENDPOINT) {
        const u = info.url || (info.network && info.network.url) || '';
        if (u && String(u).indexOf(OTLP_ENDPOINT.replace(/\/v1\/(logs|traces|metrics).*$/, '')) === 0) return;
      }
      writeEntry(
        Object.assign(
          {
            kind: 'log',
            level: level,
            category: 'network',
            text: truncate(text, 4000),
            args: [text],
            file: null,
            line: null,
            column: null
          },
          info || {}
        )
      );
    }
    function sseHeaders(res) {
      try {
        const h = res && res.headers;
        const ct = h && typeof h.get === 'function' ? h.get('content-type') : '';
        return !!(ct && String(ct).toLowerCase().indexOf('text/event-stream') !== -1);
      } catch (_) {
        return false;
      }
    }
    function headersToObj(h) {
      const out = {};
      try {
        if (!h) return undefined;
        if (typeof h.forEach === 'function') {
          h.forEach(function (v, k) { out[k] = String(v); });
          return Object.keys(out).length ? out : undefined;
        }
        if (Array.isArray(h)) {
          for (const pair of h) if (pair && pair.length >= 2) out[pair[0]] = String(pair[1]);
          return Object.keys(out).length ? out : undefined;
        }
        if (typeof h === 'object') {
          for (const k of Object.keys(h)) out[k] = typeof h[k] === 'string' ? h[k] : String(h[k]);
          return Object.keys(out).length ? out : undefined;
        }
      } catch (_) {}
      return undefined;
    }
    function bodyPreview(v, max) {
      max = max || 8000;
      try {
        if (v === undefined || v === null) return undefined;
        if (typeof v === 'string') return truncate(v, max);
        if (typeof Buffer !== 'undefined' && Buffer.isBuffer && Buffer.isBuffer(v)) return truncate(v.toString('utf8'), max);
        if (typeof URLSearchParams !== 'undefined' && v instanceof URLSearchParams) return truncate(String(v), max);
        if (typeof ArrayBuffer !== 'undefined' && v instanceof ArrayBuffer) return truncate(Buffer.from(v).toString('utf8'), max);
        if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(v)) return truncate(Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('utf8'), max);
        if (v && typeof v === 'object') {
          const txt = JSON.stringify(v);
          if (typeof txt === 'string') return truncate(txt, max);
        }
        return truncate(String(v), max);
      } catch (_) { return undefined; }
    }
    function captureSseBody(res, url, callsite) {
      try {
        if (!res || typeof res.clone !== 'function') return;
        const copy = res.clone();
        if (!copy.body || typeof copy.body.getReader !== 'function') return;
        const reader = copy.body.getReader();
        const decoder = new TextDecoder();
        let chunks = 0;
        const pump = function () {
          reader.read().then(
            function (step) {
              if (!step || step.done) return;
              if (chunks >= 50) {
                try { reader.cancel(); } catch (_) {}
                return;
              }
              chunks++;
              let text = '';
              try { text = decoder.decode(step.value, { stream: true }); } catch (_) {}
              const lines = String(text || '')
                .split(/\r?\n/)
                .filter(function (l) { return l && l.indexOf(':') !== 0 && l.indexOf('event:') !== 0 && l.indexOf('id:') !== 0 && l.indexOf('retry:') !== 0; })
                .slice(0, 5);
              const preview = truncate(lines.join(' | ') || String(text || '').trim(), 2000);
              if (preview) {
                netRecord('info', 'SSE ← ' + url + ' ' + preview, {
                  file: callsite.file,
                  line: callsite.line,
                  column: callsite.column,
                  source: 'sse',
                  network: { protocol: 'sse', method: 'GET', url: url, direction: 'in', message: preview, chunkIndex: chunks }
                });
              }
              pump();
            },
            function () {}
          );
        };
        pump();
      } catch (_) {}
    }
    function urlString(input, opts) {
      try {
        if (typeof input === 'string') return input;
        if (input instanceof URL) return input.href;
        if (input && typeof input === 'object') {
          if (input.href) return String(input.href);
          const proto = input.protocol || (input.port === 443 || input.port === '443' ? 'https:' : 'http:');
          const host = input.hostname || input.host || 'localhost';
          const port = input.port ? ':' + input.port : '';
          const p = input.path || '/';
          return proto + '//' + host + port + p;
        }
      } catch (_) {}
      return String(input);
    }
    function attach(req, method, url) {
      const start = process.hrtime.bigint();
      let done = false;
      const callsite = captureCallsite();
      let reqBody = '';
      function appendReq(chunk) {
        try {
          if (reqBody.length >= 8000 || chunk === undefined || chunk === null) return;
          if (typeof chunk === 'function') return;
          if (typeof chunk === 'string') reqBody += chunk;
          else if (typeof Buffer !== 'undefined' && Buffer.isBuffer(chunk)) reqBody += chunk.toString('utf8');
          else if (chunk && typeof chunk !== 'string') reqBody += String(chunk);
        } catch (_) {}
      }
      try {
        if (typeof req.write === 'function') {
          const origWrite = req.write;
          req.write = function (chunk) { appendReq(chunk); return origWrite.apply(this, arguments); };
        }
        if (typeof req.end === 'function') {
          const origEnd = req.end;
          req.end = function (chunk) { if (typeof chunk !== 'function') appendReq(chunk); return origEnd.apply(this, arguments); };
        }
      } catch (_) {}
      req.on('response', function (res) {
        if (done) return;
        done = true;
        const headerMs = Number(process.hrtime.bigint() - start) / 1e6;
        const status = res.statusCode;
        const isSse = res && res.headers && String(res.headers['content-type'] || '').toLowerCase().indexOf('text/event-stream') !== -1;
        let finalized = false;
        let resBody = '';
        function finalize() {
          if (finalized) return;
          finalized = true;
          const ms = Number(process.hrtime.bigint() - start) / 1e6;
          const net = { method, url, status, statusText: res.statusMessage || undefined, durationMs: Number(ms.toFixed(1)) };
          let reqHeaders, resHeaders;
          try { reqHeaders = headersToObj(req.getHeaders ? req.getHeaders() : undefined); } catch (_) {}
          try { resHeaders = headersToObj(res.headers); } catch (_) {}
          if (reqHeaders) net.requestHeaders = reqHeaders;
          if (reqBody) net.requestBody = truncate(reqBody, 8000);
          if (resHeaders) net.responseHeaders = resHeaders;
          if (resBody) net.responseBody = truncate(resBody, 8000);
          if (isSse) net.protocol = 'sse';
          netRecord(
            status >= 400 ? 'error' : 'info',
            (isSse ? 'SSE CONNECT ' : 'HTTP ') + method + ' ' + url + ' ' + status + ' ' + ms.toFixed(1) + 'ms',
            { file: callsite.file, line: callsite.line, column: callsite.column, source: isSse ? 'sse' : undefined, network: net }
          );
        }
        if (isSse) {
          finalize();
          return;
        }
        try {
          const origResEmit = res.emit;
          res.emit = function (ev, chunk) {
            try { if (ev === 'data' && chunk !== undefined && resBody.length < 8000) resBody += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk); } catch (_) {}
            return origResEmit.apply(this, arguments);
          };
        } catch (_) {}
        try {
          res.once('end', finalize);
          res.once('close', finalize);
        } catch (_) {}
        const t = setTimeout(finalize, 400);
        if (t && typeof t.unref === 'function') t.unref();
      });
      req.on('error', function (err) {
        if (done) return;
        done = true;
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        const net = { method, url, error: String(err && err.message ? err.message : err), errorCode: err && err.code ? String(err.code) : undefined, durationMs: Number(ms.toFixed(1)) };
        try { const rh = headersToObj(req.getHeaders ? req.getHeaders() : undefined); if (rh) net.requestHeaders = rh; } catch (_) {}
        if (reqBody) net.requestBody = truncate(reqBody, 8000);
        netRecord(
          'error',
          'HTTP ' + method + ' ' + url + ' failed after ' + ms.toFixed(1) + 'ms: ' + (err && err.message ? err.message : String(err)),
          { file: callsite.file, line: callsite.line, column: callsite.column, network: net }
        );
      });
      return req;
    }
    try {
      const http = require('http');
      const https = require('https');
      for (const [mod, scheme] of [[http, 'http:'], [https, 'https:']]) {
        const origRequest = mod.request;
        mod.request = function patchedRequest(a, b) {
          let method = 'GET';
          let url = '';
          if (typeof a === 'string' || a instanceof URL) {
            url = urlString(a);
            if (b && typeof b === 'object') method = String(b.method || 'GET').toUpperCase();
          } else if (a && typeof a === 'object') {
            method = String(a.method || 'GET').toUpperCase();
            url = urlString(a);
          }
          if (url.startsWith('//')) url = scheme + url;
          const req = origRequest.apply(this, arguments);
          try {
            attach(req, method, url);
          } catch (_) {}
          return req;
        };
        const origGet = mod.get;
        mod.get = function patchedGet(a, b) {
          let method = 'GET';
          let url = '';
          if (typeof a === 'string' || a instanceof URL) {
            url = urlString(a);
          } else if (a && typeof a === 'object') {
            url = urlString(a);
          }
          if (url.startsWith('//')) url = scheme + url;
          const req = origGet.apply(this, arguments);
          try {
            attach(req, method, url);
          } catch (_) {}
          return req;
        };
      }
    } catch (_) {}
    try {
      if (typeof globalThis.fetch === 'function' && !globalThis.fetch.__mlogPatched) {
        const origFetch = globalThis.fetch;
        const patchedFetch = function mlogFetch(input, init) {
          const method = String((init && init.method) || 'GET').toUpperCase();
          let url = '';
          try {
            if (typeof input === 'string') url = input;
            else if (input instanceof URL) url = input.href;
            else if (input && input.url) url = String(input.url);
          } catch (_) {}
          const callsite = captureCallsite();
          const start = process.hrtime.bigint();
          let args = Array.prototype.slice.call(arguments);
          let fetchInit = init;
          try {
            const st = getRequestAls() && getRequestAls().getStore ? getRequestAls().getStore() : null;
            if (st && st.traceId && st.spanId) {
              const h = (init && init.headers) || (input && typeof input === 'object' && input.headers) || undefined;
              const plain = {};
              if (h) {
                if (typeof Headers !== 'undefined' && h instanceof Headers) h.forEach(function (v, k) { plain[k] = v; });
                else if (Array.isArray(h)) h.forEach(function (kv) { plain[kv[0]] = kv[1]; });
                else Object.assign(plain, h);
              }
              if (!Object.keys(plain).some(function (k) { return k.toLowerCase() === 'traceparent'; })) {
                plain.traceparent = '00-' + st.traceId + '-' + st.spanId + '-01';
                fetchInit = Object.assign({}, init || {}, { headers: plain });
                args[1] = fetchInit;
              }
            }
          } catch (_) {}
          let requestHeaders, requestBody;
          try {
            const h = (fetchInit && fetchInit.headers) || (input && typeof input === 'object' && input.headers) || undefined;
            requestHeaders = headersToObj(h);
            const b = fetchInit && fetchInit.body;
            if (b !== undefined && b !== null) requestBody = bodyPreview(b, 8000);
          } catch (_) {}
          return origFetch.apply(this, args).then(
            function (res) {
              const ms = Number(process.hrtime.bigint() - start) / 1e6;
              const status = res && res.status;
              const isSse = sseHeaders(res);
              let responseHeaders;
              try { responseHeaders = headersToObj(res && res.headers); } catch (_) {}
              const baseNet = { method, url, status, statusText: (res && res.statusText) || undefined, durationMs: Number(ms.toFixed(1)) };
              if (requestHeaders) baseNet.requestHeaders = requestHeaders;
              if (requestBody) baseNet.requestBody = requestBody;
              if (responseHeaders) baseNet.responseHeaders = responseHeaders;
              if (isSse) {
                baseNet.protocol = 'sse';
                baseNet.direction = 'connect';
                netRecord('info', 'SSE CONNECT ' + method + ' ' + url + ' ' + status + ' ' + ms.toFixed(1) + 'ms', {
                  file: callsite.file, line: callsite.line, column: callsite.column, source: 'sse', network: baseNet
                });
                captureSseBody(res, url, callsite);
                return res;
              }
              const level = status >= 400 ? 'error' : 'info';
              const text = 'HTTP ' + method + ' ' + url + ' ' + status + ' ' + ms.toFixed(1) + 'ms';
              let emitted = false;
              const emit = function (respBody) {
                if (emitted) return;
                emitted = true;
                if (respBody) baseNet.responseBody = truncate(respBody, 8000);
                netRecord(level, text, { file: callsite.file, line: callsite.line, column: callsite.column, network: baseNet });
              };
              try {
                if (res && typeof res.clone === 'function') {
                  res.clone().text().then(function (txt) { emit(txt); }, function () { emit(undefined); });
                  const t = setTimeout(function () { emit(undefined); }, 300);
                  if (t && typeof t.unref === 'function') t.unref();
                } else emit(undefined);
              } catch (_) { emit(undefined); }
              return res;
            },
            function (err) {
              const ms = Number(process.hrtime.bigint() - start) / 1e6;
              const net = { method, url, error: String(err && err.message ? err.message : err), errorCode: err && err.code ? String(err.code) : undefined, durationMs: Number(ms.toFixed(1)) };
              if (requestHeaders) net.requestHeaders = requestHeaders;
              if (requestBody) net.requestBody = requestBody;
              netRecord('error', 'HTTP ' + method + ' ' + url + ' failed after ' + ms.toFixed(1) + 'ms: ' + (err && err.message ? err.message : String(err)), {
                file: callsite.file,
                line: callsite.line,
                column: callsite.column,
                network: net
              });
              throw err;
            }
          );
        };
        patchedFetch.__mlogPatched = true;
        globalThis.fetch = patchedFetch;
      }
    } catch (_) {}
  }

  // ---- GraphQL / gRPC capture ----
  function setupApiCapture() {
    if (process.env.MLOG_API === '0') return;
    let Module;
    try { Module = require('module'); } catch (_) { return; }
    if (!Module || Module._load.__clApiPatched) return;
    const origLoad = Module._load;
    function apiRecord(category, level, text, info) {
      try {
        const callsite = captureCallsite();
        writeEntry(Object.assign({
          kind: level === 'error' ? 'error' : 'log', level: level, category: category, source: category,
          text: truncate(text, 4000), args: [truncate(text, 4000)],
          file: callsite && callsite.file ? callsite.file : null,
          line: callsite && callsite.line ? callsite.line : null,
          column: callsite && callsite.column ? callsite.column : null
        }, info || {}));
      } catch (_) {}
    }
    function wrapGraphql(exp) {
      try {
        if (!exp || exp.__clGraphqlWrapped) return;
        ['graphql', 'execute', 'graphqlSync'].forEach(function (name) {
          const orig = exp[name];
          if (typeof orig !== 'function' || orig.__clWrapped) return;
          const w = function () {
            const args = Array.prototype.slice.call(arguments);
            const info = typeof args[0] === 'string' ? { query: args[0], vars: args[1], op: args[2] } : { query: args[0] && args[0].source ? String(args[0].source.body || '') : String(args[0] || ''), op: args[0] && args[0].operationName, vars: args[0] && args[0].variableValues };
            const start = process.hrtime.bigint();
            const finish = function (err, res) {
              const ms = Number(process.hrtime.bigint() - start) / 1e6;
              const op = (info.op || (info.query && /(?:query|mutation|subscription)\s+(\w+)/.exec(info.query) || [])[1] || 'anonymous');
              const hasErr = !!err || !!(res && res.errors && res.errors.length);
              apiRecord('graphql', hasErr ? 'error' : 'info', 'GraphQL[' + op + ']' + (hasErr ? ' ERROR: ' + truncate(String(err && err.message || (res.errors && res.errors[0] && res.errors[0].message) || 'error'), 400) : ' ok') + ' ' + ms.toFixed(1) + 'ms', {
                graphql: { operation: op, query: truncate(redactString(String(info.query || '').replace(/\s+/g, ' ').trim()), 1000), variables: truncate(JSON.stringify(info.vars || {}), 800), durationMs: Number(ms.toFixed(1)), errors: res && res.errors ? res.errors.length : undefined }
              });
            };
            if (name === 'graphql') {
              const cbIdx = args.length && typeof args[args.length - 1] === 'function' ? args.length - 1 : -1;
              if (cbIdx >= 0) { const cb = args[cbIdx]; args[cbIdx] = function (err, res) { finish(err, res); return cb.apply(this, arguments); }; return orig.apply(this, args); }
            }
            let out;
            try { out = orig.apply(this, args); } catch (err) { finish(err); throw err; }
            if (out && typeof out.then === 'function') out.then(function (res) { finish(null, res); return res; }, function (err) { finish(err); throw err; });
            return out;
          };
          w.__clWrapped = true;
          exp[name] = w;
        });
        exp.__clGraphqlWrapped = true;
      } catch (_) {}
    }
    function wrapGrpc(exp) {
      try {
        if (!exp || exp.__clGrpcWrapped) return;
        const methods = ['makeUnaryRequest', 'makeClientStreamRequest', 'makeServerStreamRequest', 'makeBidiStreamRequest'];
        function patchProto(proto) {
          if (!proto || proto.__clGrpcPatched) return;
          methods.forEach(function (m) {
            if (typeof proto[m] !== 'function' || proto[m].__clWrapped) return;
            const orig = proto[m];
            const w = function () {
              const args = Array.prototype.slice.call(arguments);
              const start = process.hrtime.bigint();
              const name = String(args[0] || m);
              const finish = function (err) {
                const ms = Number(process.hrtime.bigint() - start) / 1e6;
                apiRecord('grpc', err ? 'error' : 'info', 'gRPC ' + name + (err ? ' ERROR ' + truncate(String(err.message || err), 300) : ' ok') + ' ' + ms.toFixed(1) + 'ms', { grpc: { method: name, durationMs: Number(ms.toFixed(1)), ok: !err, error: err ? truncate(String(err.message || err), 500) : undefined } });
              };
              const cbIdx = args.length && typeof args[args.length - 1] === 'function' ? args.length - 1 : -1;
              if (cbIdx >= 0) { const cb = args[cbIdx]; args[cbIdx] = function (err, res) { finish(err); return cb.apply(this, arguments); }; }
              return orig.apply(this, args);
            };
            w.__clWrapped = true;
            proto[m] = w;
          });
          proto.__clGrpcPatched = true;
        }
        const origFactory = exp.makeGenericClientConstructor;
        if (typeof origFactory === 'function' && !origFactory.__clWrapped) {
          const wrappedFactory = function () { const Cls = origFactory.apply(this, arguments); patchProto(Cls && Cls.prototype); return Cls; };
          wrappedFactory.__clWrapped = true;
          exp.makeGenericClientConstructor = wrappedFactory;
        }
        if (exp.Client && exp.Client.prototype) patchProto(exp.Client.prototype);
        exp.__clGrpcWrapped = true;
      } catch (_) {}
    }
    const loader = function (request) {
      const exp = origLoad.apply(this, arguments);
      if (request === 'graphql') wrapGraphql(exp);
      else if (request === '@grpc/grpc-js' || request === 'grpc') wrapGrpc(exp);
      return exp;
    };
    loader.__clApiPatched = true;
    Module._load = loader;
  }

  // ---- Database query capture (pg, mysql2, better-sqlite3, sqlite3) ----
  function setupDbCapture() {
    if (process.env.MLOG_DB === '0') return;
    let Module;
    try { Module = require('module'); } catch (_) { return; }
    if (!Module || typeof Module._load !== 'function' || Module._load.__clDbPatched) return;
    const origLoad = Module._load;
    function dbRecord(db, sql, startNs, err, res, callsite) {
      try {
        const ms = Number(process.hrtime.bigint() - startNs) / 1e6;
        const cleanSql = truncate(redactString(String(sql || '').replace(/\s+/g, ' ').trim()), 2000);
        let rows;
        if (res !== undefined && res !== null) {
          if (Array.isArray(res)) rows = res.length;
          else if (typeof res.rowCount === 'number') rows = res.rowCount;
          else if (typeof res.affectedRows === 'number') rows = res.affectedRows;
          else if (typeof res.changes === 'number') rows = res.changes;
        }
        const failed = !!err;
        const text = 'SQL[' + db + '] ' + cleanSql + (failed ? ' ERROR: ' + truncate(String(err && err.message ? err.message : err), 500) : ' ok' + (rows !== undefined ? ' rows=' + rows : '')) + ' ' + ms.toFixed(1) + 'ms';
        const dbObj = { db: db, sql: cleanSql, durationMs: Number(ms.toFixed(1)), ok: !failed };
        if (rows !== undefined) dbObj.rows = rows;
        if (failed) dbObj.error = truncate(String(err && err.message ? err.message : err), 1000);
        writeEntry({
          kind: 'log',
          level: failed ? 'error' : 'info',
          category: 'db',
          source: 'db',
          text: truncate(text, 4000),
          args: [truncate(text, 4000)],
          file: callsite && callsite.file ? callsite.file : null,
          line: callsite && callsite.line ? callsite.line : null,
          column: callsite && callsite.column ? callsite.column : null,
          db: dbObj
        });
      } catch (_) {}
    }
    function wrapProto(proto, name, db, extractSql) {
      try {
        if (!proto || typeof proto[name] !== 'function' || proto[name].__clWrapped) return;
        const orig = proto[name];
        const wrapped = function () {
          const args = Array.prototype.slice.call(arguments);
          let sql = '';
          try { sql = extractSql ? extractSql(args, this) : typeof args[0] === 'string' ? args[0] : ''; } catch (_) {}
          if (!sql) return orig.apply(this, arguments);
          const callsite = captureCallsite();
          const startNs = process.hrtime.bigint();
          let finished = false;
          const finish = function (err, res) { if (finished) return; finished = true; dbRecord(db, sql, startNs, err, res, callsite); };
          const cbIdx = args.findIndex(function (a) { return typeof a === 'function'; });
          if (cbIdx >= 0) {
            const cb = args[cbIdx];
            args[cbIdx] = function (err, res) { finish(err, res); return cb.apply(this, arguments); };
          }
          let out;
          try { out = orig.apply(this, args); } catch (err) { finish(err); throw err; }
          if (cbIdx < 0 && out && typeof out.then === 'function') {
            out = out.then(function (res) { finish(null, res); return res; }, function (err) { finish(err); throw err; });
          }
          return out;
        };
        wrapped.__clWrapped = true;
        proto[name] = wrapped;
      } catch (_) {}
    }
    function patchModule(exp, request) {
      try {
        if (!exp) return;
        if (request === 'pg') {
          if (exp.Client && exp.Client.prototype) wrapProto(exp.Client.prototype, 'query', 'postgres');
          if (exp.Pool && exp.Pool.prototype) wrapProto(exp.Pool.prototype, 'query', 'postgres');
        } else if (request === 'mysql2' || request === 'mysql2/promise') {
          if (exp.Connection && exp.Connection.prototype) {
            wrapProto(exp.Connection.prototype, 'query', 'mysql');
            wrapProto(exp.Connection.prototype, 'execute', 'mysql');
          }
          if (exp.Pool && exp.Pool.prototype) {
            wrapProto(exp.Pool.prototype, 'query', 'mysql');
            wrapProto(exp.Pool.prototype, 'execute', 'mysql');
          }
        } else if (request === 'sqlite3') {
          const D = exp.Database;
          if (D && D.prototype) {
            ['all', 'get', 'run', 'each', 'exec'].forEach(function (m) { wrapProto(D.prototype, m, 'sqlite'); });
          }
        } else if (request === 'redis') {
          if (exp.RedisClient && exp.RedisClient.prototype) wrapProto(exp.RedisClient.prototype, 'sendCommand', 'redis', function (args) { return String((args[0] && args[0].command) || args[0] || ''); });
        } else if (request === 'ioredis') {
          if (exp && exp.prototype) {
            wrapProto(exp.prototype, 'call', 'redis', function (args) { return args.map(String).slice(0, 8).join(' '); });
            wrapProto(exp.prototype, 'sendCommand', 'redis', function (args) { const c = args[0]; return c ? [c.name].concat(c.args || []).slice(0, 8).join(' ') : ''; });
          }
        } else if (request === 'mongoose') {
          if (exp.Query && exp.Query.prototype) wrapProto(exp.Query.prototype, 'exec', 'mongodb', function (args, self) { return (self && (self.op || 'query')) + ' ' + ((self && self.model && self.model.modelName) || 'Model') + ' ' + JSON.stringify((self && typeof self.getFilter === 'function' && self.getFilter()) || {}); });
        } else if (request === 'knex') {
          if (exp.Client && exp.Client.prototype) wrapProto(exp.Client.prototype, 'query', 'knex', function (args) { const a = args[0]; return a && typeof a === 'object' ? (a.sql || '') + (a.bindings ? ' -- ' + JSON.stringify(a.bindings) : '') : String(a || ''); });
        } else if (request === 'better-sqlite3') {
          const D = exp && exp.default ? exp.default : exp;
          if (D && D.prototype && typeof D.prototype.prepare === 'function' && !D.prototype.prepare.__clWrapped) {
            const origPrepare = D.prototype.prepare;
            const wrappedPrepare = function (sql) {
              const stmt = origPrepare.apply(this, arguments);
              try {
                ['all', 'get', 'run', 'iterate'].forEach(function (m) {
                  if (typeof stmt[m] !== 'function' || stmt[m].__clWrapped) return;
                  const origM = stmt[m];
                  const w = function () {
                    const callsite = captureCallsite();
                    const startNs = process.hrtime.bigint();
                    try {
                      const res = origM.apply(this, arguments);
                      dbRecord('sqlite', sql, startNs, null, res, callsite);
                      return res;
                    } catch (err) {
                      dbRecord('sqlite', sql, startNs, err, null, callsite);
                      throw err;
                    }
                  };
                  w.__clWrapped = true;
                  stmt[m] = w;
                });
              } catch (_) {}
              return stmt;
            };
            wrappedPrepare.__clWrapped = true;
            D.prototype.prepare = wrappedPrepare;
          }
        }
      } catch (_) {}
    }
    const patchedLoad = function (request) {
      const exp = origLoad.apply(this, arguments);
      if (request === 'pg' || request === 'mysql2' || request === 'mysql2/promise' || request === 'sqlite3' || request === 'better-sqlite3' || request === 'redis' || request === 'ioredis' || request === 'mongoose' || request === 'knex') {
        patchModule(exp, request);
      }
      return exp;
    };
    patchedLoad.__clDbPatched = true;
    Module._load = patchedLoad;
  }

  // ---- WebSocket capture (Node global WebSocket, e.g. Node 22 / undici) ----
  function setupWebSocketCapture() {
    if (process.env.MLOG_NETWORK === '0') return;
    const Orig = globalThis.WebSocket;
    if (typeof Orig !== 'function') return;
    try {
      if (Orig.__mlogPatched) return;
    } catch (_) {}
    function wsRecord(level, text, info) {
      writeEntry(
        Object.assign(
          {
            kind: 'log',
            level: level,
            category: 'network',
            text: truncate(text, 4000),
            args: [truncate(text, 4000)],
            file: null,
            line: null,
            column: null,
            source: 'ws'
          },
          info || {}
        )
      );
    }
    function previewData(d) {
      try {
        if (typeof d === 'string') return truncate(d, 2000);
        if (typeof Buffer !== 'undefined' && Buffer.isBuffer && Buffer.isBuffer(d)) return truncate(d.toString('utf8'), 2000);
        if (typeof ArrayBuffer !== 'undefined' && d instanceof ArrayBuffer) return truncate(Buffer.from(d).toString('utf8'), 2000);
        if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(d)) {
          return truncate(Buffer.from(d.buffer, d.byteOffset, d.byteLength).toString('utf8'), 2000);
        }
        return truncate(String(d), 2000);
      } catch (_) {
        return '';
      }
    }
    function wrapSocket(ws, url, callsite) {
      try {
        ws.addEventListener('open', function () {
          wsRecord('info', 'WS CONNECT ' + url + ' 101', {
            file: callsite.file,
            line: callsite.line,
            column: callsite.column,
            network: { protocol: 'ws', method: 'WS', url: url, status: 101, direction: 'connect' }
          });
        });
        ws.addEventListener('message', function (ev) {
          const msg = previewData(ev && ev.data);
          wsRecord('info', 'WS ← ' + url + ' ' + (msg || '[message]'), {
            network: { protocol: 'ws', method: 'WS', url: url, direction: 'in', message: msg }
          });
        });
        ws.addEventListener('error', function () {
          wsRecord('error', 'WS ERROR ' + url, { network: { protocol: 'ws', method: 'WS', url: url, error: 'WebSocket error' } });
        });
        ws.addEventListener('close', function (ev) {
          wsRecord('info', 'WS CLOSE ' + url + (ev && ev.code ? ' ' + ev.code : ''), {
            network: { protocol: 'ws', method: 'WS', url: url, direction: 'close', status: ev && ev.code ? ev.code : undefined }
          });
        });
        const origSend = ws.send;
        if (typeof origSend === 'function') {
          ws.send = function (data) {
            try {
              const msg = previewData(data);
              wsRecord('info', 'WS → ' + url + ' ' + (msg || '[message]'), {
                network: { protocol: 'ws', method: 'WS', url: url, direction: 'out', message: msg }
              });
            } catch (_) {}
            return origSend.apply(this, arguments);
          };
        }
      } catch (_) {}
    }
    try {
      const Patched = new Proxy(Orig, {
        construct: function (target, args) {
          const ws = Reflect.construct(target, args, target);
          try {
            const url = args && args[0] !== undefined ? String(args[0]) : '';
            const cs = captureCallsite();
            if (!cs.file || isProjectFile(cs.file)) wrapSocket(ws, url, cs);
          } catch (_) {}
          return ws;
        }
      });
      try {
        Orig.__mlogPatched = true;
      } catch (_) {}
      globalThis.WebSocket = Patched;
    } catch (_) {}
  }

  // ---- Logpoints / tracepoints / timepoints via in-process inspector ----
  function setupLogpoints() {
    if (process.env.MLOG_LOGPOINTS === '0') return;
    const lpFile = process.env.MLOG_LOGPOINTS_FILE || path.join(HOME_DIR, 'logpoints.json');
    if (!fs.existsSync(lpFile)) return;
    let inspector;
    try {
      inspector = require('inspector');
    } catch (_) {
      return;
    }
    const urlMod = require('url');
    let session;
    try {
      session = new inspector.Session();
      session.connect();
    } catch (_) {
      return;
    }
    let logpoints = [];
    let breakIds = new Map();
    const starts = new Map();
    const pairStarts = new Map();
    const counts = new Map();
    let pausedBusy = false;
    const scriptUrls = new Map();

    session.on('Debugger.scriptParsed', function (m) {
      const p = (m && m.params) || {};
      if (p.scriptId) scriptUrls.set(p.scriptId, p.url || '');
    });

    function load() {
      try {
        const parsed = JSON.parse(fs.readFileSync(lpFile, 'utf8'));
        const arr = Array.isArray(parsed) ? parsed : parsed && parsed.logpoints;
        return (arr || []).filter((lp) => lp && lp.file && lp.line && lp.enabled !== false).slice(0, 200);
      } catch (_) {
        return [];
      }
    }
    function breakKey(lp) {
      return path.resolve(String(lp.file)) + ':' + lp.line + ':' + (lp.expr || '') + ':' + (lp.condition || '');
    }
    function applyBreaks() {
      for (const id of breakIds.values()) {
        try {
          session.post('Debugger.removeBreakpoint', { breakpointId: id });
        } catch (_) {}
      }
      breakIds = new Map();
      logpoints = load();
      for (const lp of logpoints) {
        let fileUrl;
        try {
          fileUrl = urlMod.pathToFileURL(path.resolve(String(lp.file))).href;
        } catch (_) {
          continue;
        }
        try {
          session.post(
            'Debugger.setBreakpointByUrl',
            { lineNumber: Math.max(0, Number(lp.line) - 1), url: fileUrl, columnNumber: 0 },
            function (err, res) {
              if (!err && res && res.breakpointId) breakIds.set(breakKey(lp), res.breakpointId);
            }
          );
        } catch (_) {}
      }
    }
    function matchLogpoint(frame) {
      let filePath = null;
      try {
        const loc = frame.location || {};
        const u = frame.url || loc.url || (loc.scriptId ? scriptUrls.get(loc.scriptId) : '');
        if (u && u.startsWith('file://')) filePath = path.resolve(urlMod.fileURLToPath(u));
        else if (u && u.startsWith('/')) filePath = path.resolve(u);
      } catch (_) {}
      const line1 = (frame.location && frame.location.lineNumber >= 0 ? frame.location.lineNumber : -1) + 1;
      for (const lp of logpoints) {
        const lpFile = path.resolve(String(lp.file));
        if (filePath && lpFile === filePath && Number(lp.line) === line1) return lp;
      }
      return null;
    }
    function formatStack(callFrames) {
      return (callFrames || [])
        .slice(0, 12)
        .map((f) => {
          let file = f.url || (f.location && f.location.scriptId ? scriptUrls.get(f.location.scriptId) : '') || '';
          try {
            if (file.startsWith('file://')) file = urlMod.fileURLToPath(file);
          } catch (_) {}
          return '    at ' + (f.functionName || '<anonymous>') + ' (' + file + ':' + ((f.location && f.location.lineNumber) + 1) + ':' + ((f.location && f.location.columnNumber) + 1) + ')';
        })
        .join('\n');
    }
    session.on('Debugger.paused', function (msg) {
      const params = (msg && msg.params) || {};
      const callFrames = params.callFrames || [];
      const frame = callFrames[0];
      const resume = function () {
        try {
          session.post('Debugger.resume');
        } catch (_) {}
      };
      if (!frame || pausedBusy) {
        resume();
        return;
      }
      const lp = matchLogpoint(frame);
      if (!lp) {
        resume();
        return;
      }
      const hitKey = lp.id || (lp.file + ':' + lp.line + ':' + lp.expr);
      const hits = (counts.get('hits:' + hitKey) || 0) + 1;
      counts.set('hits:' + hitKey, hits);
      if (hits > 10000) {
        resume();
        return;
      }
      pausedBusy = true;
      const type = lp.type || 'log';
      const expr = String(lp.expr || 'undefined');
      const evaluate = function (expression, cb) {
        session.post(
          'Debugger.evaluateOnCallFrame',
          { callFrameId: frame.callFrameId, expression: expression, returnByValue: true, silent: true },
          cb
        );
      };
      const finish = function () {
        pausedBusy = false;
        resume();
      };
      const runMain = function () {
        evaluate(expr, function (err, res) {
          try {
            let valueText;
            if (err) valueText = '[eval error: ' + err.message + ']';
            else if (res && res.exceptionDetails) {
              const d = res.exceptionDetails;
              valueText = '[threw: ' + (d.text || (d.exception && d.exception.description) || 'error') + ']';
            } else {
              let value = res && res.result ? res.result.value : undefined;
              try {
                valueText = format(serialize(value, 0, new Set()), false, 0);
              } catch (_) {
                valueText = String(value);
              }
            }
            const label = lp.label ? lp.label + ' ' : '';
            const truthy = !!(res && res.result && res.result.value);
            if (type === 'assert' && truthy) return;
            let text;
            const extra = { logpoint: { id: lp.id || null, type: type, expr: expr, condition: lp.condition || undefined, pair: lp.pair || undefined, role: lp.role || undefined } };
            if (type === 'assert') {
              text = '[assert] ' + label + expr + ' FAILED = ' + valueText;
              extra.level = 'error';
              extra.kind = 'error';
              extra.stack = truncate(formatStack(callFrames), LIMITS.stack);
            } else if (type === 'trace') {
              text = '[tracepoint] ' + label + expr + ' = ' + valueText;
              extra.stack = truncate(formatStack(callFrames), LIMITS.stack);
              extra.level = 'trace';
            } else if (type === 'time') {
              const now = Date.now();
              let timingText = '';
              if (lp.pair) {
                const pairKey = String(lp.pair);
                const role = lp.role === 'end' ? 'end' : 'start';
                if (role === 'start') {
                  pairStarts.set(pairKey, now);
                  timingText = ' (pair start)';
                } else {
                  const st = pairStarts.get(pairKey);
                  if (st === undefined) timingText = ' (pair end: no start)';
                  else {
                    const delta = now - st;
                    pairStarts.delete(pairKey);
                    timingText = ' (pair Δ ' + delta + 'ms)';
                    extra.durationMs = delta;
                    extra.pair = pairKey;
                  }
                }
                extra.pairRole = role;
              } else {
                const prev = starts.has(hitKey);
                const delta = prev ? now - starts.get(hitKey) : 0;
                starts.set(hitKey, now);
                timingText = prev ? ' (Δt ' + delta + 'ms)' : ' (start)';
                if (prev) extra.durationMs = delta;
              }
              text = '[timepoint] ' + label + expr + ' = ' + valueText + timingText;
              extra.level = 'time';
            } else {
              counts.set(hitKey, (counts.get(hitKey) || 0) + 1);
              text = '[logpoint] ' + label + expr + ' = ' + valueText + ' (#' + counts.get(hitKey) + ')';
              extra.level = 'log';
            }
            writeEntry(
              Object.assign(
                {
                  kind: 'log',
                  level: 'log',
                  text: truncate(text, 4000),
                  args: [valueText],
                  file: path.resolve(String(lp.file)),
                  line: Number(lp.line),
                  column: ((frame.location && frame.location.columnNumber) || 0) + 1,
                  logpoint: { id: lp.id || null, type: type, expr: expr, condition: lp.condition || undefined, pair: lp.pair || undefined, role: lp.role || undefined }
                },
                extra
              )
            );
          } catch (_) {
          } finally {
            finish();
          }
        });
      };
      if (lp.condition && String(lp.condition).trim()) {
        evaluate('Boolean(' + String(lp.condition) + ')', function (err, res) {
          try {
            if (err || (res && res.exceptionDetails)) {
              // condition failed -> skip hit and report once as logpoint eval error
              return;
            }
            const pass = res && res.result ? !!res.result.value : false;
            if (!pass) return;
            pausedBusy = true;
            runMain();
            return;
          } finally {
            if (!(res && !err && !(res && res.exceptionDetails) && res.result && res.result.value)) {
              pausedBusy = false;
              resume();
            }
          }
        });
      } else {
        runMain();
      }
    });
    try {
      session.post('Debugger.enable', function () {
        applyBreaks();
      });
      const watcher = fs.watchFile(lpFile, { interval: 1000 }, function () {
        try {
          applyBreaks();
        } catch (_) {}
      });
      if (watcher && typeof watcher.unref === 'function') watcher.unref();
    } catch (_) {
      try {
        session.disconnect();
      } catch (_) {}
    }
  }


  // ---- Browser CDP capture (Chrome/Edge remote debugging, zero dependencies) ----
  function setupCdpCapture() {
    const cdpEnv = process.env.MLOG_CDP || process.env.MLOG_CDP;
    if (!cdpEnv || cdpEnv === '0' || cdpEnv === 'false') return;
    let http;
    try {
      http = require('http');
    } catch (_) {
      return;
    }
    function createWsClient(wsUrl, handlers) {
      let socket = null;
      let buffer = Buffer.alloc(0);
      let nextId = 1;
      const pending = new Map();
      const scriptUrls = new Map();
      const logpoints = (function () {
        try {
          const lpFile = process.env.MLOG_LOGPOINTS_FILE || path.join(HOME_DIR, 'logpoints.json');
          if (!fs.existsSync(lpFile) || process.env.MLOG_LOGPOINTS === '0') return [];
          const parsed = JSON.parse(fs.readFileSync(lpFile, 'utf8'));
          const arr = Array.isArray(parsed) ? parsed : parsed && parsed.logpoints;
          return (arr || []).filter((lp) => lp && lp.file && lp.line && lp.enabled !== false).slice(0, 100);
        } catch (_) {
          return [];
        }
      })();
      const hitCounts = new Map();
      let wsClosed = false;
      const target = new URL(wsUrl);
      const lib = target.protocol === 'wss:' ? require('https') : http;
      const key = crypto.randomBytes(16).toString('base64');
      const req = lib.request({
        hostname: target.hostname,
        port: target.port || (target.protocol === 'wss:' ? 443 : 80),
        path: target.pathname + target.search,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Key': key,
          'Sec-WebSocket-Version': '13'
        }
      });
      function closeSocket() {
        if (wsClosed) return;
        wsClosed = true;
        try {
          socket && socket.destroy();
        } catch (_) {}
        try {
          req.destroy();
        } catch (_) {}
        handlers.close && handlers.close();
      }
      function writeFrame(opcode, payload) {
        if (!socket || wsClosed) return;
        const mask = crypto.randomBytes(4);
        let header;
        if (payload.length < 126) {
          header = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
        } else if (payload.length < 65536) {
          header = Buffer.alloc(4);
          header[0] = 0x80 | opcode;
          header[1] = 0x80 | 126;
          header.writeUInt16BE(payload.length, 2);
        } else {
          header = Buffer.alloc(10);
          header[0] = 0x80 | opcode;
          header[1] = 0x80 | 127;
          header.writeBigUInt64BE(BigInt(payload.length), 2);
        }
        const masked = Buffer.alloc(payload.length);
        for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
        try {
          socket.write(Buffer.concat([header, mask, masked]));
        } catch (_) {}
      }
      function handleMessage(text) {
        let msg;
        try {
          msg = JSON.parse(text);
        } catch (_) {
          return;
        }
        if (msg.id !== undefined && pending.has(msg.id)) {
          const cb = pending.get(msg.id);
          pending.delete(msg.id);
          try {
            cb(msg.error || null, msg.result || null);
          } catch (_) {}
        } else if (msg.method) {
          try {
            handlers.event && handlers.event(msg.method, msg.params || {});
          } catch (_) {}
        }
      }
      function onData(chunk) {
        buffer = Buffer.concat([buffer, chunk]);
        for (;;) {
          if (buffer.length < 2) break;
          const b0 = buffer[0];
          const b1 = buffer[1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f;
          let off = 2;
          if (len === 126) {
            if (buffer.length < 4) break;
            len = buffer.readUInt16BE(2);
            off = 4;
          } else if (len === 127) {
            if (buffer.length < 10) break;
            len = Number(buffer.readBigUInt64BE(2));
            off = 10;
            if (len > 64 * 1024 * 1024) {
              closeSocket();
              return;
            }
          }
          let maskKey = null;
          if (masked) {
            if (buffer.length < off + 4) break;
            maskKey = buffer.slice(off, off + 4);
            off += 4;
          }
          if (buffer.length < off + len) break;
          let payload = buffer.slice(off, off + len);
          buffer = buffer.slice(off + len);
          if (masked && maskKey) {
            payload = Buffer.from(payload);
            for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i % 4];
          }
          if (opcode === 0x8) {
            closeSocket();
            return;
          }
          if (opcode === 0x9) {
            if (fin) writeFrame(0xa, payload);
            continue;
          }
          if (opcode === 0xa) continue;
          if (opcode === 0x1 || opcode === 0x2) {
            if (fin) handleMessage(payload.toString('utf8'));
          }
        }
      }
      req.on('upgrade', function (res, sock, head) {
        socket = sock;
        socket.on('data', onData);
        socket.on('close', closeSocket);
        socket.on('error', closeSocket);
        if (head && head.length) onData(head);
        handlers.open && handlers.open();
      });
      req.on('error', closeSocket);
      req.on('response', function () {
        closeSocket();
      });
      req.end();
      return {
        send: function (method, params, cb) {
          if (wsClosed) {
            cb && cb(new Error('closed'));
            return;
          }
          const id = nextId++;
          if (cb) pending.set(id, cb);
          writeFrame(0x1, Buffer.from(JSON.stringify({ id: id, method: method, params: params || {} }), 'utf8'));
        },
        close: closeSocket,
        getScriptUrl: function (scriptId) {
          return scriptUrls.get(scriptId) || '';
        },
        setScriptUrl: function (scriptId, u) {
          scriptUrls.set(scriptId, u);
        },
        logpoints: logpoints,
        hitCounts: hitCounts
      };
    }

    function remoteText(arg) {
      if (!arg) return '';
      if (arg.type === 'string') return String(arg.value);
      if (arg.type === 'undefined') return 'undefined';
      if (arg.value !== undefined) {
        if (typeof arg.value === 'object' && arg.value !== null) {
          try {
            return JSON.stringify(arg.value);
          } catch (_) {
            return String(arg.description || '[object]');
          }
        }
        return String(arg.value);
      }
      return String(arg.description !== undefined ? arg.description : arg.unserializableValue !== undefined ? arg.unserializableValue : arg.type);
    }

    function formatCdpStack(stackTrace) {
      return ((stackTrace && stackTrace.callFrames) || [])
        .slice(0, 15)
        .map(function (f) {
          return '    at ' + (f.functionName || '<anonymous>') + ' (' + (f.url || '') + ':' + (Number(f.lineNumber) + 1) + ':' + (Number(f.columnNumber) + 1) + ')';
        })
        .join('\n');
    }

    function handleEvent(client, method, p) {
      if (method === 'Debugger.scriptParsed') {
        if (p && p.scriptId && p.url) client.setScriptUrl(String(p.scriptId), p.url);
        if (p && p.url && client.logpoints.length) {
          const local = browserUrlToLocal(p.url);
          if (local) {
            for (const lp of client.logpoints) {
              if (path.resolve(String(lp.file)) !== local) continue;
              client.send('Debugger.setBreakpointByUrl', { lineNumber: Math.max(0, Number(lp.line) - 1), url: p.url, columnNumber: 0 }, function () {});
            }
          }
        }
        return;
      }
      if (method === 'Runtime.consoleAPICalled') {
        const args = (p.args || []).map(remoteText);
        const map = { warning: 'warn', assert: 'error', error: 'error', trace: 'trace', debug: 'debug', info: 'info', log: 'log', count: 'log', timeEnd: 'time', dir: 'log', table: 'log' };
        const level = map[p.type] || 'log';
        const frame = p.stackTrace && p.stackTrace.callFrames && p.stackTrace.callFrames[0];
        const file = frame && frame.url ? browserUrlToLocal(frame.url) : null;
        const text = args.join(' ') || ('[' + String(p.type || 'log') + ']');
        const entry = {
          kind: 'log',
          level: level,
          text: truncate(text, MAX_TEXT),
          args: args,
          file: file,
          line: frame ? Number(frame.lineNumber) + 1 : null,
          column: frame ? Number(frame.columnNumber) + 1 : null,
          tool: 'browser',
          source: 'cdp'
        };
        if (level === 'trace' && p.stackTrace) entry.stack = truncate(formatCdpStack(p.stackTrace), LIMITS.stack);
        writeEntry(entry);
        return;
      }
      if (method === 'Runtime.exceptionThrown') {
        const details = (p && p.exceptionDetails) || {};
        const exc = details.exception || {};
        const message = String(exc.description || details.text || 'Uncaught exception');
        const stack = exc.description && exc.description.indexOf('\n') >= 0 ? exc.description.split('\n').slice(1).join('\n') : formatCdpStack(details.stackTrace);
        const frame = details.stackTrace && details.stackTrace.callFrames && details.stackTrace.callFrames[0];
        const file = frame && frame.url ? browserUrlToLocal(frame.url) : details.url ? browserUrlToLocal(details.url) : null;
        const entry = {
          kind: 'error',
          level: 'error',
          text: truncate(message.split('\n')[0], 4000),
          message: truncate(message.split('\n')[0], 4000),
          stack: truncate(stack, LIMITS.stack),
          origin: 'browser-cdp',
          args: [truncate(message, 4000)],
          file: file,
          line: frame ? Number(frame.lineNumber) + 1 : details.lineNumber != null ? Number(details.lineNumber) + 1 : null,
          column: frame ? Number(frame.columnNumber) + 1 : null,
          tool: 'browser',
          source: 'cdp'
        };
        let done = false;
        const finishShot = function () { if (done) return; done = true; writeEntry(entry); };
        try {
          client.send('Page.captureScreenshot', { format: 'png' }, function (err, res) {
            try {
              if (!err && res && res.data) {
                const dir = path.join(HOME_DIR, 'screenshots');
                ensureDir(dir);
                const fp = path.join(dir, SESSION_ID + '-' + Date.now() + '.png');
                fs.writeFileSync(fp, Buffer.from(res.data, 'base64'), { mode: 0o600 });
                try { fs.chmodSync(fp, 0o600); } catch (_) {}
                entry.screenshot = fp;
              }
            } catch (_) {}
            finishShot();
          });
          const t = setTimeout(finishShot, 800);
          if (t && t.unref) t.unref();
        } catch (_) { finishShot(); }
        return;
      }
      if (method === 'Log.entryAdded') {
        const e = (p && p.entry) || {};
        const lvl = e.level === 'warning' ? 'warn' : e.level === 'verbose' ? 'debug' : e.level === 'error' ? 'error' : 'info';
        writeEntry({
          kind: lvl === 'error' ? 'error' : 'log',
          level: lvl,
          text: truncate(String(e.text || ''), 4000),
          args: [String(e.text || '')],
          stack: e.stackTrace ? truncate(formatCdpStack(e.stackTrace), LIMITS.stack) : undefined,
          origin: lvl === 'error' ? 'browser-log' : undefined,
          file: e.url ? browserUrlToLocal(e.url) : null,
          line: e.lineNumber != null ? Number(e.lineNumber) + 1 : null,
          column: null,
          tool: 'browser',
          source: 'cdp'
        });
        return;
      }
      if (method === 'Network.responseReceived') {
        const r = (p && p.response) || {};
        const status = Number(r.status) || 0;
        writeEntry({
          kind: 'log',
          level: status >= 400 ? 'error' : 'info',
          category: 'network',
          text: truncate('HTTP ' + (p.type || '') + ' ' + String(r.url || '') + ' ' + status, 4000),
          args: ['HTTP ' + String(r.url || '') + ' ' + status],
          file: null,
          line: null,
          column: null,
          tool: 'browser',
          source: 'cdp',
          network: { method: String(p.type || 'GET'), url: String(r.url || ''), status: status, mimeType: r.mimeType || undefined, source: 'cdp' }
        });
        return;
      }
      if (method === 'Network.loadingFailed') {
        writeEntry({
          kind: 'log',
          level: 'error',
          category: 'network',
          text: truncate('HTTP failed: ' + String((p && p.errorText) || 'error'), 4000),
          args: [String((p && p.errorText) || 'error')],
          file: null,
          line: null,
          column: null,
          tool: 'browser',
          source: 'cdp',
          network: { method: 'GET', url: '', error: String((p && p.errorText) || 'error'), source: 'cdp' }
        });
        return;
      }
      if (method === 'Debugger.paused') {
        const callFrames = (p && p.callFrames) || [];
        const frame = callFrames[0];
        if (!frame || !client.logpoints.length) {
          client.send('Debugger.resume', {}, function () {});
          return;
        }
        const loc = frame.location || {};
        const u = frame.url || client.getScriptUrl(String(loc.scriptId || ''));
        const local = browserUrlToLocal(u);
        const line1 = (loc.lineNumber >= 0 ? loc.lineNumber : -1) + 1;
        const lp = local ? client.logpoints.find((x) => path.resolve(String(x.file)) === local && Number(x.line) === line1) : null;
        if (!lp) {
          client.send('Debugger.resume', {}, function () {});
          return;
        }
        const key = lp.id || local + ':' + line1;
        const hits = (client.hitCounts.get(key) || 0) + 1;
        client.hitCounts.set(key, hits);
        if (hits > 10000) {
          client.send('Debugger.resume', {}, function () {});
          return;
        }
        const evaluate = function (expression, cb) {
          client.send('Debugger.evaluateOnCallFrame', { callFrameId: frame.callFrameId, expression: expression, returnByValue: true, silent: true }, cb);
        };
        const finish = function () {
          client.send('Debugger.resume', {}, function () {});
        };
        const recordHit = function (err, res) {
          try {
            let valueText;
            if (err) valueText = '[eval error: ' + err.message + ']';
            else if (res && res.exceptionDetails) valueText = '[threw: ' + (res.exceptionDetails.text || 'error') + ']';
            else valueText = remoteText(res && res.result);
            const type = lp.type || 'log';
            const label = lp.label ? lp.label + ' ' : '';
            const truthy = !!(res && res.result && res.result.value);
            if (type === 'assert' && truthy) return;
            const extra = { logpoint: { id: lp.id || null, type: type, expr: String(lp.expr), condition: lp.condition || undefined, pair: lp.pair || undefined, role: lp.role || undefined }, tool: 'browser', source: 'cdp' };
            let text;
            if (type === 'assert') {
              text = '[assert] ' + label + lp.expr + ' FAILED = ' + valueText;
              extra.level = 'error';
              extra.kind = 'error';
              extra.stack = formatCdpStack(p.callFrames || []);
            } else if (type === 'trace') {
              text = '[tracepoint] ' + label + lp.expr + ' = ' + valueText;
              extra.level = 'trace';
              extra.stack = formatCdpStack(p.callFrames || []);
            } else if (type === 'time') {
              const now = Date.now();
              let timingText = '';
              if (lp.pair) {
                const pairKey = String(lp.pair);
                const role = lp.role === 'end' ? 'end' : 'start';
                if (!client.pairStarts) client.pairStarts = new Map();
                if (role === 'start') {
                  client.pairStarts.set(pairKey, now);
                  timingText = ' (pair start)';
                } else {
                  const st = client.pairStarts.get(pairKey);
                  if (st === undefined) timingText = ' (pair end: no start)';
                  else {
                    const delta = now - st;
                    client.pairStarts.delete(pairKey);
                    timingText = ' (pair Δ ' + delta + 'ms)';
                    extra.durationMs = delta;
                    extra.pair = pairKey;
                  }
                }
                extra.pairRole = role;
              } else {
                if (!client.timeStarts) client.timeStarts = new Map();
                const prev = client.timeStarts.has(key);
                const delta = prev ? now - client.timeStarts.get(key) : 0;
                client.timeStarts.set(key, now);
                timingText = prev ? ' (Δt ' + delta + 'ms)' : ' (start)';
                if (prev) extra.durationMs = delta;
              }
              text = '[timepoint] ' + label + lp.expr + ' = ' + valueText + timingText;
              extra.level = 'time';
            } else {
              text = '[logpoint] ' + label + lp.expr + ' = ' + valueText;
              extra.level = 'log';
            }
            writeEntry(Object.assign({ kind: 'log', level: 'log', text: truncate(text, 4000), args: [valueText], file: local, line: line1, column: (loc.columnNumber || 0) + 1 }, extra));
          } catch (_) {
          } finally {
            finish();
          }
        };
        if (lp.condition && String(lp.condition).trim()) {
          evaluate('Boolean(' + String(lp.condition) + ')', function (err, res) {
            if (err || (res && res.exceptionDetails) || !(res && res.result && res.result.value)) {
              finish();
              return;
            }
            evaluate(String(lp.expr || 'undefined'), recordHit);
          });
        } else {
          evaluate(String(lp.expr || 'undefined'), recordHit);
        }
      }
    }

    function getTargets(baseUrl, cb) {
      const req = http.get(baseUrl + '/json/list', function (res) {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', function (d) {
          if (body.length < 2 * 1024 * 1024) body += d;
        });
        res.on('end', function () {
          try {
            const arr = JSON.parse(body);
            cb(Array.isArray(arr) ? arr : []);
          } catch (_) {
            cb([]);
          }
        });
      });
      req.on('error', function () {
        cb([]);
      });
      if (typeof req.setTimeout === 'function') {
        req.setTimeout(1500, function () {
          try {
            req.destroy();
          } catch (_) {}
          cb([]);
        });
      }
    }

    const connections = new Map();
    function connect(wsUrl) {
      if (connections.has(wsUrl)) return;
      const client = createWsClient(wsUrl, {
        open: function () {
          client.send('Runtime.enable', {}, function () {});
          client.send('Page.enable', {}, function () {});
          client.send('Log.enable', {}, function () {});
          client.send('Network.enable', {}, function () {});
          client.send('Debugger.enable', {}, function () {});
        },
        event: function (method, params) {
          handleEvent(client, method, params);
        },
        close: function () {
          connections.delete(wsUrl);
        }
      });
      connections.set(wsUrl, client);
    }

    const baseUrls = [];
    if (cdpEnv && /^https?:\/\//.test(cdpEnv)) {
      baseUrls.push(cdpEnv.replace(/\/$/, ''));
    } else if (cdpEnv && /^\d+$/.test(cdpEnv)) {
      baseUrls.push('http://127.0.0.1:' + cdpEnv);
    } else {
      const port = Number(process.env.MLOG_CDP_PORT) || 9222;
      baseUrls.push('http://127.0.0.1:' + port);
      baseUrls.push('http://127.0.0.1:' + (port + 1));
    }
    function discover() {
      for (const base of baseUrls) {
        getTargets(base, function (targets) {
          for (const t of targets) {
            if (!t || !t.webSocketDebuggerUrl) continue;
            if (t.type && t.type !== 'page' && t.type !== 'app') continue;
            connect(t.webSocketDebuggerUrl);
          }
        });
      }
    }
    discover();
    const timer = setInterval(discover, 3000);
    if (timer && typeof timer.unref === 'function') timer.unref();
    try {
      process.on('exit', function () {
        for (const c of connections.values()) {
          try {
            c.close();
          } catch (_) {}
        }
      });
    } catch (_) {}
  }

  try {
    setupRequestContext();
  } catch (_) {}
  try {
    setupBrowserCollector();
  } catch (_) {}
  try {
    setupNetworkCapture();
  } catch (_) {}
  try {
    setupWebSocketCapture();
  } catch (_) {}
  try {
    setupDbCapture();
  } catch (_) {}
  try {
    setupApiCapture();
  } catch (_) {}
  try {
    setupLogpoints();
  } catch (_) {}
  try {
    setupPerformanceCapture();
  } catch (_) {}
  try {
    setupCdpCapture();
  } catch (_) {}

  try {
    process.on('uncaughtExceptionMonitor', function (err, origin) {
      recordError(err, origin || 'uncaughtException');
    });
  } catch (_) {}

  try {
    process.on('exit', function () {
      try { flushQueue(); } catch (_) {}
      try { flushOtlp(); } catch (_) {}
      try { register(false); } catch (_) {}
    });
  } catch (_) {}

  try {
    register(true);
  } catch (_) {}
})();
