// Tests for the second wave of features: auto-log, source maps, logpoint conditions,
// hook config filters, and webpack plugin injection.
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as assert from 'assert';
import * as crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { buildSync } from 'esbuild';

const require = createRequire(import.meta.url);
for (const k of ['NODE_OPTIONS','CONSOLE_LENS','CONSOLE_LENS_PROJECT','CONSOLE_LENS_TOOL','CONSOLE_LENS_NETWORK','CONSOLE_LENS_LOGPOINTS','CONSOLE_LENS_CDP','CONSOLE_LENS_BROWSER','CONSOLE_LENS_CONFIG','CONSOLE_LENS_REQUESTS','CONSOLE_LENS_DB']) delete process.env[k];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(root, 'packages/runtime/hook.cjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-features-'));

// --- 1. Compile pure TS extension helpers (autolog, sourcemaps) to CJS for testing ---
const helperEntry = path.join(tmp, 'helpers-entry.ts');
fs.writeFileSync(
  helperEntry,
  `export * as autolog from ${JSON.stringify(path.join(root, 'packages/extension/src/autolog.ts'))};\n` +
    `export * as sourcemaps from ${JSON.stringify(path.join(root, 'packages/extension/src/sourcemaps.ts'))};\n`
);
buildSync({
  entryPoints: [helperEntry],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: path.join(tmp, 'helpers.cjs'),
  logLevel: 'silent'
});
const helpers = require(path.join(tmp, 'helpers.cjs'));
const { autolog, sourcemaps } = helpers;

// --- 2. Auto-log insertion/removal ---
const sampleCode = [
  'function greet(name, age) {',
  '  return `hola ${name} ${age}`;',
  '}',
  '',
  'const add = (a, b) => {',
  '  return a + b;',
  '};',
  '',
  'class Service {',
  '  async load(id) {',
  '    return id;',
  '  }',
  '}'
].join('\n');
const sites = autolog.findFunctionSites(sampleCode);
const names = sites.map((s) => s.name);
assert.ok(names.includes('greet'), 'greet site found');
assert.ok(names.includes('add'), 'arrow add site found');
assert.ok(names.includes('load'), 'method load site found');
const greetSite = sites.find((s) => s.name === 'greet');
const ins = autolog.insertAutoLog(sampleCode, greetSite.line);
assert.ok(ins.changed && ins.insertedLine === 1, 'auto-log inserted after signature');
assert.ok(ins.text.includes('/*console-lens-auto-log*/'), 'marker present');
assert.ok(ins.text.includes('console.log("[auto-log] greet"'), 'log label with function name: ' + ins.text.split('\n')[1]);
assert.ok(ins.text.split('\n')[1].includes('{ name, age }'), 'params object included');
const removed = autolog.removeAutoLogs(ins.text);
assert.strictEqual(removed.removed, 1, 'one auto-log removed');
assert.ok(!removed.text.includes('console-lens-auto-log'), 'marker gone');
console.log('PASS autolog: sites=' + sites.length);

// --- 3. Source map decoding + mapping ---
const srcDir = path.join(tmp, 'app');
fs.mkdirSync(path.join(srcDir, 'dist'), { recursive: true });
fs.mkdirSync(path.join(srcDir, 'src'), { recursive: true });
fs.writeFileSync(path.join(srcDir, 'src', 'app.ts'), 'const x: number = 1;\nconsole.log(x);\n');
const outJs = path.join(srcDir, 'dist', 'app.js');
fs.writeFileSync(outJs, 'const x = 1;\nconsole.log(x);\n//# sourceMappingURL=app.js.map\n');
// Line 1 -> src line 1 col 0, Line 2 -> src line 2 col 0  ("AAAA;AACA")
fs.writeFileSync(
  path.join(srcDir, 'dist', 'app.js.map'),
  JSON.stringify({ version: 3, file: 'app.js', sources: ['../src/app.ts'], names: [], mappings: 'AAAA;AACA' })
);
const decoded = sourcemaps.decodeVLQ('AACA');
assert.deepStrictEqual(decoded.values, [0, 0, 1, 0], 'VLQ decode [0,0,1,0]');
const mapped = sourcemaps.mapPosition(outJs, 2, 1);
assert.ok(mapped && mapped.mapped, 'mapPosition mapped');
assert.strictEqual(mapped.line, 2, 'mapped line 2');
assert.ok(mapped.file.endsWith(path.join('src', 'app.ts')), 'mapped file resolves to src/app.ts: ' + mapped.file);
sourcemaps.clearSourceMapCache();
console.log('PASS sourcemaps: mapped ' + path.basename(mapped.file) + ':' + mapped.line);

// --- 4. Logpoint condition filters hits ---
const condHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-cond-'));
const condScript = path.join(tmp, 'cond-app.js');
fs.writeFileSync(condScript, "function calc(x) {\n  const y = x * 2;\n  return y;\n}\ncalc(1);\ncalc(2);\ncalc(5);\n");
fs.mkdirSync(path.join(condHome, '..'), { recursive: true });
fs.writeFileSync(path.join(condHome, 'logpoints.json'), JSON.stringify({
  version: 1,
  logpoints: [
    { id: 'c1', file: condScript, line: 3, expr: 'y', type: 'log', condition: 'y > 4' }
  ]
}));
const condRes = spawnSync(process.execPath, ['--require', hook, condScript], {
  cwd: tmp,
  env: { ...process.env, CONSOLE_LENS_HOME: condHome, CONSOLE_LENS_CDP: '0' },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(condRes.status, 0, 'cond script exits 0: ' + condRes.stderr);
const condLog = path.join(condHome, 'projects', fs.readdirSync(path.join(condHome, 'projects')).find((f) => f.endsWith('.jsonl')));
const condEntries = fs.readFileSync(condLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const lpEntries = condEntries.filter((e) => e.logpoint);
assert.strictEqual(lpEntries.length, 1, 'condition limits logpoint to one hit, got ' + lpEntries.length + ': ' + JSON.stringify(lpEntries));
assert.ok(lpEntries[0].text.includes('y = 10'), 'conditional hit value y=10: ' + lpEntries[0].text);
assert.strictEqual(lpEntries[0].logpoint.condition, 'y > 4', 'condition recorded on entry');
fs.rmSync(condHome, { recursive: true, force: true });
console.log('PASS logpoint condition: 1/3 hits');

// --- 5. Hook config: ignoreLevels, ignoreFiles, maxTextLength ---
const cfgHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-cfg-'));
const cfgScript = path.join(tmp, 'cfg-app.js');
fs.writeFileSync(cfgScript, "console.warn('warn hidden');\nconsole.log('Z'.repeat(300));\nconsole.log('visible line');\n");
// file inside project = tmp dir
const cfgRes = spawnSync(process.execPath, ['--require', hook, cfgScript], {
  cwd: tmp,
  env: {
    ...process.env,
    CONSOLE_LENS_HOME: cfgHome,
    CONSOLE_LENS_CDP: '0',
    CONSOLE_LENS_CONFIG: JSON.stringify({ ignoreLevels: ['warn'], ignoreFiles: ['cfg-app\\.js$'], maxTextLength: 60 })
  },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(cfgRes.status, 0);
const cfgDir = path.join(cfgHome, 'projects');
const cfgEntries = fs.existsSync(cfgDir)
  ? fs.readdirSync(cfgDir).filter((f) => f.endsWith('.jsonl')).flatMap((f) => fs.readFileSync(path.join(cfgDir, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)))
  : [];
assert.strictEqual(cfgEntries.length, 0, 'ignoreFiles hides entries from cfg-app.js, got ' + cfgEntries.length);
// Without ignoreFiles: ignoreLevels + maxTextLength apply
const cfgHome2 = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-cfg2-'));
const cfgRes2 = spawnSync(process.execPath, ['--require', hook, cfgScript], {
  cwd: tmp,
  env: {
    ...process.env,
    CONSOLE_LENS_HOME: cfgHome2,
    CONSOLE_LENS_CDP: '0',
    CONSOLE_LENS_CONFIG: JSON.stringify({ ignoreLevels: ['warn'], maxTextLength: 60 })
  },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(cfgRes2.status, 0);
const cfgDir2 = path.join(cfgHome2, 'projects');
const cfgEntries2 = fs.readdirSync(cfgDir2).filter((f) => f.endsWith('.jsonl')).flatMap((f) => fs.readFileSync(path.join(cfgDir2, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
assert.ok(!cfgEntries2.some((e) => e.level === 'warn'), 'warn level ignored');
const longEntry = cfgEntries2.find((e) => e.text.startsWith('ZZZ'));
assert.ok(longEntry, 'long log present');
assert.ok(longEntry.text.length <= 90, 'text truncated to maxTextLength, got ' + longEntry.text.length);
assert.ok(cfgEntries2.some((e) => e.text === 'visible line'), 'visible log present');
fs.rmSync(cfgHome, { recursive: true, force: true });
fs.rmSync(cfgHome2, { recursive: true, force: true });
console.log('PASS hook config filters: ignored levels/files, truncated text');

// --- 6. Webpack plugin banner + asset injection ---
const wbHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-wb-'));
const wbProject = path.join(tmp, 'wb-app');
fs.mkdirSync(wbProject, { recursive: true });
const wbId = crypto.createHash('sha1').update(path.resolve(wbProject)).digest('hex').slice(0, 16);
fs.mkdirSync(path.join(wbHome, 'projects'), { recursive: true });
fs.writeFileSync(path.join(wbHome, 'projects', wbId + '.browser.json'), JSON.stringify({ port: 45678, token: 'tok123', host: '192.168.1.50', project: wbProject }));
const ConsoleLensWebpackPlugin = require(path.join(root, 'packages/webpack-plugin/console-lens-webpack.cjs'));
const plugin = new ConsoleLensWebpackPlugin({ projectDir: wbProject, homeDir: wbHome });
const banner = plugin.getBanner();
assert.ok(banner.includes('http://192.168.1.50:45678') && banner.includes('tok123'), 'banner uses configured host/port/token');
assert.ok(banner.includes('__console_lens_browser_hook'), 'banner includes browser hook');
const assets = { 'main.js': { source: () => 'console.log("app");' } };
let tapName = null;
const fakeCompiler = {
  options: { target: 'web' },
  webpack: {
    Compilation: { PROCESS_ASSETS_STAGE_ADDITIONS: 0 },
    sources: {
      ConcatSource: class {
        constructor(...parts) { this.parts = parts; }
        source() { return this.parts.map((p) => (typeof p === 'function' ? p() : p)).join(''); }
        toString() { return this.source(); }
      }
    }
  },
  hooks: {
    thisCompilation: { tap: (name, fn) => { tapName = name; fn({ hooks: { processAssets: { tap: (_opts, cb) => cb() } } }); } },
    emit: { tap: () => {} }
  }
};
let updated = null;
fakeCompiler.hooks.thisCompilation.tap = (name, fn) => {
  tapName = name;
  const compilation = {
    hooks: { processAssets: { tap: (_opts, cb) => cb() } },
    assets,
    getAsset: (n) => assets[n],
    updateAsset: (n, src) => { updated = src; }
  };
  fn(compilation);
};
plugin.apply(fakeCompiler);
assert.ok(tapName === 'ConsoleLensWebpackPlugin', 'compilation hook tapped');
assert.ok(updated && String(updated).includes('__CONSOLE_LENS_CONFIG'), 'asset updated with banner');
// Node target must be skipped
const nodeCompiler = { options: { target: 'node' }, hooks: {} };
plugin.apply(nodeCompiler); // should not touch hooks
// Next adapter wires webpack plugin
const { withConsoleLens } = require(path.join(root, 'packages/next-plugin/console-lens-next.cjs'));
let sawPlugin = false;
const nextCfg = withConsoleLens({}, { projectDir: wbProject, homeDir: wbHome });
const finalCfg = nextCfg.webpack({ plugins: [] }, { isServer: false, dir: wbProject });
sawPlugin = finalCfg.plugins.some((p) => p instanceof ConsoleLensWebpackPlugin);
assert.ok(sawPlugin, 'next adapter adds webpack plugin to client config');
const serverCfg = nextCfg.webpack({ plugins: [] }, { isServer: true, dir: wbProject });
assert.strictEqual(serverCfg.plugins.length, 0, 'next adapter skips server config');
console.log('PASS webpack/next plugins: banner + injection + server skip');
fs.rmSync(wbHome, { recursive: true, force: true });

// --- 7. Timepoint pairs (start/end) ---
const pairHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-pair-'));
const pairScript = path.join(tmp, 'pair-app.js');
fs.writeFileSync(
  pairScript,
  "async function main() {\n  const start = Date.now();\n  await new Promise((r) => setTimeout(r, 40));\n  const end = Date.now();\n  return end - start;\n}\nmain();\n"
);
fs.writeFileSync(
  path.join(pairHome, 'logpoints.json'),
  JSON.stringify({
    version: 1,
    logpoints: [
      { id: 'ps', file: pairScript, line: 2, expr: 'undefined', type: 'time', pair: 'job', role: 'start' },
      { id: 'pe', file: pairScript, line: 4, expr: 'undefined', type: 'time', pair: 'job', role: 'end' }
    ]
  })
);
const pairRes = spawnSync(process.execPath, ['--require', hook, pairScript], {
  cwd: tmp,
  env: { ...process.env, CONSOLE_LENS_HOME: pairHome, CONSOLE_LENS_CDP: '0' },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(pairRes.status, 0, 'pair script exits 0: ' + pairRes.stderr);
const pairLogFile = path.join(pairHome, 'projects', fs.readdirSync(path.join(pairHome, 'projects')).find((f) => f.endsWith('.jsonl')));
const pairEntries = fs.readFileSync(pairLogFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.logpoint);
const pStart = pairEntries.find((e) => e.logpoint.role === 'start');
const pEnd = pairEntries.find((e) => e.logpoint.role === 'end');
assert.ok(pStart && pEnd, 'pair start/end entries captured: ' + JSON.stringify(pairEntries.map((e) => e.text)));
assert.strictEqual(pStart.logpoint.pair, 'job', 'pair name recorded');
assert.ok(pEnd.durationMs >= 25, 'pair duration measured >= 25ms, got ' + pEnd.durationMs);
assert.ok(pEnd.text.includes('(pair Δ'), 'pair text shows delta: ' + pEnd.text);
fs.rmSync(pairHome, { recursive: true, force: true });
console.log('PASS timepoint pair: Δ ' + pEnd.durationMs + 'ms');

// --- 8. Svelte $inspect transform ---
const vitePlugin = require(path.join(root, 'packages/vite-plugin/console-lens-vite.cjs'));
const svelteSrc = 'let x = $state(0);\n$inspect(x);\n$inspect(a, f(b, c)).with(console.log);\nconst s = "$inspect(no)";\n';
const svelteOut = vitePlugin.transformSvelteInspect(svelteSrc);
assert.ok(svelteOut.includes('$inspect(x).with(function(__cl_type, __cl_value)'), 'plain $inspect wrapped with .with');
assert.ok(svelteOut.includes('[svelte $inspect]'), 'console.log added');
assert.ok(svelteOut.includes('$inspect(a, f(b, c)).with(console.log)'), 'existing .with untouched');
assert.ok(svelteOut.includes('const s = "$inspect(no)";'), 'string literal untouched');
assert.strictEqual(vitePlugin.transformSvelteInspect(svelteOut), svelteOut, 'transform is idempotent');
const vitePluginObj = vitePlugin({ projectDir: tmp });
const tr = vitePluginObj.transform(svelteSrc, '/tmp/proj/src/App.svelte');
assert.ok(tr && tr.code.includes('[svelte $inspect]'), 'vite plugin transform hook handles .svelte');
assert.strictEqual(vitePluginObj.transform(svelteSrc, '/tmp/proj/src/app.js'), null, 'vite plugin ignores non-svelte');
console.log('PASS svelte $inspect transform');

// --- 9. Node WebSocket + SSE capture ---
const wsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-ws-'));
const wsScript = path.join(tmp, 'ws-app.js');
fs.writeFileSync(
  wsScript,
  `const http = require('http');
const crypto = require('crypto');
const server = http.createServer((req, res) => {
  if (req.url === '/sse') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    res.write('data: hola-sse\\n\\n');
    setTimeout(() => { res.write('data: segundo\\n\\n'); res.end(); }, 40);
  } else { res.end('ok'); }
});
server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
  const msg = Buffer.from('hola-ws');
  socket.write(Buffer.concat([Buffer.from([0x81, msg.length]), msg]));
  socket.on('data', () => {});
  socket.on('error', () => {});
});
server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  try {
    const res = await fetch('http://127.0.0.1:' + port + '/sse');
    await res.text();
  } catch (e) {}
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws');
  ws.addEventListener('open', () => { try { ws.send('cliente-msj'); } catch (e) {} });
  ws.addEventListener('message', () => {});
  ws.addEventListener('error', () => {});
  setTimeout(() => {
    try { ws.close(); } catch (e) {}
    setTimeout(() => { try { server.close(); } catch (e) {} process.exit(0); }, 200);
  }, 300);
});
`
);
const wsRes = spawnSync(process.execPath, ['--require', hook, wsScript], {
  cwd: tmp,
  env: { ...process.env, CONSOLE_LENS_HOME: wsHome, CONSOLE_LENS_CDP: '0' },
  encoding: 'utf8',
  timeout: 20000
});
assert.strictEqual(wsRes.status, 0, 'ws/sse script exits 0: ' + wsRes.stderr);
const wsLogFile = path.join(wsHome, 'projects', fs.readdirSync(path.join(wsHome, 'projects')).find((f) => f.endsWith('.jsonl')));
const wsEntries = fs.readFileSync(wsLogFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.category === 'network');
const wsTexts = wsEntries.map((e) => e.text);
assert.ok(wsTexts.some((t) => t.startsWith('SSE CONNECT ') && t.includes('/sse')), 'SSE connect logged: ' + JSON.stringify(wsTexts));
assert.ok(wsTexts.some((t) => t.startsWith('SSE ← ') && t.includes('hola-sse')), 'SSE message logged: ' + JSON.stringify(wsTexts));
assert.ok(wsTexts.some((t) => t.startsWith('WS CONNECT ') && t.includes('/ws')), 'WS connect logged: ' + JSON.stringify(wsTexts));
assert.ok(wsTexts.some((t) => t.startsWith('WS → ') && t.includes('cliente-msj')), 'WS send logged: ' + JSON.stringify(wsTexts));
assert.ok(wsTexts.some((t) => t.startsWith('WS ← ') && t.includes('hola-ws')), 'WS receive logged: ' + JSON.stringify(wsTexts));
const wsProto = wsEntries.filter((e) => e.network && e.network.protocol === 'ws');
assert.ok(wsProto.length >= 2, 'ws network metadata present');
fs.rmSync(wsHome, { recursive: true, force: true });
console.log('PASS websocket + SSE capture: ' + wsEntries.length + ' network entries');

// --- 10. Redaction of secrets/PII + overhead ---
const secHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-sec-'));
const secScript = path.join(tmp, 'sec-app.js');
fs.writeFileSync(
  secScript,
  "console.log('Authorization: Bearer abcdef123456 password=supersecret email marcelo@example.com', { token: 'tok_123456', password: 'pw' });\nconsole.error(new Error('fallo token=secret123'));\n"
);
const secRes = spawnSync(process.execPath, ['--require', hook, secScript], {
  cwd: tmp,
  env: { ...process.env, CONSOLE_LENS_HOME: secHome, CONSOLE_LENS_CDP: '0' },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(secRes.status, 0, 'sec script exit 0: ' + secRes.stderr);
const secLog = path.join(secHome, 'projects', fs.readdirSync(path.join(secHome, 'projects')).find((f) => f.endsWith('.jsonl')));
const secRaw = fs.readFileSync(secLog, 'utf8');
assert.ok(!secRaw.includes('supersecret') && !secRaw.includes('abcdef123456') && !secRaw.includes('secret123') && !secRaw.includes('marcelo@example.com') && !secRaw.includes('tok_123456'), 'secrets not present in raw JSONL');
assert.ok(secRaw.includes('[REDACTED]') && secRaw.includes('m***@example.com'), 'redaction markers present');
const secEntries = secRaw.trim().split('\n').map((l) => JSON.parse(l));
assert.ok(typeof secEntries[0].overheadUs === 'number', 'overheadUs recorded');
assert.ok(secEntries[0].args[1].props.token === '[REDACTED]', 'sensitive object props redacted');
const tailRes = spawnSync(process.execPath, [path.join(root, 'packages/runtime/cli.cjs'), 'tail', '--lines', '5'], {
  env: { ...process.env, CONSOLE_LENS_HOME: secHome, FORCE_COLOR: '1' },
  encoding: 'utf8',
  timeout: 10000
});
assert.strictEqual(tailRes.status, 0, 'cli tail exits 0');
assert.ok(tailRes.stdout.includes('[REDACTED]'), 'cli tail prints redacted entries');
fs.rmSync(secHome, { recursive: true, force: true });
console.log('PASS redaction + overhead + cli tail');

// --- 11. Request correlation (HTTP requestId + request summary) ---
const reqHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-req-'));
const reqScript = path.join(tmp, 'req-app.js');
fs.writeFileSync(
  reqScript,
  `const http = require('http');
const server = http.createServer((req, res) => {
  console.log('dentro request', req.method, req.url);
  setTimeout(() => res.end('ok'), 25);
});
server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  http.get('http://127.0.0.1:' + port + '/api/test?x=1', (res) => {
    res.resume();
    res.on('end', () => setTimeout(() => server.close(() => process.exit(0)), 80));
  });
});
`
);
const reqRes = spawnSync(process.execPath, ['--require', hook, reqScript], {
  cwd: tmp,
  env: { ...process.env, CONSOLE_LENS_HOME: reqHome, CONSOLE_LENS_CDP: '0' },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(reqRes.status, 0, 'req script exit 0: ' + reqRes.stderr);
const reqLog = path.join(reqHome, 'projects', fs.readdirSync(path.join(reqHome, 'projects')).find((f) => f.endsWith('.jsonl')));
const reqEntries = fs.readFileSync(reqLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const inside = reqEntries.find((e) => (e.text || '').includes('dentro request'));
assert.ok(inside && inside.requestId && inside.requestId.startsWith('req-'), 'console log correlated with requestId: ' + JSON.stringify(inside && inside.requestId));
const summary = reqEntries.find((e) => e.category === 'request');
assert.ok(summary && summary.request && summary.request.method === 'GET' && summary.request.status === 200, 'request summary entry recorded: ' + JSON.stringify(summary && summary.request));
assert.strictEqual(summary.requestId, inside.requestId, 'summary shares requestId');
assert.ok(/→ GET \/api\/test\?x=1 200 \d+ms/.test(summary.text), 'request summary text: ' + summary.text);
fs.rmSync(reqHome, { recursive: true, force: true });
console.log('PASS request correlation: ' + inside.requestId + ' ' + summary.text);

// --- 12. Assert logpoint fails only on falsy expressions ---
const assHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-assert-'));
const assScript = path.join(tmp, 'assert-app.js');
fs.writeFileSync(assScript, 'function check(v) {\n  const n = v;\n  return n;\n}\ncheck(0);\ncheck(5);\n');
fs.writeFileSync(
  path.join(assHome, 'logpoints.json'),
  JSON.stringify({ version: 1, logpoints: [{ id: 'a1', file: assScript, line: 3, expr: 'n > 0', type: 'assert' }] })
);
const assRes = spawnSync(process.execPath, ['--require', hook, assScript], {
  cwd: tmp,
  env: { ...process.env, CONSOLE_LENS_HOME: assHome, CONSOLE_LENS_CDP: '0' },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(assRes.status, 0, 'assert script exit 0: ' + assRes.stderr);
const assEntries = fs.readFileSync(path.join(assHome, 'projects', fs.readdirSync(path.join(assHome, 'projects')).find((f) => f.endsWith('.jsonl'))), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const assHits = assEntries.filter((e) => e.logpoint && e.logpoint.type === 'assert');
assert.strictEqual(assHits.length, 1, 'assertpoint only logs falsy hit, got ' + assHits.length);
assert.strictEqual(assHits[0].kind, 'error', 'assertpoint entry is error kind');
assert.ok(assHits[0].text.includes('[assert]') && assHits[0].text.includes('FAILED'), 'assert text: ' + assHits[0].text);
fs.rmSync(assHome, { recursive: true, force: true });
console.log('PASS assertpoint: 1/2 failed');

// --- 13. Test-name correlation + burst maxPerSecond ---
const nameHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-testname-'));
const nameScript = path.join(tmp, 'testname-app.js');
fs.writeFileSync(
  nameScript,
  "globalThis.__console_lens_setTest('mi test');\nconsole.log('en test');\nfor (let i = 0; i < 5; i++) console.log('burst');\nconsole.warn('warn preserves');\n"
);
const nameRes = spawnSync(process.execPath, ['--require', hook, nameScript], {
  cwd: tmp,
  env: {
    ...process.env,
    CONSOLE_LENS_HOME: nameHome,
    CONSOLE_LENS_CDP: '0',
    CONSOLE_LENS_CONFIG: JSON.stringify({ maxPerSecond: 1 })
  },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(nameRes.status, 0);
const nameEntries = fs.readFileSync(path.join(nameHome, 'projects', fs.readdirSync(path.join(nameHome, 'projects')).find((f) => f.endsWith('.jsonl'))), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
assert.ok(nameEntries.some((e) => e.testName === 'mi test'), 'testName attached to entries');
const bursts = nameEntries.filter((e) => e.text === 'burst');
assert.ok(bursts.length <= 1, 'maxPerSecond=1 limits burst logs, got ' + bursts.length);
assert.ok(nameEntries.some((e) => e.level === 'warn' && e.text === 'warn preserves'), 'warn bypasses rate limit');
fs.rmSync(nameHome, { recursive: true, force: true });
console.log('PASS testName + maxPerSecond rate limit');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('ALL FEATURE TESTS PASSED');
