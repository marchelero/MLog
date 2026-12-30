import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { homeDir } from './logStore';

export type LogpointType = 'log' | 'trace' | 'time' | 'assert';

export interface Logpoint {
  id: string;
  file: string;
  line: number;
  expr: string;
  type: LogpointType;
  label?: string;
  condition?: string;
  enabled?: boolean;
  /** 'vscode' = generated from VS Code breakpoints (log messages); undefined = manual logpoint */
  source?: string;
  /** Timepoint pair name (time-start / time-end) */
  pair?: string;
  role?: 'start' | 'end';
}

export function logpointsFile(): string {
  return path.join(homeDir(), 'logpoints.json');
}

export function loadLogpoints(): Logpoint[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(logpointsFile(), 'utf8'));
    const arr = Array.isArray(parsed) ? parsed : parsed && parsed.logpoints;
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((lp: any) => lp && typeof lp.file === 'string' && typeof lp.line === 'number' && typeof lp.expr === 'string')
      .filter((lp: any) => lp.expr.length <= 2000 && (!lp.condition || String(lp.condition).length <= 2000))
      .map((lp: any) => ({
        ...lp,
        type: lp.type === 'trace' || lp.type === 'time' || lp.type === 'assert' ? lp.type : 'log',
        pair: lp.pair ? String(lp.pair).slice(0, 200) : undefined,
        role: lp.role === 'end' ? 'end' : lp.role === 'start' ? 'start' : undefined
      }))
      .slice(0, 200);
  } catch {
    return [];
  }
}

export function saveLogpoints(list: Logpoint[]): void {
  list = list.slice(0, 200);
  const dir = homeDir();
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch {}
  } catch {}
  const file = logpointsFile();
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, logpoints: list }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
}

export function newId(): string {
  return 'lp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

export function logpointsForFile(list: Logpoint[], file: string): Logpoint[] {
  const target = path.resolve(file);
  return list.filter((lp) => path.resolve(lp.file) === target);
}

export function addOrReplaceLogpoint(lp: Logpoint): Logpoint[] {
  const list = loadLogpoints().filter(
    (x) => !(path.resolve(x.file) === path.resolve(lp.file) && x.line === lp.line && x.expr === lp.expr && (x.type || 'log') === (lp.type || 'log'))
  );
  const next = [...list, lp];
  saveLogpoints(next);
  return next;
}

export function removeLogpointById(id: string): Logpoint[] {
  const next = loadLogpoints().filter((lp) => lp.id !== id);
  saveLogpoints(next);
  return next;
}
