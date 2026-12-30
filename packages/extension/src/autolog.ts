export const AUTO_LOG_MARKER = '/*console-lens-auto-log*/';

export interface FunctionSite {
  line: number; // 0-based line index of the signature line containing "{"
  name: string;
  params: string[];
  indent: string;
}

const RESERVED = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'with', 'function', 'return', 'throw', 'new', 'else', 'do', 'try',
  'typeof', 'delete', 'void', 'case', 'await', 'yield', 'import', 'super'
]);

function splitParams(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of raw) {
    if ('([{<'.includes(ch)) depth++;
    else if (')]}>'.includes(ch)) depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      if (current.trim()) out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

function paramName(raw: string): { key: string; value: string; rest: boolean } | null {
  let p = raw.trim();
  if (!p || p === 'this') return null;
  let rest = false;
  if (p.startsWith('...')) {
    rest = true;
    p = p.slice(3).trim();
  }
  // Remove TS optional marker and type annotation (outside destructuring)
  let name = p;
  if (!name.startsWith('{') && !name.startsWith('[')) {
    name = name.split('=')[0].trim();
    name = name.split(':')[0].trim();
    name = name.replace(/\?$/, '');
  } else {
    // destructuring: skip default and type
    name = name.split('=')[0].trim();
  }
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  return { key: name, value: rest ? '...' + name : name, rest };
}

export function parseFunctionSignature(lineText: string): { name: string; params: string[] } | null {
  const line = lineText.replace(/\r$/, '');
  if (line.trim().startsWith('//') || line.trim().startsWith('*')) return null;
  if (/console\.log\("[^"]*\[auto-log\]/.test(line)) return null;

  let m: RegExpExecArray | null;
  // function declaration
  m = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?::\s*[^{]+)?\{/.exec(line);
  if (m) return { name: m[1], params: splitParams(m[2]) };

  // arrow assigned to variable
  m = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s*(?::\s*[^=]+)?=>\s*\{\s*$/.exec(line);
  if (m) return { name: m[1], params: splitParams(m[2] !== undefined ? m[2] : m[3]) };

  // class/object method
  m = /^\s*(?:(?:public|private|protected|static|async|override|readonly|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?::\s*[^{]+)?\{\s*$/.exec(line);
  if (m && !RESERVED.has(m[1])) {
    return { name: m[1], params: splitParams(m[2]) };
  }
  return null;
}

export function findFunctionSites(text: string): FunctionSite[] {
  const lines = text.split(/\r?\n/);
  const sites: FunctionSite[] = [];
  for (let i = 0; i < lines.length; i++) {
    const sig = parseFunctionSignature(lines[i]);
    if (!sig) continue;
    const indentMatch = /^\s*/.exec(lines[i]);
    const indent = indentMatch ? indentMatch[0] : '';
    const params = sig.params.map((p) => p).filter(Boolean);
    sites.push({ line: i, name: sig.name, params, indent });
  }
  return sites;
}

export function buildAutoLogStatement(site: FunctionSite): string {
  const parsed = site.params.map(paramName).filter((x): x is { key: string; value: string; rest: boolean } => !!x);
  const indent = site.indent + '  ';
  const label = `[auto-log] ${site.name}`;
  if (!parsed.length) {
    return `${indent}console.log(${JSON.stringify(label)}); ${AUTO_LOG_MARKER}`;
  }
  const rest = parsed.filter((p) => p.rest);
  const normal = parsed.filter((p) => !p.rest);
  let args: string;
  if (!normal.length && rest.length === 1) {
    args = rest[0].key;
  } else {
    const fields = normal.map((p) => (p.key === p.value ? p.value : `${p.key}: ${p.value}`));
    for (const r of rest) fields.push(`...${r.key}`);
    args = `{ ${fields.join(', ')} }`;
  }
  return `${indent}console.log(${JSON.stringify(label)}, ${args}); ${AUTO_LOG_MARKER}`;
}

export function insertAutoLog(text: string, lineIndex: number): { text: string; changed: boolean; insertedLine?: number; message?: string } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return { text, changed: false, message: 'Línea fuera de rango.' };
  if (lines[lineIndex].includes(AUTO_LOG_MARKER)) return { text, changed: false, message: 'Esta función ya tiene auto-log.' };
  const sites = findFunctionSites(lines.slice(0, lineIndex + 1).join('\n'));
  let site: FunctionSite | undefined;
  for (let i = sites.length - 1; i >= 0; i--) {
    if (sites[i].line <= lineIndex) {
      site = sites[i];
      break;
    }
  }
  if (!site) return { text, changed: false, message: 'No se encontró una función en esta línea (debe tener el "{" en la misma línea).' };
  // Skip if next non-empty line already has auto log marker
  const next = lines[site.line + 1] || '';
  if (next.includes(AUTO_LOG_MARKER)) return { text, changed: false, message: 'Esta función ya tiene auto-log.' };
  lines.splice(site.line + 1, 0, buildAutoLogStatement(site));
  return { text: lines.join(eol), changed: true, insertedLine: site.line + 1 };
}

export function removeAutoLogs(text: string): { text: string; removed: number } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const kept = lines.filter((l) => !l.includes(AUTO_LOG_MARKER));
  return { text: kept.join(eol), removed: lines.length - kept.length };
}

export function autoLogMarkerLine(lineText: string): boolean {
  return lineText.includes(AUTO_LOG_MARKER);
}
