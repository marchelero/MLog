import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { loadLogpoints, Logpoint, LogpointType, saveLogpoints } from './logpoints';

/**
 * Converts a VS Code log message ("x = {x}", "hola {user.name}") into a single
 * JavaScript expression evaluated inside the paused call frame by the runtime hook.
 */
export function logMessageToExpr(message: string): string {
  const msg = String(message ?? '');
  const parts: string[] = [];
  let text = '';
  let i = 0;
  while (i < msg.length) {
    const ch = msg[i];
    if (ch === '{' && msg[i + 1] === '{') {
      text += '{';
      i += 2;
      continue;
    }
    if (ch === '}' && msg[i + 1] === '}') {
      text += '}';
      i += 2;
      continue;
    }
    if (ch === '{') {
      let depth = 1;
      let j = i + 1;
      let quote: string | null = null;
      for (; j < msg.length; j++) {
        const c = msg[j];
        if (quote) {
          if (c === '\\') {
            j++;
            continue;
          }
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'" || c === '`') {
          quote = c;
        } else if (c === '{') {
          depth++;
        } else if (c === '}') {
          depth--;
          if (depth === 0) break;
        }
      }
      if (depth === 0) {
        if (text) {
          parts.push(JSON.stringify(text));
          text = '';
        }
        parts.push('(' + msg.slice(i + 1, j) + ')');
        i = j + 1;
        continue;
      }
    }
    text += ch;
    i++;
  }
  if (text) parts.push(JSON.stringify(text));
  if (!parts.length) return JSON.stringify('');
  if (parts.length === 1 && !parts[0].startsWith('(')) return parts[0];
  // Preserve strings as-is; stringify objects; String() everything else.
  return (
    '[' +
    parts.join(', ') +
    '].map(function(v){return typeof v==="string"?v:(typeof v==="object"&&v!==null?JSON.stringify(v):String(v));}).join("")'
  );
}

function makeLogpointFromBreakpoint(bp: any): Logpoint | null {
  if (!bp || bp.enabled === false) return null;
  const loc = bp.location;
  if (!loc || !loc.uri || loc.uri.scheme !== 'file') return null;
  const file: string = loc.uri.fsPath;
  if (!/\.(?:[cm]?[jt]sx?|svelte)$/i.test(file)) return null;
  const line = (loc.range && loc.range.start ? loc.range.start.line : 0) + 1;
  let message = typeof bp.logMessage === 'string' ? bp.logMessage.trim() : '';
  let type: LogpointType = 'log';
  let pair: string | undefined;
  let role: 'start' | 'end' | undefined;
  let rawAssertExpr = '';
  const prefix = /^(trace|time-start|time-end|time|assert)\s*:\s*([\s\S]*)$/i.exec(message);
  if (prefix) {
    const key = prefix[1].toLowerCase();
    const rest = prefix[2].trim();
    if (key === 'trace') {
      type = 'trace';
      message = rest;
    } else if (key === 'time') {
      type = 'time';
      message = rest;
    } else if (key === 'assert') {
      type = 'assert';
      rawAssertExpr = rest || 'false';
      message = rest;
    } else {
      type = 'time';
      role = key === 'time-end' ? 'end' : 'start';
      pair = rest || 'line-' + line;
      message = '';
    }
  }
  let expr: string;
  if (pair) expr = 'undefined';
  else if (type === 'assert') expr = rawAssertExpr || 'false';
  else expr = logMessageToExpr(message || 'breakpoint');
  let condition: string | undefined;
  if (typeof bp.condition === 'string' && bp.condition.trim()) {
    condition = bp.condition.trim().slice(0, 2000);
  }
  const id =
    'vs_' +
    crypto
      .createHash('sha1')
      .update([file, line, type, message || pair || '', condition || '', role || ''].join('|'))
      .digest('hex')
      .slice(0, 12);
  const lp: Logpoint = { id, file, line, expr, type, source: 'vscode' };
  if (condition) lp.condition = condition;
  if (pair) {
    lp.pair = pair.slice(0, 200);
    lp.role = role;
  }
  return lp;
}

/**
 * Syncs VS Code breakpoints with log messages (logpoints created via F9 "Add Conditional
 * Breakpoint > Log Message") into ~/.console-lens/logpoints.json. The runtime hook picks
 * them up on the next breakpoint refresh (fs.watchFile every 1s) or app start.
 */
export function syncVscodeBreakpoints(enabled: boolean): { synced: number; changed: boolean } {
  const all = loadLogpoints();
  const manual = all.filter((lp) => lp.source !== 'vscode');
  if (!enabled) {
    if (all.some((lp) => lp.source === 'vscode')) {
      saveLogpoints(manual);
      return { synced: 0, changed: true };
    }
    return { synced: 0, changed: false };
  }
  const bps: any[] = ((vscode as any).debug && (vscode as any).debug.breakpoints) || [];
  const generated: Logpoint[] = [];
  const seen = new Set<string>();
  for (const bp of bps) {
    const lp = makeLogpointFromBreakpoint(bp);
    if (!lp || seen.has(lp.id)) continue;
    seen.add(lp.id);
    generated.push(lp);
  }
  const next = [...manual, ...generated].slice(0, 200);
  const changed = JSON.stringify(next) !== JSON.stringify(all);
  if (changed) saveLogpoints(next);
  return { synced: generated.length, changed };
}
