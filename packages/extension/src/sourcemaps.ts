import * as fs from 'fs';
import * as path from 'path';
import * as url from 'url';

export interface MappedPosition {
  mapped: boolean;
  file: string;
  line: number;
  column: number;
  source?: string;
}

interface RawMap {
  version?: number;
  sources?: string[];
  sourcesContent?: (string | null)[];
  sourceRoot?: string;
  mappings?: string;
  file?: string;
}

interface CacheEntry {
  mtimeMs: number;
  map: RawMap | null;
  mapDir: string;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX: Record<string, number> = {};
for (let i = 0; i < B64.length; i++) B64_INDEX[B64[i]] = i;

const cache = new Map<string, CacheEntry>();

export function decodeVLQ(str: string, start = 0): { values: number[]; next: number } {
  const values: number[] = [];
  let i = start;
  while (i < str.length) {
    let result = 0;
    let shift = 0;
    let continuation = true;
    let digit = 0;
    while (continuation && i < str.length) {
      const ch = str[i++];
      digit = B64_INDEX[ch];
      if (digit === undefined) {
        continuation = false;
        break;
      }
      continuation = (digit & 32) !== 0;
      result += (digit & 31) << shift;
      shift += 5;
    }
    if (digit === undefined) break;
    const negate = (result & 1) === 1;
    result >>= 1;
    values.push(negate ? -result : result);
    if (!continuation) {
      // segment ended at a comma/semicolon or end
      if (i < str.length && (str[i] === ',' || str[i] === ';')) break;
    }
  }
  return { values, next: i };
}

interface Segment {
  genCol: number;
  source: number;
  origLine: number;
  origCol: number;
}

/** Decode v3 mappings into generated-line -> segments (0-based lines/cols). */
export function decodeMappings(mappings: string): Segment[][] {
  const lines: Segment[][] = [];
  if (!mappings) return lines;
  let source = 0;
  let origLine = 0;
  let origCol = 0;
  for (const lineStr of mappings.split(';')) {
    const segs: Segment[] = [];
    let genCol = 0;
    if (lineStr) {
      for (const segStr of lineStr.split(',')) {
        if (!segStr) continue;
        const { values } = decodeVLQ(segStr, 0);
        if (!values.length) continue;
        genCol += values[0];
        if (values.length >= 4) {
          source += values[1];
          origLine += values[2];
          origCol += values[3];
          segs.push({ genCol, source, origLine, origCol });
        }
      }
    }
    lines.push(segs);
  }
  return lines;
}

interface ParsedMap {
  raw: RawMap;
  lines: Segment[][];
  mapDir: string;
}

const parsedCache = new Map<string, { mtimeMs: number; parsed: ParsedMap | null }>();

function parseMap(raw: RawMap, mapDir: string): ParsedMap {
  return { raw, lines: decodeMappings(String(raw.mappings || '')), mapDir };
}

function findSourceMappingUrl(content: string): string | null {
  const re = /(?:\/\/[#@]\s*sourceMappingURL=([^\s'"]+)|\/\*[#@]\s*sourceMappingURL=([^\s*]+)\s*\*\/)/g;
  let last: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) last = m[1] || m[2] || null;
  return last;
}

function loadParsedMapForFile(file: string): ParsedMap | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const cached = parsedCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.parsed;
  let parsed: ParsedMap | null = null;
  try {
    const content = fs.readFileSync(file, 'utf8');
    const ref = findSourceMappingUrl(content);
    if (ref) {
      if (ref.startsWith('data:')) {
        const comma = ref.indexOf(',');
        const meta = ref.slice(5, comma);
        const data = ref.slice(comma + 1);
        const jsonStr = /;base64/i.test(meta) ? Buffer.from(data, 'base64').toString('utf8') : decodeURIComponent(data);
        const raw = JSON.parse(jsonStr) as RawMap;
        parsed = parseMap(raw, path.dirname(file));
      } else {
        const mapPath = path.resolve(path.dirname(file), ref.replace(/[?#].*$/, ''));
        const mapStat = fs.statSync(mapPath);
        const mc = parsedCache.get(mapPath);
        if (mc && mc.mtimeMs === mapStat.mtimeMs) {
          parsed = mc.parsed;
        } else {
          const raw = JSON.parse(fs.readFileSync(mapPath, 'utf8')) as RawMap;
          parsed = parseMap(raw, path.dirname(mapPath));
          parsedCache.set(mapPath, { mtimeMs: mapStat.mtimeMs, parsed });
        }
      }
    }
  } catch {
    parsed = null;
  }
  parsedCache.set(file, { mtimeMs: stat.mtimeMs, parsed });
  return parsed;
}

export function resolveSourcePath(pm: ParsedMap, source: string): string | null {
  if (!source) return null;
  let s = source;
  if (/^https?:\/\//i.test(s) || /^webpack:\/\//i.test(s) || /^vite:\/\//i.test(s)) {
    // try to extract a project-relative path from virtual URLs like webpack:///./src/App.tsx
    const m = /(?:^|\/\/\/?)(?:\.\/)?(.*)$/.exec(s);
    if (m && m[1]) {
      s = m[1].replace(/\?.*$/, '');
    } else {
      return null;
    }
  }
  if (s.startsWith('file://')) {
    try {
      return url.fileURLToPath(s);
    } catch {
      return null;
    }
  }
  const root = pm.raw.sourceRoot || '';
  const base = path.resolve(pm.mapDir, root);
  return path.resolve(base, s);
}

/**
 * Map a generated JS position (1-based line/column) to its original source using
 * the source map referenced by the file (external .map or inline data URL).
 */
export function mapPosition(file: string, line: number, column: number): MappedPosition {
  const fallback: MappedPosition = { mapped: false, file, line, column };
  try {
    if (!file || !/\.(?:[cm]?js|jsx|ts|tsx)$/i.test(file)) return fallback;
    const pm = loadParsedMapForFile(file);
    if (!pm || !pm.raw.sources || !pm.raw.sources.length) return fallback;
    const genLineIdx = Math.max(0, line - 1);
    const segs = pm.lines[genLineIdx];
    if (!segs || !segs.length) return fallback;
    const genCol = Math.max(0, column - 1);
    let chosen: Segment | null = null;
    for (const seg of segs) {
      if (seg.genCol <= genCol) chosen = seg;
      else break;
    }
    if (!chosen) chosen = segs[0];
    if (!chosen) return fallback;
    const srcName = pm.raw.sources[chosen.source];
    if (srcName === undefined) return fallback;
    const mappedFile = resolveSourcePath(pm, srcName);
    if (!mappedFile) return fallback;
    return {
      mapped: true,
      file: mappedFile,
      line: chosen.origLine + 1,
      column: chosen.origCol + 1,
      source: srcName
    };
  } catch {
    return fallback;
  }
}

export function clearSourceMapCache(): void {
  cache.clear();
  parsedCache.clear();
}
