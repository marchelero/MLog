import * as vscode from 'vscode';
import { getConfig } from './config';
import * as path from 'path';
import { LogEntry, LogStore } from './logStore';
import { loadLogpoints, logpointsForFile } from './logpoints';

function norm(p: string): string {
  try {
    return path.normalize(p);
  } catch {
    return p;
  }
}

function samePath(a: string, b: string): boolean {
  return norm(a) === norm(b);
}

function isErrorEntry(e: LogEntry): boolean {
  return e.kind === 'error' || e.level === 'error';
}

/** Recent log/info/debug/trace/time entries use the configured "celeste" color; old ones are dimmed. */

function serializedToPlain(v: any): any {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(serializedToPlain);
  const t = v.t;
  if (t === 'undefined') return null;
  if (t === 'number' || t === 'bigint' || t === 'symbol' || t === 'function') return v.v;
  if (t === 'date' || t === 'regexp') return v.v;
  if (t === 'buffer') return `<Buffer ${v.bytes} bytes>`;
  if (t === 'typedarray') return `${v.ctor}(${v.bytes} bytes)`;
  if (t === 'promise') return 'Promise {}';
  if (t === 'error') {
    const o: any = { name: v.name, message: v.message };
    if (v.stack) o.stack = v.stack;
    if (v.props) o.props = serializedToPlain(v.props);
    return o;
  }
  if (t === 'array') return (v.items || []).map(serializedToPlain);
  if (t === 'map') {
    const o: any = {};
    (v.entries || []).forEach(([k, val]: any, i: number) => {
      const kk = typeof k === 'string' ? k : k && typeof k === 'object' && k.v !== undefined ? String(k.v) : String(i);
      o[kk] = serializedToPlain(val);
    });
    return o;
  }
  if (t === 'set') return (v.items || []).map(serializedToPlain);
  if (t === 'object') {
    const o: any = {};
    const src = v.props || {};
    for (const k of Object.keys(src)) o[k] = serializedToPlain(src[k]);
    return o;
  }
  return v;
}

export function prettyJsonForEntry(e: LogEntry): string {
  try {
    let val: any;
    const args = Array.isArray(e.args) ? e.args : [];
    if (args.length) {
      const objish = args.some((a: any) => a && typeof a === 'object' && (a.t === 'object' || a.t === 'array' || a.t === 'map' || a.t === 'set' || a.t === 'error' || a.t === 'date' || a.t === 'regexp' || a.t === 'buffer' || a.t === 'typedarray' || a.t === 'promise' || a.t === 'bigint' || a.t === 'symbol' || a.t === 'function'));
      if (objish) {
        const objs = args
          .filter((a: any) => a && typeof a === 'object' && (a.t === 'object' || a.t === 'array' || a.t === 'map' || a.t === 'set' || a.t === 'error' || a.t === 'date' || a.t === 'regexp' || a.t === 'buffer' || a.t === 'typedarray' || a.t === 'promise' || a.t === 'bigint' || a.t === 'symbol' || a.t === 'function'))
          .map(serializedToPlain);
        val = objs.length === 1 ? objs[0] : objs;
      }
    }
    if (val === undefined) {
      const t = String(e.text ?? e.message ?? '').trim();
      if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
        try {
          val = JSON.parse(t);
        } catch {
          val = undefined;
        }
      }
    }
    if (val === undefined || val === null) return '';
    const out = JSON.stringify(val, null, 2);
    if (!out) return '';
    return out.length > 20000 ? out.slice(0, 20000) + '\n… [truncado]' : out;
  } catch {
    return '';
  }
}



function isNetwork(e: LogEntry): boolean {
  return e.category === 'network' || !!(e as any).network;
}

function netEndpoint(e: LogEntry): string {
  const n: any = (e as any).network || {};
  let u = String(n.url || '');
  try {
    if (/^https?:\/\//i.test(u)) {
      const p = new URL(u);
      u = p.host + p.pathname + (p.search || '');
    }
  } catch {}
  const proto = n.protocol ? String(n.protocol).toUpperCase() + ' ' : '';
  const method = String(n.method || 'HTTP').toUpperCase();
  const status = n.error ? 'ERROR' : n.status != null ? String(n.status) : '';
  const dur = typeof n.durationMs === 'number' ? ` ${n.durationMs.toFixed ? n.durationMs.toFixed(1) : n.durationMs}ms` : '';
  return `📡 ${proto}${method} ${u}${status ? ' ' + status : ''}${dur}`;
}

function inlineNetwork(e: LogEntry): string {
  const n: any = (e as any).network || {};
  let u = String(n.url || '');
  try {
    if (/^https?:\/\//i.test(u)) {
      const p = new URL(u);
      u = p.host + p.pathname + (p.search || '');
    }
  } catch {}
  const method = String(n.method || 'HTTP').toUpperCase();
  const status = n.error ? 'ERROR' : n.status != null ? String(n.status) : '';
  const dur = typeof n.durationMs === 'number' ? ` ${n.durationMs.toFixed ? n.durationMs.toFixed(1) : n.durationMs}ms` : '';
  return `${method} ${u}${status ? ' ' + status : ''}${dur}`;
}

function bodyBlock(v: any): { text: string; lang: string } | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v);
      return { text: JSON.stringify(parsed, null, 2), lang: 'json' };
    } catch {
      return { text: v.slice(0, 6000), lang: 'text' };
    }
  }
  try {
    return { text: JSON.stringify(v, null, 2), lang: 'json' };
  } catch {
    return { text: String(v), lang: 'text' };
  }
}

function appendNetworkHover(md: vscode.MarkdownString, e: LogEntry, hoverColor: string): void {
  const n: any = (e as any).network || {};
  const method = String(n.method || 'HTTP').toUpperCase();
  const proto = n.protocol ? ` (${n.protocol})` : '';
  const status = n.status != null ? `**${n.status}**${n.statusText ? ' ' + escapeMd(String(n.statusText)) : ''}` : '';
  const dur = typeof n.durationMs === 'number' ? `${n.durationMs}ms` : '';
  const parts: string[] = [];
  if (status) parts.push('status ' + status);
  if (dur) parts.push(dur);
  const statusColor = n.error || (typeof n.status === 'number' && n.status >= 400) ? '#FF6B6B' : '#34D399';
  md.appendMarkdown(`\n**<span style="color:#A78BFA;">📡 ${method}${proto}</span>** \`${escapeMd(String(n.url || ''))}\`${parts.length ? ' · ' + parts.join(' · ') : ''}\n\n`);
  if (n.error) md.appendMarkdown(`> **Error:** <span style="color:#FF6B6B;">${escapeHtml(String(n.error))}${n.errorCode ? ' (' + escapeHtml(String(n.errorCode)) + ')' : ''}</span>\n\n`);
  else if (n.status != null) md.appendMarkdown(`> <span style="color:${statusColor};">● HTTP ${escapeHtml(String(n.status))}${n.statusText ? ' ' + escapeHtml(String(n.statusText)) : ''}</span>${dur ? ' · ' + dur : ''}\n\n`);
  const addSection = (label: string, val: any) => {
    const b = bodyBlock(val);
    if (!b) return;
    md.appendMarkdown(`**${label}**\n`);
    md.appendCodeblock(b.text, b.lang);
  };
  addSection('Request headers', n.requestHeaders);
  addSection('Request body (enviado)', n.requestBody);
  addSection('Response headers', n.responseHeaders);
  addSection('Response body (recibido)', n.responseBody);
  if (n.message !== undefined || n.frame) {
    const extra = Object.assign({}, n);
    delete extra.requestHeaders; delete extra.requestBody; delete extra.responseHeaders; delete extra.responseBody;
    md.appendCodeblock(JSON.stringify(extra, null, 2), 'json');
  }
  const curlArg = encodeURIComponent(JSON.stringify([e.ts]));
  md.appendMarkdown(`\n$(terminal) [Copiar como cURL](command:mlog.copyCurl?${curlArg})\n`);
}

function entryColor(e: LogEntry, isRecent: boolean, logColor: string): string {
  if (!isRecent) {
    if (isErrorEntry(e)) return '#F14C4C80';
    if (e.level === 'warn') return '#CCA70080';
    return '#8B949E80';
  }
  if (isErrorEntry(e)) return '#F14C4C';
  if (e.level === 'warn') return '#CCA700';
  return logColor;
}

export class DecorationManager implements vscode.Disposable {
  private disposables: vscode.Disposable[] = [];
  private types = new Map<string, vscode.TextEditorDecorationType>();
  private logpointType: vscode.TextEditorDecorationType | undefined;
  private logpointColor = '';
  private store: LogStore;
  private timer: NodeJS.Timeout;
  private debounceTimer: NodeJS.Timeout | undefined;

  constructor(store: LogStore) {
    this.store = store;
    this.disposables.push(vscode.window.onDidChangeVisibleTextEditors(() => this.refresh()));
    this.disposables.push(vscode.workspace.onDidChangeTextDocument(() => this.refresh()));
    this.disposables.push(vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('mlog')) this.refresh();
    }));
    this.disposables.push(store.onDidChange(() => this.scheduleRefresh()));
    // Old (dimmed) entries fade automatically as time passes.
    this.timer = setInterval(() => this.refresh(), 15000);
    if (this.timer && typeof (this.timer as any).unref === 'function') (this.timer as any).unref();
  }

  private scheduleRefresh(): void {
    if (this.debounceTimer) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      this.refresh();
    }, 80);
    if (typeof (this.debounceTimer as any).unref === 'function') (this.debounceTimer as any).unref();
  }

  private typeFor(key: string, color: string): vscode.TextEditorDecorationType {
    let t = this.types.get(key);
    if (!t) {
      t = vscode.window.createTextEditorDecorationType({
        after: {
          color,
          fontStyle: 'normal',
          fontWeight: '500',
          margin: '0 0 0 1.2em',
          textDecoration: 'none'
        },
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
      });
      this.types.set(key, t);
    }
    return t;
  }

  private ensureLogpointType(color: string): vscode.TextEditorDecorationType {
    if (!this.logpointType || this.logpointColor !== color) {
      if (this.logpointType) {
        try {
          this.logpointType.dispose();
        } catch {}
      }
      this.logpointType = vscode.window.createTextEditorDecorationType({
        after: {
          color,
          fontStyle: 'italic',
          margin: '0 0 0 1em'
        },
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
      });
      this.logpointColor = color;
    }
    return this.logpointType;
  }

  refresh(): void {
    const cfg = getConfig();
    const enabled = cfg.get<boolean>('showInlineDecorations', true);
    const maxLen = cfg.get<number>('maxInlineLength', 160);
    const logColor = cfg.get<string>('logColor', '#4FC3F7') || '#4FC3F7';
    const recentSeconds = Math.max(5, cfg.get<number>('recentHighlightSeconds', 180));
    const recentMs = recentSeconds * 1000;
    const dimOld = cfg.get<boolean>('dimOldLogs', true);
    for (const editor of vscode.window.visibleTextEditors) {
      if (!enabled || editor.document.uri.scheme !== 'file') {
        this.clearEditor(editor);
        continue;
      }
      this.decorateEditor(editor, this.store.workspaceEntries(), maxLen, logColor, recentMs, dimOld);
    }
  }

  private clearEditor(editor: vscode.TextEditor): void {
    for (const t of this.types.values()) editor.setDecorations(t, []);
    if (this.logpointType) editor.setDecorations(this.logpointType, []);
  }

  private decorateEditor(
    editor: vscode.TextEditor,
    entries: LogEntry[],
    maxLen: number,
    logColor: string,
    recentMs: number,
    dimOld: boolean
  ): void {
    const doc = editor.document;
    const docPath = doc.uri.fsPath;
    const byFile = entries.filter((e) => !!e.file && samePath(e.file, docPath));
    const byLine = new Map<number, LogEntry[]>();
    for (const e of byFile) {
      const line = (e.line ?? 0) - 1;
      if (line < 0 || line >= doc.lineCount) continue;
      const arr = byLine.get(line);
      if (arr) arr.push(e);
      else byLine.set(line, [e]);
    }

    const now = Date.now();
    const isRecent = (e: LogEntry) => now - e.ts <= recentMs;
    const buckets = new Map<string, vscode.DecorationOptions[]>();
    for (const [line, list] of byLine) {
      const latest = list[list.length - 1];
      const lineText = doc.lineAt(line);
      const endPos = new vscode.Position(line, lineText.text.length);
      const raw = (latest.text ?? latest.message ?? '').replace(/\s+/g, ' ').trim();
      const latestNet = isNetwork(latest);
      let preview = latestNet ? inlineNetwork(latest) : raw;
      preview = preview.length > maxLen ? preview.slice(0, maxLen - 1) + '…' : preview;
      if (!preview) preview = latest.kind === 'error' ? 'Error' : `${latest.level}`;
      if (list.length > 1) preview += ` (+${list.length - 1})`;
      const prefix = latestNet ? '📡 ' : latest.logpoint ? '◇ ' : isErrorEntry(latest) ? '✖ ' : latest.level === 'warn' ? '▲ ' : latest.category === 'db' ? '▣ ' : latest.category === 'graphql' ? '◈ ' : latest.category === 'request' ? '→ ' : latest.category === 'grpc' ? '⚡ ' : latest.category === 'performance' ? '⏱ ' : '◀ ';
      preview = prefix + preview;

      const latestRecent = isRecent(latest);
      const md = new vscode.MarkdownString();
      md.isTrusted = true; // required for command links; all interpolated text is escaped below
      md.supportHtml = true;
      md.supportThemeIcons = true;
      const countLabel = `${list.length} ${list.length === 1 ? 'entrada' : 'entradas'}`;
      md.appendMarkdown(`### <span style="color:${logColor};">◈</span> MLog\n\n\`${countLabel}\`${latest.sourceMapped ? ' · \`source-mapped\`' : ''} · capturado en runtime\n`);
      const seen = list.slice(-5);
      seen.forEach((e, idx) => {
        const time = new Date(e.ts).toLocaleTimeString();
        const eRecent = isRecent(e);
        const hoverColor = eRecent ? entryColor(e, true, logColor) : isErrorEntry(e) ? '#8B5A5A' : e.level === 'warn' ? '#8A7A4A' : '#8B949E';
        const pretty = prettyJsonForEntry(e);
        const eArg = encodeURIComponent(JSON.stringify([e.ts]));
        const eFileArg = encodeURIComponent(JSON.stringify([e.file || '']));
        const icon = (cmd: string, arg: string, title: string, codicon: string) =>
          `<a href="command:${cmd}?${arg}" title="${title}"><span class="codicon ${codicon}"></span></a>`;
        const actions = [
          icon('mlog.copyEntryValue', eArg, 'Copiar valor', 'codicon-copy'),
          ...(pretty ? [icon('mlog.copyEntryJson', eArg, 'Copiar JSON formateado', 'codicon-json')] : []),
          ...(isNetwork(e) ? [icon('mlog.copyCurl', eArg, 'Copiar petición como cURL', 'codicon-terminal')] : []),
          icon('mlog.openViewerAtEntry', eArg, 'Ver esta entrada en el Log Viewer', 'codicon-output'),
          icon('mlog.filterViewerByFile', eFileArg, 'Ver solo logs de este archivo', 'codicon-filter'),
          icon('mlog.comparePreviousValue', eArg, 'Comparar con el valor anterior', 'codicon-diff')
        ].join(' &nbsp; ');
        const isErr = isErrorEntry(e);
        const isWarn = e.level === 'warn';
        const sevIcon = isErr ? '✖' : isWarn ? '▲' : isNetwork(e) ? '📡' : e.category === 'db' ? '▣' : e.category === 'graphql' ? '◈' : e.category === 'request' ? '→' : '◀';
        const sevColor = isErr ? '#FF6B6B' : isWarn ? '#FFD166' : isNetwork(e) ? '#A78BFA' : e.category === 'db' ? '#34D399' : e.category === 'graphql' ? '#F472B6' : logColor;
        md.appendMarkdown(`\n---\n\n`);
        const loc = e.file ? ` · \`${escapeMd(String(e.file).split(/[\\/]/).slice(-2).join('/'))}:${e.line || '?'}\`${e.sourceMapped ? ' *→ mapped*' : ''}` : '';
        md.appendMarkdown(`**<span style="color:${sevColor};">${sevIcon} ${String(e.level || 'log').toUpperCase()}</span>** · <small><span style="color:var(--vscode-editorLightBulb-foreground);">${time}</span></small>${loc} &nbsp; ${actions}\n\n`);
        md.appendMarkdown(`<span style="color:${hoverColor}; font-size:1.02em;">${escapeHtml((e.text ?? e.message ?? '').slice(0, 700))}</span>\n`);
        if (isNetwork(e)) {
          appendNetworkHover(md, e, hoverColor);
        } else if (pretty) {
          md.appendCodeblock(pretty, 'json');
        }
        if (e.stack) {
          md.appendMarkdown(`\n**Stack**\n`);
          md.appendCodeblock(e.stack.split('\n').slice(0, 7).join('\n'), 'text');
        }
      });
      const copyArg = encodeURIComponent(JSON.stringify([latest.ts]));
      const fileArg = encodeURIComponent(JSON.stringify([latest.file || '']));
      const entryArg = encodeURIComponent(JSON.stringify([latest.ts]));
      const latestPretty = prettyJsonForEntry(latest);
      md.appendMarkdown(
        `\n---\n\n$(copy) [Copiar valor](command:mlog.copyEntryValue?${copyArg})` +
          (latestPretty ? ` &nbsp;·&nbsp; $(json) [Copiar JSON](command:mlog.copyEntryJson?${copyArg})` : '') +
          ` &nbsp;·&nbsp; $(filter) [Filtrar archivo](command:mlog.filterViewerByFile?${fileArg}) &nbsp;·&nbsp; $(output) [Ver en MLog Viewer](command:mlog.openViewerAtEntry?${entryArg})\n`
      );

      const isError = isErrorEntry(latest);
      const color = entryColor(latest, latestRecent, logColor);
      const showDim = !latestRecent && dimOld;
      // When dimOldLogs is false, old entries keep the normal recent color instead of fading.
      const finalColor = !latestRecent && !dimOld ? entryColor(latest, true, logColor) : color;
      const key = `${isError ? 'error' : latest.level}|${finalColor}`;
      this.typeFor(key, finalColor);
      const opts: vscode.DecorationOptions = {
        range: new vscode.Range(endPos, endPos),
        hoverMessage: md,
        renderOptions: {
          after: {
            contentText: `  ${preview}`,
            color: finalColor,
            fontStyle: showDim ? 'italic' : 'italic'
          }
        }
      };
      const arr = buckets.get(key);
      if (arr) arr.push(opts);
      else buckets.set(key, [opts]);
    }

    for (const [key, t] of this.types) {
      editor.setDecorations(t, buckets.get(key) ?? []);
    }

    // Logpoint markers (also "logs": celeste)
    const lpType = this.ensureLogpointType(logColor);
    const lpOpts: vscode.DecorationOptions[] = [];
    for (const lp of logpointsForFile(loadLogpoints(), docPath)) {
      const line = lp.line - 1;
      if (line < 0 || line >= doc.lineCount) continue;
      const end = new vscode.Position(line, doc.lineAt(line).text.length);
      const lpMd = new vscode.MarkdownString();
      lpMd.isTrusted = true;
      lpMd.supportHtml = true;
      lpMd.supportThemeIcons = true;
      lpMd.appendMarkdown(`### <span style="color:${logColor};">◇</span> MLog ${lp.type}point\n\n\`${escapeMd(lp.expr)}\`${lp.condition ? '\n\n**Condición:** `' + escapeMd(lp.condition) + '`' : ''}${lp.label ? '\n\n**Etiqueta:** ' + escapeMd(lp.label) : ''}${lp.pair ? '\n\n**Par:** `' + escapeMd(lp.pair) + '` (' + lp.role + ')' : ''}\n\n---\n\n`);
      const lpArg = encodeURIComponent(JSON.stringify([lp.id]));
      lpMd.appendMarkdown(`$(edit) [Editar](command:mlog.editLogpoint?${lpArg}) &nbsp;·&nbsp; $(trash) [Eliminar](command:mlog.removeLogpointById?${lpArg})`);
      lpOpts.push({
        range: new vscode.Range(end, end),
        hoverMessage: lpMd,
        renderOptions: {
          after: {
            contentText: `  ◇ ${lp.type}point: ${lp.expr}${lp.condition ? ' if ' + lp.condition : ''}`,
            color: logColor,
            fontStyle: 'italic'
          }
        }
      });
    }
    editor.setDecorations(lpType, lpOpts);
  }

  dispose(): void {
    clearInterval(this.timer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    for (const d of this.disposables) d.dispose();
    for (const t of this.types.values()) t.dispose();
    this.types.clear();
    if (this.logpointType) {
      try {
        this.logpointType.dispose();
      } catch {}
    }
  }
}

function escapeMd(s: string): string {
  return s.replace(/[`*_\[\]<>]/g, '\\$&').replace(/\r?\n/g, ' ');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
