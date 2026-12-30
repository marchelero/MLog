import { build } from 'esbuild';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extDir = path.join(root, 'packages', 'extension');
const mcpDir = path.join(root, 'packages', 'mcp');
const runtimeDir = path.join(root, 'packages', 'runtime');

function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

// 1. Extension bundle
rmrf(path.join(extDir, 'dist'));
fs.mkdirSync(path.join(extDir, 'dist'), { recursive: true });
await build({
  entryPoints: [path.join(extDir, 'src', 'extension.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['vscode'],
  outfile: path.join(extDir, 'dist', 'extension.js'),
  logLevel: 'info'
});
// Ship the runtime hook inside the extension so NODE_OPTIONS can point to it.
fs.copyFileSync(path.join(runtimeDir, 'hook.cjs'), path.join(extDir, 'dist', 'hook.cjs'));
fs.copyFileSync(path.join(runtimeDir, 'cli.cjs'), path.join(extDir, 'dist', 'cli.cjs'));

// 2. MCP server bundle (self-contained, no node_modules needed at runtime)
rmrf(path.join(mcpDir, 'dist'));
fs.mkdirSync(path.join(mcpDir, 'dist'), { recursive: true });
await build({
  entryPoints: [path.join(mcpDir, 'src', 'server.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: path.join(mcpDir, 'dist', 'server.cjs'),
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'info'
});
try {
  fs.chmodSync(path.join(mcpDir, 'dist', 'server.cjs'), 0o755);
  fs.chmodSync(path.join(runtimeDir, 'cli.cjs'), 0o755);
} catch {}

console.log('Build OK:', {
  extension: path.join(extDir, 'dist', 'extension.js'),
  hook: path.join(extDir, 'dist', 'hook.cjs'),
  mcp: path.join(mcpDir, 'dist', 'server.cjs')
});
