import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { getConfig } from './config';
import { homeDir } from './logStore';
import { coverageDir } from './coverage';

export function hookPath(context: vscode.ExtensionContext): string {
  return path.join(context.extensionPath, 'dist', 'hook.cjs');
}

export function homeBinDir(): string {
  return path.join(homeDir(), 'bin');
}

export function installCli(context: vscode.ExtensionContext): string[] {
  const bin = homeBinDir();
  fs.mkdirSync(bin, { recursive: true });
  const src = path.join(context.extensionPath, 'dist', 'cli.cjs');
  const target = path.join(bin, 'cli.cjs');
  fs.copyFileSync(src, target);
  try {
    const hookSrc = path.join(context.extensionPath, 'dist', 'hook.cjs');
    if (fs.existsSync(hookSrc)) {
      fs.copyFileSync(hookSrc, path.join(bin, 'hook.cjs'));
      fs.chmodSync(path.join(bin, 'hook.cjs'), 0o600);
    }
  } catch {}
  try { fs.chmodSync(bin, 0o700); fs.chmodSync(target, 0o600); } catch {}
  const script = '#!/bin/sh\nexec node "' + target.replace(/"/g, '\\"') + '" "$@"\n';
  const written: string[] = [];
  for (const name of ['mlog', 'mlog-run', 'mlog', 'mlog-run']) {
    const p = path.join(bin, name);
    fs.writeFileSync(p, script);
    fs.chmodSync(p, 0o755);
    written.push(p);
  }
  return written;
}


export function loadProjectConfig(): any {
  try {
    const folders = vscode.workspace.workspaceFolders || [];
    if (!folders.length) return {};
    const file = path.join(folders[0].uri.fsPath, '.mlog.json');
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return {};
    const profile = process.env.MLOG_PROFILE || process.env.NODE_ENV || '';
    if (profile && parsed.profiles && typeof parsed.profiles === 'object' && parsed.profiles[profile]) {
      const merged = Object.assign({}, parsed, parsed.profiles[profile]);
      delete merged.profiles;
      return merged;
    }
    return parsed;
  } catch {
    return {};
  }
}

export function applyTerminalEnv(context: vscode.ExtensionContext): void {
  const cfg = getConfig();
  const enabled = cfg.get<boolean>('autoInjectTerminalEnv', true);
  const collection = context.environmentVariableCollection;
  if (!enabled) {
    collection.description = 'MLog hook (disabled)';
    collection.clear();
    return;
  }
  const hp = hookPath(context);
  const captureNetwork = cfg.get<boolean>('captureNetwork', true);
  const coverageEnabled = cfg.get<boolean>('coverageEnabled', true);
  collection.description = 'MLog runtime hook';
  collection.persistent = true;
  collection.replace('MLOG', '1');
  collection.replace('MLOG', '1');
  collection.replace('MLOG_HOME', homeDir());
  collection.replace('MLOG_NETWORK', captureNetwork ? '1' : '0');
  const folders = vscode.workspace.workspaceFolders || [];
  if (folders.length === 1) {
    collection.replace('MLOG_PROJECT', folders[0].uri.fsPath);
    collection.replace('MLOG_PROJECT', folders[0].uri.fsPath);
  } else {
    try {
      (collection as any).delete?.('MLOG_PROJECT');
    } catch {}
  }
  if (coverageEnabled) {
    try {
      fs.mkdirSync(coverageDir(), { recursive: true });
    } catch {}
    collection.replace('NODE_V8_COVERAGE', coverageDir());
  } else {
    try {
      (collection as any).delete?.('NODE_V8_COVERAGE');
    } catch {}
  }
  const installBin = cfg.get<boolean>('installBinToPath', false);
  if (installBin) {
    try {
      collection.prepend('PATH', path.join(homeBinDir(), ''));
    } catch {}
  }
  const ignoreFiles = cfg.get<string[]>('ignoreFiles', []);
  const ignoreLevels = cfg.get<string[]>('ignoreLevels', []);
  const pc = loadProjectConfig();
  const pcArr = (k: string, fallback: any[]) => (Array.isArray(pc[k]) ? pc[k] : fallback);
  const hookConfig = {
    ignoreFiles: pc.ignoreFiles !== undefined ? pc.ignoreFiles : Array.isArray(ignoreFiles) ? ignoreFiles : [],
    ignoreLevels: pc.ignoreLevels !== undefined ? pc.ignoreLevels : Array.isArray(ignoreLevels) ? ignoreLevels : [],
    maxTextLength: pc.maxTextLength !== undefined ? pc.maxTextLength : cfg.get<number>('maxTextLength', 60000),
    maxStringLength: pc.maxStringLength !== undefined ? pc.maxStringLength : cfg.get<number>('maxStringLength', 10000),
    maxLogBytes: Math.max(1, pc.maxLogMB !== undefined ? Number(pc.maxLogMB) : cfg.get<number>('maxLogMB', 50)) * 1024 * 1024,
    redact: pc.redact !== undefined ? !!pc.redact : cfg.get<boolean>('redact', true),
    redactEmails: pc.redactEmails !== undefined ? !!pc.redactEmails : cfg.get<boolean>('redactEmails', true),
    redactPatterns: pcArr('redactPatterns', []),
    redactKeys: pcArr('redactKeys', []),
    redactPaths: pcArr('redactPaths', []),
    sampleRate: pc.sampleRate !== undefined ? pc.sampleRate : cfg.get<number>('sampleRate', 1),
    maxPerSecond: pc.maxPerSecond !== undefined ? pc.maxPerSecond : cfg.get<number>('maxPerSecond', 0)
  };
  const cfgJson = JSON.stringify(hookConfig);
  collection.replace('MLOG_CONFIG', cfgJson);
  collection.replace('MLOG_CONFIG', cfgJson);
  const dbEnv = pc.captureDb !== undefined ? (pc.captureDb ? '1' : '0') : cfg.get<boolean>('captureDb', true) ? '1' : '0';
  collection.replace('MLOG_DB', dbEnv);
  collection.replace('MLOG_DB', dbEnv);
  const otlp = pc.otlpEndpoint || getConfig().get<string>('otlpEndpoint', '') || process.env.MLOG_OTLP_ENDPOINT || '';
  if (otlp) { collection.replace('MLOG_OTLP_ENDPOINT', String(otlp)); collection.replace('MLOG_OTLP_ENDPOINT', String(otlp)); } else { try { (collection as any).delete?.('MLOG_OTLP_ENDPOINT'); (collection as any).delete?.('MLOG_OTLP_ENDPOINT'); } catch {} }
  collection.replace('MLOG_REQUESTS', cfg.get<boolean>('requestCorrelation', true) ? '1' : '0');
  const cdpEnabled = cfg.get<boolean>('cdpAutoDetect', false);
  collection.replace('MLOG_CDP', cdpEnabled ? String(cfg.get<number>('cdpPort', 9222)) : '0');
  collection.replace('MLOG_CDP', cdpEnabled ? String(cfg.get<number>('cdpPort', 9222)) : '0');
  collection.replace('MLOG_BIND_HOST', cfg.get<string>('browserBindHost', '127.0.0.1'));
  collection.replace('MLOG_PUBLIC_HOST', cfg.get<string>('browserPublicHost', '127.0.0.1'));
  const allowedHosts = cfg.get<string[]>('allowedHosts', []);
  collection.replace('MLOG_ALLOWED_HOSTS', (Array.isArray(allowedHosts) ? allowedHosts : []).join(','));
  collection.replace('MLOG_LOGPOINTS', cfg.get<boolean>('logpointsEnabled', true) ? '1' : '0');
  collection.replace('MLOG_SVELTE_INSPECT', cfg.get<boolean>('svelteInspect', true) ? '1' : '0');
  const existing = process.env.NODE_OPTIONS || '';
  const req = `--require "${hp.replace(/"/g, '\\"')}"`;
  const parts: string[] = [];
  if (!existing.includes(hp)) parts.push(req);
  if (!existing.includes('--enable-source-maps')) parts.push('--enable-source-maps');
  const next = parts.length ? (existing ? existing + ' ' + parts.join(' ') : parts.join(' ')) : existing;
  collection.replace('NODE_OPTIONS', next);
}

