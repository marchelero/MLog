#!/usr/bin/env node
'use strict';
/*
 * mlog-run: run any command with the MLog hook preloaded.
 * Usage: mlog-run [--project <dir>] [--tool <label>] -- <command> [args...]
 *        mlog-run -- node app.js
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const argv = process.argv.slice(2);
const fsx = require('fs');
const osx = require('os');
if (argv[0] === 'tail') {
  const home = process.env.MLOG_HOME || path.join(osx.homedir(), '.mlog');
  const dir = path.join(home, 'projects');
  const opts = { project: '', level: '', file: '', request: '', lines: 50, follow: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--follow' || a === '-f') opts.follow = true;
    else if (a === '--project' && argv[i + 1]) opts.project = argv[++i];
    else if (a === '--level' && argv[i + 1]) opts.level = argv[++i];
    else if (a === '--file' && argv[i + 1]) opts.file = argv[++i];
    else if (a === '--request' && argv[i + 1]) opts.request = argv[++i];
    else if (a === '--lines' && argv[i + 1]) opts.lines = Math.max(1, parseInt(argv[++i], 10) || 50);
  }
  const C = { reset: '\x1b[0m', dim: '\x1b[90m', cyan: '\x1b[96m', red: '\x1b[91m', yellow: '\x1b[93m', magenta: '\x1b[95m', green: '\x1b[92m' };
  function colorFor(e) {
    if (e.kind === 'error' || e.level === 'error') return C.red;
    if (e.level === 'warn') return C.yellow;
    if (e.category === 'network' || e.category === 'request') return C.magenta;
    if (e.category === 'performance') return C.green;
    return C.cyan;
  }
  function fmt(e) {
    const loc = e.file ? path.basename(e.file) + ':' + (e.line || '?') : '';
    const t = new Date(e.ts).toISOString().slice(11, 23);
    const extra = (e.requestId ? ' req=' + e.requestId : '') + (e.testName ? ' test=' + e.testName : '');
    return C.dim + '[' + t + ']' + C.reset + ' ' + colorFor(e) + '[' + (e.kind === 'error' ? 'error' : e.level) + ']' + C.reset + ' ' + C.dim + loc + C.reset + '  ' + colorFor(e) + (e.text || e.message || '') + C.reset + C.dim + extra + C.reset;
  }
  function match(e) {
    if (opts.project && !String(e.project || '').toLowerCase().includes(opts.project.toLowerCase())) return false;
    if (opts.level && e.level !== opts.level && !(opts.level === 'error' && e.kind === 'error')) return false;
    if (opts.file && !String(e.file || '').toLowerCase().includes(opts.file.toLowerCase())) return false;
    if (opts.request && !String(e.requestId || '').toLowerCase().includes(opts.request.toLowerCase())) return false;
    return true;
  }
  const offsets = new Map();
  function scan(isInitial) {
    let files = [];
    try { files = fsx.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch (_) { return []; }
    const all = [];
    for (const f of files) {
      const full = path.join(dir, f);
      let stat;
      try { stat = fsx.statSync(full); } catch (_) { continue; }
      let off = offsets.get(full);
      if (off === undefined) off = isInitial ? Math.max(0, stat.size - 512 * 1024) : 0;
      if (stat.size < off) off = 0;
      if (stat.size === off) continue;
      let chunk = '';
      try {
        const fd = fsx.openSync(full, 'r');
        try {
          const len = Math.min(stat.size - off, 4 * 1024 * 1024);
          const buf = Buffer.alloc(len);
          fsx.readSync(fd, buf, 0, len, off);
          chunk = buf.toString('utf8');
          off += len;
        } finally { fsx.closeSync(fd); }
      } catch (_) { continue; }
      offsets.set(full, off);
      for (const line of chunk.split('\n')) {
        const t = line.trim();
        if (!t) continue;
        try {
          const e = JSON.parse(t);
          if (e && e.ts && match(e)) all.push(e);
        } catch (_) {}
      }
    }
    all.sort((a, b) => a.ts - b.ts);
    return all;
  }
  const initial = scan(true).slice(-opts.lines);
  for (const e of initial) process.stdout.write(fmt(e) + '\n');
  if (opts.follow) {
    setInterval(() => {
      for (const e of scan(false)) process.stdout.write(fmt(e) + '\n');
    }, 600);
  } else {
    process.exit(0);
  }
}

if (argv[0] === 'install' || argv[0] === 'update' || argv[0] === 'uninstall') {
  const { spawnSync } = require('child_process');
  const repoRoot = path.resolve(__dirname, '..', '..');
  const home = process.env.MLOG_HOME || process.env.MLOG_HOME || path.join(osx.homedir(), '.mlog');
  const binDir = path.join(home, 'bin');
  const opts = { vsix: '', editor: 'code', force: false };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--vsix' && argv[i + 1]) opts.vsix = path.resolve(argv[++i]);
    else if (argv[i] === '--editor' && argv[i + 1]) opts.editor = argv[++i];
  }
  const wrappers = ['mlog', 'mlog-run', 'mlog', 'mlog-run'];
  if (argv[0] === 'install') {
    fsx.mkdirSync(binDir, { recursive: true, mode: 0o700 });
    const cliTarget = path.join(binDir, 'cli.cjs');
    const hookTarget = path.join(binDir, 'hook.cjs');
    const runtimeDir = path.join(repoRoot, 'packages', 'runtime');
    fsx.copyFileSync(path.join(runtimeDir, 'cli.cjs'), cliTarget);
    fsx.copyFileSync(path.join(runtimeDir, 'hook.cjs'), hookTarget);
    try { fsx.chmodSync(binDir, 0o700); fsx.chmodSync(cliTarget, 0o700); fsx.chmodSync(hookTarget, 0o600); } catch (_) {}
    const script = '#!/bin/sh\nexec node "' + cliTarget.replace(/"/g, '\\"') + '" "$@"\n';
    for (const w of wrappers) {
      const f = path.join(binDir, w);
      fsx.writeFileSync(f, script);
      try { fsx.chmodSync(f, 0o755); } catch (_) {}
    }
    let vsix = opts.vsix;
    if (!vsix) {
      const dist = path.join(repoRoot, 'dist');
      if (fsx.existsSync(dist)) {
        const files = fsx.readdirSync(dist).filter((f) => f.endsWith('.vsix')).sort();
        if (files.length) vsix = path.join(dist, files[files.length - 1]);
      }
    }
    let installed = false;
    if (vsix && fsx.existsSync(vsix)) {
      const r = spawnSync(opts.editor, ['--install-extension', vsix, '--force'], { stdio: 'inherit' });
      installed = r.status === 0;
    }
    process.stdout.write(`MLog bin instalado en ${binDir} (${wrappers.join(', ')})\n`);
    if (installed) process.stdout.write(`Extensión instalada con ${opts.editor}: ${vsix}\n`);
    else process.stdout.write('Extensión no instalada automáticamente. Usa: code --install-extension dist/mlog-*.vsix\nAgrega ' + binDir + ' a tu PATH.\n');
    process.exit(installed || !vsix ? 0 : 1);
  }
  if (argv[0] === 'update') {
    if (!fsx.existsSync(path.join(repoRoot, '.git'))) {
      process.stderr.write('MLog update: no se encontró repositorio git en ' + repoRoot + '\n');
      process.exit(2);
    }
    let r = spawnSync('git', ['-C', repoRoot, 'pull', '--ff-only'], { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status || 1);
    r = spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: repoRoot, stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status || 1);
    r = spawnSync('npm', ['run', 'package'], { cwd: repoRoot, stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status || 1);
    const dist = path.join(repoRoot, 'dist');
    const files = fsx.existsSync(dist) ? fsx.readdirSync(dist).filter((f) => f.endsWith('.vsix')).sort() : [];
    const vsix = files.length ? path.join(dist, files[files.length - 1]) : '';
    if (vsix) spawnSync(opts.editor, ['--install-extension', vsix, '--force'], { stdio: 'inherit' });
    process.stdout.write('MLog actualizado.\n');
    process.exit(0);
  }
  if (argv[0] === 'uninstall') {
    let removed = 0;
    for (const w of [...wrappers, 'cli.cjs', 'hook.cjs']) {
      try { fsx.unlinkSync(path.join(binDir, w)); removed++; } catch (_) {}
    }
    if (argv.includes('--extension')) {
      spawnSync(opts.editor, ['--uninstall-extension', 'local.mlog'], { stdio: 'inherit' });
    }
    process.stdout.write(`MLog: ${removed} archivo(s) de CLI eliminados de ${binDir}. Logs conservados en ${home}.${argv.includes('--extension') ? ' Extensión desinstalada.' : ' Usa --extension para desinstalar la extensión.'}\n`);
    process.exit(0);
  }
}

if (argv[0] === 'doctor') {
  const crypto = require('crypto');
  const home = process.env.MLOG_HOME || process.env.MLOG_HOME || path.join(osx.homedir(), '.mlog');
  const results = [];
  const add = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
  add('Node >= 18', Number(process.versions.node.split('.')[0]) >= 18, process.versions.node);
  const repoHook = path.resolve(__dirname, 'hook.cjs');
  const homeHook = path.join(home, 'hook.cjs');
  add('Hook presente', fsx.existsSync(repoHook) || fsx.existsSync(homeHook), fsx.existsSync(repoHook) ? repoHook : homeHook);
  let homeMode = 0;
  try { homeMode = fsx.existsSync(home) ? fsx.statSync(home).mode & 0o777 : 0; } catch (_) {}
  add('Permisos ~/.mlog (700)', !fsx.existsSync(home) || homeMode === 0o700, fsx.existsSync(home) ? homeMode.toString(8) : 'no existe aún');
  const chrome = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'].find((p) => fsx.existsSync(p)) || process.env.CHROME_PATH || '';
  add('Chrome/Chromium (CDP)', !!chrome, chrome || 'no encontrado (opcional)');
  const checked = ['~/.vscode/extensions', '~/.antigravity-ide/extensions', '~/.antigravity/extensions', '~/.cursor/extensions'].map((p) => p.replace('~', osx.homedir()));
  const foundExt = checked.filter((d) => fsx.existsSync(d) && fsx.readdirSync(d).some((f) => f.startsWith('local.mlog-'))).map((d) => path.basename(path.dirname(d)));
  add('Extensión MLog instalada en editor', foundExt.length > 0, foundExt.length ? foundExt.join(', ') : 'no detectada');
  const mcpCfg = path.join(osx.homedir(), '.config', 'opencode', 'opencode.jsonc');
  add('MCP OpenCode configurado', fsx.existsSync(mcpCfg) && /mlog|mlog/i.test(fsx.readFileSync(mcpCfg, 'utf8')), mcpCfg);
  const projectsDir = path.join(home, 'projects');
  const logs = fsx.existsSync(projectsDir) ? fsx.readdirSync(projectsDir).filter((f) => f.endsWith('.jsonl')) : [];
  add('Logs encontrados', true, logs.length + ' proyecto(s) en ' + projectsDir);
  const pluginsDir = path.join(osx.homedir(), '.config', 'opencode', 'plugin');
  add('Plugin OpenCode MLog', fsx.existsSync(path.join(pluginsDir, 'mlog.js')), path.join(pluginsDir, 'mlog.js'));
  for (const r of results) process.stdout.write((r.ok ? 'OK   ' : 'WARN ') + r.name + (r.detail ? ' — ' + r.detail : '') + '\n');
  process.exit(0);
}

if (argv[0] === 'explain') {
  const opts = { project: process.cwd(), json: false };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--project' && argv[i + 1]) opts.project = path.resolve(argv[++i]);
    else if (argv[i] === '--json') opts.json = true;
  }
  const home = process.env.MLOG_HOME || process.env.MLOG_HOME || path.join(osx.homedir(), '.mlog');
  const id = require('crypto').createHash('sha1').update(path.resolve(opts.project)).digest('hex').slice(0, 16);
  const logFile = path.join(home, 'projects', id + '.jsonl');
  if (!fsx.existsSync(logFile)) { process.stderr.write('MLog explain: sin logs para ' + opts.project + '\n'); process.exit(2); }
  const entries = fsx.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  const errors = entries.filter((e) => e.kind === 'error' || e.level === 'error');
  if (!errors.length) { process.stdout.write('MLog explain: no hay errores en los logs.\n'); process.exit(0); }
  const err = errors[errors.length - 1];
  const related = entries.filter((x) => x !== err && ((err.requestId && x.requestId === err.requestId) || (err.traceId && x.traceId === err.traceId) || Math.abs(x.ts - err.ts) <= 5000)).slice(-12);
  let codeFrame = '';
  if (err.file && err.line) { try { const lines = fsx.readFileSync(err.file, 'utf8').split(/\r?\n/); const from = Math.max(0, err.line - 6); const to = Math.min(lines.length, err.line + 5); codeFrame = lines.slice(from, to).map((l, i) => (from + i + 1 === err.line ? '> ' : '  ') + String(from + i + 1).padStart(4) + ' | ' + l).join('\n'); } catch (_) {} }
  const endpoint = process.env.MLOG_AI_ENDPOINT || '';
  const key = process.env.MLOG_AI_KEY || '';
  const model = process.env.MLOG_AI_MODEL || 'gpt-4o-mini';
  if (!endpoint) { process.stderr.write('MLog explain: define MLOG_AI_ENDPOINT (y opcionalmente MLOG_AI_KEY/MLOG_AI_MODEL) para usar el LLM.\n'); process.exit(2); }
  const url = /\/chat\/completions$/.test(endpoint) ? endpoint : endpoint.replace(/\/$/, '') + '/chat/completions';
  const prompt = 'Investiga este error de runtime. Devuelve: 1) causa probable, 2) fix sugerido (código si aplica), 3) test de reproducción.\n\nError: ' + (err.text || err.message) + '\nUbicación: ' + (err.file || '?') + ':' + (err.line || '?') + '\n\nStack:\n' + String(err.stack || '').slice(0, 3000) + '\n\nCódigo:\n' + codeFrame + '\n\nLogs relacionados:\n' + related.map((e) => '[' + e.level + '] ' + (e.text || e.message || '')).join('\n');
  fetch(url, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, key ? { authorization: 'Bearer ' + key } : {}), body: JSON.stringify({ model, messages: [{ role: 'system', content: 'Eres un asistente experto en debugging Node/JS.' }, { role: 'user', content: prompt }] }), signal: AbortSignal.timeout(30000) })
    .then((r) => r.json())
    .then((j) => {
      const text = j && j.choices && j.choices[0] && j.choices[0].message ? j.choices[0].message.content : JSON.stringify(j);
      if (opts.json) process.stdout.write(JSON.stringify({ error: err.text || err.message, file: err.file, line: err.line, explanation: text }, null, 2) + '\n');
      else process.stdout.write('MLog explain (' + model + ')\n\n' + text + '\n');
      process.exit(0);
    })
    .catch((e) => { process.stderr.write('MLog explain: fallo LLM: ' + e.message + '\n'); process.exit(1); });
}

if (argv[0] === 'watch') {
  const crypto = require('crypto');
  const opts = { project: process.cwd(), interval: 500, check: false };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--project' && argv[i + 1]) opts.project = path.resolve(argv[++i]);
    else if (argv[i] === '--interval' && argv[i + 1]) opts.interval = Math.max(100, Number(argv[++i]) || 500);
    else if (argv[i] === '--check') opts.check = true;
  }
  const home = process.env.MLOG_HOME || process.env.MLOG_HOME || path.join(osx.homedir(), '.mlog');
  const id = crypto.createHash('sha1').update(path.resolve(opts.project)).digest('hex').slice(0, 16);
  const logFile = path.join(home, 'projects', id + '.jsonl');
  const C = { reset: '\x1b[0m', cyan: '\x1b[96m', red: '\x1b[91m', yellow: '\x1b[93m', magenta: '\x1b[95m', dim: '\x1b[90m' };
  let offset = fsx.existsSync(logFile) ? fsx.statSync(logFile).size : 0;
  if (fsx.existsSync(logFile)) {
    const initial = fsx.readFileSync(logFile, 'utf8').trim().split('\n').slice(-10);
    process.stdout.write(C.dim + 'MLog watch — ' + logFile + ' (últimas ' + initial.length + '; Ctrl+C para salir)' + C.reset + '\n');
  } else process.stdout.write(C.dim + 'MLog watch — esperando logs en ' + logFile + C.reset + '\n');
  const printLine = (line) => {
    try {
      const e = JSON.parse(line);
      const col = e.kind === 'error' || e.level === 'error' ? C.red : e.level === 'warn' ? C.yellow : (e.category === 'network' || e.category === 'db' || e.category === 'request') ? C.magenta : C.cyan;
      const loc = (e.file ? String(e.file).split('/').slice(-2).join('/') + ':' + (e.line || '') : '');
      process.stdout.write(col + '[' + e.level + '] ' + loc + ' ' + (e.text || e.message || '') + C.reset + '\n');
    } catch (_) {}
  };
  let lastCheck = 0;
  const timer = setInterval(() => {
    try {
      if (!fsx.existsSync(logFile)) return;
      const size = fsx.statSync(logFile).size;
      if (size < offset) offset = 0;
      if (size === offset) return;
      const fd = fsx.openSync(logFile, 'r');
      const buf = Buffer.alloc(size - offset);
      fsx.readSync(fd, buf, 0, buf.length, offset);
      fsx.closeSync(fd);
      offset = size;
      const lines = buf.toString('utf8').split('\n').filter(Boolean);
      for (const l of lines) printLine(l);
      if (opts.check && Date.now() - lastCheck > 1500) { lastCheck = Date.now(); const r = spawnSync(process.execPath, [__filename, 'check', '--project', opts.project], { encoding: 'utf8' }); if (r.stdout) process.stdout.write(C.dim + r.stdout + C.reset); }
    } catch (_) {}
  }, opts.interval);
  process.on('SIGINT', () => { clearInterval(timer); process.exit(0); });
  return;
}

if (argv[0] === 'check') {
  const crypto = require('crypto');
  const home = process.env.MLOG_HOME || path.join(osx.homedir(), '.mlog');
  const opts = { project: process.cwd(), since: '0', baseline: '', updateBaseline: '', bundle: '', json: false, maxErrors: 0, patterns: '' };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--project' && argv[i + 1]) opts.project = path.resolve(argv[++i]);
    else if (a === '--since' && argv[i + 1]) opts.since = argv[++i];
    else if (a === '--baseline' && argv[i + 1]) opts.baseline = path.resolve(argv[++i]);
    else if (a === '--update-baseline' && argv[i + 1]) opts.updateBaseline = path.resolve(argv[++i]);
    else if (a === '--bundle' && argv[i + 1]) opts.bundle = path.resolve(argv[++i]);
    else if (a === '--patterns' && argv[i + 1]) opts.patterns = argv[++i];
    else if (a === '--max-errors' && argv[i + 1]) opts.maxErrors = Number(argv[++i]) || 0;
    else if (a === '--json') opts.json = true;
  }
  const id = crypto.createHash('sha1').update(path.resolve(opts.project)).digest('hex').slice(0, 16);
  const logFile = path.join(home, 'projects', id + '.jsonl');
  let entries = [];
  if (fsx.existsSync(logFile)) {
    entries = fsx
      .readFileSync(logFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } })
      .filter(Boolean);
  }
  if (opts.since && opts.since !== '0') {
    const m = /^(\d+)([smhd])$/i.exec(opts.since);
    if (m) {
      const mult = m[2].toLowerCase() === 'h' ? 3600000 : m[2].toLowerCase() === 'd' ? 86400000 : m[2].toLowerCase() === 'm' ? 60000 : 1000;
      const cutoff = Date.now() - Number(m[1]) * mult;
      entries = entries.filter((e) => e.ts >= cutoff);
    }
  }
  const norm = (e) => {
    const msg = String(e.message || e.text || 'error');
    return msg.replace(/'[^']*'/g, "'…'").replace(/"[^"]*"/g, '"…"').replace(/\b\d+\b/g, 'N').replace(/0x[0-9a-f]+/gi, '0x…').slice(0, 200);
  };
  const fp = (e) => crypto.createHash('sha1').update((e.level === 'error' ? 'err|' : e.level + '|') + norm(e) + '|' + (e.file || '') + ':' + (e.line || '')).digest('hex').slice(0, 16);
  const errors = entries.filter((e) => e.kind === 'error' || e.level === 'error');
  let baseline = { fingerprints: {} };
  if (opts.baseline && fsx.existsSync(opts.baseline)) {
    try { baseline = JSON.parse(fsx.readFileSync(opts.baseline, 'utf8')); } catch (_) {}
  }
  baseline.fingerprints = baseline.fingerprints || {};
  let newErrors = baseline && opts.baseline ? [] : errors;
  if (opts.baseline) newErrors = errors.filter((e) => !baseline.fingerprints[fp(e)]);
  const patternMatches = [];
  if (opts.patterns) {
    const pats = opts.patterns.split(',').map((x) => x.trim()).filter(Boolean);
    for (const e of entries) {
      const hay = (e.text || '') + ' ' + (e.stack || '') + ' ' + (e.message || '');
      for (const p of pats) {
        try { if (new RegExp(p, 'i').test(hay)) patternMatches.push({ pattern: p, entry: e }); } catch (_) {}
      }
    }
  }
  if (opts.updateBaseline) {
    const all = Object.assign({}, baseline.fingerprints);
    for (const e of errors) all[fp(e)] = (all[fp(e)] || 0) + 1;
    fsx.writeFileSync(opts.updateBaseline, JSON.stringify({ updatedAt: new Date().toISOString(), fingerprints: all }, null, 2));
  }
  if (opts.bundle) {
    const esc = (x) => String(x == null ? '' : x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const rows = entries.map((e) => `<tr class="${e.kind === 'error' || e.level === 'error' ? 'err' : e.level === 'warn' ? 'warn' : ''}"><td>${new Date(e.ts).toISOString()}</td><td>${esc(e.level)}${e.category ? ' · ' + esc(e.category) : ''}</td><td>${esc((e.file || '').replace(opts.project + '/', ''))}:${e.line || '?'}</td><td><pre>${esc(e.text || e.message || '')}</pre>${e.stack ? '<details><summary>stack</summary><pre>' + esc(e.stack) + '</pre></details>' : ''}</td></tr>`).join('\n');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>MLog Report</title><style>body{font-family:system-ui,sans-serif;background:#1e1e1e;color:#ddd;margin:20px}table{border-collapse:collapse;width:100%;font-size:13px}td,th{border-bottom:1px solid #333;padding:6px;vertical-align:top}pre{margin:0;white-space:pre-wrap;font-family:monospace}.err td{color:#f48771}.warn td{color:#cca700}.ok{color:#4FC3F7}</style></head><body><h1>MLog Report</h1><p>Proyecto: ${esc(opts.project)} · entradas: ${entries.length} · errores: ${errors.length} · nuevos: ${newErrors.length}</p><table><thead><tr><th>Hora</th><th>Nivel</th><th>Ubicación</th><th>Mensaje</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
    fsx.mkdirSync(path.dirname(opts.bundle), { recursive: true });
    fsx.writeFileSync(opts.bundle, html);
  }
  const failed = newErrors.length > 0 || (opts.maxErrors > 0 && errors.length > opts.maxErrors) || patternMatches.length > 0;
  const result = {
    project: opts.project,
    entries: entries.length,
    errors: errors.length,
    newErrors: newErrors.length,
    patterns: patternMatches.map((m) => ({ pattern: m.pattern, text: m.entry.text })),
    failed,
    baseline: opts.baseline || null,
    bundle: opts.bundle || null,
    groups: Object.entries(
      errors.reduce((acc, e) => { const k = norm(e); acc[k] = (acc[k] || 0) + 1; return acc; }, {})
    ).map(([k, count]) => ({ message: k, count }))
  };
  if (opts.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else {
    process.stdout.write(`MLog check — ${opts.project}\n`);
    process.stdout.write(`  entradas: ${result.entries} · errores: ${result.errors} · nuevos: ${result.newErrors}${opts.baseline ? ' (vs baseline)' : ''}\n`);
    for (const g of result.groups.slice(0, 20)) process.stdout.write(`  ${g.count}× ${g.message}\n`);
    for (const m of patternMatches) process.stdout.write(`  patrón /${m.pattern}/: ${m.text}\n`);
    if (opts.bundle) process.stdout.write(`  bundle: ${opts.bundle}\n`);
    if (opts.updateBaseline) process.stdout.write(`  baseline actualizada: ${opts.updateBaseline}\n`);
    process.stdout.write(result.failed ? (process.env.GITHUB_ACTIONS ? '::error::MLog check failed\n' : 'MLog check: FAIL\n') : 'MLog check: OK\n');
  }
  process.exit(result.failed ? 1 : 0);
}

let project = process.cwd();
let tool = 'node';
const rawIndex = argv.indexOf('--');
const hasDelimiter = rawIndex !== -1;
const optEnd = hasDelimiter ? rawIndex : argv.length;

for (let i = 0; i < optEnd; i++) {
  if (argv[i] === '--project' && argv[i + 1]) {
    project = path.resolve(argv[++i]);
  } else if (argv[i] === '--tool' && argv[i + 1]) {
    tool = argv[++i];
  }
}

// Without "--", treat all args as the command: mlog-run node app.js
const args = hasDelimiter ? argv.slice(rawIndex + 1) : argv;
if (!args.length) {
  process.stderr.write('Usage: mlog-run [--project <dir>] [--tool <label>] -- <command> [args...]\n');
  process.exit(2);
}

const hookCandidates = [
  path.join(__dirname, 'hook.cjs'),
  path.join(__dirname, '..', 'hook.cjs'),
  path.join(osx.homedir(), '.mlog', 'hook.cjs'),
  path.join(osx.homedir(), '.mlog', 'hook.cjs')
];
const hook = hookCandidates.find((p) => fs.existsSync(p));
if (!hook) {
  process.stderr.write('MLog hook not found. Looked in: ' + hookCandidates.join(', ') + '\n');
  process.exit(2);
}

const prevOptions = process.env.NODE_OPTIONS || '';
const requireFlag = '--require "' + hook.replace(/"/g, '\\"') + '"';
const child = spawn(args[0], args.slice(1), {
  stdio: 'inherit',
  env: Object.assign({}, process.env, {
    NODE_OPTIONS: prevOptions ? prevOptions + ' ' + requireFlag : requireFlag,
    MLOG_PROJECT: project,
    MLOG_TOOL: tool
  })
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try {
      child.kill(sig);
    } catch (_) {}
  });
}

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code === null ? 1 : code);
});
child.on('error', (err) => {
  process.stderr.write('mlog-run: failed to start command: ' + err.message + '\n');
  process.exit(127);
});
