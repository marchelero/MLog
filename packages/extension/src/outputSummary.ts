import * as vscode from 'vscode';
import * as path from 'path';
import { LogEntry, LogStore } from './logStore';

function relPath(e: LogEntry): string {
  if (!e.file) return '<unknown>';
  if (e.project) {
    const p = path.resolve(e.project);
    const f = path.resolve(e.file);
    if (f.startsWith(p + path.sep)) return path.relative(p, f);
  }
  return e.file;
}

function levelTag(e: LogEntry): string {
  if (e.kind === 'error' || e.level === 'error') return 'ERROR';
  if (e.level === 'warn') return 'WARN ';
  if ((e as any).logpoint) return ((e as any).logpoint.type || 'log').toUpperCase().padEnd(5).slice(0, 5);
  if ((e as any).category === 'network') return 'NET  ';
  if ((e as any).category === 'db') return 'DB   ';
  if ((e as any).category === 'graphql') return 'GQL  ';
  if ((e as any).category === 'grpc') return 'gRPC ';
  if ((e as any).category === 'request') return 'HTTP ';
  return 'LOG  ';
}

function formatLine(e: LogEntry): string {
  const t = new Date(e.ts).toLocaleTimeString(undefined, { hour12: false });
  const loc = e.file ? ` ${relPath(e)}:${e.line ?? '?'}` : '';
  const text = (e.text ?? e.message ?? '').replace(/\r?\n/g, ' ');
  return `${t}  │ ${levelTag(e)} │${loc ? ' ' + loc.trim() : ''}  ${text}`;
}

/**
 * Mirrors captured entries into a dedicated "MLog" output channel
 * (Output panel tab) so they can be read alongside other editors' output.
 */
export class OutputSummary implements vscode.Disposable {
  private channel: vscode.OutputChannel;
  private rendered = 0;
  private emptyStateShown = false;
  private disposables: vscode.Disposable[] = [];

  constructor(private readonly store: LogStore) {
    this.channel = vscode.window.createOutputChannel('MLog');
    this.disposables.push(this.channel);
    this.disposables.push(store.onDidChange(() => this.sync()));
  }

  show(preserveFocus = false): void {
    this.channel.show(preserveFocus);
  }

  private sync(): void {
    const entries = this.store.workspaceEntries();
    if (entries.length === 0) {
      if (!this.emptyStateShown) {
        this.channel.clear();
        this.channel.appendLine(this.header(entries));
        this.channel.appendLine('Sin entradas todavía. Ejecuta tu app Node en una terminal integrada o con mlog-run.');
        this.emptyStateShown = true;
        this.rendered = 0;
      }
      return;
    }
    if (entries.length < this.rendered || this.emptyStateShown || this.rendered === 0) {
      this.channel.clear();
      this.channel.appendLine(this.header(entries));
      this.rendered = 0;
      this.emptyStateShown = false;
    }
    for (let i = this.rendered; i < entries.length; i++) {
      const e = entries[i];
      this.channel.appendLine(formatLine(e));
      if (e.kind === 'error' && e.stack) {
        for (const line of e.stack.split('\n').slice(1, 8)) this.channel.appendLine('        ↳ ' + line.trim());
      }
    }
    this.rendered = entries.length;
  }

  private header(entries: LogEntry[]): string {
    const errors = entries.filter((e) => e.kind === 'error' || e.level === 'error').length;
    const warnings = entries.filter((e) => e.level === 'warn').length;
    const network = entries.filter((e) => (e as any).category === 'network').length;
    const lp = entries.filter((e) => (e as any).logpoint).length;
    const project = entries.length ? entries[entries.length - 1].project || '' : '';
    const parts = [`${entries.length} entradas`, `${errors} errores`, `${warnings} warnings`];
    if (network) parts.push(`${network} red`);
    if (lp) parts.push(`${lp} logpoints`);
    const line = '─'.repeat(64);
    return `${line}\n  ◈ MLog${project ? '  ·  ' + project : ''}\n  ${parts.join('   ·   ')}\n${line}`;
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}
