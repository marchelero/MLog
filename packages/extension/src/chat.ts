import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { LogEntry, LogStore } from './logStore';
import { getConfig } from './config';

function rel(e: LogEntry): string {
  if (!e.file) return '<sin ubicación>';
  let f = e.file;
  if (e.project && f.startsWith(e.project)) {
    const r = path.relative(e.project, f);
    if (!r.startsWith('..')) f = r;
  }
  return `${f}:${e.line ?? '?'}`;
}

function formatMarkdown(e: LogEntry): string {
  const text = (e.text ?? e.message ?? '').replace(/\r?\n/g, ' ').slice(0, 400);
  return `- \`${new Date(e.ts).toLocaleTimeString()}\` **${e.level}** \`${rel(e)}\` — ${text}`;
}

export function registerChatParticipant(context: vscode.ExtensionContext, store: LogStore): void {
  const chat: any = (vscode as any).chat;
  if (!chat || typeof chat.createChatParticipant !== 'function') return;
  const askAi = async (contextText: string): Promise<string> => {
    try {
      const cfg = getConfig() as any;
      const endpoint = String(cfg.get('aiEndpoint', '') || process.env.MLOG_AI_ENDPOINT || '').trim();
      if (!endpoint) return '';
      const key = String(cfg.get('aiKey', '') || process.env.MLOG_AI_KEY || '');
      const model = String(cfg.get('aiModel', '') || process.env.MLOG_AI_MODEL || 'gpt-4o-mini');
      const url = /\/chat\/completions$/.test(endpoint) ? endpoint : endpoint.replace(/\/$/, '') + '/chat/completions';
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 20000);
      try {
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (key) headers.authorization = 'Bearer ' + key;
        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ model, messages: [{ role: 'system', content: 'Eres un asistente de debugging. Explica causa probable, fix y test de reproducción.' }, { role: 'user', content: contextText.slice(0, 12000) }] }),
          signal: ctl.signal
        });
        const json: any = await res.json();
        return (json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) || '';
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return '';
    }
  };
  const runQuery = (entries: LogEntry[], dsl: string): string => {
    const lower = dsl.toLowerCase();
    let filtered = entries.slice();
    const textMatch = /text:"([^"]+)"/i.exec(dsl);
    const fileMatch = /file:(\S+)/i.exec(dsl);
    const reqMatch = /request:(\S+)/i.exec(dsl);
    const catMatch = /category:(\S+)/i.exec(dsl);
    const testMatch = /test:"([^"]+)"/i.exec(dsl);
    const sinceMatch = /since:(\d+)([mhd])/i.exec(dsl);
    const levelMatch = /level:(\w+)/i.exec(dsl);
    const terms = dsl.replace(/\b(level|file|request|category|test|text|since):("[^"]+"|\S+)/gi, '').trim();
    if (levelMatch) filtered = filtered.filter((e) => e.level === levelMatch[1].toLowerCase() || (levelMatch[1].toLowerCase() === 'error' && e.kind === 'error'));
    if (fileMatch) filtered = filtered.filter((e) => (e.file || '').toLowerCase().includes(fileMatch[1].toLowerCase()));
    if (reqMatch) filtered = filtered.filter((e) => (e.requestId || '').toLowerCase().includes(reqMatch[1].toLowerCase()));
    if (testMatch) filtered = filtered.filter((e) => ((e as any).testName || '').includes(testMatch[1]));
    if (catMatch) filtered = filtered.filter((e) => ((e as any).category || '') === catMatch[1].toLowerCase());
    if (sinceMatch) {
      const unit = sinceMatch[2].toLowerCase();
      const ms = Number(sinceMatch[1]) * (unit === 'h' ? 3600000 : unit === 'd' ? 86400000 : 60000);
      filtered = filtered.filter((e) => e.ts >= Date.now() - ms);
    }
    if (textMatch) filtered = filtered.filter((e) => `${e.text || ''} ${e.message || ''} ${e.stack || ''}`.toLowerCase().includes(textMatch[1].toLowerCase()));
    if (terms) filtered = filtered.filter((e) => `${e.text || ''} ${e.message || ''} ${e.file || ''}`.toLowerCase().includes(terms.toLowerCase()));
    const shown = filtered.slice(-40);
    if (!shown.length) return 'Sin resultados para la consulta `' + dsl + '`.';
    return `### Consulta MLog: \`${dsl}\`\n\n${filtered.length} resultado(s); mostrando ${shown.length}:\n\n` + shown.map(formatMarkdown).join('\n');
  };
  try {
    const handler = async (request: any, _chatContext: any, stream: any) => {
      const prompt = String((request && request.prompt) || '').trim();
      const entries = store.workspaceEntries();
      const errors = entries.filter((e) => e.kind === 'error' || e.level === 'error');
      const md = (text: string) => {
        if (stream && typeof stream.markdown === 'function') stream.markdown(text);
        return {};
      };
      if (/^\/clear\b/i.test(prompt)) {
        store.clear();
        return md('Logs de MLog limpiados.');
      }
      if (/^\/errors\b/i.test(prompt)) {
        if (!errors.length) return md('No hay errores capturados por MLog en este workspace.');
        const latest = errors.slice(-20).reverse();
        return md('### Errores recientes de MLog\n\n' + latest.map(formatMarkdown).join('\n'));
      }
      if (/^\/logs\b/i.test(prompt)) {
        const m = /\s(\d+)\s*$/.exec(prompt);
        const n = Math.min(100, Math.max(5, m ? Number(m[1]) : 25));
        const latest = entries.slice(-n);
        if (!latest.length) return md('No hay logs capturados en este workspace.');
        return md(`### Últimos ${latest.length} logs de MLog\n\n` + latest.map(formatMarkdown).join('\n'));
      }
      if (/^\/help\b/i.test(prompt)) {
        return md('Comandos de MLog: `/errors`, `/logs [n]`, `/query <dsl>` (ej: `level:error file:app request:req-1 text:"timeout"`), `/investigate` (analiza el último error con code frame y logs relacionados), `/clear`, `/suggest` (logpoints recomendados), o escribe una pregunta en lenguaje natural.');
      }
      if (/^\/suggest\b/i.test(prompt)) {
        const withCatch = entries.filter((e) => e.level === 'warn' || e.level === 'error').slice(-10);
        if (!withCatch.length) return md('No hay errores/warnings recientes para recomendar logpoints.');
        const files = new Map<string, number>();
        for (const e of withCatch) if (e.file) files.set(e.file, (files.get(e.file) || 0) + 1);
        const recs = [...files.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([f, n]) => `- \`${path.basename(f)}\` (${n} errores/warnings) → agrega un logpoint en las líneas cercanas con **MLog: Add Logpoint at Cursor**`);
        return md('### Logpoints recomendados por MLog\n\n' + recs.join('\n') + '\n\nTambién puedes usar **MLog: Suggest Logpoints** en el editor.');
      }
      if (/^\/query\b/i.test(prompt)) {
        return md(runQuery(entries, prompt.replace(/^\/query\b/i, '').trim()));
      }
      if (/^\/investigate\b/i.test(prompt) || /investiga|analiza|por que falla|por qué falla|qué pasó|que paso/i.test(prompt)) {
        if (!errors.length) return md('No hay errores capturados para investigar.');
        const err = errors[errors.length - 1];
        const relFile = rel(err);
        let out = `### Investigación del error de MLog\n\n${formatMarkdown(err)}\n`;
        if (err.stack) out += '\n**Stack:**\n\n```\n' + err.stack.split('\n').slice(0, 12).join('\n') + '\n```\n';
        if (err.file && err.line) {
          try {
            const lines = fs.readFileSync(err.file, 'utf8').split(/\r?\n/);
            const from = Math.max(0, err.line - 1 - 5);
            const to = Math.min(lines.length, err.line - 1 + 6);
            const frame = [];
            for (let i = from; i < to; i++) frame.push(`${i + 1 === err.line ? '>' : ' '} ${String(i + 1).padStart(4)} | ${lines[i]}`);
            out += '\n**Código alrededor de la línea ' + err.line + ':**\n\n```\n' + frame.join('\n') + '\n```\n';
          } catch {}
        }
        const related = entries.filter((x) => x !== err && ((err.requestId && x.requestId === err.requestId) || (err.traceId && x.traceId === err.traceId) || Math.abs(x.ts - err.ts) <= 5000)).slice(-15);
        if (related.length) out += '\n**Logs relacionados (mismo request/traza o ±5s):**\n\n' + related.map(formatMarkdown).join('\n') + '\n';
        out += '\n**Sugerencia:** revisa el code frame y los logs previos al error; puedes fijar un logpoint en la línea señalada o en el `catch` con **MLog: Add Logpoint at Cursor**.';
        const ai = await askAi(out);
        if (ai) out += '\n\n### Investigación con LLM\n\n' + ai + '\n';
        return md(out);
      }
      if (/^(error|errores|warn|red|network|db|sql|log|logs|ultimo|último)/i.test(prompt) && !/^\//.test(prompt)) {
        const level = /error|errores/i.test(prompt) ? 'error' : /warn/i.test(prompt) ? 'warn' : /red|network/i.test(prompt) ? 'network' : /db|sql/i.test(prompt) ? 'db' : '';
        const lastN = /(\d+)/.exec(prompt);
        const cat = level === 'network' || level === 'db' ? level : '';
        const lv = level && !cat ? level : '';
        const list = entries.filter((e) => (cat ? ((e as any).category || '') === cat : true) && (lv === 'error' ? e.kind === 'error' || e.level === 'error' : lv ? e.level === lv : true)).slice(-(lastN ? Math.min(50, Number(lastN[1])) : 20));
        if (list.length) return md(`### MLog — consulta en lenguaje natural\n\n${list.map(formatMarkdown).join('\n')}`);
      }
      // default: summary + latest errors
      const counts = new Map<string, number>();
      for (const e of entries) counts.set(e.level, (counts.get(e.level) || 0) + 1);
      const countText = [...counts.entries()].map(([k, v]) => `${k}: ${v}`).join(', ') || 'sin entradas';
      let out = `### MLog — workspace\n\n**${entries.length} entradas** (${countText}) · **${errors.length} errores**\n`;
      const files = new Map<string, number>();
      for (const e of entries) if (e.file) files.set(rel(e).replace(/:\d+\??$/, ''), (files.get(rel(e).replace(/:\d+\??$/, '')) || 0) + 1);
      const top = [...files.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
      if (top.length) out += '\n**Archivos con más actividad:** ' + top.map(([f, n]) => `\`${f}\` (${n})`).join(', ') + '\n';
      if (errors.length) out += '\n**Últimos errores:**\n\n' + errors.slice(-5).reverse().map(formatMarkdown).join('\n') + '\n';
      if (/^\/|error|log|console|qué|que |resumen|summary/i.test(prompt)) {
        out += '\nUsa `/errors`, `/logs [n]`, `/clear` o abre **MLog: Open Log Viewer**.';
      }
      return md(out);
    };
    const participant = chat.createChatParticipant('mlog.chat', handler);
    if (participant) context.subscriptions.push(participant);
  } catch {
    // chat API not available in this editor version
  }
}
