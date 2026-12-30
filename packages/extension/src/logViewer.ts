import * as vscode from 'vscode';
import { getConfig } from './config';
import * as path from 'path';
import { homeDir, LogEntry, LogStore } from './logStore';

function nonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}

function toViewEntry(e: LogEntry): any {
  let rel = e.file || '';
  if (rel && e.project && rel.startsWith(e.project)) {
    const r = path.relative(e.project, rel);
    if (!r.startsWith('..')) rel = r;
  }
  return {
    ts: e.ts,
    kind: e.kind,
    level: e.level,
    text: e.text ?? e.message ?? '',
    stack: e.stack || '',
    origin: e.origin || '',
    file: rel,
    absFile: e.file || '',
    line: e.line ?? null,
    column: e.column ?? null,
    project: e.project || '',
    pid: e.pid ?? null,
    tool: e.tool || '',
    sessionId: (e as any).sessionId || '',
    sourceMapped: !!e.sourceMapped,
    generatedFile: e.generatedFile || '',
    category: (e as any).category || '',
    logpoint: (e as any).logpoint || null,
    network: (e as any).network || null,
    requestId: (e as any).requestId || '',
    testName: (e as any).testName || '',
    worker: !!(e as any).worker,
    threadId: (e as any).threadId ?? null,
    overheadUs: (e as any).overheadUs ?? null,
    request: (e as any).request || null,
    traceId: (e as any).traceId || '',
    spanId: (e as any).spanId || '',
    route: (e as any).route || '',
    db: (e as any).db || null,
    snapshot: (e as any).snapshot || '',
    componentStack: (e as any).componentStack || '',
    screenshot: (e as any).screenshot || '',
    args: Array.isArray(e.args) ? e.args : []
  };
}

export class LogViewerPanel {
  private static current: LogViewerPanel | undefined;
  static highlights: string[] = [];
  private panel: vscode.WebviewPanel;
  private store: LogStore;
  private disposables: vscode.Disposable[] = [];

  static show(store: LogStore, extensionUri: vscode.Uri, search?: string): void {
    LogViewerPanel.open(store, extensionUri, typeof search === 'string' ? [{ type: 'setSearch', search }] : []);
  }

  /** Opens the viewer with the structured file filter set to `file` (absolute or partial path). */
  static showFile(store: LogStore, extensionUri: vscode.Uri, file?: string): void {
    LogViewerPanel.open(store, extensionUri, [{ type: 'setFileFilter', file: file || '' }]);
  }

  /** Opens the viewer and scrolls/highlights the entry with timestamp `ts`. */
  static showEntry(store: LogStore, extensionUri: vscode.Uri, ts?: number): void {
    LogViewerPanel.open(store, extensionUri, ts !== undefined ? [{ type: 'revealEntry', ts }] : []);
  }

  private static open(store: LogStore, extensionUri: vscode.Uri, messages: any[]): void {
    const deliver = (panel: LogViewerPanel) => {
      for (const m of messages) panel.panel.webview.postMessage(m);
      panel.post();
    };
    if (LogViewerPanel.current) {
      LogViewerPanel.current.panel.reveal(vscode.ViewColumn.One);
      deliver(LogViewerPanel.current);
      return;
    }
    const panel = new LogViewerPanel(store, extensionUri);
    LogViewerPanel.current = panel;
    if (messages.length) setTimeout(() => deliver(panel), 150);
  }

  static setHighlights(highlights: string[]): void {
    LogViewerPanel.highlights = highlights.slice(0, 32);
    LogViewerPanel.current?.post();
  }

  private constructor(store: LogStore, extensionUri: vscode.Uri) {
    this.store = store;
    this.panel = vscode.window.createWebviewPanel(
      'mlog.viewer',
      'MLog: Log Viewer',
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [extensionUri, vscode.Uri.file(path.join(homeDir(), 'screenshots'))] }
    );
    this.panel.webview.html = this.html();
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage((msg) => this.onMessage(msg), null, this.disposables);
    this.disposables.push(store.onDidChange(() => this.post()));
  }

  private onMessage(msg: any): void {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready') {
      this.post();
    } else if (msg.type === 'clear') {
      this.store.clear();
    } else if (msg.type === 'open' && typeof msg.file === 'string' && msg.file.length < 4096) {
      const line = Math.max(0, (Number(msg.line) || 1) - 1);
      const col = Math.max(0, (Number(msg.column) || 1) - 1);
      vscode.workspace.openTextDocument(vscode.Uri.file(msg.file)).then(
        (doc) => vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true }).then((ed) => {
          const pos = new vscode.Position(Math.min(line, Math.max(0, doc.lineCount - 1)), Math.min(col, doc.lineAt(Math.min(line, doc.lineCount - 1)).text.length));
          ed.selection = new vscode.Selection(pos, pos);
          ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        }),
        () => vscode.window.showWarningMessage('MLog: no se pudo abrir ' + msg.file)
      );
    } else if (msg.type === 'compare') {
      this.compare(msg.a, msg.b);
    } else if (msg.type === 'export') {
      vscode.commands.executeCommand('mlog.exportLogs');
    } else if (msg.type === 'compareRuns') {
      vscode.commands.executeCommand('mlog.compareRuns');
    } else if (msg.type === 'exportBundle') {
      vscode.commands.executeCommand('mlog.exportBundle');
    } else if (msg.type === 'copy' && typeof msg.text === 'string' && msg.text.length < 300000) {
      vscode.env.clipboard.writeText(msg.text);
    } else if (msg.type === 'copyCurl' && typeof msg.ts === 'number') {
      vscode.commands.executeCommand('mlog.copyCurl', msg.ts);
    }
  }

  private async compare(a: any, b: any): Promise<void> {
    const fmt = (x: any) => JSON.stringify({ ts: x.ts, level: x.level, file: x.file, line: x.line, text: x.text, args: x.args }, null, 2) || '';
    try {
      const left = await vscode.workspace.openTextDocument({ language: 'json', content: fmt(a) });
      const right = await vscode.workspace.openTextDocument({ language: 'json', content: fmt(b) });
      await vscode.commands.executeCommand('vscode.diff', left.uri, right.uri, 'MLog: diff de valores');
    } catch {
      vscode.window.showWarningMessage('MLog: no se pudo abrir el diff.');
    }
  }

  private post(): void {
    const entries = this.store.workspaceEntries().slice(-1500).map(toViewEntry);
    for (const e of entries) {
      if (e.screenshot) {
        try { e.screenshotUri = this.panel.webview.asWebviewUri(vscode.Uri.file(e.screenshot)).toString(); } catch {}
      }
    }
    const cfg = getConfig();
    const autoScroll = cfg.get<boolean>('viewerAutoScroll', true);
    const logColor = cfg.get<string>('logColor', '#4FC3F7') || '#4FC3F7';
    const recentWindowMs = Math.max(5, cfg.get<number>('recentHighlightSeconds', 180)) * 1000;
    const dimOldLogs = cfg.get<boolean>('dimOldLogs', true);
    this.panel?.webview.postMessage({ type: 'entries', entries, autoScroll, highlights: LogViewerPanel.highlights, logColor, recentWindowMs, dimOldLogs });
  }

  private html(): string {
    const n = nonce();
    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${n}'; img-src 'self' data: ${this.panel.webview.cspSource};" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>MLog</title>
<style>
  :root {
    --cl-accent: #4FC3F7; --cl-accent-soft: rgba(79, 195, 247, 0.12); --cl-accent-border: rgba(79, 195, 247, 0.38);
    --cl-red: #FF6B6B; --cl-amber: #FFD166; --cl-violet: #A78BFA; --cl-green: #34D399; --cl-pink: #F472B6; --cl-blue: #60A5FA;
    --cl-muted: var(--vscode-descriptionForeground, #94a3b8);
    --cl-panel: var(--vscode-sideBar-background, var(--vscode-editor-background, #111827));
    --cl-border: rgba(148, 163, 184, 0.18); --cl-surface: rgba(148, 163, 184, 0.06);
    --cl-mono: var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    --cl-ui: var(--vscode-font-family, system-ui, -apple-system, "Segoe UI", sans-serif);
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body { font-family: var(--cl-ui); font-size: var(--vscode-font-size, 13px); color: var(--vscode-foreground); padding: 0; margin: 0; background: var(--vscode-editor-background, #0f172a); -webkit-font-smoothing: antialiased; }
  ::-webkit-scrollbar { width: 10px; height: 10px; }
  ::-webkit-scrollbar-thumb { background: rgba(79, 195, 247, 0.28); border-radius: 999px; border: 2px solid transparent; background-clip: padding-box; }
  ::-webkit-scrollbar-thumb:hover { background: rgba(79, 195, 247, 0.5); background-clip: padding-box; border: 2px solid transparent; }
  header#appHeader { position: sticky; top: 0; z-index: 6; display: flex; align-items: center; gap: 14px; padding: 9px 16px; background: color-mix(in srgb, var(--cl-panel) 88%, transparent); backdrop-filter: blur(14px); border-bottom: 1px solid var(--cl-border); }
  .brand { display: flex; align-items: center; gap: 10px; min-width: max-content; }
  .logo { width: 32px; height: 32px; border-radius: 10px; display: grid; place-items: center; font-size: 17px; font-weight: 800; color: #04121f; background: linear-gradient(135deg, #7dd3fc 0%, var(--cl-accent) 45%, #818cf8 100%); box-shadow: 0 4px 18px rgba(79, 195, 247, 0.35); }
  .brand-text { display: flex; flex-direction: column; line-height: 1.1; }
  .brand-name { font-weight: 750; font-size: 1.08em; letter-spacing: 0.02em; }
  .brand-sub { font-size: 0.68em; color: var(--cl-muted); letter-spacing: 0.12em; text-transform: uppercase; margin-top: 2px; }
  .search-box { position: relative; flex: 1; min-width: 180px; max-width: 560px; }
  .search-box .search-icon { position: absolute; left: 11px; top: 50%; transform: translateY(-50%); color: var(--cl-muted); font-size: 1.05em; pointer-events: none; }
  .search-box input#search { width: 100%; padding-left: 32px; height: 34px; border-radius: 10px; font-size: 0.95em; }
  .header-right { margin-left: auto; display: flex; align-items: center; gap: 8px; }
  .live-pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 0.72em; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; border: 1px solid var(--cl-border); color: var(--cl-muted); white-space: nowrap; }
  .live-pill.on { color: var(--cl-green); border-color: rgba(52, 211, 153, 0.45); background: rgba(52, 211, 153, 0.1); }
  .live-pill.on::before { content: '●'; animation: pulse 1.4s ease-in-out infinite; }
  .live-pill.off::before { content: '○'; }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
  input, select, button { font-family: inherit; font-size: 0.9em; color: var(--vscode-input-foreground, var(--vscode-foreground)); background: var(--vscode-input-background, rgba(148, 163, 184, 0.1)); border: 1px solid var(--cl-border); border-radius: 8px; padding: 4px 9px; height: 28px; outline: none; transition: border-color 0.12s, background 0.12s, box-shadow 0.12s, transform 0.08s; }
  input:hover, select:hover, button:hover { border-color: var(--cl-accent-border); }
  input:focus, select:focus { border-color: var(--cl-accent); box-shadow: 0 0 0 2px var(--cl-accent-soft); }
  input[type="search"], input[type="number"] { font-family: var(--cl-mono); font-size: 0.86em; }
  input::placeholder { color: var(--cl-muted); opacity: 0.75; }
  button { cursor: pointer; background: var(--vscode-button-background, #0ea5e9); color: var(--vscode-button-foreground, #03121d); border-color: transparent; font-weight: 600; white-space: nowrap; }
  button:hover { filter: brightness(1.08); border-color: transparent; }
  button:active { transform: translateY(1px); }
  button.secondary { background: var(--cl-surface); color: var(--vscode-foreground); border: 1px solid var(--cl-border); font-weight: 500; }
  button.secondary:hover { background: var(--cl-accent-soft); border-color: var(--cl-accent-border); color: var(--cl-accent); }
  label.chk { display: inline-flex; gap: 5px; align-items: center; height: 28px; padding: 0 9px; border: 1px solid var(--cl-border); border-radius: 8px; font-size: 0.82em; color: var(--cl-muted); cursor: pointer; user-select: none; background: transparent; transition: border-color 0.12s, background 0.12s, color 0.12s; white-space: nowrap; }
  label.chk:hover { border-color: var(--cl-accent-border); color: var(--vscode-foreground); }
  label.chk:has(input:checked) { background: var(--cl-accent-soft); border-color: var(--cl-accent-border); color: var(--cl-accent); }
  label.chk input { accent-color: var(--cl-accent); width: 13px; height: 13px; margin: 0; }
  .count { margin-left: auto; padding: 4px 11px; border-radius: 999px; font-family: var(--cl-mono); font-size: 0.76em; color: var(--cl-accent); background: var(--cl-accent-soft); border: 1px solid var(--cl-accent-border); white-space: nowrap; }
  .toolbar { position: sticky; top: 51px; z-index: 5; display: flex; flex-wrap: wrap; gap: 7px; align-items: center; padding: 8px 16px; background: color-mix(in srgb, var(--cl-panel) 92%, transparent); backdrop-filter: blur(12px); border-bottom: 1px solid var(--cl-border); }
  .tb-group { display: inline-flex; align-items: center; gap: 6px; padding: 2px 6px 2px 2px; border-radius: 10px; }
  .tb-group + .tb-group { border-left: 1px solid var(--cl-border); padding-left: 10px; }
  .tb-label { font-size: 0.68em; letter-spacing: 0.08em; text-transform: uppercase; color: var(--cl-muted); margin-right: 2px; }
  #breadcrumb { display: none; margin: 8px 16px 0; padding: 6px 11px; border-left: 3px solid var(--cl-accent); border-radius: 0 8px 8px 0; background: var(--cl-accent-soft); font-family: var(--cl-mono); font-size: 0.8em; color: var(--cl-accent); }
  #compareBar { display: none; position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%); z-index: 20; align-items: center; gap: 9px; padding: 8px 12px; border-radius: 999px; background: var(--cl-panel); border: 1px solid var(--cl-accent-border); box-shadow: 0 12px 34px rgba(0,0,0,0.38); }
  #compareBar #compareText { font-size: 0.84em; color: var(--cl-accent); font-weight: 600; }
  #help { margin: 8px 16px 0; padding: 12px 16px; border-radius: 12px; border: 1px solid var(--cl-border); border-left: 3px solid var(--cl-accent); background: linear-gradient(135deg, var(--cl-accent-soft), transparent 60%); font-size: 0.88em; line-height: 1.7; color: var(--cl-muted); }
  #help b { color: var(--vscode-foreground); }
  code, kbd { font-family: var(--cl-mono); background: rgba(79, 195, 247, 0.1); color: var(--cl-accent); padding: 1px 6px; border-radius: 5px; border: 1px solid rgba(79, 195, 247, 0.2); font-size: 0.92em; }
  #list { padding: 10px 14px 48px; display: flex; flex-direction: column; gap: 6px; }
  .row { display: grid; grid-template-columns: 20px 84px 96px minmax(0, 1fr); gap: 9px; align-items: flex-start; padding: 9px 12px 9px 9px; border-radius: 11px; border: 1px solid rgba(148, 163, 184, 0.14); border-left: 3px solid rgba(148, 163, 184, 0.45); background: rgba(148, 163, 184, 0.035); transition: background 0.12s, border-color 0.12s, box-shadow 0.12s; }
  .row:hover { background: var(--vscode-list-hoverBackground, rgba(148, 163, 184, 0.09)); border-color: rgba(148, 163, 184, 0.28); box-shadow: 0 2px 12px rgba(0,0,0,0.12); }
  .row.sev-log { border-left-color: var(--cl-accent); }
  .row.sev-error { border-left-color: var(--cl-red); background: linear-gradient(90deg, rgba(255, 107, 107, 0.09), rgba(255, 107, 107, 0.015) 45%, transparent); }
  .row.sev-warn { border-left-color: var(--cl-amber); background: linear-gradient(90deg, rgba(255, 209, 102, 0.075), transparent 45%); }
  .row.sev-network { border-left-color: var(--cl-violet); background: linear-gradient(90deg, rgba(167, 139, 250, 0.08), transparent 45%); }
  .row.sev-db { border-left-color: var(--cl-green); background: linear-gradient(90deg, rgba(52, 211, 153, 0.07), transparent 45%); }
  .row.sev-graphql { border-left-color: var(--cl-pink); background: linear-gradient(90deg, rgba(244, 114, 182, 0.07), transparent 45%); }
  .row.sev-request { border-left-color: var(--cl-blue); }
  .row.hl { box-shadow: inset 4px 0 0 var(--hl-color, var(--cl-accent)); }
  .row.focus-row { outline: 2px solid var(--cl-accent); outline-offset: 1px; background: var(--cl-accent-soft); }
  .row.selected { background: var(--cl-accent-soft); }
  .row .sel { accent-color: var(--cl-accent); width: 14px; height: 14px; margin: 3px 0 0 1px; cursor: pointer; }
  .time { font-family: var(--cl-mono); font-size: 0.78em; color: var(--cl-muted); white-space: nowrap; padding-top: 3px; font-variant-numeric: tabular-nums; }
  .lvl { display: inline-flex; align-items: center; gap: 5px; width: fit-content; padding: 2px 8px; border-radius: 999px; font-size: 0.71em; font-weight: 750; letter-spacing: 0.045em; text-transform: uppercase; border: 1px solid rgba(148, 163, 184, 0.25); color: var(--cl-muted); background: rgba(148, 163, 184, 0.08); white-space: nowrap; line-height: 1.5; }
  .row.sev-log .lvl, .lvl.log, .lvl.info, .lvl.debug, .lvl.trace { color: var(--cl-accent); border-color: var(--cl-accent-border); background: var(--cl-accent-soft); }
  .lvl.error, .row.sev-error .lvl { color: var(--cl-red); border-color: rgba(255, 107, 107, 0.45); background: rgba(255, 107, 107, 0.12); }
  .lvl.warn, .row.sev-warn .lvl { color: var(--cl-amber); border-color: rgba(255, 209, 102, 0.45); background: rgba(255, 209, 102, 0.1); }
  .row.sev-network .lvl { color: var(--cl-violet); border-color: rgba(167, 139, 250, 0.45); background: rgba(167, 139, 250, 0.12); }
  .row.sev-db .lvl { color: var(--cl-green); border-color: rgba(52, 211, 153, 0.45); background: rgba(52, 211, 153, 0.11); }
  .row.sev-graphql .lvl { color: var(--cl-pink); border-color: rgba(244, 114, 182, 0.45); background: rgba(244, 114, 182, 0.11); }
  .row.sev-request .lvl { color: var(--cl-blue); border-color: rgba(96, 165, 250, 0.45); background: rgba(96, 165, 250, 0.11); }
  .main { min-width: 0; }
  .text { white-space: pre-wrap; word-break: break-word; font-family: var(--cl-mono); font-size: 0.92em; line-height: 1.5; color: var(--vscode-foreground); }
  .row.recent-log .text { color: var(--cl-log, #4FC3F7); }
  .row.old .text, .row.old .lvl, .row.old .time, .row.old .meta { opacity: 0.5; }
  .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 5px; font-size: 0.76em; color: var(--cl-muted); }
  .meta a { color: var(--cl-accent); text-decoration: none; font-family: var(--cl-mono); padding: 1px 0; }
  .meta a:hover { text-decoration: underline; }
  .meta .req, .meta .badge, .meta .test-name { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; font-family: var(--cl-mono); font-size: 0.94em; background: var(--cl-accent-soft); border: 1px solid var(--cl-accent-border); color: var(--cl-accent); }
  .meta .req { cursor: pointer; }
  .meta .badge { background: color-mix(in srgb, var(--hl-color) 18%, transparent); border-color: var(--hl-color); color: var(--hl-color); }
  .meta .test-name { color: var(--cl-amber); border-color: rgba(255,209,102,.35); background: rgba(255,209,102,.08); }
  button.copy-btn { height: auto; padding: 2px 8px; font-size: 0.72em; font-weight: 500; border-radius: 6px; }
  .tree { margin-top: 8px; padding: 8px 11px; border-radius: 9px; background: rgba(15, 23, 42, 0.35); border: 1px solid var(--cl-border); font-family: var(--cl-mono); font-size: 0.86em; line-height: 1.5; }
  .tree details { margin-left: 10px; border-left: 1px dotted rgba(148, 163, 184, 0.35); padding-left: 9px; }
  .tree summary { cursor: pointer; color: var(--cl-accent); }
  .tree .prim { color: var(--vscode-debugTokenExpression-string, #a5d6ff); }
  .tree .num { color: var(--vscode-debugTokenExpression-number, #86efac); }
  .tree .key { color: var(--vscode-debugTokenExpression-name, #7dd3fc); }
  .tree .node { cursor: pointer; }
  .json-box { margin-top: 7px; }
  .json-box summary { cursor: pointer; font-size: 0.8em; color: var(--cl-accent); font-weight: 600; letter-spacing: 0.02em; width: fit-content; padding: 2px 0; }
  .json-box summary:hover { text-decoration: underline; }
  pre.json-pretty { margin: 6px 0 0; padding: 10px 12px; background: rgba(15, 23, 42, 0.4); border: 1px solid var(--cl-border); border-left: 3px solid var(--cl-accent); border-radius: 9px; color: var(--cl-log, #4FC3F7); font-family: var(--cl-mono); font-size: 0.84em; line-height: 1.5; white-space: pre; overflow-x: auto; }
  pre.stack { margin: 6px 0 0; padding: 9px 11px; background: rgba(255, 107, 107, 0.07); border: 1px solid rgba(255, 107, 107, 0.22); border-left: 3px solid var(--cl-red); border-radius: 9px; font-family: var(--cl-mono); font-size: 0.84em; white-space: pre-wrap; overflow-x: auto; color: var(--vscode-foreground); }
  .net-box summary { color: var(--cl-violet); }
  .net-box pre.json-pretty { border-left-color: var(--cl-violet); }
  .net-label { font-size: 0.82em; color: var(--cl-violet); margin-top: 6px; font-weight: 600; }
  .net-error { color: var(--cl-red); margin-top: 4px; font-family: var(--cl-mono); white-space: pre-wrap; font-size: 0.86em; }
  .group-head { position: sticky; top: 102px; z-index: 3; display: flex; justify-content: space-between; gap: 8px; margin-top: 10px; padding: 6px 12px; border-radius: 9px; background: color-mix(in srgb, var(--cl-panel) 86%, transparent); backdrop-filter: blur(10px); border: 1px solid var(--cl-border); border-left: 3px solid var(--cl-accent); font-family: var(--cl-mono); font-size: 0.8em; font-weight: 600; }
  .empty { display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 72px 24px; color: var(--cl-muted); }
  .empty-icon { width: 58px; height: 58px; border-radius: 18px; display: grid; place-items: center; font-size: 27px; color: var(--cl-accent); background: var(--cl-accent-soft); border: 1px solid var(--cl-accent-border); box-shadow: 0 10px 32px rgba(79, 195, 247, 0.14); margin-bottom: 16px; }
  .empty-title { font-size: 1.08em; font-weight: 650; color: var(--vscode-foreground); margin-bottom: 6px; }
  .empty-sub { max-width: 540px; line-height: 1.6; font-size: 0.9em; }
  .empty-sub kbd { margin: 0 2px; }
  .map-head { display: grid; grid-template-columns: minmax(0, 1fr) 64px 64px 96px; gap: 8px; padding: 6px 13px; font-size: 0.7em; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--cl-muted); border-bottom: 1px solid var(--cl-border); margin-bottom: 4px; }
  .map-head .num { text-align: right; }
  .map-row { display: grid; grid-template-columns: minmax(0, 1fr) 64px 64px 96px; gap: 8px; padding: 9px 13px; margin: 4px 0; border: 1px solid rgba(148, 163, 184, 0.14); border-radius: 10px; cursor: pointer; font-family: var(--cl-mono); font-size: 0.88em; background: rgba(148, 163, 184, 0.035); transition: border-color 0.12s, background 0.12s; }
  .map-row:hover { background: var(--vscode-list-hoverBackground, rgba(148, 163, 184, 0.09)); border-color: var(--cl-accent-border); }
  .map-row .num { text-align: right; opacity: 0.85; }
  .map-row .err { color: var(--cl-red); opacity: 1; font-weight: 700; }
  .wf-row { display: grid; grid-template-columns: 190px minmax(90px, 1fr) 78px; gap: 10px; padding: 5px 13px; align-items: center; font-family: var(--cl-mono); font-size: 0.86em; border-radius: 8px; }
  .wf-row:hover { background: var(--vscode-list-hoverBackground, rgba(148, 163, 184, 0.07)); }
  .wf-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; color: var(--vscode-foreground); }
  .wf-track { background: rgba(148, 163, 184, 0.14); border-radius: 999px; height: 14px; overflow: hidden; }
  .wf-bar { height: 14px; background: linear-gradient(90deg, var(--cl-accent), var(--cl-violet)); border-radius: 999px; min-width: 3px; transition: width 0.2s ease; }
  .wf-bar.err { background: linear-gradient(90deg, #fb7185, var(--cl-red)); }
  .wf-ms { text-align: right; color: var(--cl-muted); font-variant-numeric: tabular-nums; }
  .help { padding: 10px 12px; }
</style>
</head>
<body>
<header id="appHeader">
  <div class="brand">
    <div class="logo">◈</div>
    <div class="brand-text"><span class="brand-name">MLog</span><span class="brand-sub">runtime console</span></div>
  </div>
  <div class="search-box"><span class="search-icon">⌕</span><input id="search" type="search" placeholder="Buscar texto, archivo, traceId, request…" /></div>
  <div class="header-right">
    <span class="live-pill off" id="livePill">inactivo</span>
    <button id="helpBtn" class="secondary" title="Ayuda y atajos">?</button>
  </div>
</header>
<nav class="toolbar" id="mainToolbar">
  <div class="tb-group">
    <span class="tb-label">Filtro</span>
    <select id="level" title="Nivel">
      <option value="all">Todos</option>
      <option value="errors">Errores</option>
      <option value="warn">warn</option>
      <option value="info">info / debug / trace</option>
      <option value="log">log</option>
      <option value="time">time</option>
      <option value="network">network</option>
      <option value="logpoints">logpoints</option>
    </select>
    <select id="session" title="Sesión / proceso"><option value="all">Todas las sesiones</option></select>
    <input id="fileFilter" type="search" placeholder="Archivo…" style="min-width:100px;max-width:180px" title="Filtrar por archivo" />
    <input id="lineMin" type="number" placeholder="Línea ≥" style="width:76px" title="Línea mínima" />
    <input id="lineMax" type="number" placeholder="Línea ≤" style="width:76px" title="Línea máxima" />
    <input id="requestFilter" type="search" placeholder="Request ID" style="min-width:96px;max-width:140px" title="Filtrar por request-id (correlación HTTP)" />
    <label class="chk" title="Solo la última ejecución"><input type="checkbox" id="lastRun" /> último run</label>
  </div>
  <div class="tb-group">
    <span class="tb-label">Vista</span>
    <select id="viewMode" title="Modo de visualización">
      <option value="list">Lista</option>
      <option value="map">Mapa</option>
      <option value="waterfall">Waterfall</option>
    </select>
    <select id="pageLimit" title="Máximo de entradas renderizadas (las más recientes)">
      <option value="300">300</option>
      <option value="500">500</option>
      <option value="1000">1000</option>
      <option value="0">Todas</option>
    </select>
    <select id="timeMode" title="Formato de fecha/hora">
      <option value="time">Hora</option>
      <option value="datetime">Fecha + hora</option>
      <option value="relative">Relativo al inicio</option>
      <option value="delta">Delta anterior</option>
    </select>
    <label class="chk" title="Colapsar logs idénticos consecutivos con contador ×N"><input type="checkbox" id="dedupe" checked /> dedupe</label>
    <label class="chk"><input type="checkbox" id="tree" checked /> árbol</label>
    <label class="chk"><input type="checkbox" id="stacks" /> stacks</label>
    <label class="chk"><input type="checkbox" id="group" /> agrupar</label>
  </div>
  <div class="tb-group">
    <button id="exportBtn" class="secondary" title="Exportar JSON/CSV">Exportar</button>
    <button id="resetFilters" class="secondary" title="Quitar todos los filtros">Quitar filtros</button>
    <button id="compareRunsBtn" class="secondary" title="Comparar la última ejecución con la anterior">Comparar runs</button>
    <button id="exportBundleBtn" class="secondary" title="Exportar bundle de la sesión (HTML/JSON)">Bundle</button>
    <button id="replayBtn" class="secondary" title="Reproducir las entradas filtradas paso a paso">Replay</button>
    <button id="clear" class="secondary" title="Vaciar logs">Limpiar</button>
    <span class="count" id="count"></span>
  </div>
</nav>
<div id="breadcrumb"></div>
<div id="compareBar"><span id="compareText"></span><button id="compareBtn">Comparar seleccionados</button><button id="compareClear" class="secondary">Quitar selección</button></div>
<div id="help" class="help" style="display:none">
  <b>Captura rápida:</b> ejecuta tu app en la terminal integrada (hook automático) o con <code>mlog run -- node app.js</code>. En terminales externas: <code>NODE_OPTIONS="--require &lt;ruta&gt;/hook.cjs" node app.js</code>.<br />
  <b>Logpoints:</b> <kbd>F9</kbd> → <i>Add Conditional Breakpoint</i> → <i>Log Message</i> (<code>x = {x}</code>, <code>trace: …</code>, <code>time-start: db</code> / <code>time-end: db</code>).<br />
  <b>Atajos:</b> <kbd>Click</kbd> en un archivo abre el código · <kbd>click</kbd> en <code>req</code>/<code>trace</code> filtra la correlación · <kbd>Replay</kbd> reproduce la sesión · <kbd>Bundle</kbd> exporta un informe HTML.
</div>
<div id="list"></div>
<script nonce="${n}">
(function () {
  const vscode = acquireVsCodeApi();
  const HL_COLORS = ['#e06c75', '#61afef', '#98c379', '#e5c07b', '#c678dd', '#56b6c2', '#d19a66', '#abb2bf'];
  const state = { entries: [], level: 'all', search: '', fileFilter: '', lineMin: null, lineMax: null, session: 'all', lastRun: false, viewMode: 'list', stacks: false, autoScroll: true, tree: true, group: false, timeMode: 'time', highlights: [], selected: new Set(), logColor: '#4FC3F7', recentWindowMs: 180000, dimOldLogs: true, pendingRevealTs: null, focusTs: null, requestFilter: '', dedupe: true, replayOn: false, replayTimer: null, replayIdx: 0, pageLimit: 300 };
  const $ = (id) => document.getElementById(id);
  const list = $('list');
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function keyOf(e) { return (e.absFile || e.file || '') + ':' + (e.line || 0); }
  function hlColor(e) { const idx = state.highlights.indexOf(keyOf(e)); return idx >= 0 ? HL_COLORS[idx % HL_COLORS.length] : null; }
  function fmtTime(ts, oldest, prev) {
    const d = new Date(ts);
    if (state.timeMode === 'datetime') return d.toLocaleDateString() + ' ' + d.toLocaleTimeString(undefined, { hour12: false });
    if (state.timeMode === 'relative') return '+' + ((ts - oldest) / 1000).toFixed(3) + 's';
    if (state.timeMode === 'delta' && prev != null) return '+' + ((ts - prev) / 1000).toFixed(3) + 's';
    return d.toLocaleTimeString(undefined, { hour12: false });
  }
  function matchLevel(e) {
    switch (state.level) {
      case 'all': return true;
      case 'errors': return e.kind === 'error' || e.level === 'error';
      case 'info': return e.level === 'info' || e.level === 'debug' || e.level === 'trace';
      case 'network': return e.category === 'network';
      case 'logpoints': return !!e.logpoint;
      default: return e.level === state.level;
    }
  }
  function sessionKey(e) { return e.sessionId || (e.pid != null ? 'pid:' + e.pid : 'none'); }
  function currentRunKey() {
    if (!state.entries.length) return null;
    const last = state.entries[state.entries.length - 1];
    return last.sessionId || (last.pid != null ? 'pid:' + last.pid : null);
  }
  function filtered() {
    const q = state.search.trim().toLowerCase();
    const ff = state.fileFilter.trim().toLowerCase();
    const runKey = state.lastRun ? currentRunKey() : null;
    return state.entries.filter((e) => {
      if (!matchLevel(e)) return false;
      if (q && !((e.text || '') + ' ' + (e.file || '') + ' ' + (e.line || '') + ' ' + (e.stack || '') + ' ' + (e.requestId || '') + ' ' + (e.testName || '') + ' ' + (e.traceId || '') + ' ' + (e.route || '') + ' ' + (e.category || '')).toLowerCase().includes(q)) return false;
      if (ff && !((e.file || '') + ' ' + (e.absFile || '')).toLowerCase().includes(ff)) return false;
      if (state.requestFilter && !(e.requestId || '').toLowerCase().includes(state.requestFilter.trim().toLowerCase())) return false;
      if (state.lineMin != null && (e.line || 0) < state.lineMin) return false;
      if (state.lineMax != null && (e.line || 999999) > state.lineMax) return false;
      if (state.session !== 'all' && sessionKey(e) !== state.session) return false;
      if (runKey && sessionKey(e) !== runKey) return false;
      return true;
    });
  }
  function populateSessions() {
    const sel = $('session');
    const prev = state.session;
    const counts = new Map();
    for (const e of state.entries) { const k = sessionKey(e); counts.set(k, (counts.get(k) || 0) + 1); }
    let html = '<option value="all">Todas las sesiones (' + state.entries.length + ')</option>';
    for (const [k, n] of [...counts.entries()].slice(-30)) html += '<option value="' + esc(k) + '">' + esc(k) + ' (' + n + ')</option>';
    sel.innerHTML = html;
    if (prev !== 'all' && counts.has(prev)) sel.value = prev; else state.session = 'all';
  }
  function renderWaterfall(items) {
    const durOf = (e) => { const d = e.durationMs ?? (e.network && e.network.durationMs) ?? (e.db && e.db.durationMs) ?? (e.request && e.request.durationMs); return typeof d === 'number' ? d : null; };
    const list2 = items.filter((e) => (e.category === 'network' || e.category === 'db' || e.category === 'request') && durOf(e) !== null).sort((a, b) => a.ts - b.ts).slice(-400);
    if (!list2.length) { list.insertAdjacentHTML('beforeend', '<div class="empty"><div class="empty-icon">≋</div><div class="empty-title">Sin datos para el waterfall</div><div class="empty-sub">Necesitas entradas de red, DB o requests con duración capturada.</div></div>'); return; }
    const max = Math.max(1, ...list2.map(durOf));
    const head = document.createElement('div'); head.className = 'map-head';
    head.innerHTML = '<span></span><span>Waterfall red / DB / requests (' + list2.length + ', máx ' + max.toFixed(1) + 'ms)</span><span class="num">ms</span>';
    list.appendChild(head);
    for (const e of list2) {
      const ms = durOf(e);
      const label = e.category === 'request' ? ((e.request && (e.request.method + ' ' + (e.request.route || e.request.url))) || e.text) : (e.category === 'db' ? ('SQL ' + ((e.db && e.db.sql) || e.text || '')) : (e.network && (e.network.method + ' ' + e.network.url) || e.text));
      const failed = e.kind === 'error' || e.level === 'error' || (e.network && e.network.status >= 400) || (e.db && e.db.ok === false);
      const row = document.createElement('div'); row.className = 'wf-row';
      const lab = document.createElement('span'); lab.className = 'wf-label'; lab.textContent = (e.category + ' ') + String(label || '').slice(0, 120); lab.title = e.text || '';
      lab.addEventListener('click', () => vscode.postMessage({ type: 'open', file: e.absFile, line: e.line || 1, column: e.column || 1 }));
      const track = document.createElement('div'); track.className = 'wf-track';
      const bar = document.createElement('div'); bar.className = 'wf-bar' + (failed ? ' err' : ''); bar.style.width = Math.max(1, (ms / max) * 100) + '%'; bar.title = ms + 'ms';
      track.appendChild(bar);
      const num = document.createElement('span'); num.className = 'wf-ms'; num.textContent = ms.toFixed(1);
      row.appendChild(lab); row.appendChild(track); row.appendChild(num); list.appendChild(row);
    }
  }
  function renderMap(items) {
    const byFile = new Map();
    for (const e of items) {
      const f = e.file || '<sin archivo>';
      let g = byFile.get(f);
      if (!g) { g = { file: f, count: 0, errors: 0, last: 0, dur: 0, durCount: 0 }; byFile.set(f, g); }
      g.count++; if (e.kind === 'error' || e.level === 'error') g.errors++;
      if (e.ts > g.last) g.last = e.ts;
      if (typeof e.durationMs === 'number') { g.dur += e.durationMs; g.durCount++; }
    }
    const rows = [...byFile.values()].sort((a, b) => b.count - a.count);
    const head = document.createElement('div'); head.className = 'map-head';
    head.innerHTML = '<span>Archivo</span><span class="num">logs</span><span class="num">errores</span><span class="num">último</span>';
    list.appendChild(head);
    for (const g of rows) {
      const row = document.createElement('div'); row.className = 'map-row';
      row.innerHTML = '<span>' + esc(g.file) + (g.durCount ? ' <small>(avg ' + (g.dur / g.durCount).toFixed(1) + 'ms)</small>' : '') + '</span><span class="num">' + g.count + '</span><span class="num' + (g.errors ? ' err' : '') + '">' + g.errors + '</span><span class="num">' + new Date(g.last).toLocaleTimeString() + '</span>';
      row.addEventListener('click', () => { state.fileFilter = g.file === '<sin archivo>' ? '' : g.file; $('fileFilter').value = state.fileFilter; state.viewMode = 'list'; $('viewMode').value = 'list'; render(); });
      list.appendChild(row);
    }
  }
  // ---- serialized value tree ----
  function prim(v) {
    if (v === null) return '<span class="prim">null</span>';
    if (typeof v === 'string') return '<span class="prim">' + esc(JSON.stringify(v)) + '</span>';
    if (typeof v === 'number' || typeof v === 'boolean') return '<span class="num">' + esc(String(v)) + '</span>';
    if (v && typeof v === 'object') {
      if (v.t === 'undefined') return '<span class="prim">undefined</span>';
      if (v.t === 'bigint' || v.t === 'symbol' || v.t === 'function') return '<span class="prim">' + esc(v.v) + '</span>';
      if (v.t === 'number') return '<span class="num">' + esc(v.v) + '</span>';
      if (v.t === 'date' || v.t === 'regexp') return '<span class="prim">' + esc(v.v) + '</span>';
      if (v.t === 'error') return '<span class="prim">' + esc((v.name || 'Error') + (v.message ? ': ' + v.message : '')) + '</span>';
      if (v.t === 'buffer') return '<span class="prim">&lt;Buffer ' + esc(v.bytes) + ' bytes&gt;</span>';
      if (v.t === 'typedarray') return '<span class="prim">' + esc(v.ctor) + '(' + esc(v.bytes) + ')</span>';
      if (v.t === 'promise') return '<span class="prim">Promise {}</span>';
      return '<span class="prim">[object]</span>';
    }
    return '<span class="prim">' + esc(String(v)) + '</span>';
  }
  function isComplex(v) {
    return v && typeof v === 'object' && (
      (v.t === 'object' && v.props) || (v.t === 'array' && v.items) || (v.t === 'map' && v.entries) || (v.t === 'set' && v.items) || (v.t === 'error' && (v.stack || v.props))
    );
  }
  function toPlain(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(toPlain);
    const t = v.t;
    if (t === 'undefined') return null;
    if (t === 'number' || t === 'bigint' || t === 'symbol' || t === 'function') return v.v;
    if (t === 'date' || t === 'regexp') return v.v;
    if (t === 'buffer') return '<Buffer ' + v.bytes + ' bytes>';
    if (t === 'typedarray') return v.ctor + '(' + v.bytes + ' bytes)';
    if (t === 'promise') return 'Promise {}';
    if (t === 'error') { const o = { name: v.name, message: v.message }; if (v.stack) o.stack = v.stack; if (v.props) o.props = toPlain(v.props); return o; }
    if (t === 'array') return (v.items || []).map(toPlain);
    if (t === 'map') { const o = {}; (v.entries || []).forEach(([k, val], i) => { const kk = typeof k === 'string' ? k : (k && k.v !== undefined ? String(k.v) : String(i)); o[kk] = toPlain(val); }); return o; }
    if (t === 'set') return (v.items || []).map(toPlain);
    if (t === 'object') { const o = {}; const src = v.props || {}; for (const k in src) if (Object.prototype.hasOwnProperty.call(src, k)) o[k] = toPlain(src[k]); return o; }
    return v;
  }
  function prettyJson(e) {
    if (Object.prototype.hasOwnProperty.call(e, '__prettyJson')) return e.__prettyJson;
    const val = prettyJsonRaw(e);
    try { Object.defineProperty(e, '__prettyJson', { value: val, enumerable: false }); } catch (err) { e.__prettyJson = val; }
    return val;
  }
  function prettyJsonRaw(e) {
    try {
      let val;
      if (Array.isArray(e.args) && e.args.length) {
        const objish = e.args.some((a) => a && typeof a === 'object' && (a.t === 'object' || a.t === 'array' || a.t === 'map' || a.t === 'set' || a.t === 'error' || a.t === 'date' || a.t === 'regexp' || a.t === 'buffer' || a.t === 'typedarray' || a.t === 'promise' || a.t === 'bigint' || a.t === 'symbol' || a.t === 'function'));
        if (objish) {
          const objs = e.args
            .filter((a) => a && typeof a === 'object' && (a.t === 'object' || a.t === 'array' || a.t === 'map' || a.t === 'set' || a.t === 'error' || a.t === 'date' || a.t === 'regexp' || a.t === 'buffer' || a.t === 'typedarray' || a.t === 'promise' || a.t === 'bigint' || a.t === 'symbol' || a.t === 'function'))
            .map(toPlain);
          val = objs.length === 1 ? objs[0] : objs;
        }
      }
      if (val === undefined) {
        const t = String(e.text || '').trim();
        if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
          try { val = JSON.parse(t); } catch (err) { val = undefined; }
        }
      }
      if (val === undefined || val === null) return '';
      const s = JSON.stringify(val, null, 2);
      return s ? (s.length > 20000 ? s.slice(0, 20000) + '\\n… [truncado]' : s) : '';
    } catch (err) { return ''; }
  }
  function treeNode(v, path, depth) {
    if (!isComplex(v)) return document.createTextNode('');
    const wrap = document.createElement('span');
    wrap.className = 'node';
    if (v.t === 'array') {
      const det = document.createElement('details');
      if (depth < 1) det.open = true;
      const sum = document.createElement('summary'); sum.innerHTML = '<span class="key">Array(' + esc(v.length) + ')</span>'; det.appendChild(sum);
      v.items.forEach((x, i) => { const row = document.createElement('div'); row.innerHTML = '<span class="key">' + i + '</span>: ' + (isComplex(x) ? '' : prim(x)); if (isComplex(x)) row.appendChild(treeNode(x, path + '[' + i + ']', depth + 1)); det.appendChild(row); });
      if (v.truncated) { const t = document.createElement('div'); t.className = 'prim'; t.textContent = '… truncado'; det.appendChild(t); }
      wrap.appendChild(det);
    } else if (v.t === 'object') {
      const det = document.createElement('details');
      if (depth < 1) det.open = true;
      const sum = document.createElement('summary'); sum.innerHTML = '<span class="key">' + esc((v.ctor || 'Object') + '') + '</span>'; det.appendChild(sum);
      Object.keys(v.props || {}).forEach((k) => { const x = v.props[k]; const row = document.createElement('div'); row.innerHTML = '<span class="key">' + esc(k) + '</span>: ' + (isComplex(x) ? '' : prim(x)); if (isComplex(x)) row.appendChild(treeNode(x, path + '.' + k, depth + 1)); det.appendChild(row); });
      if (v.truncatedProps) { const t = document.createElement('div'); t.className = 'prim'; t.textContent = '… truncado'; det.appendChild(t); }
      wrap.appendChild(det);
    } else if (v.t === 'map') {
      const det = document.createElement('details'); det.open = depth < 1;
      const sum = document.createElement('summary'); sum.innerHTML = '<span class="key">Map(' + esc(v.size) + ')</span>'; det.appendChild(sum);
      v.entries.forEach(([k, val], i) => { const row = document.createElement('div'); row.innerHTML = '<span class="key">' + esc(i) + '</span>: ' + prim(k) + ' => ' + (isComplex(val) ? '' : prim(val)); if (isComplex(val)) row.appendChild(treeNode(val, path + '.get(' + i + ')', depth + 1)); det.appendChild(row); });
      wrap.appendChild(det);
    } else if (v.t === 'set') {
      const det = document.createElement('details'); det.open = depth < 1;
      const sum = document.createElement('summary'); sum.innerHTML = '<span class="key">Set(' + esc(v.size) + ')</span>'; det.appendChild(sum);
      v.items.forEach((x, i) => { const row = document.createElement('div'); row.innerHTML = (isComplex(x) ? '' : prim(x)); if (isComplex(x)) row.appendChild(treeNode(x, path + '[' + i + ']', depth + 1)); det.appendChild(row); });
      wrap.appendChild(det);
    } else if (v.t === 'error') {
      const det = document.createElement('details'); det.open = depth < 1;
      const sum = document.createElement('summary'); sum.innerHTML = '<span class="key">' + esc((v.name || 'Error') + ': ' + (v.message || '')) + '</span>'; det.appendChild(sum);
      if (v.stack) { const pre = document.createElement('pre'); pre.className = 'stack'; pre.textContent = v.stack; det.appendChild(pre); }
      wrap.appendChild(det);
    }
    wrap.addEventListener('click', (ev) => { ev.stopPropagation(); const bc = $('breadcrumb'); bc.style.display = 'block'; bc.textContent = 'MLog  ›  ' + path; });
    return wrap;
  }
  function dedupeItems(items) {
    const out = [];
    for (const e of items) {
      const key = [e.kind, e.level, e.category || '', e.text || '', e.file || '', e.line || '', e.requestId || ''].join('|');
      const last = out[out.length - 1];
      if (last && last._dedupeKey === key) {
        last._count = (last._count || 1) + 1;
        last._lastTs = e.ts;
        last._tsList.push(e.ts);
      } else {
        out.push(Object.assign({}, e, { _count: 1, _lastTs: e.ts, _tsList: [e.ts], _dedupeKey: key }));
      }
    }
    return out;
  }
  function bodyPretty(v) {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v === 'string') {
      try { return { text: JSON.stringify(JSON.parse(v), null, 2), lang: 'json' }; } catch (err) { return { text: v, lang: 'text' }; }
    }
    try { return { text: JSON.stringify(v, null, 2), lang: 'json' }; } catch (err) { return { text: String(v), lang: 'text' }; }
  }
  function addNetDetails(main, e) {
    const n = e.network || {};
    if (!n.method && !n.url && !n.error) return;
    const det = document.createElement('details'); det.className = 'json-box net-box'; det.open = false;
    const sum = document.createElement('summary');
    const proto = n.protocol ? String(n.protocol).toUpperCase() + ' ' : '';
    sum.textContent = '📡 Endpoint: ' + proto + (n.method || 'HTTP') + ' ' + (n.url || '') + (n.error ? ' ERROR' : n.status != null ? ' ' + n.status : '') + (n.durationMs != null ? ' ' + n.durationMs + 'ms' : '');
    const actions = document.createElement('div'); actions.className = 'net-actions'; actions.style.cssText = 'display:flex;gap:6px;margin:6px 0 2px;';
    const curlBtn = document.createElement('button'); curlBtn.className = 'copy-btn secondary'; curlBtn.textContent = 'Copiar cURL'; curlBtn.title = 'Copiar esta petición como comando cURL';
    curlBtn.addEventListener('click', (ev) => { ev.stopPropagation(); vscode.postMessage({ type: 'copyCurl', ts: e.ts }); curlBtn.textContent = 'cURL copiado ✓'; setTimeout(() => { curlBtn.textContent = 'Copiar cURL'; }, 1200); });
    actions.appendChild(curlBtn);
    det.appendChild(sum);
    det.appendChild(actions);
    const add = (label, val, langHint) => {
      if (val === undefined || val === null || val === '') return;
      const b = bodyPretty(val); if (!b) return;
      const cap = document.createElement('div'); cap.className = 'net-label'; cap.textContent = label; det.appendChild(cap);
      const pre = document.createElement('pre'); pre.className = 'json-pretty'; pre.textContent = b.text; det.appendChild(pre);
    };
    if (n.status != null || n.statusText) { const st = document.createElement('div'); st.className = 'net-label'; st.textContent = 'Respuesta: HTTP ' + (n.status != null ? n.status : '') + (n.statusText ? ' ' + n.statusText : '') + (n.durationMs != null ? ' · ' + n.durationMs + 'ms' : ''); det.appendChild(st); }
    if (n.error) { const err = document.createElement('div'); err.className = 'net-error'; err.textContent = 'Error: ' + n.error + (n.errorCode ? ' (' + n.errorCode + ')' : ''); det.appendChild(err); }
    add('Enviado · headers', n.requestHeaders);
    add('Enviado · body', n.requestBody);
    add('Recibido · headers', n.responseHeaders);
    add('Recibido · body', n.responseBody);
    main.appendChild(det);
  }
  function buildRow(e, oldest, prev) {
    const row = document.createElement('div');
    const tsList = Array.isArray(e._tsList) ? e._tsList : [e.ts];
    row.dataset.ts = tsList.join(',');
    const color = hlColor(e);
    const recent = (Date.now() - (e._lastTs || e.ts)) <= state.recentWindowMs;
    const isErr = e.kind === 'error' || e.level === 'error';
    const isPlainLog = !isErr && e.level !== 'warn';
    const focused = state.focusTs && tsList.map(String).includes(String(state.focusTs));
    const sev = isErr ? 'sev-error' : e.level === 'warn' ? 'sev-warn' : e.category === 'network' ? 'sev-network' : e.category === 'db' ? 'sev-db' : e.category === 'graphql' ? 'sev-graphql' : e.category === 'request' ? 'sev-request' : 'sev-log';
    row.className = 'row ' + sev + (e.logpoint ? ' cat-logpoint' : '') + (color ? ' hl' : '') + (recent && isPlainLog ? ' recent-log' : '') + (!recent && state.dimOldLogs ? ' old' : '') + (focused ? ' focus-row' : '');
    if (color) row.style.setProperty('--hl-color', color);
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.className = 'sel'; cb.title = 'Seleccionar para diff';
    cb.checked = state.selected.has(e.ts + '|' + (e.file || '') + '|' + (e.line || '') + '|' + (e.text || ''));
    cb.addEventListener('change', () => {
      const k = e.ts + '|' + (e.file || '') + '|' + (e.line || '') + '|' + (e.text || '');
      if (cb.checked) state.selected.add(k); else state.selected.delete(k);
      e.__selected = cb.checked; updateCompareBar();
    });
    const time = document.createElement('div'); time.className = 'time'; time.textContent = fmtTime(e.ts, oldest, prev);
    const lvl = document.createElement('div'); lvl.className = 'lvl ' + esc(e.level);
    const catText = e.logpoint ? e.logpoint.type + 'pt' : e.category === 'network' ? '📡 net' : e.category === 'request' ? 'HTTP' : e.category === 'db' ? ((e.db && e.db.db) ? String(e.db.db).toUpperCase().slice(0, 8) : 'DB') : e.category === 'graphql' ? 'GQL' : e.category === 'grpc' ? 'gRPC' : e.category === 'performance' ? 'PERF' : e.level;
    lvl.textContent = catText + ((e._count || 1) > 1 ? ' ×' + e._count : ''); if ((e._count || 1) > 1) lvl.title = 'Repetido ' + e._count + ' veces (última: ' + fmtTime(e._lastTs) + ')';
    const main = document.createElement('div'); main.className = 'main';
    const text = document.createElement('div'); text.className = 'text'; text.textContent = e.text || e.message || '';
    main.appendChild(text);
    if (state.tree && Array.isArray(e.args) && e.args.some(isComplex)) {
      const tr = document.createElement('div'); tr.className = 'tree';
      e.args.forEach((a, i) => { if (isComplex(a)) tr.appendChild(treeNode(a, 'arg[' + i + ']', 0)); });
      main.appendChild(tr);
    }
    if (e.category === 'network' || e.network) addNetDetails(main, e);
    const pretty = prettyJson(e);
    if (pretty) {
      const det = document.createElement('details'); det.className = 'json-box';
      const sum = document.createElement('summary'); sum.textContent = 'JSON formateado';
      const pre = document.createElement('pre'); pre.className = 'json-pretty'; pre.textContent = pretty;
      det.appendChild(sum); det.appendChild(pre); main.appendChild(det);
    }
    if (e.componentStack) {
      const det = document.createElement('details'); det.className = 'json-box';
      const sum = document.createElement('summary'); sum.textContent = 'React component stack';
      det.appendChild(sum);
      const pre = document.createElement('pre'); pre.className = 'stack'; pre.textContent = e.componentStack; det.appendChild(pre); main.appendChild(det);
    }
    if (e.screenshotUri) {
      const det = document.createElement('details'); det.className = 'json-box';
      const sum = document.createElement('summary'); sum.textContent = '📸 Screenshot del error';
      det.appendChild(sum);
      const img = document.createElement('img'); img.src = e.screenshotUri; img.style.maxWidth = '100%'; img.style.maxHeight = '360px'; img.style.borderRadius = '4px'; img.alt = 'screenshot';
      det.appendChild(img); main.appendChild(det);
    }
    if (e.snapshot) {
      const det = document.createElement('details'); det.className = 'json-box';
      const sum = document.createElement('summary'); sum.textContent = 'Snapshot DOM (render + HTML)';
      det.appendChild(sum);
      try {
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', '');
        frame.style.width = '100%'; frame.style.height = '220px'; frame.style.border = '1px solid var(--vscode-panel-border, #4444)'; frame.style.background = '#fff'; frame.style.borderRadius = '3px';
        frame.srcdoc = e.snapshot;
        det.appendChild(frame);
      } catch (err) {}
      const pre = document.createElement('pre'); pre.className = 'json-pretty'; pre.style.whiteSpace = 'pre-wrap'; pre.textContent = e.snapshot; det.appendChild(pre); main.appendChild(det);
    }
    if (e.file) {
      const meta = document.createElement('div'); meta.className = 'meta';
      if (color) { const b = document.createElement('span'); b.className = 'badge'; b.style.setProperty('--hl-color', color); b.textContent = '#' + (state.highlights.indexOf(keyOf(e)) + 1); meta.appendChild(b); }
      const a = document.createElement('a'); a.textContent = e.file + ':' + (e.line || 1) + (e.column ? ':' + e.column : '');
      a.title = 'Abrir ' + e.absFile + ':' + (e.line || 1);
      a.addEventListener('click', () => vscode.postMessage({ type: 'open', file: e.absFile, line: e.line || 1, column: e.column || 1 }));
      meta.appendChild(a);
      const extra = document.createElement('span');
      extra.textContent = 'pid ' + (e.pid || '?') + (e.origin ? ' · ' + e.origin : '') + (e.tool ? ' · ' + e.tool : '');
      meta.appendChild(extra);
      if (e.testName) { const tn = document.createElement('span'); tn.className = 'test-name'; tn.textContent = 'test: ' + e.testName; tn.title = 'Test que generó esta entrada'; meta.appendChild(tn); }
      if (e.traceId) {
        const tr = document.createElement('span'); tr.className = 'req'; tr.textContent = 'trace ' + e.traceId.slice(0, 12); tr.title = 'traceId ' + e.traceId + (e.spanId ? ' span ' + e.spanId : '');
        tr.addEventListener('click', (ev) => { ev.stopPropagation(); state.search = e.traceId; const inp = $('search'); if (inp) inp.value = state.search; render(); });
        meta.appendChild(tr);
      }
      if (e.route) { const rt = document.createElement('span'); rt.className = 'req'; rt.textContent = 'route ' + e.route; meta.appendChild(rt); }
      if (e.requestId) {
        const rq = document.createElement('span'); rq.className = 'req'; rq.textContent = 'req ' + e.requestId; rq.title = 'Clic para filtrar todos los logs/red de este request';
        rq.addEventListener('click', (ev) => { ev.stopPropagation(); state.requestFilter = e.requestId; const inp = $('requestFilter'); if (inp) inp.value = e.requestId; render(); });
        meta.appendChild(rq);
      }
      const copyBtn = document.createElement('button');
      copyBtn.className = 'copy-btn secondary';
      copyBtn.textContent = 'Copiar valor';
      copyBtn.title = 'Copiar el texto de esta entrada al portapapeles';
      copyBtn.addEventListener('click', (ev) => { ev.stopPropagation(); vscode.postMessage({ type: 'copy', text: e.text || e.message || '' }); copyBtn.textContent = 'Copiado ✓'; setTimeout(() => { copyBtn.textContent = 'Copiar valor'; }, 1200); });
      meta.appendChild(copyBtn);
      if (e.category === 'network' || e.network) {
        const curlBtn = document.createElement('button');
        curlBtn.className = 'copy-btn secondary';
        curlBtn.textContent = 'cURL';
        curlBtn.title = 'Copiar esta petición como comando cURL';
        curlBtn.addEventListener('click', (ev) => { ev.stopPropagation(); vscode.postMessage({ type: 'copyCurl', ts: e.ts }); curlBtn.textContent = '✓'; setTimeout(() => { curlBtn.textContent = 'cURL'; }, 1200); });
        meta.appendChild(curlBtn);
      }
      const pj = prettyJson(e);
      if (pj) {
        const copyJsonBtn = document.createElement('button');
        copyJsonBtn.className = 'copy-btn secondary';
        copyJsonBtn.textContent = 'Copiar JSON';
        copyJsonBtn.title = 'Copiar el JSON formateado al portapapeles';
        copyJsonBtn.addEventListener('click', (ev) => { ev.stopPropagation(); vscode.postMessage({ type: 'copy', text: pj }); copyJsonBtn.textContent = 'Copiado ✓'; setTimeout(() => { copyJsonBtn.textContent = 'Copiar JSON'; }, 1200); });
        meta.appendChild(copyJsonBtn);
      }
      main.appendChild(meta);
    }
    if (state.stacks && e.stack) { const pre = document.createElement('pre'); pre.className = 'stack'; pre.textContent = e.stack; main.appendChild(pre); }
    row.appendChild(cb); row.appendChild(time); row.appendChild(lvl); row.appendChild(main);
    row._entry = e;
    return row;
  }
  let filterTimer = null;
  function scheduleRender() {
    if (filterTimer) return;
    filterTimer = setTimeout(function () { filterTimer = null; render(); }, 120);
  }
  function updateLivePill() {
    const pill = $('livePill');
    if (!pill) return;
    const latest = state.entries.length ? state.entries[state.entries.length - 1].ts : 0;
    const on = Date.now() - latest < 12000;
    pill.className = 'live-pill ' + (on ? 'on' : 'off');
    pill.textContent = on ? 'en vivo' : 'inactivo';
    pill.title = latest ? 'Última entrada: ' + new Date(latest).toLocaleTimeString() : 'Sin entradas';
  }
  function updateCompareBar() {
    const chosen = state.entries.filter((e) => state.selected.has(e.ts + '|' + (e.file || '') + '|' + (e.line || '') + '|' + (e.text || '')));
    const bar = $('compareBar');
    if (chosen.length === 2) { bar.style.display = 'flex'; $('compareText').textContent = '2 entradas seleccionadas'; }
    else bar.style.display = 'none';
  }
  function render() {
    let items = filtered();
    const totalFiltered = items.length;
    if (state.replayOn) {
      if (state.replayIdx >= totalFiltered) state.replayIdx = Math.max(0, totalFiltered - 1);
      items = items.slice(0, Math.max(0, state.replayIdx + 1));
    }
    if (state.dedupe) items = dedupeItems(items);
    const totalDeduped = items.length;
    if (state.pageLimit > 0 && items.length > state.pageLimit) items = items.slice(-state.pageLimit);
    $('count').textContent = (state.replayOn ? items.length + '/' + totalFiltered : items.length + ' / ' + state.entries.length) + (items.length < totalDeduped ? ' (' + items.length + ' de ' + totalDeduped + ')' : '') + ' entradas';
    updateLivePill();
    if (!items.length) { list.innerHTML = '<div class="empty"><div class="empty-icon">◈</div><div class="empty-title">Sin entradas para mostrar</div><div class="empty-sub">Ejecuta tu app en una terminal integrada (<code>node app.js</code> / <code>npm run dev</code>), usa <code>mlog run -- node app.js</code> o ajusta los filtros.</div></div>'; return; }
    const frag = document.createDocumentFragment();
    if (state.viewMode === 'map') {
      list.innerHTML = ''; renderMap(items); $('count').textContent += ' · ' + new Set(items.map((e) => e.file || '<sin archivo>')).size + ' archivos'; return;
    }
    if (state.viewMode === 'waterfall') {
      list.innerHTML = ''; renderWaterfall(items); return;
    }
    if (state.group) {
      const groups = new Map();
      for (const e of items) { const k = (e.file || '<sin archivo>') + ':' + (e.line || '?'); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
      for (const [k, arr] of groups) {
        const head = document.createElement('div'); head.className = 'group-head';
        head.innerHTML = '<span>' + esc(k) + '</span><span>' + arr.length + ' entradas</span>';
        frag.appendChild(head);
        let prev = null;
        for (const e of arr) { frag.appendChild(buildRow(e, items[0].ts, prev)); prev = e.ts; }
      }
    } else {
      const oldest = items[0].ts;
      let prev = null;
      for (const e of items) { frag.appendChild(buildRow(e, oldest, prev)); prev = e.ts; }
    }
    list.innerHTML = ''; list.appendChild(frag);
    if (state.focusTs) {
      const fr = list.querySelector('.row.focus-row');
      if (fr) { try { fr.scrollIntoView({ block: 'center' }); } catch (e) {} return; }
    }
    if (!state.stacks && state.autoScroll) window.scrollTo(0, document.body.scrollHeight);
  }
  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (msg && msg.type === 'entries') {
      state.entries = Array.isArray(msg.entries) ? msg.entries : [];
      state.autoScroll = msg.autoScroll !== false;
      state.highlights = Array.isArray(msg.highlights) ? msg.highlights : [];
      state.logColor = typeof msg.logColor === 'string' && msg.logColor ? msg.logColor : '#4FC3F7';
      state.recentWindowMs = Number(msg.recentWindowMs) > 0 ? Number(msg.recentWindowMs) : 180000;
      state.dimOldLogs = msg.dimOldLogs !== false;
      document.documentElement.style.setProperty('--cl-log', state.logColor);
      state.selected = new Set();
      populateSessions();
      render();
      if (state.pendingRevealTs) {
        const ts = state.pendingRevealTs;
        if (state.entries.some((x) => String(x.ts) === ts)) {
          applyReveal(ts);
          state.pendingRevealTs = null;
        }
      }
    }
    if (msg && msg.type === 'setSearch') { state.search = String(msg.search || ''); const el = $('search'); if (el) el.value = state.search; render(); }
    if (msg && msg.type === 'setFileFilter') { state.fileFilter = String(msg.file || ''); const el = $('fileFilter'); if (el) el.value = state.fileFilter; state.viewMode = 'list'; const vm = $('viewMode'); if (vm) vm.value = 'list'; render(); }
    if (msg && msg.type === 'revealEntry') {
      state.pendingRevealTs = String(msg.ts);
      if (applyReveal(state.pendingRevealTs)) state.pendingRevealTs = null;
    }
  });
  $('level').addEventListener('change', (ev) => { state.level = ev.target.value; render(); });
  $('search').addEventListener('input', (ev) => { state.search = ev.target.value; scheduleRender(); });
  $('fileFilter').addEventListener('input', (ev) => { state.fileFilter = ev.target.value; scheduleRender(); });
  $('lineMin').addEventListener('input', (ev) => { state.lineMin = ev.target.value === '' ? null : Number(ev.target.value); scheduleRender(); });
  $('lineMax').addEventListener('input', (ev) => { state.lineMax = ev.target.value === '' ? null : Number(ev.target.value); scheduleRender(); });
  $('session').addEventListener('change', (ev) => { state.session = ev.target.value; render(); });
  $('lastRun').addEventListener('change', (ev) => { state.lastRun = !!ev.target.checked; render(); });
  $('viewMode').addEventListener('change', (ev) => { state.viewMode = ev.target.value; render(); });
  const pl = $('pageLimit'); if (pl) pl.addEventListener('change', (ev) => { state.pageLimit = Math.max(0, Number(ev.target.value) || 0); render(); });
  $('exportBtn').addEventListener('click', () => vscode.postMessage({ type: 'export' }));
  $('timeMode').addEventListener('change', (ev) => { state.timeMode = ev.target.value; render(); });
  $('tree').addEventListener('change', (ev) => { state.tree = !!ev.target.checked; render(); });
  $('stacks').addEventListener('change', (ev) => { state.stacks = !!ev.target.checked; render(); });
  $('group').addEventListener('change', (ev) => { state.group = !!ev.target.checked; render(); });
  $('clear').addEventListener('click', () => vscode.postMessage({ type: 'clear' }));
  $('helpBtn').addEventListener('click', () => { const h = $('help'); h.style.display = h.style.display === 'none' ? 'block' : 'none'; });
  $('compareBtn').addEventListener('click', () => {
    const chosen = state.entries.filter((e) => state.selected.has(e.ts + '|' + (e.file || '') + '|' + (e.line || '') + '|' + (e.text || '')));
    if (chosen.length === 2) vscode.postMessage({ type: 'compare', a: chosen[0], b: chosen[1] });
  });
  $('compareClear').addEventListener('click', () => { state.selected = new Set(); $('compareBar').style.display = 'none'; render(); });
  function resetAllFilters() {
    state.focusTs = null;
    state.requestFilter = ''; const rf = $('requestFilter'); if (rf) rf.value = '';
    stopReplay(false);
    state.level = 'all'; $('level').value = 'all';
    state.search = ''; $('search').value = '';
    state.fileFilter = ''; $('fileFilter').value = '';
    state.lineMin = null; $('lineMin').value = '';
    state.lineMax = null; $('lineMax').value = '';
    state.session = 'all'; populateSessions(); $('session').value = 'all';
    state.lastRun = false; $('lastRun').checked = false;
    state.viewMode = 'list'; $('viewMode').value = 'list';
    state.group = false; $('group').checked = false;
  }
  function applyReveal(ts) {
    if (!state.entries.some((x) => String(x.ts) === String(ts))) return false;
    resetAllFilters();
    state.focusTs = String(ts);
    render();
    return !!list.querySelector('.row.focus-row');
  }
  function stopReplay(doRender) {
    state.replayOn = false;
    if (state.replayTimer) { clearInterval(state.replayTimer); state.replayTimer = null; }
    const rb = $('replayBtn');
    if (rb) rb.textContent = 'Replay';
    if (doRender) render();
  }
  const resetBtn = $('resetFilters');
  if (resetBtn) resetBtn.addEventListener('click', () => { resetAllFilters(); render(); });
  const reqInp = $('requestFilter');
  if (reqInp) reqInp.addEventListener('input', (ev) => { state.requestFilter = ev.target.value; stopReplay(false); render(); });
  const dedupeEl = $('dedupe');
  if (dedupeEl) dedupeEl.addEventListener('change', (ev) => { state.dedupe = !!ev.target.checked; render(); });
  const compareBtn = $('compareRunsBtn');
  if (compareBtn) compareBtn.addEventListener('click', () => vscode.postMessage({ type: 'compareRuns' }));
  const bundleBtn = $('exportBundleBtn');
  if (bundleBtn) bundleBtn.addEventListener('click', () => vscode.postMessage({ type: 'exportBundle' }));
  const replayBtn = $('replayBtn');
  if (replayBtn) replayBtn.addEventListener('click', () => {
    if (state.replayOn) { stopReplay(true); return; }
    const total = filtered().length;
    if (!total) return;
    state.replayOn = true;
    state.replayIdx = 0;
    replayBtn.textContent = 'Detener replay';
    render();
    state.replayTimer = setInterval(() => {
      state.replayIdx++;
      if (state.replayIdx >= total) { stopReplay(true); return; }
      render();
    }, 350);
  });
  render();
  vscode.postMessage({ type: 'ready' });
})();
</script>
</body>
</html>`;
  }

  private dispose(): void {
    LogViewerPanel.current = undefined;
    this.panel.dispose();
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }
}
