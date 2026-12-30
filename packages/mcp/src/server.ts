import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const HOME_DIR = process.env.CONSOLE_LENS_HOME || path.join(os.homedir(), '.console-lens');
const PROJECTS_DIR = path.join(HOME_DIR, 'projects');
const REGISTER_FILE = path.join(HOME_DIR, 'hostRegister.json');

interface Entry {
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
  pid?: number;
  tool?: string;
  durationMs?: number;
  requestId?: string;
  testName?: string;
  request?: any;
  category?: string;
}

interface ProjectLog {
  file: string;
  project: string;
  entries: Entry[];
}

function readRegister(): any {
  try {
    return JSON.parse(fs.readFileSync(REGISTER_FILE, 'utf8'));
  } catch {
    return { entries: [] };
  }
}

function readProjectLogs(): ProjectLog[] {
  const out: ProjectLog[] = [];
  let files: string[] = [];
  try {
    files = fs.readdirSync(PROJECTS_DIR).filter((f) => f.endsWith('.jsonl'));
  } catch {
    return out;
  }
  for (const f of files) {
    const full = path.join(PROJECTS_DIR, f);
    let raw = '';
    try {
      raw = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    const entries: Entry[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const e = JSON.parse(trimmed) as Entry;
        if (e && typeof e.ts === 'number' && e.kind) entries.push(e);
      } catch {
        // skip malformed line (e.g. partially written)
      }
    }
    if (!entries.length) continue;
    out.push({ file: full, project: entries[entries.length - 1].project || path.basename(f, '.jsonl'), entries });
  }
  out.sort((a, b) => (b.entries[b.entries.length - 1]?.ts || 0) - (a.entries[a.entries.length - 1]?.ts || 0));
  return out;
}

function filterByProject(logs: ProjectLog[], project?: string): ProjectLog[] {
  if (!project) return logs;
  const needle = project.toLowerCase();
  return logs.filter((l) => l.project.toLowerCase() === needle || l.project.toLowerCase().includes(needle));
}

function relFile(entry: Entry): string {
  if (!entry.file) return '<unknown>';
  const p = entry.project;
  if (p && entry.file.startsWith(p)) {
    const rel = path.relative(p, entry.file);
    if (!rel.startsWith('..')) return rel;
  }
  return entry.file;
}

function fmtTime(ts: number): string {
  const d = new Date(ts);
  return d.toISOString().slice(11, 23);
}

function fmtEntry(e: Entry): string {
  const loc = e.file ? `${relFile(e)}:${e.line ?? '?'}` : '<unknown>';
  const text = e.text ?? e.message ?? '';
  return `[${fmtTime(e.ts)}] [${e.kind === 'error' ? 'error' : e.level}] ${loc}  ${text}`;
}

function allEntries(project?: string): Entry[] {
  const logs = filterByProject(readProjectLogs(), project);
  return logs.flatMap((l) => l.entries);
}

function parseDurationMin(tok: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(s|m|h|d)$/i.exec(tok.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  return unit === 's' ? n / 60 : unit === 'm' ? n : unit === 'h' ? n * 60 : n * 1440;
}

interface ParsedQuery {
  terms: string[];
  level?: string;
  file?: string;
  lineMin?: number;
  lineMax?: number;
  sinceMs?: number;
  request?: string;
  test?: string;
  session?: string;
  category?: string;
}

function parseQuery(query: string): ParsedQuery {
  const out: ParsedQuery = { terms: [] };
  const tokens = String(query || '').match(/(?:[^\s"]+|"[^"]*")+/g) || [];
  for (let raw of tokens) {
    let quoted = false;
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
      raw = raw.slice(1, -1);
      quoted = true;
    }
    if (quoted) {
      out.terms.push(raw.toLowerCase());
      continue;
    }
    let m = /^line>(\d+)$/i.exec(raw);
    if (m) { out.lineMin = Number(m[1]); continue; }
    m = /^line<(\d+)$/i.exec(raw);
    if (m) { out.lineMax = Number(m[1]); continue; }
    const idx = raw.indexOf(':');
    if (idx > 0) {
      const key = raw.slice(0, idx).toLowerCase();
      const val = raw.slice(idx + 1).replace(/^"|"$/g, '');
      if (key === 'level') { out.level = val.toLowerCase(); continue; }
      if (key === 'file') { out.file = val.toLowerCase(); continue; }
      if (key === 'request' || key === 'req') { out.request = val.toLowerCase(); continue; }
      if (key === 'test') { out.test = val.toLowerCase(); continue; }
      if (key === 'session') { out.session = val.toLowerCase(); continue; }
      if (key === 'category' || key === 'cat') { out.category = val.toLowerCase(); continue; }
      if (key === 'since') {
        const mins = parseDurationMin(val) ?? Number(val);
        if (Number.isFinite(mins)) out.sinceMs = mins * 60000;
        continue;
      }
      if (key === 'text' || key === 'msg' || key === 'message') { out.terms.push(val.toLowerCase()); continue; }
    }
    out.terms.push(raw.toLowerCase());
  }
  return out;
}

function applyQuery(entries: Entry[], pq: ParsedQuery): Entry[] {
  let out = entries;
  if (pq.sinceMs !== undefined) {
    const cutoff = Date.now() - pq.sinceMs;
    out = out.filter((e) => e.ts >= cutoff);
  }
  if (pq.level) {
    const lv = pq.level;
    out = out.filter((e) => e.level === lv || (lv === 'error' && e.kind === 'error') || (lv === 'errors' && (e.kind === 'error' || e.level === 'error')));
  }
  if (pq.file) out = out.filter((e) => !!e.file && e.file.toLowerCase().includes(pq.file as string));
  if (pq.lineMin !== undefined) out = out.filter((e) => (e.line || 0) >= (pq.lineMin as number));
  if (pq.lineMax !== undefined) out = out.filter((e) => (e.line || 999999) <= (pq.lineMax as number));
  if (pq.request) out = out.filter((e) => String(e.requestId || '').toLowerCase().includes(pq.request as string));
  if (pq.test) out = out.filter((e) => String(e.testName || '').toLowerCase().includes(pq.test as string));
  if (pq.session) out = out.filter((e) => (String((e as any).sessionId || '') + ' ' + String(e.pid || '')).toLowerCase().includes(pq.session as string));
  if (pq.category) out = out.filter((e) => String(e.category || '').toLowerCase() === pq.category || (pq.category === 'request' && String(e.category || '') === 'request'));
  if (pq.terms.length) {
    out = out.filter((e) => {
      const hay = `${e.text || ''} ${e.message || ''} ${e.stack || ''} ${e.file || ''} ${e.requestId || ''} ${e.testName || ''}`.toLowerCase();
      return pq.terms.every((t) => hay.includes(t));
    });
  }
  return out;
}

const server = new McpServer({ name: 'mlog', version: '0.1.0' });

function registerTool(name: string, description: string, schema: any, handler: (args: any) => Promise<any>): void {
  (server as any).tool(name, description, schema, handler);
}

registerTool(
  'console_lens_projects',
  '[Legacy alias] List projects that have MLog runtime logs, with entry counts and active processes',
  {},
  async () => {
    const logs = readProjectLogs();
    const reg = readRegister();
    const active = (reg.entries || []).filter((e: any) => {
      try {
        process.kill(e.pid, 0);
        return true;
      } catch {
        return false;
      }
    });
    const lines: string[] = [];
    if (!logs.length) {
      lines.push('No MLog logs found in ' + PROJECTS_DIR);
    }
    for (const l of logs) {
      const errors = l.entries.filter((e) => e.kind === 'error').length;
      const last = l.entries[l.entries.length - 1];
      lines.push(
        `- ${l.project} — ${l.entries.length} entries (${errors} errors), last ${new Date(last.ts).toISOString()}, projectId=${last.project || '?'} pid=${last.pid ?? '?'} file=${l.file}`
      );
    }
    if (active.length) {
      lines.push('', 'Active processes:');
      for (const a of active) lines.push(`- pid ${a.pid} project=${a.project} tool=${a.tool || 'node'} session=${a.sessionId || '?'}`);
    }
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }
);

registerTool(
  'console_lens_logs',
  '[Legacy alias — prefer console_lens_runtimeLogs or console_lens_query] Get runtime console logs captured by MLog (node apps started with the MLog hook). Filter by project, file, level or text.',
  {
    project: z.string().optional().describe('Project path or substring'),
    file: z.string().optional().describe('File path or filename substring'),
    level: z.string().optional().describe('Level filter: log, info, warn, error, debug, trace, time, or all'),
    search: z.string().optional().describe('Case-insensitive text search'),
    sinceMinutes: z.number().optional().describe('Only entries from the last N minutes (default 60, 0 = no limit)'),
    limit: z.number().optional().describe('Max entries (default 100, max 500), returns the most recent ones in chronological order')
  },
  async (args) => {
    const sinceMinutes = args.sinceMinutes === undefined ? 60 : args.sinceMinutes;
    const limit = Math.min(Math.max(args.limit ?? 100, 1), 500);
    const cutoff = sinceMinutes > 0 ? Date.now() - sinceMinutes * 60_000 : 0;
    let logs = filterByProject(readProjectLogs(), args.project);
    let entries: Entry[] = [];
    for (const l of logs) entries.push(...l.entries);
    entries = entries.filter((e) => e.ts >= cutoff);
    if (args.level && args.level !== 'all') {
      const lv = args.level.toLowerCase();
      entries = entries.filter((e) => e.level === lv || (lv === 'error' && e.kind === 'error'));
    }
    if (args.file) {
      const needle = args.file.toLowerCase();
      entries = entries.filter((e) => !!e.file && e.file.toLowerCase().includes(needle));
    }
    if (args.search) {
      const needle = args.search.toLowerCase();
      entries = entries.filter((e) => `${e.text || ''} ${e.message || ''} ${e.stack || ''}`.toLowerCase().includes(needle));
    }
    entries.sort((a, b) => a.ts - b.ts);
    entries = entries.slice(-limit);
    if (!entries.length) {
      return { content: [{ type: 'text', text: 'No matching MLog log entries.' }] };
    }
    const body = entries.map(fmtEntry).join('\n');
    return { content: [{ type: 'text', text: body }] };
  }
);

registerTool(
  'console_lens_errors',
  '[Legacy alias — prefer console_lens_runtimeErrors or console_lens_query] Get runtime errors (console.error and uncaught exceptions) captured by MLog, with stack traces.',
  {
    project: z.string().optional(),
    file: z.string().optional(),
    sinceMinutes: z.number().optional(),
    limit: z.number().optional()
  },
  async (args) => {
    const sinceMinutes = args.sinceMinutes === undefined ? 240 : args.sinceMinutes;
    const limit = Math.min(Math.max(args.limit ?? 20, 1), 100);
    const cutoff = sinceMinutes > 0 ? Date.now() - sinceMinutes * 60_000 : 0;
    let logs = filterByProject(readProjectLogs(), args.project);
    let entries: Entry[] = [];
    for (const l of logs) entries.push(...l.entries);
    entries = entries.filter((e) => e.ts >= cutoff && (e.kind === 'error' || e.level === 'error'));
    if (args.file) {
      const needle = args.file.toLowerCase();
      entries = entries.filter((e) => !!e.file && e.file.toLowerCase().includes(needle));
    }
    entries.sort((a, b) => a.ts - b.ts);
    entries = entries.slice(-limit);
    if (!entries.length) {
      return { content: [{ type: 'text', text: 'No matching MLog errors.' }] };
    }
    const body = entries
      .map((e) => {
        const loc = e.file ? `${relFile(e)}:${e.line ?? '?'}:${e.column ?? '?'}` : '<unknown>';
        const origin = e.origin ? ` (${e.origin})` : '';
        return `[${new Date(e.ts).toISOString()}] ${loc}${origin}\n${e.message || e.text || 'Error'}\n${e.stack || ''}`.trim();
      })
      .join('\n\n---\n\n');
    return { content: [{ type: 'text', text: body }] };
  }
);

registerTool(
  'console_lens_clear',
  'Clear MLog log files. Requires confirm=true. Optionally filter by project substring.',
  {
    project: z.string().optional(),
    confirm: z.boolean().describe('Must be true to actually delete log entries')
  },
  async (args) => {
    if (!args.confirm) {
      return { content: [{ type: 'text', text: 'Refusing to clear logs without confirm=true.' }] };
    }
    const logs = filterByProject(readProjectLogs(), args.project);
    if (!logs.length) return { content: [{ type: 'text', text: 'No matching log files.' }] };
    let cleared = 0;
    for (const l of logs) {
      try {
        fs.truncateSync(l.file, 0);
        cleared++;
      } catch {}
    }
    return { content: [{ type: 'text', text: `Cleared ${cleared} log file(s).` }] };
  }
);


// ---- Parity tools (same 6 runtime tool shapes as Console Ninja) ----
function parityLogs(args: any): string {
  const sinceMinutes = args.sinceMinutes === undefined ? 0 : args.sinceMinutes;
  const limit = Math.min(Math.max(args.limit ?? 100, 1), 500);
  const cutoff = sinceMinutes > 0 ? Date.now() - sinceMinutes * 60_000 : 0;
  let entries: Entry[] = [];
  for (const l of filterByProject(readProjectLogs(), args.project)) entries.push(...l.entries);
  entries = entries.filter((e) => e.ts >= cutoff);
  if (args.file) {
    const needle = String(args.file).toLowerCase();
    entries = entries.filter((e) => !!e.file && e.file.toLowerCase().includes(needle));
  }
  if (args.line) entries = entries.filter((e) => e.line === Number(args.line));
  if (args.level && args.level !== 'all') {
    const lv = String(args.level).toLowerCase();
    entries = entries.filter((e) => e.level === lv || (lv === 'error' && e.kind === 'error'));
  }
  if (args.search) {
    const needle = String(args.search).toLowerCase();
    entries = entries.filter((e) => `${e.text || ''} ${e.message || ''} ${e.stack || ''}`.toLowerCase().includes(needle));
  }
  entries.sort((a, b) => a.ts - b.ts);
  entries = entries.slice(-limit);
  return entries.length ? entries.map(fmtEntry).join('\n') : 'No matching MLog log entries.';
}
function parityErrors(args: any): string {
  const sinceMinutes = args.sinceMinutes === undefined ? 0 : args.sinceMinutes;
  const limit = Math.min(Math.max(args.limit ?? 20, 1), 200);
  const cutoff = sinceMinutes > 0 ? Date.now() - sinceMinutes * 60_000 : 0;
  let entries: Entry[] = [];
  for (const l of filterByProject(readProjectLogs(), args.project)) entries.push(...l.entries);
  entries = entries.filter((e) => e.ts >= cutoff && (e.kind === 'error' || e.level === 'error'));
  if (args.file) {
    const needle = String(args.file).toLowerCase();
    entries = entries.filter((e) => !!e.file && e.file.toLowerCase().includes(needle));
  }
  if (args.line) entries = entries.filter((e) => e.line === Number(args.line));
  if (args.id) entries = entries.filter((e) => String(e.ts) === String(args.id));
  entries.sort((a, b) => a.ts - b.ts);
  entries = entries.slice(-limit);
  if (!entries.length) return 'No matching MLog errors.';
  return entries
    .map((e) => {
      const loc = e.file ? `${relFile(e)}:${e.line ?? '?'}:${e.column ?? '?'}` : '<unknown>';
      return `[${new Date(e.ts).toISOString()}] ${loc}${e.origin ? ' (' + e.origin + ')' : ''}\n${e.message || e.text || 'Error'}\n${e.stack || ''}`.trim();
    })
    .join('\n\n---\n\n');
}

registerTool('console_lens_runtimeErrors', 'Get runtime errors captured by MLog', { project: z.string().optional(), file: z.string().optional(), limit: z.number().optional() }, async (a) => ({ content: [{ type: 'text', text: parityErrors(a) }] }));
registerTool('console_lens_runtimeLogs', 'Get runtime console logs captured by MLog', { project: z.string().optional(), file: z.string().optional(), level: z.string().optional(), search: z.string().optional(), limit: z.number().optional() }, async (a) => ({ content: [{ type: 'text', text: parityLogs(a) }] }));
registerTool('console_lens_runtimeLogsByLocation', 'Get runtime logs for a file and optional line', { project: z.string().optional(), file: z.string(), line: z.number().optional(), limit: z.number().optional() }, async (a) => ({ content: [{ type: 'text', text: parityLogs(a) }] }));
registerTool('console_lens_runtimeLogsAndErrors', 'Get runtime logs and errors together', { project: z.string().optional(), file: z.string().optional(), search: z.string().optional(), limit: z.number().optional() }, async (a) => ({ content: [{ type: 'text', text: parityLogs(a) }] }));
registerTool('console_lens_runtimeErrorByLocation', 'Get runtime errors for a file and optional line', { project: z.string().optional(), file: z.string(), line: z.number().optional(), limit: z.number().optional() }, async (a) => ({ content: [{ type: 'text', text: parityErrors(a) }] }));
registerTool('console_lens_runtimeErrorById', 'Get a runtime error by timestamp id or the latest error', { project: z.string().optional(), id: z.string().optional() }, async (a) => ({ content: [{ type: 'text', text: parityErrors({ ...a, limit: 1 }) }] }));

registerTool(
  'console_lens_query',
  'Query MLog logs with a small DSL: level:error file:app line>10 line<50 text:"timeout" request:req-1 test:"name" category:network since:10m. Remaining words are text filters.',
  {
    query: z.string().optional().describe('Query DSL string'),
    project: z.string().optional(),
    limit: z.number().optional().describe('Max entries (default 100, max 500)')
  },
  async (args) => {
    const pq = parseQuery(String(args?.query || ''));
    const limit = Math.min(Math.max(Number(args?.limit) || 100, 1), 500);
    let entries = allEntries(args?.project);
    if (args?.project) {
      // allEntries already filtered by project
    }
    entries = applyQuery(entries, pq);
    entries.sort((a, b) => a.ts - b.ts);
    entries = entries.slice(-limit);
    if (!entries.length) return { content: [{ type: 'text', text: 'No matching MLog entries for query: ' + (args?.query || '') }] };
    const lines = entries.map((e) => {
      const extras: string[] = [];
      if (e.requestId) extras.push('req=' + e.requestId);
      if (e.testName) extras.push('test=' + e.testName);
      if (e.category) extras.push('cat=' + e.category);
      return fmtEntry(e) + (extras.length ? '  {' + extras.join(', ') + '}' : '');
    });
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }
);

registerTool(
  'console_lens_explain_error',
  'Explain a runtime error with code context, nearby logs/network of the same request or session. Ideal for AI agents fixing a bug.',
  {
    ts: z.number().optional().describe('Exact entry timestamp of the error (optional)'),
    file: z.string().optional(),
    project: z.string().optional()
  },
  async (args) => {
    let entries = allEntries(args?.project);
    let errs = entries.filter((e) => e.kind === 'error' || e.level === 'error');
    if (args?.ts !== undefined) errs = errs.filter((e) => e.ts === args.ts);
    if (args?.file) errs = errs.filter((e) => !!e.file && e.file.toLowerCase().includes(String(args.file).toLowerCase()));
    errs.sort((a, b) => a.ts - b.ts);
    const err = errs[errs.length - 1];
    if (!err) return { content: [{ type: 'text', text: 'No matching MLog error found.' }] };
    const out: string[] = [];
    out.push('ERROR: ' + (err.message || err.text || ''));
    out.push('WHEN: ' + new Date(err.ts).toISOString());
    out.push('LOCATION: ' + (err.file ? relFile(err) + ':' + (err.line ?? '?') + ':' + (err.column ?? '?') : '<unknown>'));
    if (err.origin) out.push('ORIGIN: ' + err.origin);
    if (err.requestId) out.push('REQUEST: ' + err.requestId);
    if (err.stack) {
      out.push('', 'STACK:', err.stack);
    }
    // Code context from source file
    if (err.file) {
      try {
        const src = fs.readFileSync(err.file, 'utf8').split('\n');
        const line = Number(err.line) || 1;
        const from = Math.max(1, line - 6);
        const to = Math.min(src.length, line + 6);
        out.push('', 'CODE CONTEXT (' + err.file + '):');
        for (let i = from; i <= to; i++) out.push((i === line ? '>' : ' ') + String(i).padStart(4, ' ') + ' | ' + src[i - 1]);
      } catch {}
    }
    // Nearby logs/network: same requestId, or same session within +-5s / same pid
    const sameRequest = err.requestId ? entries.filter((e) => e.requestId === err.requestId) : [];
    const near = entries
      .filter((e) => e !== err && !(e.requestId && err.requestId && e.requestId !== err.requestId) && Math.abs(e.ts - err.ts) <= 5000 && ((e as any).pid === (err as any).pid || !err.pid))
      .sort((a, b) => a.ts - b.ts)
      .slice(-25);
    const related = [...sameRequest, ...near].filter((e, i, arr) => arr.indexOf(e) === i).sort((a, b) => a.ts - b.ts);
    if (related.length) {
      out.push('', 'RELATED LOGS / NETWORK (' + related.length + '):');
      for (const e of related) out.push(fmtEntry(e));
    }
    return { content: [{ type: 'text', text: out.join('\n') }] };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write('console-lens-mcp fatal: ' + (err && err.stack ? err.stack : String(err)) + '\n');
  process.exit(1);
});
