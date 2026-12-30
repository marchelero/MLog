import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as cp from 'child_process';
import { homeDir, LogEntry, LogStore } from './logStore';
import { DecorationManager, prettyJsonForEntry } from './decorations';
import { LogViewerPanel } from './logViewer';
import { OutputSummary } from './outputSummary';
import { CoverageManager, coverageDir } from './coverage';
import { addOrReplaceLogpoint, loadLogpoints, Logpoint, LogpointType, logpointsForFile, newId, removeLogpointById as removeLogpointByIdFromStore, saveLogpoints } from './logpoints';
import { findFunctionSites, insertAutoLog, removeAutoLogs, AUTO_LOG_MARKER } from './autolog';
import { registerChatParticipant } from './chat';
import { syncVscodeBreakpoints } from './vscodeBreakpoints';

let store: LogStore | undefined;

function hookPath(context: vscode.ExtensionContext): string {
  return path.join(context.extensionPath, 'dist', 'hook.cjs');
}

function homeBinDir(): string {
  return path.join(homeDir(), 'bin');
}

function installCli(context: vscode.ExtensionContext): string[] {
  const bin = homeBinDir();
  fs.mkdirSync(bin, { recursive: true });
  const src = path.join(context.extensionPath, 'dist', 'cli.cjs');
  const target = path.join(bin, 'cli.cjs');
  fs.copyFileSync(src, target);
  try {
    const hookSrc = path.join(context.extensionPath, 'dist', 'hook.cjs');
    if (fs.existsSync(hookSrc)) {
      fs.copyFileSync(hookSrc, path.join(bin, 'hook.cjs'));
      fs.chmodSync(path.join(bin, 'hook.cjs'), 0o600);
    }
  } catch {}
  try { fs.chmodSync(bin, 0o700); fs.chmodSync(target, 0o600); } catch {}
  const script = '#!/bin/sh\nexec node "' + target.replace(/"/g, '\\"') + '" "$@"\n';
  const written: string[] = [];
  for (const name of ['mlog', 'mlog-run', 'console-lens', 'console-lens-run']) {
    const p = path.join(bin, name);
    fs.writeFileSync(p, script);
    fs.chmodSync(p, 0o755);
    written.push(p);
  }
  return written;
}


function loadProjectConfig(): any {
  try {
    const folders = vscode.workspace.workspaceFolders || [];
    if (!folders.length) return {};
    const file = path.join(folders[0].uri.fsPath, '.mlog.json');
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function applyTerminalEnv(context: vscode.ExtensionContext): void {
  const cfg = vscode.workspace.getConfiguration('consoleLens');
  const enabled = cfg.get<boolean>('autoInjectTerminalEnv', true);
  const collection = context.environmentVariableCollection;
  if (!enabled) {
    collection.description = 'MLog hook (disabled)';
    collection.clear();
    return;
  }
  const hp = hookPath(context);
  const captureNetwork = cfg.get<boolean>('captureNetwork', true);
  const coverageEnabled = cfg.get<boolean>('coverageEnabled', true);
  collection.description = 'MLog runtime hook';
  collection.persistent = true;
  collection.replace('CONSOLE_LENS', '1');
  collection.replace('MLOG', '1');
  collection.replace('MLOG_HOME', homeDir());
  collection.replace('CONSOLE_LENS_NETWORK', captureNetwork ? '1' : '0');
  const folders = vscode.workspace.workspaceFolders || [];
  if (folders.length === 1) {
    collection.replace('CONSOLE_LENS_PROJECT', folders[0].uri.fsPath);
    collection.replace('MLOG_PROJECT', folders[0].uri.fsPath);
  } else {
    try {
      (collection as any).delete?.('CONSOLE_LENS_PROJECT');
    } catch {}
  }
  if (coverageEnabled) {
    try {
      fs.mkdirSync(coverageDir(), { recursive: true });
    } catch {}
    collection.replace('NODE_V8_COVERAGE', coverageDir());
  } else {
    try {
      (collection as any).delete?.('NODE_V8_COVERAGE');
    } catch {}
  }
  const installBin = cfg.get<boolean>('installBinToPath', false);
  if (installBin) {
    try {
      collection.prepend('PATH', path.join(homeBinDir(), ''));
    } catch {}
  }
  const ignoreFiles = cfg.get<string[]>('ignoreFiles', []);
  const ignoreLevels = cfg.get<string[]>('ignoreLevels', []);
  const pc = loadProjectConfig();
  const pcArr = (k: string, fallback: any[]) => (Array.isArray(pc[k]) ? pc[k] : fallback);
  const hookConfig = {
    ignoreFiles: pc.ignoreFiles !== undefined ? pc.ignoreFiles : Array.isArray(ignoreFiles) ? ignoreFiles : [],
    ignoreLevels: pc.ignoreLevels !== undefined ? pc.ignoreLevels : Array.isArray(ignoreLevels) ? ignoreLevels : [],
    maxTextLength: pc.maxTextLength !== undefined ? pc.maxTextLength : cfg.get<number>('maxTextLength', 60000),
    maxStringLength: pc.maxStringLength !== undefined ? pc.maxStringLength : cfg.get<number>('maxStringLength', 10000),
    maxLogBytes: Math.max(1, pc.maxLogMB !== undefined ? Number(pc.maxLogMB) : cfg.get<number>('maxLogMB', 50)) * 1024 * 1024,
    redact: pc.redact !== undefined ? !!pc.redact : cfg.get<boolean>('redact', true),
    redactEmails: pc.redactEmails !== undefined ? !!pc.redactEmails : cfg.get<boolean>('redactEmails', true),
    redactPatterns: pcArr('redactPatterns', []),
    redactKeys: pcArr('redactKeys', []),
    sampleRate: pc.sampleRate !== undefined ? pc.sampleRate : cfg.get<number>('sampleRate', 1),
    maxPerSecond: pc.maxPerSecond !== undefined ? pc.maxPerSecond : cfg.get<number>('maxPerSecond', 0)
  };
  const cfgJson = JSON.stringify(hookConfig);
  collection.replace('CONSOLE_LENS_CONFIG', cfgJson);
  collection.replace('MLOG_CONFIG', cfgJson);
  const dbEnv = pc.captureDb !== undefined ? (pc.captureDb ? '1' : '0') : cfg.get<boolean>('captureDb', true) ? '1' : '0';
  collection.replace('CONSOLE_LENS_DB', dbEnv);
  collection.replace('MLOG_DB', dbEnv);
  collection.replace('CONSOLE_LENS_REQUESTS', cfg.get<boolean>('requestCorrelation', true) ? '1' : '0');
  const cdpEnabled = cfg.get<boolean>('cdpAutoDetect', false);
  collection.replace('CONSOLE_LENS_CDP', cdpEnabled ? String(cfg.get<number>('cdpPort', 9222)) : '0');
  collection.replace('MLOG_CDP', cdpEnabled ? String(cfg.get<number>('cdpPort', 9222)) : '0');
  collection.replace('CONSOLE_LENS_BIND_HOST', cfg.get<string>('browserBindHost', '127.0.0.1'));
  collection.replace('CONSOLE_LENS_PUBLIC_HOST', cfg.get<string>('browserPublicHost', '127.0.0.1'));
  const allowedHosts = cfg.get<string[]>('allowedHosts', []);
  collection.replace('CONSOLE_LENS_ALLOWED_HOSTS', (Array.isArray(allowedHosts) ? allowedHosts : []).join(','));
  collection.replace('CONSOLE_LENS_LOGPOINTS', cfg.get<boolean>('logpointsEnabled', true) ? '1' : '0');
  collection.replace('CONSOLE_LENS_SVELTE_INSPECT', cfg.get<boolean>('svelteInspect', true) ? '1' : '0');
  const existing = process.env.NODE_OPTIONS || '';
  const req = `--require "${hp.replace(/"/g, '\\"')}"`;
  const parts: string[] = [];
  if (!existing.includes(hp)) parts.push(req);
  if (!existing.includes('--enable-source-maps')) parts.push('--enable-source-maps');
  const next = parts.length ? (existing ? existing + ' ' + parts.join(' ') : parts.join(' ')) : existing;
  collection.replace('NODE_OPTIONS', next);
}

function entryLine(e: LogEntry): string {
  let file = e.file || '';
  if (file && e.project && file.startsWith(e.project)) {
    const rel = path.relative(e.project, file);
    if (!rel.startsWith('..')) file = rel;
  }
  const loc = file ? `${file}:${e.line ?? '?'}` : '<unknown>';
  return `[${new Date(e.ts).toISOString()}] [${e.kind === 'error' ? 'error' : e.level}] ${loc}  ${e.text ?? e.message ?? ''}`;
}

function formatEntries(entries: LogEntry[], withStack = false): string {
  if (!entries.length) return 'No hay entradas de MLog para este workspace.';
  return entries
    .map((e) => entryLine(e) + (withStack && e.stack ? '\n' + e.stack : ''))
    .join('\n');
}

function escapeHtmlBasic(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function runKeyOf(e: LogEntry): string {
  return (e as any).sessionId || (e.pid != null ? 'pid:' + e.pid : 'none');
}

function groupRuns(entries: LogEntry[]): { key: string; entries: LogEntry[]; first: number; last: number }[] {
  const map = new Map<string, { key: string; entries: LogEntry[]; first: number; last: number }>();
  for (const e of entries) {
    const k = runKeyOf(e);
    let r = map.get(k);
    if (!r) {
      r = { key: k, entries: [], first: e.ts, last: e.ts };
      map.set(k, r);
    }
    r.entries.push(e);
    r.first = Math.min(r.first, e.ts);
    r.last = Math.max(r.last, e.ts);
  }
  return [...map.values()].sort((a, b) => a.last - b.last);
}

function errorSignature(e: LogEntry): string {
  const text = (e.message ?? e.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 180);
  return `${e.level}|${e.file || ''}:${e.line || ''}|${text}`;
}

function buildRunDiffReport(entries: LogEntry[]): { text: string; newErrors: number; fixedErrors: number; runs: number } {
  const runs = groupRuns(entries);
  if (runs.length < 2) {
    return { text: 'MLog: se necesitan al menos 2 ejecuciones (sesiones) para comparar. Runs encontrados: ' + runs.length, newErrors: 0, fixedErrors: 0, runs: runs.length };
  }
  const prev = runs[runs.length - 2];
  const cur = runs[runs.length - 1];
  const errs = (r: { entries: LogEntry[] }) => r.entries.filter((e) => e.kind === 'error' || e.level === 'error');
  const prevErr = new Map<string, LogEntry>();
  for (const e of errs(prev)) prevErr.set(errorSignature(e), e);
  const curErr = new Map<string, LogEntry>();
  for (const e of errs(cur)) curErr.set(errorSignature(e), e);
  const newErrs = [...curErr.values()].filter((e) => !prevErr.has(errorSignature(e)));
  const fixedErrs = [...prevErr.values()].filter((e) => !curErr.has(errorSignature(e)));
  const netCount = (r: { entries: LogEntry[] }) => r.entries.filter((e) => e.category === 'network').length;
  const timeEntries = (r: { entries: LogEntry[] }) => r.entries.filter((e) => e.level === 'time' && typeof (e as any).durationMs === 'number');
  const avgTime = (r: { entries: LogEntry[] }) => {
    const t = timeEntries(r);
    return t.length ? t.reduce((a, e) => a + Number((e as any).durationMs || 0), 0) / t.length : null;
  };
  const lines: string[] = [];
  lines.push('MLog — comparación de runs');
  lines.push('Run anterior: ' + prev.key + ' · ' + prev.entries.length + ' entradas · ' + new Date(prev.last).toISOString());
  lines.push('Run actual:   ' + cur.key + ' · ' + cur.entries.length + ' entradas · ' + new Date(cur.last).toISOString());
  lines.push('');
  lines.push('Logs: ' + prev.entries.length + ' → ' + cur.entries.length + ' (' + (cur.entries.length - prev.entries.length >= 0 ? '+' : '') + (cur.entries.length - prev.entries.length) + ')');
  lines.push('Errores: ' + prevErr.size + ' → ' + curErr.size + ' · nuevos: ' + newErrs.length + ' · resueltos: ' + fixedErrs.length);
  lines.push('Red: ' + netCount(prev) + ' → ' + netCount(cur) + ' peticiones');
  const pa = avgTime(prev);
  const ca = avgTime(cur);
  if (pa !== null || ca !== null) lines.push('Duración media timepoints: ' + (pa === null ? '—' : pa.toFixed(1) + 'ms') + ' → ' + (ca === null ? '—' : ca.toFixed(1) + 'ms'));
  if (newErrs.length) {
    lines.push('', 'ERRORES NUEVOS:');
    for (const e of newErrs) lines.push('  + ' + entryLine(e));
  }
  if (fixedErrs.length) {
    lines.push('', 'ERRORES RESUELTOS:');
    for (const e of fixedErrs) lines.push('  - ' + entryLine(e));
  }
  const prevTexts = new Set(prev.entries.map((e) => (e.text ?? e.message ?? '').slice(0, 160)));
  const vanished = [...prevTexts].filter((t) => t && !cur.entries.some((e) => (e.text ?? e.message ?? '').slice(0, 160) === t));
  if (vanished.length) {
    lines.push('', 'LOGS QUE YA NO APARECEN (primeros 10):');
    for (const t of vanished.slice(0, 10)) lines.push('  - ' + t);
  }
  return { text: lines.join('\n'), newErrors: newErrs.length, fixedErrors: fixedErrs.length, runs: runs.length };
}

function buildHar(entries: LogEntry[]): any {
  const netEntries = entries.filter((e) => e.category === 'network' && (e as any).network && (e as any).network.url);
  const creator = {
    name: 'MLog',
    version: '0.1.0',
    comment: 'HAR exported from MLog runtime logs'
  };
  const harEntries = netEntries.map((e) => {
    const n = (e as any).network || {};
    let url = String(n.url || '');
    if (url.startsWith('/')) {
      try { url = new URL(url, (e as any).site || 'http://localhost').href; } catch {}
    }
    let host = '';
    let pathName = url;
    try {
      const u = new URL(url, 'http://localhost');
      host = u.host;
      pathName = u.pathname + u.search;
    } catch {}
    const status = Number(n.status) || 0;
    const dur = Number(n.durationMs) || 0;
    const method = String(n.method || 'GET').toUpperCase();
    const request: any = { method, url, httpVersion: 'HTTP/1.1', cookies: [], headers: [], queryString: [], headersSize: -1, bodySize: -1 };
    if (n.requestBody) request.postData = { mimeType: 'application/json', text: String(n.requestBody) };
    const response: any = { status, statusText: '', httpVersion: 'HTTP/1.1', cookies: [], headers: [], content: { size: 0, mimeType: '' }, redirectURL: '', headersSize: -1, bodySize: -1 };
    if (n.responseBody) response.content = { size: String(n.responseBody).length, mimeType: 'text/plain', text: String(n.responseBody) };
    return {
      startedDateTime: new Date(e.ts - dur).toISOString(),
      time: dur,
      request,
      response,
      cache: {},
      timings: { send: 0, wait: dur, receive: 0 },
      serverIPAddress: host.split(':')[0] || '',
      _consoleLens: { level: e.level, tool: e.tool, file: e.file, line: e.line, protocol: n.protocol || 'http', error: n.error || undefined }
    };
  });
  return { log: { version: '1.2', creator, pages: [], entries: harEntries } };
}

function buildBundle(entries: LogEntry[], html: boolean): string {
  const bundle = { generator: 'MLog', version: '1.0', exportedAt: new Date().toISOString(), count: entries.length, entries };
  if (!html) return JSON.stringify(bundle, null, 2);
  const rows = entries
    .map((e) => {
      const pretty = prettyJsonForEntry(e);
      return (
        '<tr class="' + (e.kind === 'error' || e.level === 'error' ? 'err' : e.level === 'warn' ? 'warn' : 'log') + '">' +
        '<td>' + escapeHtmlBasic(new Date(e.ts).toISOString()) + '</td>' +
        '<td>' + escapeHtmlBasic((e.kind === 'error' ? 'error' : e.level) + (e.category ? ' / ' + e.category : '')) + '</td>' +
        '<td>' + escapeHtmlBasic((e.file || '') + (e.line ? ':' + e.line : '')) + '</td>' +
        '<td>' + escapeHtmlBasic(e.text ?? e.message ?? '') +
        (pretty ? '<pre>' + escapeHtmlBasic(pretty) + '</pre>' : '') +
        (e.stack ? '<pre>' + escapeHtmlBasic(e.stack) + '</pre>' : '') +
        '</td></tr>'
      );
    })
    .join('\n');
  return (
    '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>MLog bundle</title><style>' +
    'body{font-family:system-ui,sans-serif;background:#12161c;color:#d6dde6;padding:16px}table{border-collapse:collapse;width:100%;font-size:12px}' +
    'td,th{border-bottom:1px solid #2c3440;padding:6px;vertical-align:top;text-align:left}pre{margin:4px 0;white-space:pre-wrap;color:#4FC3F7}.err td:nth-child(2){color:#f14c4c}.warn td:nth-child(2){color:#cca700}' +
    'td:nth-child(3){font-family:monospace;white-space:nowrap}</style></head><body><h1>MLog — ' + entries.length + ' entradas</h1>' +
    '<p>Exportado ' + escapeHtmlBasic(new Date().toISOString()) + '</p><table><thead><tr><th>Hora</th><th>Nivel</th><th>Ubicación</th><th>Mensaje</th></tr></thead><tbody>' +
    rows +
    '</tbody></table></body></html>'
  );
}

function pruneOldLogFiles(days: number): void {
  if (!(days > 0)) return;
  const dir = path.join(homeDir(), 'projects');
  const cutoff = Date.now() - days * 86400000;
  try {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      try {
        const st = fs.statSync(p);
        if (st.isFile() && st.mtimeMs < cutoff) fs.unlinkSync(p);
      } catch {}
    }
  } catch {}
}

function registerLmTools(context: vscode.ExtensionContext): void {
  const lm: any = (vscode as any).lm;
  if (!lm || typeof lm.registerTool !== 'function') return;
  const LMResult: any = (vscode as any).LanguageModelToolResult;
  const LMText: any = (vscode as any).LanguageModelTextPart;
  if (!LMResult || !LMText) return;

  const makeResult = (text: string) => new LMResult([new LMText(text)]);
  const all = () => (store ? store.workspaceEntries() : []);
  const byFile = (entries: LogEntry[], file?: string) => {
    if (!file) return entries;
    const needle = file.toLowerCase();
    return entries.filter((e) => !!e.file && e.file.toLowerCase().includes(needle));
  };
  const errorsOnly = (entries: LogEntry[]) => entries.filter((e) => e.kind === 'error' || e.level === 'error' || (e as any).category === 'network' && e.level === 'error');

  const definitions: Record<string, { description: string; invoke: (input: any) => vscode.LanguageModelToolResult }> = {
    consoleLens_runtimeErrors: {
      description: 'Get runtime errors captured by MLog',
      invoke: (input) => {
        const limit = Math.min(Math.max(Number(input?.limit) || 10, 1), 100);
        const errs = byFile(errorsOnly(all()), input?.file).slice(-limit);
        return makeResult(formatEntries(errs, true));
      }
    },
    consoleLens_runtimeLogs: {
      description: 'Get runtime console logs captured by MLog',
      invoke: (input) => {
        const limit = Math.min(Math.max(Number(input?.limit) || 50, 1), 500);
        let entries = byFile(all(), input?.file);
        if (input?.level && input.level !== 'all') {
          const lv = String(input.level).toLowerCase();
          entries = entries.filter((e) => e.level === lv || (lv === 'error' && e.kind === 'error'));
        }
        if (input?.search) {
          const q = String(input.search).toLowerCase();
          entries = entries.filter((e) => `${e.text ?? ''} ${e.message ?? ''}`.toLowerCase().includes(q));
        }
        return makeResult(formatEntries(entries.slice(-limit)));
      }
    },
    consoleLens_runtimeLogsByLocation: {
      description: 'Get runtime logs for a specific file and optional line',
      invoke: (input) => {
        const entries = byFile(all(), input?.file);
        const line = input?.line ? Number(input.line) : undefined;
        const filtered = line ? entries.filter((e) => e.line === line) : entries;
        return makeResult(formatEntries(filtered.slice(-100)));
      }
    },
    consoleLens_runtimeLogsAndErrors: {
      description: 'Get both runtime logs and errors captured by MLog',
      invoke: (input) => {
        const limit = Math.min(Math.max(Number(input?.limit) || 100, 1), 500);
        let entries = all();
        if (input?.search) {
          const q = String(input.search).toLowerCase();
          entries = entries.filter((e) => `${e.text ?? ''} ${e.message ?? ''} ${e.file ?? ''}`.toLowerCase().includes(q));
        }
        return makeResult(formatEntries(entries.slice(-limit)));
      }
    },
    consoleLens_runtimeErrorByLocation: {
      description: 'Get runtime errors for a specific file and optional line',
      invoke: (input) => {
        let entries = errorsOnly(byFile(all(), input?.file));
        if (input?.line) entries = entries.filter((e) => e.line === Number(input.line));
        return makeResult(formatEntries(entries.slice(-20), true));
      }
    },
    consoleLens_runtimeErrorById: {
      description: 'Get a runtime error by its timestamp id (or the latest error if omitted)',
      invoke: (input) => {
        const errs = errorsOnly(all());
        if (!errs.length) return makeResult('No hay errores capturados por MLog.');
        let found: LogEntry | undefined;
        if (input?.id !== undefined && input?.id !== null && String(input.id).length) {
          const id = String(input.id);
          found = errs.find((e) => String(e.ts) === id || String(e.ts) === String(Number(id)));
        }
        if (!found) found = errs[errs.length - 1];
        return makeResult(formatEntries([found], true));
      }
    }
  };

  for (const [name, def] of Object.entries(definitions)) {
    try {
      context.subscriptions.push(
        lm.registerTool(name, {
          invoke: async (options: any) => {
            try {
              return def.invoke(options && options.input ? options.input : {});
            } catch (err: any) {
              return makeResult('MLog error: ' + (err && err.message ? err.message : String(err)));
            }
          }
        })
      );
    } catch {}
  }
}


function csvEscape(v: any): string {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportEntries(entries: LogEntry[], format: 'json' | 'csv'): string {
  if (format === 'json') {
    return JSON.stringify(entries.map((e) => ({ ...e, _logFile: undefined })), null, 2);
  }
  const cols = ['ts', 'iso', 'level', 'kind', 'category', 'tool', 'pid', 'file', 'line', 'column', 'text', 'stack', 'network'];
  const rows = entries.map((e) =>
    [
      e.ts,
      new Date(e.ts).toISOString(),
      e.level,
      e.kind,
      e.category || '',
      e.tool || '',
      e.pid || '',
      e.file || '',
      e.line ?? '',
      e.column ?? '',
      e.text ?? e.message ?? '',
      e.stack || '',
      e.network ? JSON.stringify(e.network) : ''
    ]
      .map(csvEscape)
      .join(',')
  );
  return cols.join(',') + '\n' + rows.join('\n');
}

function shareSummary(entries: LogEntry[]): string {
  const errors = entries.filter((e) => e.kind === 'error' || e.level === 'error');
  const byLevel = new Map<string, number>();
  for (const e of entries) byLevel.set(e.level, (byLevel.get(e.level) || 0) + 1);
  const lines: string[] = [];
  lines.push('# MLog — resumen de sesión');
  lines.push('');
  lines.push(`- Entradas: ${entries.length}`);
  lines.push(`- Errores: ${errors.length}`);
  lines.push(`- Niveles: ${[...byLevel.entries()].map(([k, v]) => `${k}=${v}`).join(', ') || 'ninguno'}`);
  if (entries.length) {
    lines.push(`- Desde: ${new Date(entries[0].ts).toISOString()} · Hasta: ${new Date(entries[entries.length - 1].ts).toISOString()}`);
  }
  const files = new Map<string, number>();
  for (const e of entries) if (e.file) files.set(e.file, (files.get(e.file) || 0) + 1);
  const top = [...files.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (top.length) lines.push('- Archivos: ' + top.map(([f, n]) => `${path.basename(f)} (${n})`).join(', '));
  if (errors.length) {
    lines.push('', '## Últimos errores');
    for (const e of errors.slice(-5).reverse()) {
      lines.push(`- [${new Date(e.ts).toISOString()}] ${path.basename(e.file || '?')}:${e.line ?? '?'} — ${(e.text ?? e.message ?? '').slice(0, 200)}`);
    }
  }
  lines.push('', '## Últimas entradas');
  for (const e of entries.slice(-15)) {
    lines.push(`- ${new Date(e.ts).toLocaleTimeString()} [${e.level}] ${path.basename(e.file || '?')}:${e.line ?? '?'} ${(e.text ?? e.message ?? '').slice(0, 160)}`);
  }
  return lines.join('\n');
}

function findChromeBinary(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
    'brave-browser',
    'microsoft-edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    if (path.isAbsolute(c)) {
      try {
        if (fs.existsSync(c)) return c;
      } catch {}
    } else {
      try {
        const out = cp.execSync('command -v ' + c, { shell: '/bin/sh', stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
        if (out) return out;
      } catch {}
    }
  }
  return null;
}

interface CodeLensRefresh {
  emitter: vscode.EventEmitter<void>;
  refresh: () => void;
}

function registerCodeLenses(context: vscode.ExtensionContext, decorations: DecorationManager): CodeLensRefresh {
  const emitter = new vscode.EventEmitter<void>();
  const refresh = () => emitter.fire();
  const provider: vscode.CodeLensProvider = {
    onDidChangeCodeLenses: emitter.event,
    provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
      const lenses: vscode.CodeLens[] = [];
      try {
        const text = document.getText();
        const file = path.resolve(document.uri.fsPath);
        // Function auto-log lenses
        for (const site of findFunctionSites(text)) {
          if (site.line < 0 || site.line >= document.lineCount) continue;
          const range = new vscode.Range(site.line, 0, site.line, document.lineAt(site.line).text.length);
          const next = site.line + 1 < document.lineCount ? document.lineAt(site.line + 1).text : '';
          const active = next.includes(AUTO_LOG_MARKER);
          if (active) {
            lenses.push(new vscode.CodeLens(range, { title: '$(check) auto-log', tooltip: 'Quitar auto-log de ' + site.name, command: 'consoleLens.removeAutoLog', arguments: [document.uri, site.line] }));
          } else {
            lenses.push(new vscode.CodeLens(range, { title: '$(add) auto-log', tooltip: 'Insertar console.log automático al inicio de ' + site.name, command: 'consoleLens.addAutoLog', arguments: [document.uri, site.line] }));
          }
        }
        // Logpoint lenses
        for (const lp of logpointsForFile(loadLogpoints(), file)) {
          const line = Math.min(Math.max(0, lp.line - 1), Math.max(0, document.lineCount - 1));
          const range = new vscode.Range(line, 0, line, document.lineAt(line).text.length);
          lenses.push(new vscode.CodeLens(range, { title: `$(debug-breakpoint) ${lp.type}point: ${lp.expr}${lp.condition ? ' if ' + lp.condition : ''}`, tooltip: 'Editar logpoint', command: 'consoleLens.editLogpoint', arguments: [lp.id] }));
          lenses.push(new vscode.CodeLens(range, { title: '$(trash)', tooltip: 'Eliminar logpoint', command: 'consoleLens.removeLogpointById', arguments: [lp.id] }));
        }
      } catch {}
      return lenses;
    }
  };
  try {
    const disposable = vscode.languages.registerCodeLensProvider({ scheme: 'file' }, provider);
    context.subscriptions.push(disposable, emitter);
    context.subscriptions.push(new vscode.Disposable(() => { try { decorations.refresh(); } catch {} }));
  } catch {
    // languages API unavailable (mock or old editor)
  }
  return { emitter, refresh };
}

export function activate(context: vscode.ExtensionContext): void {
  store = new LogStore();
  const decorations = new DecorationManager(store);
  const codeLenses = registerCodeLenses(context, decorations);
  const outputSummary = new OutputSummary(store);
  const coverage = new CoverageManager(store);
  context.subscriptions.push(store, decorations, outputSummary, coverage);

  const savedHighlights = context.globalState.get<string[]>('consoleLens.highlights', []);
  LogViewerPanel.highlights = Array.isArray(savedHighlights) ? savedHighlights : [];
  const persistHighlights = () => {
    context.globalState.update('consoleLens.highlights', LogViewerPanel.highlights);
    LogViewerPanel.setHighlights(LogViewerPanel.highlights);
  };

  let lastEntryCount = store!.workspaceEntries().length;
  let autoShowTimer: NodeJS.Timeout | undefined;
  store.onDidChange(() => {
    const count = store!.workspaceEntries().length;
    const cfg = vscode.workspace.getConfiguration('consoleLens');
    if (cfg.get<boolean>('autoShowOutput', false) && count > lastEntryCount) {
      if (autoShowTimer) clearTimeout(autoShowTimer);
      autoShowTimer = setTimeout(() => outputSummary.show(true), 250);
    }
    lastEntryCount = count;
  });

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  status.command = 'consoleLens.statusMenu';
  status.name = 'MLog';
  context.subscriptions.push(status);

  const updateStatus = () => {
    const entries = store!.workspaceEntries();
    const errors = entries.filter((e) => e.kind === 'error' || e.level === 'error').length;
    status.text = `$(console) MLog ${entries.length}${errors ? ` $(error) ${errors}` : ''}`;
    const captureOn = vscode.workspace.getConfiguration('consoleLens').get<boolean>('autoInjectTerminalEnv', true);
    status.tooltip = `MLog · ${captureOn ? 'Captura activa' : 'Captura pausada'} · clic para acciones (estado, viewer, output, limpiar)`;
    status.show();
  };
  context.subscriptions.push(store.onDidChange(updateStatus));

  const statusMenu = async () => {
    const entries = store!.workspaceEntries();
    const errors = entries.filter((e) => e.kind === 'error' || e.level === 'error').length;
    const cfg = vscode.workspace.getConfiguration('consoleLens');
    const captureOn = cfg.get<boolean>('autoInjectTerminalEnv', true);
    const inlineOn = cfg.get<boolean>('showInlineDecorations', true);
    const selectedProject = store!.projectOverride;
    const stateLabel = captureOn ? 'Captura activa' : 'Captura pausada';
    const items: any[] = [
      {
        label: captureOn ? '$(debug-pause) Pausar captura en terminales' : '$(play) Activar captura en terminales',
        description: stateLabel + ' · abre una terminal nueva para aplicar',
        action: 'toggleCapture'
      },
      { label: '$(output) Abrir Log Viewer', description: entries.length + ' entradas · ' + errors + ' errores', action: 'viewer' },
      { label: '$(list-unordered) Ver Output (resumen)', description: 'Canal Output "MLog"', action: 'output' },
      { label: '$(trash) Limpiar logs', description: 'Vacía los logs del workspace', action: 'clear' },
      { label: '$(debug-rerun) Comparar últimos runs', description: 'Errores nuevos/resueltos y duración', action: 'compare' },
      { label: '$(cloud-download) Exportar bundle HTML/JSON', description: 'Sesión actual', action: 'bundle' },
      { label: '$(symbol-namespace) Seleccionar proyecto', description: selectedProject ? path.basename(selectedProject) : 'solo workspace actual', action: 'project' },
      { label: inlineOn ? '$(eye-closed) Ocultar decoraciones inline' : '$(eye) Mostrar decoraciones inline', action: 'inline' },
      { label: '$(pulse) Diagnostics', description: 'Estado del hook, coverage, MCP, collectors', action: 'diagnostics' }
    ];
    const pick: any = await vscode.window.showQuickPick(items as any[], {
      title: 'MLog — acciones',
      placeHolder: `Estado: ${stateLabel} · ${entries.length} entradas · ${errors} errores`
    } as any);
    if (!pick) return;
    switch (pick.action) {
      case 'toggleCapture':
        await vscode.commands.executeCommand('consoleLens.toggleTerminalHook');
        break;
      case 'viewer':
        await vscode.commands.executeCommand('consoleLens.openViewer');
        break;
      case 'output':
        await vscode.commands.executeCommand('consoleLens.showOutput');
        break;
      case 'clear':
        await vscode.commands.executeCommand('consoleLens.clearLogs');
        break;
      case 'compare':
        await vscode.commands.executeCommand('consoleLens.compareRuns');
        break;
      case 'bundle':
        await vscode.commands.executeCommand('consoleLens.exportBundle');
        break;
      case 'project':
        await vscode.commands.executeCommand('consoleLens.selectProject');
        break;
      case 'inline':
        await vscode.commands.executeCommand('consoleLens.toggleInline');
        break;
      case 'diagnostics':
        await vscode.commands.executeCommand('consoleLens.showDiagnostics');
        break;
    }
  };
  context.subscriptions.push(vscode.commands.registerCommand('consoleLens.statusMenu', statusMenu));

  const openLatestError = async () => {
    const errs = store!.workspaceEntries().filter((e) => e.kind === 'error' || e.level === 'error');
    const last = errs[errs.length - 1];
    if (!last || !last.file) {
      vscode.window.showInformationMessage('MLog: no hay errores con ubicación.');
      return;
    }
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(last.file));
      const ed = await vscode.window.showTextDocument(doc, { preview: true });
      const line = Math.max(0, (last.line ?? 1) - 1);
      const col = Math.max(0, (last.column ?? 1) - 1);
      const pos = new vscode.Position(Math.min(line, Math.max(0, doc.lineCount - 1)), col);
      ed.selection = new vscode.Selection(pos, pos);
      ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    } catch {
      vscode.window.showWarningMessage('MLog: no se pudo abrir ' + last.file);
    }
  };

  const copyLineValue = async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const file = path.resolve(editor.document.uri.fsPath);
    const line = editor.selection.active.line + 1;
    const matches = store!
      .workspaceEntries()
      .filter((e) => !!e.file && path.resolve(e.file) === file && e.line === line);
    if (!matches.length) {
      vscode.window.showInformationMessage('MLog: no hay logs en esta línea.');
      return;
    }
    const text = matches[matches.length - 1].text ?? matches[matches.length - 1].message ?? '';
    await vscode.env.clipboard.writeText(text);
    vscode.window.showInformationMessage('MLog: valor copiado: ' + text.slice(0, 80));
  };

  const applyAutoLog = async (uri?: vscode.Uri, lineIndex?: number) => {
    let doc: vscode.TextDocument | undefined;
    try {
      doc = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
    } catch {
      doc = undefined;
    }
    if (!doc || doc.uri.scheme !== 'file') {
      vscode.window.showWarningMessage('MLog: abre un archivo del proyecto primero.');
      return;
    }
    const line = lineIndex !== undefined ? lineIndex : vscode.window.activeTextEditor ? vscode.window.activeTextEditor.selection.active.line : 0;
    const original = doc.getText();
    const result = insertAutoLog(original, line);
    if (!result.changed) {
      vscode.window.showInformationMessage('MLog: ' + (result.message || 'No se pudo insertar auto-log.'));
      return;
    }
    const edit = new vscode.WorkspaceEdit();
    const full = new vscode.Range(doc.positionAt(0), doc.positionAt(original.length));
    edit.replace(doc.uri, full, result.text);
    try {
      await vscode.workspace.applyEdit(edit);
      codeLenses.refresh();
      vscode.window.showInformationMessage('MLog: auto-log insertado. Se registrará en la próxima ejecución.');
    } catch (err: any) {
      vscode.window.showErrorMessage('MLog: no se pudo editar el archivo: ' + (err && err.message ? err.message : String(err)));
    }
  };

  const removeAutoLogLines = async (uri?: vscode.Uri, siteLine?: number) => {
    let doc: vscode.TextDocument | undefined;
    try {
      doc = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
    } catch {
      doc = undefined;
    }
    if (!doc || doc.uri.scheme !== 'file') {
      vscode.window.showWarningMessage('MLog: abre un archivo del proyecto primero.');
      return;
    }
    const original = doc.getText();
    let nextText: string;
    if (siteLine !== undefined) {
      const lines = original.split(/\r?\n/);
      const idx = siteLine + 1;
      if (idx < lines.length && lines[idx].includes(AUTO_LOG_MARKER)) {
        lines.splice(idx, 1);
        nextText = lines.join(original.includes('\r\n') ? '\r\n' : '\n');
      } else {
        nextText = original;
      }
    } else {
      nextText = removeAutoLogs(original).text;
    }
    if (nextText === original) {
      vscode.window.showInformationMessage('MLog: no hay auto-log en esta función.');
      return;
    }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(original.length)), nextText);
    try {
      await vscode.workspace.applyEdit(edit);
      codeLenses.refresh();
    } catch {}
  };

  const editLogpoint = async (id?: string) => {
    let lp: Logpoint | undefined;
    if (id) lp = loadLogpoints().find((x) => x.id === id);
    if (!lp) {
      const list = loadLogpoints();
      if (!list.length) {
        vscode.window.showInformationMessage('MLog: no hay logpoints.');
        return;
      }
      const pick = await vscode.window.showQuickPick(list.map((x) => ({ label: `${x.type}point: ${x.expr}`, description: `${path.basename(x.file)}:${x.line}`, lp: x })), { placeHolder: 'Logpoint a editar' });
      lp = pick?.lp;
    }
    if (!lp) return;
    const typePick = await vscode.window.showQuickPick(
      [
        { label: 'logpoint', description: 'Registra el valor de la expresión', value: 'log' as LogpointType, pairRole: undefined as 'start' | 'end' | undefined },
        { label: 'tracepoint', description: 'Registra el valor + stack trace', value: 'trace' as LogpointType, pairRole: undefined as 'start' | 'end' | undefined },
        { label: 'timepoint', description: 'Δt entre ejecuciones del mismo punto', value: 'time' as LogpointType, pairRole: undefined as 'start' | 'end' | undefined },
        { label: 'timepoint (pair start)', description: 'Inicio de un par inicio/fin', value: 'time' as LogpointType, pairRole: 'start' as 'start' | 'end' },
        { label: 'timepoint (pair end)', description: 'Fin de un par inicio/fin (calcula Δt)', value: 'time' as LogpointType, pairRole: 'end' as 'start' | 'end' },
        { label: 'assertpoint', description: 'Error si la expresión es falsy (no altera el flujo)', value: 'assert' as LogpointType, pairRole: undefined as 'start' | 'end' | undefined }
      ],
      { placeHolder: 'Tipo' }
    );
    if (!typePick) return;
    let pair: string | undefined;
    let expr = lp.expr;
    if (typePick.pairRole) {
      const pairName = await vscode.window.showInputBox({ prompt: 'Nombre del par (mismo en start y end)', value: lp.pair || '', placeHolder: 'ej: db-query' });
      if (pairName === undefined) return;
      pair = pairName.trim() || 'line';
      expr = 'undefined';
    } else {
      const exprInput = await vscode.window.showInputBox({ prompt: 'Expresión del logpoint', value: lp.expr, validateInput: (v) => (v && v.trim() ? undefined : 'Escribe una expresión') });
      if (!exprInput) return;
      expr = exprInput.trim().slice(0, 2000);
    }
    const condition = await vscode.window.showInputBox({ prompt: 'Condición (vacío = sin condición)', value: lp.condition || '' });
    if (condition === undefined) return;
    saveLogpoints(loadLogpoints().map((x) => (x.id === lp!.id ? { ...x, expr, condition: condition.trim() ? condition.trim().slice(0, 2000) : undefined, type: typePick.value, pair, role: typePick.pairRole } : x)));
    decorations.refresh();
    codeLenses.refresh();
  };

  const toggleLogpointsEnabled = async () => {
    const cfg = vscode.workspace.getConfiguration('consoleLens');
    const next = !cfg.get<boolean>('logpointsEnabled', true);
    await cfg.update('logpointsEnabled', next, vscode.ConfigurationTarget.Global);
    applyTerminalEnv(context);
    vscode.window.showInformationMessage(`MLog: logpoints ${next ? 'activados' : 'desactivados'} (aplica a procesos nuevos).`);
  };

  const findEntryForCopy = (ts?: number): LogEntry | undefined => {
    const entries = store!.workspaceEntries();
    let found: LogEntry | undefined;
    if (ts !== undefined) found = entries.find((e) => e.ts === ts);
    if (!found) {
      const editor = vscode.window.activeTextEditor;
      if (editor && editor.document.uri.scheme === 'file') {
        const file = path.resolve(editor.document.uri.fsPath);
        const line = editor.selection.active.line + 1;
        const matches = entries.filter((e) => !!e.file && path.resolve(e.file) === file && e.line === line);
        found = matches[matches.length - 1];
      }
    }
    return found;
  };

  const copyEntryValue = async (ts?: number) => {
    const found = findEntryForCopy(ts);
    if (!found) {
      vscode.window.showInformationMessage('MLog: no hay una entrada para copiar.');
      return;
    }
    const text = found.text ?? found.message ?? '';
    await vscode.env.clipboard.writeText(text);
    vscode.window.showInformationMessage('MLog: valor copiado: ' + text.slice(0, 80));
  };

  const copyEntryJson = async (ts?: number) => {
    const found = findEntryForCopy(ts);
    if (!found) {
      vscode.window.showInformationMessage('MLog: no hay una entrada para copiar.');
      return;
    }
    const json = prettyJsonForEntry(found);
    if (!json) {
      vscode.window.showInformationMessage('MLog: esta entrada no tiene un objeto/JSON para copiar.');
      return;
    }
    await vscode.env.clipboard.writeText(json);
    vscode.window.showInformationMessage('MLog: JSON copiado al portapapeles (' + json.length + ' caracteres).');
  };

  const exportLogs = async () => {
    const entries = store!.workspaceEntries();
    if (!entries.length) {
      vscode.window.showInformationMessage('MLog: no hay entradas para exportar.');
      return;
    }
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir(), `console-lens-${Date.now()}.json`)),
      filters: { JSON: ['json'], CSV: ['csv'] }
    });
    if (!target) return;
    const isCsv = target.fsPath.toLowerCase().endsWith('.csv');
    try {
      fs.writeFileSync(target.fsPath, exportEntries(entries, isCsv ? 'csv' : 'json'));
      vscode.window.showInformationMessage(`MLog: ${entries.length} entradas exportadas a ${target.fsPath}`);
    } catch (err: any) {
      vscode.window.showErrorMessage('MLog: no se pudo exportar: ' + (err && err.message ? err.message : String(err)));
    }
  };

  const suggestLogpoints = async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file') {
      vscode.window.showWarningMessage('MLog: abre un archivo primero.');
      return;
    }
    const text = editor.document.getText();
    const sites = findFunctionSites(text);
    const picks: any[] = sites.map((site) => ({
      label: '$(add) function ' + site.name,
      description: `línea ${site.line + 1} · params: ${site.params.join(', ') || '(ninguno)'}`,
      detail: 'Auto-log al inicio de la función',
      site
    }));
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (/\bcatch\s*\(/.test(lines[i])) {
        picks.push({ label: '$(warning) catch en línea ' + (i + 1), description: lines[i].trim().slice(0, 80), detail: 'Logpoint de error dentro del catch', catchLine: i });
      }
    }
    if (!picks.length) {
      vscode.window.showInformationMessage('MLog: no se encontraron funciones ni catch para sugerir logpoints.');
      return;
    }
    const pick = await vscode.window.showQuickPick(picks, { placeHolder: 'MLog: logpoint sugerido (predictivo)' });
    if (!pick) return;
    if (pick.site) {
      await applyAutoLog(editor.document.uri, pick.site.line);
      vscode.window.showInformationMessage(`MLog: auto-log agregado en ${pick.site.name}.`);
      return;
    }
    if (pick.catchLine !== undefined) {
      const file = path.resolve(editor.document.uri.fsPath);
      const line = pick.catchLine + 1;
      const list = loadLogpoints();
      const lp: Logpoint = { id: newId(), file, line, expr: 'err && (err.stack || err.message || String(err))', type: 'log', label: 'catch', condition: 'true', enabled: true };
      saveLogpoints([...list.filter((x) => !(x.file === file && x.line === line)), lp]);
      decorations.refresh();
      codeLenses.refresh();
      vscode.window.showInformationMessage(`MLog: logpoint sugerido agregado en ${path.basename(file)}:${line}.`);
    }
  };

  const errorSummary = () => {
    const entries = store!.workspaceEntries();
    const errors = entries.filter((e) => e.kind === 'error' || e.level === 'error');
    const groups = new Map<string, { count: number; first: number; last: number; sample: string; file: string }>();
    for (const e of errors) {
      const msg = String(e.message || e.text || 'error');
      const norm = msg.replace(/'[^']*'/g, "'…'").replace(/"[^"]*"/g, '"…"').replace(/\b\d+\b/g, 'N').replace(/0x[0-9a-f]+/gi, '0x…').slice(0, 160);
      const g = groups.get(norm);
      if (g) {
        g.count++;
        g.first = Math.min(g.first, e.ts);
        g.last = Math.max(g.last, e.ts);
      } else groups.set(norm, { count: 1, first: e.ts, last: e.ts, sample: msg.slice(0, 200), file: e.file ? path.basename(e.file) + ':' + (e.line || '?') : '' });
    }
    const sorted = [...groups.entries()].sort((a, b) => b[1].count - a[1].count);
    const lines = ['MLog — Agrupación semántica de errores', `Errores totales: ${errors.length} · grupos: ${sorted.length}`, ''];
    for (const [key, g] of sorted.slice(0, 30)) lines.push(`${g.count}×  [${g.file}] ${g.sample}  (${new Date(g.first).toLocaleTimeString()} – ${new Date(g.last).toLocaleTimeString()})\n    patrón: ${key}`);
    if (!errors.length) lines.push('Sin errores capturados.');
    const channel = vscode.window.createOutputChannel('MLog: Error Summary');
    channel.clear();
    channel.appendLine(lines.join('\n'));
    channel.show(true);
  };

  const cdpStatus = async () => {
    const port = vscode.workspace.getConfiguration('consoleLens').get<number>('cdpPort', 9222);
    let targets: any[] = [];
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 1200);
      const res = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: ctl.signal });
      clearTimeout(t);
      if (res.ok) targets = (await res.json()) as any[];
    } catch {}
    if (!Array.isArray(targets) || !targets.length) {
      const pick = await vscode.window.showQuickPick([
        { label: '$(globe) Abrir Chrome con CDP', action: 'open' },
        { label: '$(gear) Cambiar puerto CDP', action: 'port' }
      ], { placeHolder: `MLog: sin navegador CDP en puerto ${port}` });
      if (pick?.action === 'open') vscode.commands.executeCommand('consoleLens.openBrowserDebug');
      else if (pick?.action === 'port') vscode.commands.executeCommand('workbench.action.openSettings', 'consoleLens.cdpPort');
      return;
    }
    const pick = await vscode.window.showQuickPick(
      targets.filter((t) => t && t.webSocketDebuggerUrl).map((t) => ({ label: t.title || t.url || t.id, description: t.type || '', detail: t.url || '', action: 'open' })),
      { placeHolder: `MLog: ${targets.length} target(s) CDP en puerto ${port}` }
    );
    if (pick) vscode.commands.executeCommand('consoleLens.openBrowserDebug');
  };

  const showDiagnostics = () => {
    const hp = hookPath(context);
    const browserFiles = fs.existsSync(path.join(store!.projectsDir))
      ? fs.readdirSync(store!.projectsDir).filter((f) => f.endsWith('.browser.json')).map((f) => {
          try {
            const j = JSON.parse(fs.readFileSync(path.join(store!.projectsDir, f), 'utf8'));
            return `${f}: host=${j.host || '127.0.0.1'} port=${j.port} project=${j.project}`;
          } catch {
            return f + ': (ilegible)';
          }
        })
      : [];
    let register = '';
    try {
      register = fs.readFileSync(path.join(homeDir(), 'hostRegister.json'), 'utf8');
    } catch {
      register = '(no existe)';
    }
    const lines = [
      'MLog — Diagnóstico',
      'hook: ' + hp + (fs.existsSync(hp) ? ' (OK)' : ' (FALTA)'),
      'home: ' + homeDir(),
      'logpoints: ' + loadLogpoints().length,
      'logpointsEnabled: ' + vscode.workspace.getConfiguration('consoleLens').get<boolean>('logpointsEnabled', true),
      'coverage dir: ' + coverageDir(),
      'NODE_OPTIONS (extension host): ' + (process.env.NODE_OPTIONS || '(vacío)'),
      'browser collectors: ' + (browserFiles.length ? '\n  ' + browserFiles.join('\n  ') : '(ninguno)'),
      'hostRegister: ' + register,
      'entradas workspace: ' + store!.workspaceEntries().length
    ];
    const text = lines.join('\n');
    const channel = vscode.window.createOutputChannel('MLog Diagnostics');
    channel.clear();
    channel.appendLine(text);
    channel.show(true);
    vscode.env.clipboard.writeText(text);
  };

  const openBrowserDebug = async () => {
    const url = await vscode.window.showInputBox({ prompt: 'URL a abrir en Chrome con CDP (Remote Debugging)', value: 'http://localhost:5173', placeHolder: 'http://localhost:5173' });
    if (!url) return;
    const chrome = findChromeBinary();
    if (!chrome) {
      vscode.window.showWarningMessage('MLog: no se encontró Google Chrome/Chromium. Define CHROME_PATH o usa el navegador con --remote-debugging-port.');
      return;
    }
    const port = vscode.workspace.getConfiguration('consoleLens').get<number>('cdpPort', 9222);
    const profile = path.join(homeDir(), 'chrome-profile');
    try {
      fs.mkdirSync(profile, { recursive: true });
      const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--new-window', url];
      const child = cp.spawn(chrome, args, { detached: true, stdio: 'ignore' });
      child.unref();
      vscode.window.showInformationMessage(`MLog: Chrome abierto con CDP en puerto ${port}. Los logs del navegador se capturan si tu app Node arrancó desde una terminal integrada (CONSOLE_LENS_CDP=${port}).`);
    } catch (err: any) {
      vscode.window.showErrorMessage('MLog: no se pudo abrir Chrome: ' + (err && err.message ? err.message : String(err)));
    }
  };

  const compareRuns = async () => {
    const entries = store!.workspaceEntries();
    const report = buildRunDiffReport(entries);
    const channel = vscode.window.createOutputChannel('MLog: Run Diff');
    channel.clear();
    channel.appendLine(report.text);
    channel.show(true);
    vscode.window.showInformationMessage(
      report.runs < 2
        ? 'MLog: necesitas al menos 2 ejecuciones para comparar runs.'
        : `MLog: ${report.newErrors} error(es) nuevo(s), ${report.fixedErrors} resuelto(s). Ver canal "MLog: Run Diff".`
    );
  };

  const exportBundle = async () => {
    const entries = store!.workspaceEntries();
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir(), `console-lens-bundle-${Date.now()}.html`)),
      filters: { HTML: ['html'], JSON: ['json'] }
    });
    if (!target) return;
    const isHtml = target.fsPath.toLowerCase().endsWith('.html') || target.fsPath.toLowerCase().endsWith('.htm');
    try {
      fs.writeFileSync(target.fsPath, buildBundle(entries, isHtml));
      vscode.window.showInformationMessage(`MLog: bundle (${entries.length} entradas) exportado a ${target.fsPath}`);
    } catch (err: any) {
      vscode.window.showErrorMessage('MLog: no se pudo exportar el bundle: ' + (err && err.message ? err.message : String(err)));
    }
  };

  const exportHar = async () => {
    const entries = store!.workspaceEntries();
    const har = buildHar(entries);
    if (!har.log.entries.length) {
      vscode.window.showInformationMessage('MLog: no hay entradas de red HTTP para exportar como HAR.');
      return;
    }
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir(), `console-lens-${Date.now()}.har`)),
      filters: { HAR: ['har'], JSON: ['json'] }
    });
    if (!target) return;
    try {
      fs.writeFileSync(target.fsPath, JSON.stringify(har, null, 2));
      vscode.window.showInformationMessage(`MLog: HAR con ${har.log.entries.length} peticiones exportado a ${target.fsPath}`);
    } catch (err: any) {
      vscode.window.showErrorMessage('MLog: no se pudo exportar HAR: ' + (err && err.message ? err.message : String(err)));
    }
  };

  const comparePreviousValue = async (ts?: number) => {
    const entries = store!.workspaceEntries();
    let current: LogEntry | undefined;
    if (ts !== undefined) current = entries.find((e) => e.ts === ts);
    if (!current) {
      const editor = vscode.window.activeTextEditor;
      if (editor && editor.document.uri.scheme === 'file') {
        const file = path.resolve(editor.document.uri.fsPath);
        const line = editor.selection.active.line + 1;
        const matches = entries.filter((e) => !!e.file && path.resolve(e.file) === file && e.line === line);
        current = matches[matches.length - 1];
      }
    }
    if (!current) {
      vscode.window.showInformationMessage('MLog: no hay entrada para comparar.');
      return;
    }
    const prev = entries
      .filter((e) => e.ts < current!.ts && e.file === current!.file && e.line === current!.line)
      .sort((a, b) => b.ts - a.ts)[0];
    if (!prev) {
      vscode.window.showInformationMessage('MLog: esta entrada no tiene un valor anterior en la misma línea.');
      return;
    }
    const fmt = (e: LogEntry) => prettyJsonForEntry(e) || (e.text ?? e.message ?? '');
    try {
      const left = await vscode.workspace.openTextDocument({ language: 'json', content: fmt(prev) });
      const right = await vscode.workspace.openTextDocument({ language: 'json', content: fmt(current) });
      await vscode.commands.executeCommand('vscode.diff', left.uri, right.uri, `MLog: ${path.basename(current.file || 'valor')}:${current.line} anterior ↔ actual`);
    } catch (err: any) {
      vscode.window.showWarningMessage('MLog: no se pudo abrir el diff: ' + (err && err.message ? err.message : String(err)));
    }
  };

  const selectProject = async () => {
    const projects = new Map<string, number>();
    for (const e of store!.entries) {
      if (!e.project) continue;
      projects.set(e.project, (projects.get(e.project) || 0) + 1);
    }
    const items: any[] = [{ label: '$(folder) Solo el workspace actual', description: 'Filtro automático por carpetas abiertas', project: null }];
    for (const [proj, count] of [...projects.entries()].sort((a, b) => b[1] - a[1])) {
      items.push({ label: '$(folder) ' + path.basename(proj), description: proj + ' · ' + count + ' entradas', project: proj });
    }
    const pick = await vscode.window.showQuickPick(items, { placeHolder: stockPlaceholder() });
    if (!pick) return;
    store!.setProjectOverride(pick.project);
    vscode.window.showInformationMessage(pick.project ? `MLog: proyecto seleccionado ${pick.project}` : 'MLog: filtrando por el workspace actual.');
  };
  const stockPlaceholder = () => 'Proyecto / sesión a mostrar en MLog';

  const clearAllLogs = async () => {
    const choice = await vscode.window.showWarningMessage(
      'MLog: se borrarán todos los logs, errores, cobertura y sesiones guardadas de todos los proyectos. ¿Continuar?',
      { modal: true },
      'Borrar todo'
    );
    if (choice !== 'Borrar todo') return;
    try {
      store!.clear();
      for (const f of fs.readdirSync(store!.projectsDir)) {
        const p = path.join(store!.projectsDir, f);
        try {
          if (f.endsWith('.jsonl')) fs.truncateSync(p, 0);
          else if (f.endsWith('.browser.json')) fs.unlinkSync(p);
        } catch {}
      }
      try { coverage.clearCoverage(); } catch {}
      vscode.window.showInformationMessage('MLog: todos los datos fueron borrados.');
    } catch (err: any) {
      vscode.window.showErrorMessage('MLog: no se pudo borrar todo: ' + (err && err.message ? err.message : String(err)));
    }
  };

  const addLogpoint = async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file') {
      vscode.window.showWarningMessage('MLog: abre un archivo del proyecto primero.');
      return;
    }
    const file = path.resolve(editor.document.uri.fsPath);
    const line = editor.selection.active.line + 1;
    const typePick = await vscode.window.showQuickPick(
      [
        { label: 'logpoint', description: 'Registra el valor de la expresión cada vez que se ejecuta la línea', value: 'log' as LogpointType, pairRole: undefined as 'start' | 'end' | undefined },
        { label: 'tracepoint', description: 'Registra el valor + stack trace', value: 'trace' as LogpointType, pairRole: undefined as 'start' | 'end' | undefined },
        { label: 'timepoint', description: 'Δt entre ejecuciones del mismo punto', value: 'time' as LogpointType, pairRole: undefined as 'start' | 'end' | undefined },
        { label: 'timepoint (pair start)', description: 'Inicio de un par inicio/fin', value: 'time' as LogpointType, pairRole: 'start' as 'start' | 'end' },
        { label: 'timepoint (pair end)', description: 'Fin de un par inicio/fin (calcula Δt)', value: 'time' as LogpointType, pairRole: 'end' as 'start' | 'end' },
        { label: 'assertpoint', description: 'Error si la expresión es falsy (no altera el flujo)', value: 'assert' as LogpointType, pairRole: undefined as 'start' | 'end' | undefined }
      ],
      { placeHolder: `Tipo de logpoint en ${path.basename(file)}:${line}` }
    );
    if (!typePick) return;
    let pair: string | undefined;
    let expr: string;
    if (typePick.pairRole) {
      const pairName = await vscode.window.showInputBox({ prompt: 'Nombre del par (mismo en start y end)', placeHolder: 'ej: db-query' });
      if (pairName === undefined) return;
      pair = pairName.trim() || 'line';
      expr = 'undefined';
    } else {
      const exprInput = await vscode.window.showInputBox({
        prompt: `Expresión a evaluar en ${path.basename(file)}:${line}`,
        placeHolder: 'ej: user.id, items.length, JSON.stringify(payload)',
        validateInput: (v) => (v && v.trim() ? undefined : 'Escribe una expresión JavaScript')
      });
      if (!exprInput) return;
      expr = exprInput.trim().slice(0, 2000);
    }
    const condition = await vscode.window.showInputBox({
      prompt: 'Condición opcional (se evalúa antes de registrar; vacío = siempre)',
      placeHolder: 'ej: user && user.id > 0'
    });
    if (condition === undefined) return;
    const label = await vscode.window.showInputBox({ prompt: 'Etiqueta (opcional)', placeHolder: 'ej: user' });
    const lp: Logpoint = {
      id: newId(),
      file,
      line,
      expr,
      type: typePick.value,
      pair,
      role: typePick.pairRole,
      label: label ? label.trim() : undefined,
      condition: condition.trim() ? condition.trim().slice(0, 2000) : undefined,
      enabled: true
    };
    addOrReplaceLogpoint(lp);
    decorations.refresh();
    codeLenses.refresh();
    vscode.window.showInformationMessage(`MLog: ${typePick.label} agregado en línea ${line}. Se aplica en la próxima ejecución (o en caliente al reiniciar).`);
  };

  const removeLogpoint = async () => {
    const editor = vscode.window.activeTextEditor;
    const list = loadLogpoints();
    if (!list.length) {
      vscode.window.showInformationMessage('MLog: no hay logpoints.');
      return;
    }
    let candidates: Logpoint[] = list;
    if (editor && editor.document.uri.scheme === 'file') {
      const file = path.resolve(editor.document.uri.fsPath);
      const line = editor.selection.active.line + 1;
      const atLine = logpointsForFile(list, file).filter((lp) => lp.line === line);
      if (atLine.length) candidates = atLine;
    }
    let chosen: Logpoint | undefined;
    if (candidates.length === 1) {
      chosen = candidates[0];
    } else {
      const pick = await vscode.window.showQuickPick(
        candidates.map((lp) => ({
          label: `${lp.type}point: ${lp.expr}`,
          description: `${path.basename(lp.file)}:${lp.line}`,
          detail: lp.label || undefined,
          lp
        })),
        { placeHolder: 'Logpoint a eliminar' }
      );
      chosen = pick?.lp;
    }
    if (!chosen) return;
    saveLogpoints(list.filter((lp) => lp.id !== chosen!.id));
    decorations.refresh();
    codeLenses.refresh();
    vscode.window.showInformationMessage('MLog: logpoint eliminado.');
  };

  const listLogpoints = async () => {
    const list = loadLogpoints();
    if (!list.length) {
      vscode.window.showInformationMessage('MLog: no hay logpoints. Usa "MLog: Add Logpoint" en una línea.');
      return;
    }
    const pick = await vscode.window.showQuickPick(
      list.map((lp) => ({
        label: `$(debug-breakpoint) ${lp.type}point: ${lp.expr}`,
        description: `${path.basename(lp.file)}:${lp.line}`,
        detail: lp.label || undefined,
        lp
      })),
      { placeHolder: 'Enter para abrir la ubicación; botón derecho no disponible aquí' }
    );
    if (!pick) return;
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(pick.lp.file));
      const ed = await vscode.window.showTextDocument(doc, { preview: true });
      const pos = new vscode.Position(Math.max(0, pick.lp.line - 1), 0);
      ed.selection = new vscode.Selection(pos, pos);
      ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    } catch {}
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('consoleLens.openViewer', () => {
      LogViewerPanel.show(store!, context.extensionUri);
    }),
    vscode.commands.registerCommand('consoleLens.showOutput', () => {
      outputSummary.show(false);
    }),
    vscode.commands.registerCommand('consoleLens.clearLogs', () => {
      store!.clear();
      vscode.window.showInformationMessage('MLog: logs limpiados.');
    }),
    vscode.commands.registerCommand('consoleLens.toggleInline', async () => {
      const cfg = vscode.workspace.getConfiguration('consoleLens');
      const next = !cfg.get<boolean>('showInlineDecorations', true);
      await cfg.update('showInlineDecorations', next, vscode.ConfigurationTarget.Workspace);
      vscode.window.showInformationMessage(`MLog: decoraciones inline ${next ? 'activadas' : 'desactivadas'}.`);
    }),
    vscode.commands.registerCommand('consoleLens.toggleTerminalHook', async () => {
      const cfg = vscode.workspace.getConfiguration('consoleLens');
      const next = !cfg.get<boolean>('autoInjectTerminalEnv', true);
      await cfg.update('autoInjectTerminalEnv', next, vscode.ConfigurationTarget.Global);
      applyTerminalEnv(context);
      vscode.window.showInformationMessage(
        `MLog: hook en terminales ${next ? 'activado (abre una terminal nueva)' : 'desactivado'}.`
      );
    }),
    vscode.commands.registerCommand('consoleLens.toggleNetworkLogging', async () => {
      const cfg = vscode.workspace.getConfiguration('consoleLens');
      const next = !cfg.get<boolean>('captureNetwork', true);
      await cfg.update('captureNetwork', next, vscode.ConfigurationTarget.Global);
      applyTerminalEnv(context);
      vscode.window.showInformationMessage(
        `MLog: logging de red ${next ? 'activado' : 'desactivado'} (aplica a terminales nuevas).`
      );
    }),
    vscode.commands.registerCommand('consoleLens.goToLatestError', openLatestError),
    vscode.commands.registerCommand('consoleLens.copyLineValue', copyLineValue),
    vscode.commands.registerCommand('consoleLens.addLogpoint', addLogpoint),
    vscode.commands.registerCommand('consoleLens.removeLogpoint', removeLogpoint),
    vscode.commands.registerCommand('consoleLens.listLogpoints', listLogpoints),
    vscode.commands.registerCommand('consoleLens.searchLogs', async () => {
      const q = await vscode.window.showInputBox({ prompt: 'Buscar en logs de MLog', placeHolder: 'texto, archivo o expresión' });
      if (q === undefined) return;
      const needle = q.trim().toLowerCase();
      const matches = store!.workspaceEntries().filter((e) => !needle || `${e.text ?? ''} ${e.message ?? ''} ${e.file ?? ''} ${e.stack ?? ''}`.toLowerCase().includes(needle)).slice(-100).reverse();
      if (!matches.length) {
        vscode.window.showInformationMessage('MLog: sin resultados para "' + q + '".');
        return;
      }
      type Pick = vscode.QuickPickItem & { entry?: LogEntry; viewer?: boolean };
      const items: Pick[] = [
        { label: '$(list-unordered) Ver todos en Log Viewer', description: matches.length + ' resultados', viewer: true },
        ...matches.map((e) => ({
          label: '$(output) ' + (e.text ?? e.message ?? '').slice(0, 120),
          description: e.file ? path.basename(e.file) + ':' + (e.line ?? '?') + ' · ' + e.level : e.level,
          detail: new Date(e.ts).toLocaleTimeString() + ' · ' + (e.file || ''),
          entry: e
        }))
      ];
      const pick = await vscode.window.showQuickPick(items, { placeHolder: matches.length + ' resultados — elige uno para abrir el código' });
      if (!pick) return;
      if (pick.viewer) {
        LogViewerPanel.show(store!, context.extensionUri, q);
        return;
      }
      const e = pick.entry!;
      if (!e.file) { LogViewerPanel.show(store!, context.extensionUri, q); return; }
      try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(e.file));
        const ed = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
        const line = Math.max(0, (e.line ?? 1) - 1);
        const pos = new vscode.Position(Math.min(line, Math.max(0, doc.lineCount - 1)), Math.max(0, (e.column ?? 1) - 1));
        ed.selection = new vscode.Selection(pos, pos);
        ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
      } catch {}
    }),
    vscode.commands.registerCommand('consoleLens.toggleAutoScroll', async () => {
      const cfg = vscode.workspace.getConfiguration('consoleLens');
      const next = !cfg.get<boolean>('viewerAutoScroll', true);
      await cfg.update('viewerAutoScroll', next, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(`MLog: auto-scroll del Log Viewer ${next ? 'activado' : 'desactivado'}.`);
    }),
    vscode.commands.registerCommand('consoleLens.toggleCoverage', async () => {
      const cfg = vscode.workspace.getConfiguration('consoleLens');
      const next = !cfg.get<boolean>('coverageEnabled', true);
      await cfg.update('coverageEnabled', next, vscode.ConfigurationTarget.Global);
      applyTerminalEnv(context);
      vscode.window.showInformationMessage(`MLog: recolección de coverage ${next ? 'activada' : 'desactivada'} (aplica a terminales nuevas).`);
    }),
    vscode.commands.registerCommand('consoleLens.toggleFileCoverage', async () => {
      const cfg = vscode.workspace.getConfiguration('consoleLens');
      const next = !cfg.get<boolean>('showFileCoverage', false);
      await cfg.update('showFileCoverage', next, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(`MLog: indicadores de coverage ${next ? 'activados' : 'desactivados'}.`);
    }),
    vscode.commands.registerCommand('consoleLens.toggleUncovered', async () => {
      const cfg = vscode.workspace.getConfiguration('consoleLens');
      const next = !cfg.get<boolean>('highlightUncovered', false);
      await cfg.update('highlightUncovered', next, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(`MLog: resaltado de regiones no cubiertas ${next ? 'activado' : 'desactivado'}.`);
    }),
    vscode.commands.registerCommand('consoleLens.clearCoverage', () => {
      coverage.clearCoverage();
      vscode.window.showInformationMessage('MLog: coverage limpiado.');
    }),
    vscode.commands.registerCommand('consoleLens.toggleLogHighlight', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.uri.scheme !== 'file') {
        vscode.window.showWarningMessage('MLog: abre un archivo primero.');
        return;
      }
      const key = path.resolve(editor.document.uri.fsPath) + ':' + (editor.selection.active.line + 1);
      const idx = LogViewerPanel.highlights.indexOf(key);
      if (idx >= 0) LogViewerPanel.highlights.splice(idx, 1);
      else {
        LogViewerPanel.highlights.push(key);
        if (LogViewerPanel.highlights.length > 32) LogViewerPanel.highlights.shift();
      }
      persistHighlights();
      vscode.window.showInformationMessage(idx >= 0 ? 'MLog: highlight quitado de esta ubicación.' : `MLog: highlight #${LogViewerPanel.highlights.indexOf(key) + 1} agregado.`);
    }),
    vscode.commands.registerCommand('consoleLens.clearLogHighlights', () => {
      LogViewerPanel.highlights = [];
      persistHighlights();
      vscode.window.showInformationMessage('MLog: highlights limpiados.');
    }),
    vscode.commands.registerCommand('consoleLens.toggleAutoShowOutput', async () => {
      const cfg = vscode.workspace.getConfiguration('consoleLens');
      const next = !cfg.get<boolean>('autoShowOutput', false);
      await cfg.update('autoShowOutput', next, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(`MLog: auto-show del panel Output ${next ? 'activado' : 'desactivado'}.`);
    }),
    vscode.commands.registerCommand('consoleLens.installCli', async () => {
      try {
        const files = installCli(context);
        await vscode.workspace.getConfiguration('consoleLens').update('installBinToPath', true, vscode.ConfigurationTarget.Global);
        applyTerminalEnv(context);
        vscode.window.showInformationMessage(`MLog: CLI instalada en ${homeBinDir()} (${files.length} scripts). Abre una terminal nueva; PATH ya incluye el directorio.`);
      } catch (err: any) {
        vscode.window.showErrorMessage('MLog: no se pudo instalar CLI: ' + (err && err.message ? err.message : String(err)));
      }
    }),
    vscode.commands.registerCommand('consoleLens.configureCodeRunner', async () => {
      const cr = (vscode.extensions as any)?.getExtension?.('formulahendry.code-runner');
      if (!cr) {
        vscode.window.showWarningMessage('MLog: la extensión Code Runner no está instalada. Usa la terminal integrada o el comando "MLog: Run Current File".');
        return;
      }
      try {
        await vscode.workspace.getConfiguration('code-runner').update('runInTerminal', true, vscode.ConfigurationTarget.Global);
        vscode.window.showInformationMessage('MLog: Code Runner ahora ejecuta en la terminal integrada (runInTerminal=true). Vuelve a correr tu archivo; el hook se inyecta automáticamente.');
      } catch (err: any) {
        vscode.window.showErrorMessage('MLog: no se pudo configurar Code Runner: ' + (err && err.message ? err.message : String(err)));
      }
    }),
    vscode.commands.registerCommand('consoleLens.runCurrentFile', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage('MLog: abre un archivo .js/.mjs/.cjs primero.');
        return;
      }
      const doc = editor.document;
      const hp = hookPath(context);
      const existing = process.env.NODE_OPTIONS || '';
      const req = `--require "${hp.replace(/"/g, '\\"')}" --enable-source-maps`;
      const env: Record<string, string> = {
        CONSOLE_LENS: '1',
        CONSOLE_LENS_TOOL: 'vscode-run',
        CONSOLE_LENS_NETWORK: vscode.workspace.getConfiguration('consoleLens').get<boolean>('captureNetwork', true) ? '1' : '0',
        CONSOLE_LENS_PROJECT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || path.dirname(doc.uri.fsPath),
        NODE_OPTIONS: existing.includes(hp) ? existing : existing ? `${existing} ${req}` : req
      };
      const term = vscode.window.createTerminal({
        name: 'MLog: ' + path.basename(doc.uri.fsPath),
        cwd: path.dirname(doc.uri.fsPath),
        env
      });
      term.show(true);
      term.sendText(`node "${doc.uri.fsPath}"`);
    }),
    vscode.commands.registerCommand('consoleLens.addAutoLog', (uri?: vscode.Uri, line?: number) => applyAutoLog(uri, line)),
    vscode.commands.registerCommand('consoleLens.removeAutoLog', (uri?: vscode.Uri, siteLine?: number) => removeAutoLogLines(uri, siteLine)),
    vscode.commands.registerCommand('consoleLens.editLogpoint', (id?: string) => editLogpoint(id)),
    vscode.commands.registerCommand('consoleLens.removeLogpointById', (id?: string) => {
      if (!id) return;
      removeLogpointByIdFromStore(id);
      decorations.refresh();
      codeLenses.refresh();
      vscode.window.showInformationMessage('MLog: logpoint eliminado.');
    }),
    vscode.commands.registerCommand('consoleLens.toggleLogpoints', toggleLogpointsEnabled),
    vscode.commands.registerCommand('consoleLens.copyEntryValue', (ts?: number) => copyEntryValue(ts)),
    vscode.commands.registerCommand('consoleLens.copyEntryJson', (ts?: number) => copyEntryJson(ts)),
    vscode.commands.registerCommand('consoleLens.filterViewerByFile', (file?: string) => {
      LogViewerPanel.showFile(store!, context.extensionUri, typeof file === 'string' ? file : undefined);
    }),
    vscode.commands.registerCommand('consoleLens.openViewerAtEntry', (ts?: number) => {
      LogViewerPanel.showEntry(store!, context.extensionUri, typeof ts === 'number' ? ts : undefined);
    }),
    vscode.commands.registerCommand('consoleLens.exportLogs', exportLogs),
    vscode.commands.registerCommand('consoleLens.copyShareSummary', async () => {
      const entries = store!.workspaceEntries();
      const md = shareSummary(entries);
      await vscode.env.clipboard.writeText(md);
      vscode.window.showInformationMessage('MLog: resumen de sesión copiado al portapapeles (' + entries.length + ' entradas).');
    }),
    vscode.commands.registerCommand('consoleLens.showDiagnostics', showDiagnostics),
    vscode.commands.registerCommand('consoleLens.openBrowserDebug', openBrowserDebug),
    vscode.commands.registerCommand('consoleLens.installHook', async () => {
      const hp = hookPath(context);
      const snippet = `NODE_OPTIONS='--require "${hp}"' node app.js`;
      await vscode.env.clipboard.writeText(snippet);
      vscode.window.showInformationMessage(
        `MLog: comando copiado al portapapeles. ${snippet}`,
        'Abrir Log Viewer'
      ).then((choice) => {
        if (choice) vscode.commands.executeCommand('consoleLens.openViewer');
      });
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration('consoleLens.autoInjectTerminalEnv') ||
        e.affectsConfiguration('consoleLens.captureNetwork') ||
        e.affectsConfiguration('consoleLens.coverageEnabled') ||
        e.affectsConfiguration('consoleLens.installBinToPath') ||
        e.affectsConfiguration('consoleLens.ignoreFiles') ||
        e.affectsConfiguration('consoleLens.ignoreLevels') ||
        e.affectsConfiguration('consoleLens.maxTextLength') ||
        e.affectsConfiguration('consoleLens.maxStringLength') ||
        e.affectsConfiguration('consoleLens.maxLogMB') ||
        e.affectsConfiguration('consoleLens.cdpAutoDetect') ||
        e.affectsConfiguration('consoleLens.cdpPort') ||
        e.affectsConfiguration('consoleLens.browserBindHost') ||
        e.affectsConfiguration('consoleLens.browserPublicHost') ||
        e.affectsConfiguration('consoleLens.allowedHosts') ||
        e.affectsConfiguration('consoleLens.logpointsEnabled') ||
        e.affectsConfiguration('consoleLens.redact') ||
        e.affectsConfiguration('consoleLens.redactEmails') ||
        e.affectsConfiguration('consoleLens.sampleRate') ||
        e.affectsConfiguration('consoleLens.maxPerSecond') ||
        e.affectsConfiguration('consoleLens.requestCorrelation')
      ) {
        applyTerminalEnv(context);
      }
      if (e.affectsConfiguration('consoleLens.vscodeBreakpointsAsLogpoints')) {
        try { syncBps(); } catch {}
      }
      if (e.affectsConfiguration('consoleLens.maxEntries')) store?.updateConfig();
    })
  );

  registerLmTools(context);
  registerChatParticipant(context, store!);

  const syncBps = () => {
    const cfg = vscode.workspace.getConfiguration('consoleLens');
    const enabled = cfg.get<boolean>('vscodeBreakpointsAsLogpoints', true);
    const res = syncVscodeBreakpoints(enabled);
    if (res.changed) {
      decorations.refresh();
      codeLenses.refresh();
    }
    return res;
  };
  try {
    const dbg: any = (vscode as any).debug;
    if (dbg && typeof dbg.onDidChangeBreakpoints === 'function') {
      context.subscriptions.push(dbg.onDidChangeBreakpoints(() => { try { syncBps(); } catch {} }));
    }
    context.subscriptions.push(
      vscode.commands.registerCommand('consoleLens.syncVscodeBreakpoints', () => {
        const r = syncBps();
        vscode.window.showInformationMessage(`MLog: ${r.synced} breakpoint(s) de VS Code sincronizados como logpoints.`);
      })
    );
    syncBps();
  } catch {}

  context.subscriptions.push(
    vscode.commands.registerCommand('consoleLens.compareRuns', compareRuns),
    vscode.commands.registerCommand('consoleLens.exportBundle', exportBundle),
    vscode.commands.registerCommand('consoleLens.exportHar', exportHar),
    vscode.commands.registerCommand('consoleLens.suggestLogpoints', suggestLogpoints),
    vscode.commands.registerCommand('consoleLens.errorSummary', errorSummary),
    vscode.commands.registerCommand('consoleLens.cdpStatus', cdpStatus),
    vscode.commands.registerCommand('consoleLens.comparePreviousValue', (ts?: number) => comparePreviousValue(ts)),
    vscode.commands.registerCommand('consoleLens.selectProject', selectProject),
    vscode.commands.registerCommand('consoleLens.clearAllLogs', clearAllLogs)
  );

  // Retention: prune log files older than retentionDays (0 = disabled)
  try {
    const retentionDays = vscode.workspace.getConfiguration('consoleLens').get<number>('retentionDays', 7);
    pruneOldLogFiles(Number(retentionDays) || 0);
  } catch {}

  // Keep a stable copy of the runtime hook for the OpenCode plugin / external shells
  try {
    fs.mkdirSync(homeDir(), { recursive: true });
    fs.copyFileSync(hookPath(context), path.join(homeDir(), 'hook.cjs'));
  } catch {}

  applyTerminalEnv(context);
  store.start();
  updateStatus();

  // Alert rules: notify when a new entry matches a configured regex pattern
  try {
    const alertRules = () => {
      const pcAlerts = loadProjectConfig().alertRules;
      const rules = Array.isArray(pcAlerts) ? pcAlerts : vscode.workspace.getConfiguration('consoleLens').get<any[]>('alertRules', []);
      return Array.isArray(rules) ? rules.filter((r) => r && typeof r.pattern === 'string' && r.enabled !== false) : [];
    };
    const ruleSeen = new Map<string, number>();
    let lastAlertTs = store.entries.reduce((m, e) => Math.max(m, e.ts), 0);
    store.onDidChange(() => {
      const fresh = store!.entries.filter((e) => e.ts > lastAlertTs);
      if (!fresh.length) return;
      lastAlertTs = Math.max(lastAlertTs, ...fresh.map((e) => e.ts));
      const rules = alertRules();
      if (!rules.length) return;
      for (const rule of rules) {
        let re: RegExp;
        try { re = new RegExp(rule.pattern, rule.flags || 'i'); } catch { continue; }
        for (const e of fresh) {
          if (rule.level && e.level !== rule.level && !(rule.level === 'error' && e.kind === 'error')) continue;
          const text = (e.message ?? e.text ?? '') + ' ' + (e.file || '');
          if (!re.test(text)) continue;
          const key = rule.pattern + '|' + (rule.name || '') + '|' + text.slice(0, 120);
          const now = Date.now();
          if (now - (ruleSeen.get(key) || 0) < 10000) continue;
          ruleSeen.set(key, now);
          if (rule.notify === false) continue;
          vscode.window
            .showWarningMessage(`MLog alert${rule.name ? ' [' + rule.name + ']' : ''}: ${text.slice(0, 160)}`, 'Ver en viewer')
            .then((choice) => { if (choice) vscode.commands.executeCommand('consoleLens.openViewerAtEntry', e.ts); });
        }
      }
    });
  } catch {}

  // Code Runner runs node in a hidden child process (not the integrated terminal) by default,
  // so the terminal env injection never reaches it. Offer to switch it to the terminal.
  const codeRunner = (vscode.extensions as any)?.getExtension?.('formulahendry.code-runner');
  if (codeRunner) {
    const crCfg = vscode.workspace.getConfiguration('code-runner');
    const runInTerminal = crCfg.get<boolean>('runInTerminal', false);
    const prompted = context.globalState.get<boolean>('consoleLens.codeRunnerPrompted', false);
    if (!runInTerminal && !prompted) {
      context.globalState.update('consoleLens.codeRunnerPrompted', true);
      vscode.window
        .showInformationMessage(
          'MLog: Code Runner ejecuta Node en un proceso oculto y no recibe el hook. ¿Configurar Code Runner para ejecutar en la terminal integrada?',
          'Configurar Code Runner',
          'Usar MLog: Run Current File',
          'No mostrar más'
        )
        .then((choice) => {
          if (choice === 'Configurar Code Runner') {
            vscode.commands.executeCommand('consoleLens.configureCodeRunner');
          } else if (choice === 'Usar MLog: Run Current File') {
            vscode.commands.executeCommand('consoleLens.runCurrentFile');
          }
        });
    }
  }
}

export function deactivate(): void {
  store?.dispose();
  store = undefined;
}
