import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { homeDir, LogEntry, LogStore } from './logStore';

interface Range {
  startOffset: number;
  endOffset: number;
  count: number;
}

interface LineInfo {
  hits: number;
  executable: boolean;
  partial: boolean;
}

export function coverageDir(): string {
  return path.join(homeDir(), 'coverage');
}

function readCoverageRanges(): Map<string, Range[]> {
  const map = new Map<string, Range[]>();
  const dir = coverageDir();
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.startsWith('coverage-') && f.endsWith('.json'));
  } catch {
    return map;
  }
  for (const f of files) {
    let parsed: any;
    try {
      parsed = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch {
      continue;
    }
    for (const script of parsed.result || []) {
      const url: string = script.url || '';
      if (!url.startsWith('file://')) continue;
      let filePath: string;
      try {
        filePath = path.resolve(fileURLToPath(url));
      } catch {
        continue;
      }
      const list = map.get(filePath) || [];
      for (const fn of script.functions || []) {
        for (const r of fn.ranges || []) {
          if (typeof r.startOffset === 'number' && typeof r.endOffset === 'number') {
            list.push({ startOffset: r.startOffset, endOffset: r.endOffset, count: r.count || 0 });
          }
        }
      }
      map.set(filePath, list);
    }
  }
  return map;
}

function computeLines(text: string, ranges: Range[]): LineInfo[] {
  const lines = text.split('\n');
  const lineStarts: number[] = [];
  let off = 0;
  for (const l of lines) {
    lineStarts.push(off);
    off += l.length + 1;
  }
  const infos: LineInfo[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const start = lineStarts[i];
    const lead = raw.search(/\S/);
    if (lead === -1) {
      infos.push({ hits: 0, executable: false, partial: false });
      continue;
    }
    const sample = start + lead;
    const lineEnd = start + raw.length;
    let best: Range | undefined;
    let hasPositive = false;
    let hasZero = false;
    for (const r of ranges) {
      if (sample >= r.startOffset && sample < r.endOffset) {
        if (!best || r.endOffset - r.startOffset < best.endOffset - best.startOffset) best = r;
      }
      if (r.startOffset >= start && r.startOffset < lineEnd) {
        if (r.count > 0) hasPositive = true;
        else hasZero = true;
      }
    }
    const hits = best ? best.count : 0;
    const executable = !!best || (hasPositive && !hasZero ? true : false);
    infos.push({ hits, executable, partial: executable && hasPositive && hasZero && hits > 0 });
  }
  return infos;
}

export class CoverageManager implements vscode.Disposable {
  private disposables: vscode.Disposable[] = [];
  private types = new Map<string, vscode.TextEditorDecorationType>();
  private ranges: Map<string, Range[]> = new Map();
  private cache = new Map<string, { mtime: string; lines: LineInfo[] }>();
  private timer: NodeJS.Timeout | undefined;
  private lastSignature = '';

  constructor(private readonly store: LogStore) {
    this.disposables.push(vscode.window.onDidChangeVisibleTextEditors(() => this.refresh()));
    this.disposables.push(vscode.workspace.onDidChangeTextDocument((e) => {
      this.cache.delete(e.document.uri.fsPath);
      this.refresh();
    }));
    this.disposables.push(vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('consoleLens.showFileCoverage') || e.affectsConfiguration('consoleLens.highlightUncovered')) this.refresh();
    }));
    this.disposables.push(store.onDidChange(() => this.refresh()));
    this.timer = setInterval(() => this.poll(), 1500);
    this.poll();
  }

  private poll(): void {
    const dir = coverageDir();
    try {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
      const sig = files
        .map((f) => {
          try {
            const st = fs.statSync(path.join(dir, f));
            return f + ':' + st.size + ':' + st.mtimeMs;
          } catch {
            return '';
          }
        })
        .join('|');
      if (sig !== this.lastSignature) {
        this.lastSignature = sig;
        this.ranges = readCoverageRanges();
        this.cache.clear();
        this.refresh();
      }
    } catch {
      if (this.lastSignature !== '') {
        this.lastSignature = '';
        this.ranges.clear();
        this.cache.clear();
        this.refresh();
      }
    }
  }

  private typeFor(key: string, color: string, bg?: string): vscode.TextEditorDecorationType {
    let t = this.types.get(key);
    if (!t) {
      if (key === 'uncoveredBg') {
        t = vscode.window.createTextEditorDecorationType({
          backgroundColor: 'rgba(140,140,140,0.13)',
          isWholeLine: true,
          overviewRulerColor: 'rgba(140,140,140,0.7)',
          overviewRulerLane: 4
        });
      } else {
        t = vscode.window.createTextEditorDecorationType({
          before: {
            contentText: '■ ',
            color: color,
            margin: '0 4px 0 0',
            fontStyle: 'normal'
          },
          rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
        });
      }
      this.types.set(key, t);
    }
    return t;
  }

  private lineInfos(docPath: string, text: string): LineInfo[] | undefined {
    const ranges = this.ranges.get(path.resolve(docPath));
    if (!ranges || !ranges.length) return undefined;
    const cached = this.cache.get(docPath);
    const key = ranges.length + ':' + text.length;
    if (cached && cached.mtime === key) return cached.lines;
    const lines = computeLines(text, ranges);
    this.cache.set(docPath, { mtime: key, lines });
    return lines;
  }

  refresh(): void {
    const cfg = vscode.workspace.getConfiguration('consoleLens');
    const enabled = cfg.get<boolean>('showFileCoverage', false);
    const highlightUncovered = cfg.get<boolean>('highlightUncovered', false);
    const errors = this.store.workspaceEntries().filter((e) => e.kind === 'error' || e.level === 'error');
    const errorLines = new Map<string, Set<number>>();
    for (const e of errors) {
      if (!e.file || !e.line) continue;
      const p = path.resolve(e.file);
      const set = errorLines.get(p) || new Set<number>();
      set.add(e.line);
      errorLines.set(p, set);
    }

    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.scheme !== 'file') {
        this.clearEditor(editor);
        continue;
      }
      if (!enabled) {
        this.clearEditor(editor);
        continue;
      }
      const docPath = path.resolve(editor.document.uri.fsPath);
      const infos = this.lineInfos(docPath, editor.document.getText());
      if (!infos) {
        this.clearEditor(editor);
        continue;
      }
      const buckets: Record<string, vscode.DecorationOptions[]> = { green: [], yellow: [], gray: [], red: [], uncoveredBg: [] };
      const errSet = errorLines.get(docPath);
      for (let i = 0; i < infos.length && i < editor.document.lineCount; i++) {
        const info = infos[i];
        if (!info.executable) continue;
        const line = i + 1;
        const pos = new vscode.Position(i, 0);
        const range = new vscode.Range(pos, pos);
        if (errSet && errSet.has(line)) {
          buckets.red.push({ range, hoverMessage: 'MLog coverage: línea con error' });
          continue;
        }
        if (info.hits > 0) {
          if (info.partial) buckets.yellow.push({ range, hoverMessage: 'MLog coverage: parcialmente ejecutada' });
          else buckets.green.push({ range, hoverMessage: 'MLog coverage: ejecutada' });
        } else {
          buckets.gray.push({ range, hoverMessage: 'MLog coverage: no ejecutada' });
          if (highlightUncovered) {
            buckets.uncoveredBg.push({ range: new vscode.Range(new vscode.Position(i, 0), new vscode.Position(i, editor.document.lineAt(i).text.length)) });
          }
        }
      }
      editor.setDecorations(this.typeFor('green', '#73c991'), buckets.green);
      editor.setDecorations(this.typeFor('yellow', '#cca700'), buckets.yellow);
      editor.setDecorations(this.typeFor('gray', '#8a8a8a'), buckets.gray);
      editor.setDecorations(this.typeFor('red', '#f14c4c'), buckets.red);
      editor.setDecorations(this.typeFor('uncoveredBg', ''), buckets.uncoveredBg);
    }
  }

  private clearEditor(editor: vscode.TextEditor): void {
    for (const t of this.types.values()) editor.setDecorations(t, []);
  }

  clearCoverage(): void {
    const dir = coverageDir();
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f.startsWith('coverage-') && f.endsWith('.json')) {
          try {
            fs.rmSync(path.join(dir, f), { force: true });
          } catch {}
        }
      }
    } catch {}
    this.lastSignature = '';
    this.ranges.clear();
    this.cache.clear();
    this.refresh();
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    for (const d of this.disposables) d.dispose();
    for (const t of this.types.values()) t.dispose();
    this.types.clear();
  }
}
