/* MLog browser hook — injected by the Vite plugin (or manually).
 * Captures console.*, errors, and fetch/XMLHttpRequest and POSTs them to the
 * local MLog collector started by the Node runtime hook.
 */
(function () {
  if (window.__mlog_browser_hook) return;
  window.__mlog_browser_hook = true;

  var cfg = window.__MLOG_CONFIG || {};
  var endpoint = cfg.endpoint;
  var token = cfg.token;
  if (!endpoint || !token) return;

  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  var origXhrOpen = XMLHttpRequest.prototype.open;
  var origXhrSend = XMLHttpRequest.prototype.send;
  var sendUrl = String(endpoint).replace(/\/+$/, '') + '/collect';
  var queue = [];
  var timer = null;

  function flush() {
    timer = null;
    if (!queue.length) return;
    var batch = queue.splice(0, 100);
    var body = JSON.stringify({ token: token, entries: batch });
    try {
      if (navigator.sendBeacon) {
        var ok = navigator.sendBeacon(sendUrl, new Blob([body], { type: 'application/json' }));
        if (ok) return;
      }
    } catch (e) {}
    if (origFetch) {
      try {
        origFetch(sendUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body, keepalive: true }).catch(function () {});
      } catch (e) {}
    }
  }

  function enqueue(entry) {
    queue.push(entry);
    if (queue.length >= 20) flush();
    else if (!timer) timer = setTimeout(flush, 60);
  }

  function truncate(s, max) {
    s = String(s == null ? '' : s);
    return s.length > max ? s.slice(0, max) + '… [truncated]' : s;
  }

  var LIMITS = { depth: 5, props: 50, items: 50, str: 2000 };

  function ser(v, depth, seen) {
    if (v === null) return null;
    var t = typeof v;
    if (t === 'string') return truncate(v, LIMITS.str);
    if (t === 'number') return isFinite(v) ? v : { t: 'number', v: String(v) };
    if (t === 'boolean') return v;
    if (t === 'undefined') return { t: 'undefined' };
    if (t === 'bigint') return { t: 'bigint', v: v.toString() };
    if (t === 'symbol') return { t: 'symbol', v: String(v) };
    if (t === 'function') return { t: 'function', v: '[Function' + (v.name ? ': ' + v.name : '') + ']' };
    if (depth > LIMITS.depth) return '[MaxDepth]';
    if (seen.indexOf(v) >= 0) return '[Circular]';
    seen.push(v);
    try {
      if (v instanceof Error) {
        return { t: 'error', name: v.name, message: truncate(v.message, LIMITS.str), stack: truncate(v.stack || '', 6000) };
      }
      if (v instanceof Date) return { t: 'date', v: isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString() };
      if (v instanceof RegExp) return { t: 'regexp', v: String(v) };
      if (v instanceof Element) return { t: 'object', ctor: v.tagName, props: { id: v.id || '', className: String(v.className || '').slice(0, 200) } };
      if (Array.isArray(v)) {
        var items = [];
        for (var i = 0; i < v.length && i < LIMITS.items; i++) items.push(ser(v[i], depth + 1, seen));
        return { t: 'array', length: v.length, items: items, truncated: v.length > items.length };
      }
      if (v instanceof Map) {
        var entries = [];
        var n = 0;
        v.forEach(function (val, key) {
          if (n++ < LIMITS.items) entries.push([ser(key, depth + 1, seen), ser(val, depth + 1, seen)]);
        });
        return { t: 'map', size: v.size, entries: entries };
      }
      if (v instanceof Set) {
        var sitems = [];
        var m = 0;
        v.forEach(function (val) {
          if (m++ < LIMITS.items) sitems.push(ser(val, depth + 1, seen));
        });
        return { t: 'set', size: v.size, items: sitems };
      }
      if (v instanceof Promise) return { t: 'promise' };
      var props = {};
      var keys = Object.keys(v);
      for (var k = 0; k < keys.length && k < LIMITS.props; k++) {
        var key = keys[k];
        try {
          props[key] = ser(v[key], depth + 1, seen);
        } catch (e) {
          props[key] = '[threw]';
        }
      }
      var ctor = v.constructor && v.constructor !== Object && v.constructor.name ? v.constructor.name : null;
      return { t: 'object', ctor: ctor, props: props, truncatedProps: keys.length > LIMITS.props || undefined };
    } catch (e) {
      return '[Unserializable]';
    } finally {
      seen.pop();
    }
  }

  function format(v, nested, depth) {
    depth = depth || 0;
    if (v === null) return 'null';
    if (typeof v === 'string') return nested ? "'" + v.replace(/'/g, "\\'") + "'" : v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.map(function (x) { return format(x, true, depth); }).join(', ');
    if (typeof v !== 'object') return String(v);
    switch (v.t) {
      case 'undefined': return 'undefined';
      case 'number': case 'bigint': case 'symbol': case 'function': return v.v;
      case 'error': return (v.name || 'Error') + (v.message ? ': ' + v.message : '');
      case 'date': case 'regexp': return v.v;
      case 'array': return '[' + v.items.map(function (x) { return format(x, true, depth + 1); }).join(', ') + (v.truncated ? ', …' : '') + ']';
      case 'map': return 'Map(' + v.size + ') {' + v.entries.map(function (e) { return format(e[0], true, depth + 1) + ' => ' + format(e[1], true, depth + 1); }).join(', ') + '}';
      case 'set': return 'Set(' + v.size + ') {' + v.items.map(function (x) { return format(x, true, depth + 1); }).join(', ') + '}';
      case 'promise': return 'Promise {}';
      case 'object': {
        var keys = Object.keys(v.props || {});
        return (v.ctor ? v.ctor + ' ' : '') + '{' + keys.map(function (k) { return k + ': ' + format(v.props[k], true, depth + 1); }).join(', ') + '}';
      }
      default: return String(v);
    }
  }

  function parseFrames(stack) {
    var out = [];
    String(stack || '').split('\n').forEach(function (line) {
      var m = /(https?:\/\/[^\s)]+):(\d+):(\d+)/.exec(line);
      if (!m) return;
      var u = m[1];
      var pathname = '';
      try { pathname = new URL(u).pathname; } catch (e) {}
      out.push({ url: u, line: parseInt(m[2], 10), column: parseInt(m[3], 10), pathname: pathname });
    });
    return out;
  }

  function callsite(skipDoc) {
    var st = '';
    try { st = (new Error()).stack || ''; } catch (e) {}
    var frames = parseFrames(st);
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      if (/browser-hook|mlog/i.test(f.url)) continue;
      if (skipDoc && (f.pathname === '/' || /\.html$/i.test(f.pathname))) continue;
      return f;
    }
    return frames.length ? frames[0] : { url: location.href, line: 1, column: 1 };
  }

  function makeEntry(level, args, extra) {
    var cs = callsite(true);
    var serialized = args.map(function (a) { return ser(a, 0, []); });
    var entry = {
      kind: extra && extra.kind === 'error' ? 'error' : 'log',
      level: level,
      text: truncate(serialized.map(function (a) { return format(a, false, 0); }).join(' '), 8000),
      args: serialized,
      fileUrl: cs.url,
      line: cs.line,
      column: cs.column,
      tool: 'browser'
    };
    if (extra) for (var k in extra) if (k !== 'kind') entry[k] = extra[k];
    try { if (typeof window !== 'undefined' && window.__mlogTestName) entry.testName = String(window.__mlogTestName).slice(0, 300); } catch (e) {}
    return entry;
  }

  var origConsole = {};
  ['log', 'info', 'warn', 'error', 'debug'].forEach(function (method) {
    if (typeof console[method] !== 'function') return;
    origConsole[method] = console[method].bind(console);
    console[method] = function () {
      var args = Array.prototype.slice.call(arguments);
      try { enqueue(makeEntry(method, args)); } catch (e) {}
      return origConsole[method].apply(console, args);
    };
  });

  if (typeof console.trace === 'function') {
    origConsole.trace = console.trace.bind(console);
    console.trace = function () {
      var args = Array.prototype.slice.call(arguments);
      try {
        var e = makeEntry('trace', args.length ? args : ['[trace]']);
        e.stack = callsite(true).url;
        var st = '';
        try { st = (new Error()).stack || ''; } catch (err) {}
        e.stack = truncate(st, 6000);
        enqueue(e);
      } catch (err) {}
      return origConsole.trace.apply(console, args);
    };
  }

  if (typeof console.assert === 'function') {
    origConsole.assert = console.assert.bind(console);
    console.assert = function (condition) {
      var args = Array.prototype.slice.call(arguments);
      if (!condition) {
        try { enqueue(makeEntry('error', ['Assertion failed'].concat(args.slice(1)), { kind: 'error', origin: 'console.assert' })); } catch (e) {}
      }
      return origConsole.assert.apply(console, args);
    };
  }

  var timers = {};
  if (typeof console.time === 'function') {
    origConsole.time = console.time.bind(console);
    console.time = function (label) {
      var key = label === undefined ? 'default' : String(label);
      try { timers[key] = performance.now(); enqueue(makeEntry('time', ['timer ' + key + ' started'])); } catch (e) {}
      return origConsole.time.apply(console, arguments);
    };
  }
  if (typeof console.timeEnd === 'function') {
    origConsole.timeEnd = console.timeEnd.bind(console);
    console.timeEnd = function (label) {
      var key = label === undefined ? 'default' : String(label);
      try {
        if (timers[key] !== undefined) {
          var ms = performance.now() - timers[key];
          delete timers[key];
          enqueue(Object.assign(makeEntry('time', ['timer ' + key + ': ' + ms.toFixed(3) + 'ms']), { durationMs: Number(ms.toFixed(3)) }));
        }
      } catch (e) {}
      return origConsole.timeEnd.apply(console, arguments);
    };
  }

  // ---- extra console methods: group / count / dirxml ----
  var groupDepth = 0;
  var counts = {};
  if (typeof console.group === 'function' || typeof console.groupCollapsed === 'function') {
    var wrapGroup = function (name) {
      var orig = console[name] && console[name].bind(console);
      if (!orig) return;
      origConsole[name] = orig;
      console[name] = function () {
        try {
          var args = Array.prototype.slice.call(arguments);
          var label = args.length ? format(ser(args[0], 0, []), false, 0) : 'console.group';
          enqueue(makeEntry('log', ['▼ ' + label], { indent: groupDepth }));
        } catch (e) {}
        groupDepth++;
        return orig.apply(console, arguments);
      };
    };
    wrapGroup('group');
    wrapGroup('groupCollapsed');
  }
  if (typeof console.groupEnd === 'function') {
    origConsole.groupEnd = console.groupEnd.bind(console);
    console.groupEnd = function () {
      groupDepth = Math.max(0, groupDepth - 1);
      return origConsole.groupEnd.apply(console, arguments);
    };
  }
  if (typeof console.count === 'function') {
    origConsole.count = console.count.bind(console);
    console.count = function (label) {
      var key = label === undefined ? 'default' : String(label);
      try {
        counts[key] = (counts[key] || 0) + 1;
        enqueue(makeEntry('log', [key + ': ' + counts[key]], { indent: groupDepth }));
      } catch (e) {}
      return origConsole.count.apply(console, arguments);
    };
  }
  if (typeof console.countReset === 'function') {
    origConsole.countReset = console.countReset.bind(console);
    console.countReset = function (label) {
      var key = label === undefined ? 'default' : String(label);
      try { counts[key] = 0; } catch (e) {}
      return origConsole.countReset.apply(console, arguments);
    };
  }

  // ---- WebSocket / EventSource capture ----
  function sockPreview(data) {
    try {
      if (typeof data === 'string') return truncate(data, 2000);
      if (data && typeof data === 'object') {
        if (data.size !== undefined) return '[binary ' + data.size + ' bytes]';
        if (data.byteLength !== undefined) return '[binary ' + data.byteLength + ' bytes]';
      }
      return truncate(String(data), 2000);
    } catch (e) {
      return '';
    }
  }
  function netEntry(level, text, net) {
    var t = truncate(text, 4000);
    return {
      kind: 'log',
      level: level,
      category: 'network',
      text: t,
      args: [t],
      fileUrl: (location && location.href) || '',
      line: 1,
      column: 1,
      tool: 'browser',
      network: net
    };
  }
  function sendNet(entry) {
    try { enqueue(entry); } catch (e) {}
  }
  if (typeof window.WebSocket === 'function') {
    var OrigWS = window.WebSocket;
    try {
      window.WebSocket = new Proxy(OrigWS, {
        construct: function (target, args) {
          var ws = Reflect.construct(target, args, target);
          var url = args && args[0] !== undefined ? String(args[0]) : '';
          try {
            ws.addEventListener('open', function () {
              sendNet(netEntry('info', 'WS CONNECT ' + url + ' 101', { protocol: 'ws', method: 'WS', url: url, status: 101, direction: 'connect' }));
            });
            ws.addEventListener('message', function (ev) {
              var m = sockPreview(ev && ev.data);
              sendNet(netEntry('info', 'WS ← ' + url + ' ' + (m || '[message]'), { protocol: 'ws', method: 'WS', url: url, direction: 'in', message: m }));
            });
            ws.addEventListener('error', function () {
              sendNet(netEntry('error', 'WS ERROR ' + url, { protocol: 'ws', method: 'WS', url: url, error: 'WebSocket error' }));
            });
            ws.addEventListener('close', function (ev) {
              sendNet(netEntry('info', 'WS CLOSE ' + url + (ev && ev.code ? ' ' + ev.code : ''), { protocol: 'ws', method: 'WS', url: url, direction: 'close', status: ev && ev.code ? ev.code : undefined }));
            });
            var origSend = ws.send;
            if (typeof origSend === 'function') {
              ws.send = function (data) {
                try {
                  var m = sockPreview(data);
                  sendNet(netEntry('info', 'WS → ' + url + ' ' + (m || '[message]'), { protocol: 'ws', method: 'WS', url: url, direction: 'out', message: m }));
                } catch (e) {}
                return origSend.apply(this, arguments);
              };
            }
          } catch (e) {}
          return ws;
        }
      });
    } catch (e) {}
  }
  if (typeof window.EventSource === 'function') {
    var OrigES = window.EventSource;
    try {
      window.EventSource = new Proxy(OrigES, {
        construct: function (target, args) {
          var es = Reflect.construct(target, args, target);
          var url = args && args[0] !== undefined ? String(args[0]) : '';
          try {
            es.addEventListener('open', function () {
              sendNet(netEntry('info', 'SSE CONNECT ' + url, { protocol: 'sse', method: 'GET', url: url, direction: 'connect' }));
            });
            es.addEventListener('message', function (ev) {
              var m = sockPreview(ev && ev.data);
              sendNet(netEntry('info', 'SSE ← ' + url + ' ' + (m || '[message]'), { protocol: 'sse', method: 'GET', url: url, direction: 'in', message: m }));
            });
            es.addEventListener('error', function () {
              sendNet(netEntry('error', 'SSE ERROR ' + url, { protocol: 'sse', method: 'GET', url: url, error: 'EventSource error' }));
            });
            var origClose = es.close;
            es.close = function () {
              try { sendNet(netEntry('info', 'SSE CLOSE ' + url, { protocol: 'sse', method: 'GET', url: url, direction: 'close' })); } catch (e) {}
              return origClose.apply(this, arguments);
            };
          } catch (e) {}
          return es;
        }
      });
    } catch (e) {}
  }

  // ---- errors ----
  function domSnapshot() {
    try {
      if (typeof document !== 'undefined' && document.documentElement) {
        return truncate(String(document.documentElement.outerHTML || ''), 20000);
      }
      if (typeof document !== 'undefined' && document.body) return truncate(String(document.body.innerHTML || ''), 20000);
    } catch (e) {}
    return '';
  }
  function componentStackOf(err) {
    try {
      if (err && err.componentStack) return truncate(String(err.componentStack), 6000);
      if (err && err.error && err.error.componentStack) return truncate(String(err.error.componentStack), 6000);
    } catch (e) {}
    return '';
  }
  window.addEventListener('error', function (ev) {
    try {
      var err = ev.error;
      var e = makeEntry('error', [err || ev.message || 'Error'], { kind: 'error', origin: 'window.error' });
      if (err && err.stack) e.stack = truncate(String(err.stack), 6000);
      e.text = truncate((err && (err.name + ': ' + err.message)) || String(ev.message || 'Error'), 4000);
      try {
        var cs = componentStackOf(err) || componentStackOf(ev);
        if (cs) e.componentStack = cs;
        var snap = domSnapshot();
        if (snap) e.snapshot = snap;
      } catch (x2) {}
      enqueue(e);
    } catch (x) {}
  });
  window.addEventListener('unhandledrejection', function (ev) {
    try {
      var reason = ev.reason;
      var e = makeEntry('error', [reason], { kind: 'error', origin: 'unhandledrejection' });
      if (reason && reason.stack) e.stack = truncate(String(reason.stack), 6000);
      e.text = truncate((reason && (reason.name ? reason.name + ': ' + reason.message : String(reason))) || 'Unhandled rejection', 4000);
      try {
        var cs2 = componentStackOf(reason) || componentStackOf(ev);
        if (cs2) e.componentStack = cs2;
        var snap2 = domSnapshot();
        if (snap2) e.snapshot = snap2;
      } catch (x3) {}
      enqueue(e);
    } catch (x) {}
  });

  function truncBody(v) {
    if (v == null) return undefined;
    try {
      if (typeof v === 'string') return truncate(v, 4000);
      if (v instanceof URLSearchParams || v instanceof FormData) return truncate(String(v), 4000);
      return truncate(JSON.stringify(v), 4000);
    } catch (e) {
      return undefined;
    }
  }

  // ---- fetch ----
  if (origFetch) {
    window.fetch = function (input, init) {
      var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      var url = '';
      try {
        if (typeof input === 'string') url = input;
        else if (input instanceof URL) url = input.href;
        else if (input && input.url) url = input.url;
      } catch (e) {}
      var requestBody = truncBody(init && init.body);
      var requestHeaders;
      try {
        var hsrc = (init && init.headers) || (input && typeof input === 'object' && input.headers) || null;
        if (hsrc) {
          requestHeaders = {};
          if (typeof hsrc.forEach === 'function') hsrc.forEach(function (v, k) { requestHeaders[k] = String(v); });
          else if (Array.isArray(hsrc)) hsrc.forEach(function (p) { if (p && p.length > 1) requestHeaders[p[0]] = String(p[1]); });
          else if (typeof hsrc === 'object') Object.keys(hsrc).forEach(function (k) { requestHeaders[k] = String(hsrc[k]); });
        }
      } catch (e) {}
      var cs = callsite(true);
      var start = performance.now();
      var p = origFetch.apply(this, arguments);
      p.then(function (res) {
        var ms = Number((performance.now() - start).toFixed(1));
        var status = res && res.status;
        var responseHeaders;
        try { if (res && res.headers && typeof res.headers.forEach === 'function') { responseHeaders = {}; res.headers.forEach(function (v, k) { responseHeaders[k] = String(v); }); } } catch (e) {}
        var base = {
          kind: 'log',
          level: status >= 400 ? 'error' : 'info',
          category: 'network',
          text: 'HTTP ' + method + ' ' + url + ' ' + status + ' ' + ms + 'ms',
          args: ['HTTP ' + method + ' ' + url + ' ' + status + ' ' + ms + 'ms'],
          fileUrl: cs.url,
          line: cs.line,
          column: cs.column,
          tool: 'browser',
          network: { method: method, url: url, status: status, statusText: (res && res.statusText) || undefined, durationMs: ms, requestBody: requestBody, requestHeaders: requestHeaders, responseHeaders: responseHeaders }
        };
        try {
          if (res && typeof res.clone === 'function') {
            res.clone().text().then(function (txt) {
              base.network.responseBody = truncate(txt, 4000);
              enqueue(base);
            }, function () { enqueue(base); });
          } else enqueue(base);
        } catch (e) { enqueue(base); }
      }, function (err) {
        var ms = Number((performance.now() - start).toFixed(1));
        enqueue({
          kind: 'log', level: 'error', category: 'network',
          text: 'HTTP ' + method + ' ' + url + ' failed after ' + ms + 'ms: ' + (err && err.message ? err.message : String(err)),
          args: [String(err && err.message ? err.message : err)],
          fileUrl: cs.url, line: cs.line, column: cs.column, tool: 'browser',
          network: { method: method, url: url, durationMs: ms, error: String(err && err.message ? err.message : err), errorName: err && err.name ? String(err.name) : undefined, requestBody: requestBody, requestHeaders: requestHeaders }
        });
      });
      return p;
    };
  }

  // ---- XMLHttpRequest ----
  var origXhrSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__cl_method = String(method || 'GET').toUpperCase();
    this.__cl_url = String(url || '');
    this.__cl_reqHeaders = {};
    return origXhrOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try { if (this.__cl_reqHeaders) this.__cl_reqHeaders[String(name)] = String(value); } catch (e) {}
    return origXhrSetHeader.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    var xhr = this;
    var method = xhr.__cl_method || 'GET';
    var url = xhr.__cl_url || '';
    var requestBody = truncBody(body);
    var cs = callsite(true);
    var start = performance.now();
    try {
      xhr.addEventListener('loadend', function () {
        var ms = Number((performance.now() - start).toFixed(1));
        var status = xhr.status;
        var responseBody;
        var responseHeaders;
        try {
          var rawHeaders = xhr.getAllResponseHeaders ? xhr.getAllResponseHeaders() : '';
          if (rawHeaders) {
            responseHeaders = {};
            rawHeaders.trim().split(/[\r\n]+/).forEach(function (line) {
              var idx = line.indexOf(':');
              if (idx > 0) responseHeaders[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
            });
          }
        } catch (e) {}
        try {
          if (!xhr.responseType || xhr.responseType === 'text') responseBody = truncate(xhr.responseText || '', 4000);
          else if (xhr.responseType === 'json') responseBody = truncate(JSON.stringify(xhr.response), 4000);
        } catch (e) {}
        enqueue({
          kind: 'log', level: status >= 400 || status === 0 ? 'error' : 'info', category: 'network',
          text: 'HTTP ' + method + ' ' + url + ' ' + status + ' ' + ms + 'ms',
          args: ['HTTP ' + method + ' ' + url + ' ' + status + ' ' + ms + 'ms'],
          fileUrl: cs.url, line: cs.line, column: cs.column, tool: 'browser',
          network: { method: method, url: url, status: status, statusText: xhr.statusText || undefined, durationMs: ms, requestBody: requestBody, requestHeaders: (xhr.__cl_reqHeaders && Object.keys(xhr.__cl_reqHeaders).length ? xhr.__cl_reqHeaders : undefined), responseBody: responseBody, responseHeaders: responseHeaders }
        });
      });
    } catch (e) {}
    return origXhrSend.apply(this, arguments);
  };
})();
