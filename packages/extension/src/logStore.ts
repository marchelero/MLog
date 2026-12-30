import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { mapPosition } from './sourcemaps';

export interface LogEntry {
  v?: number;
  ts: number;
  kind: 'log' | 'error';
  level: string;
  text?: string;
  message?: string;
  stack?: string;
  origin?: string;
  file?: string | null;
  line?: number | null;
  column?: number | null;
  project?: string;
  projectId?: string;
  pid?: number;
  tool?: string;
  sessionId?: string;
  durationMs?: number;
  requestId?: string;
  testName?: string;
  worker?: boolean;
  threadId?: number;
  overheadUs?: number;
  request?: any;
  traceId?: string;
  spanId?: string;
  route?: string;
  db?: any;
  snapshot?: string;
  componentStack?: string;
  _logFile?: string;
  args?: any[];
  category?: string;
  logpoint?: any;
  network?: any;
  source?: string;
  sourceMapped?: boolean;
  generatedFile?: string;
  generatedLine?: number;
  generatedColumn?: number;
}

export function homeDir(): string {
  return process.env.CONSOLE_LENS_HOME || path.join(os.homedir(), '.console-lens');
}

export class LogStore implements vscode.Disposable {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChange = this._onDidChange.event;

  entries: LogEntry[] = [];
  projectOverride: string | null = null;
  private offsets = new Map<string, number>();
  private pending = new Map<string, string>();
  private timer: NodeJS.Timeout | undefined;
  private watcher: fs.FSWatcher | undefined;
  private debounceTimer: NodeJS.Timeout | undefined;
  private disposed = false;
  private scanning = false;
  private maxEntries = 5000;

  constructor() {
    this.updateConfig();
  }

  updateConfig(): void {
    const cfg = vscode.workspace.getConfiguration('consoleLens');
    this.maxEntries = cfg.get<number>('maxEntries', 5000);
  }

  get projectsDir(): string {
    return path.join(homeDir(), 'projects');
  }

  start(): void {
    if (this.timer) return;
    const cfg = vscode.workspace.getConfiguration('consoleLens');
    const interval = cfg.get<number>('pollIntervalMs', 600);
    try {
      fs.mkdirSync(this.projectsDir, { recursive: true });
    } catch {}
    this.scan();
    this.timer = setInterval(() => this.scan(), Math.max(200, interval));
    // fs.watch makes updates near-instant; the interval remains as a fallback.
    try {
      this.watcher = fs.watch(this.projectsDir, { persistent: false }, () => {
        if (this.disposed) return;
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => this.scan(), 80);
      });
      this.watcher.on('error', () => {});
    } catch {
      this.watcher = undefined;
    }
  }

  private scan(): void {
    if (this.disposed || this.scanning) return;
    this.scanning = true;
    let changed = false;
    try {
      let files: string[] = [];
      try {
        files = fs.readdirSync(this.projectsDir).filter((f) => f.endsWith('.jsonl'));
      } catch {
        files = [];
      }
      for (const f of files) {
        const full = path.join(this.projectsDir, f);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(full);
        } catch {
          continue;
        }
        let offset = this.offsets.get(full) ?? 0;
        if (stat.size < offset) {
          // truncated/cleared -> reset file state
          offset = 0;
          this.pending.delete(full);
          this.entries = this.entries.filter((e) => e._logFile !== full);
          changed = true;
        }
        if (stat.size === offset) continue;
        let chunk = '';
        try {
          const fd = fs.openSync(full, 'r');
          try {
            const len = Math.min(stat.size - offset, 4 * 1024 * 1024);
            const buf = Buffer.alloc(len);
            fs.readSync(fd, buf, 0, len, offset);
            chunk = buf.toString('utf8');
            offset += len;
          } finally {
            fs.closeSync(fd);
          }
        } catch {
          continue;
        }
        this.offsets.set(full, offset);
        const combined = (this.pending.get(full) ?? '') + chunk;
        const lines = combined.split('\n');
        const rest = lines.pop() ?? '';
        this.pending.set(full, rest);
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const e = JSON.parse(trimmed) as LogEntry;
            if (!e || typeof e.ts !== 'number' || !e.kind) continue;
            e._logFile = full;
            this.applySourceMap(e);
            this.entries.push(e);
            changed = true;
          } catch {
            // ignore malformed line
          }
        }
      }
      if (this.entries.length > this.maxEntries) {
        this.entries = this.entries.slice(-this.maxEntries);
        changed = true;
      }
    } finally {
      this.scanning = false;
    }
    if (changed) this._onDidChange.fire();
  }

  private applySourceMap(e: LogEntry): void {
    if (!e.file || !e.line) return;
    if (e.source === 'browser' || e.tool === 'browser') {
      // browser URLs are already mapped to local sources by the hook
    }
    try {
      const mapped = mapPosition(e.file, e.line, e.column || 1);
      if (mapped.mapped && fs.existsSync(mapped.file)) {
        e.generatedFile = e.file;
        e.generatedLine = e.line ?? undefined;
        e.generatedColumn = e.column ?? undefined;
        e.file = mapped.file;
        e.line = mapped.line;
        e.column = mapped.column;
        e.sourceMapped = true;
      }
      // Map stack frames pointing to local files (browser stacks served from /src, /@fs, etc.)
      if (e.stack) {
        e.stack = e.stack.replace(/(?:file:\/\/)?(\/[^\s()]+?):(\d+):(\d+)/g, (m, file, line, col) => {
          try {
            if (!fs.existsSync(file)) return m;
            const mp = mapPosition(file, Number(line), Number(col));
            if (mp && mp.mapped) return mp.file + ':' + mp.line + ':' + mp.column;
          } catch {}
          return m;
        });
      }
    } catch {}
  }

  clear(): void {
    const files = new Set<string>(this.offsets.keys());
    for (const e of this.entries) if (e._logFile) files.add(e._logFile);
    for (const f of files) {
      try {
        fs.truncateSync(f, 0);
      } catch {}
    }
    this.offsets.clear();
    this.pending.clear();
    this.entries = [];
    this.offsets = new Map();
    // zero-size files so next scans skip them cleanly
    try {
      for (const f of fs.readdirSync(this.projectsDir).filter((f) => f.endsWith('.jsonl'))) {
        this.offsets.set(path.join(this.projectsDir, f), 0);
      }
    } catch {}
    this._onDidChange.fire();
  }

  setProjectOverride(project: string | null): void {
    this.projectOverride = project ? path.resolve(project) : null;
    this._onDidChange.fire();
  }

  workspaceEntries(): LogEntry[] {
    const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => path.resolve(f.uri.fsPath));
    let entries = this.entries;
    if (this.projectOverride) {
      const target = path.resolve(this.projectOverride);
      entries = entries.filter((e) => !!e.project && path.resolve(e.project) === target);
    } else if (folders.length) {
      entries = entries.filter((e) => {
        if (!e.project) return false;
        const p = path.resolve(e.project);
        return folders.some((f) => p === f || p.startsWith(f + path.sep));
      });
    }
    const cfg = vscode.workspace.getConfiguration('consoleLens');
    const showErrors = cfg.get<boolean>('filter.showErrors', true);
    const onlyLogpoints = cfg.get<boolean>('filter.onlyLogpoints', false);
    const onlyOpenFiles = cfg.get<boolean>('filter.onlyOpenFiles', false);
    const showExternalFiles = cfg.get<boolean>('filter.showExternalFiles', false);
    if (!showExternalFiles) {
      entries = entries.filter((e) => {
        if (!e.file) return true;
        const f = path.resolve(e.file);
        const base = folders.length ? folders : e.project ? [path.resolve(e.project)] : [];
        if (!base.length) return true;
        const inside = base.some((b) => f === b || f.startsWith(b + path.sep));
        if (!inside) return false;
        if (!cfg.get<boolean>('filter.showNodeModules', false) && f.split(path.sep).includes('node_modules')) return false;
        return true;
      });
    }
    if (!showErrors) {
      entries = entries.filter((e) => !(e.kind === 'error' || e.level === 'error'));
    }
    if (onlyLogpoints) {
      entries = entries.filter((e) => !!(e as any).logpoint || e.kind === 'error' || e.level === 'error');
    }
    if (onlyOpenFiles) {
      const open = new Set<string>();
      for (const ed of vscode.window.visibleTextEditors) open.add(path.resolve(ed.document.uri.fsPath));
      try {
        const groups: any = (vscode.window as any).tabGroups;
        if (groups && Array.isArray(groups.all)) {
          for (const g of groups.all) {
            for (const tab of g.tabs || []) {
              const uri = tab.input && tab.input.uri;
              if (uri && uri.fsPath) open.add(path.resolve(uri.fsPath));
            }
          }
        }
      } catch {}
      entries = entries.filter((e) => !e.file || open.has(path.resolve(e.file)));
    }
    return entries;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    try {
      this.watcher?.close();
    } catch {}
    this._onDidChange.dispose();
  }
}
