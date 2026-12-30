import { spawnSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as assert from 'assert';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

for (const k of ['NODE_OPTIONS','CONSOLE_LENS','CONSOLE_LENS_PROJECT','CONSOLE_LENS_TOOL','CONSOLE_LENS_NETWORK','CONSOLE_LENS_LOGPOINTS','CONSOLE_LENS_CDP','CONSOLE_LENS_BROWSER','CONSOLE_LENS_CONFIG','CONSOLE_LENS_REQUESTS','CONSOLE_LENS_DB']) delete process.env[k];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-test-'));
const sample = path.join(root, 'examples', 'sample-app', 'app.js');

function run(args, env, cwd) {
  return spawnSync(process.execPath, args, {
    cwd: cwd || path.join(root, 'examples', 'sample-app'),
    env: { ...process.env, CONSOLE_LENS_CDP: '0', CONSOLE_LENS_HOME: tmpHome, ...env },
    encoding: 'utf8',
    timeout: 15000
  });
}

// 1. Direct hook
let res = run(['--require', path.join(root, 'packages/runtime/hook.cjs'), sample]);
assert.strictEqual(res.status, 1, 'sample app should exit non-zero due to uncaught error');
const projDir = path.join(tmpHome, 'projects');
const files = fs.readdirSync(projDir).filter((f) => f.endsWith('.jsonl'));
assert.strictEqual(files.length, 1, 'one project log expected');
const entries = fs
  .readFileSync(path.join(projDir, files[0]), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));

const levels = entries.map((e) => e.level);
assert.ok(levels.includes('log'), 'log captured');
assert.ok(levels.includes('warn'), 'warn captured');
assert.ok(levels.includes('error'), 'error captured');
assert.ok(entries.some((e) => e.kind === 'error' && e.origin === 'uncaughtException'), 'uncaught captured');
const greet = entries.find((e) => e.text.startsWith('Hola mundo'));
assert.ok(greet, 'greet log text');
assert.strictEqual(greet.line, 2, 'callsite line 2');
assert.ok(greet.file.endsWith('app.js'), 'callsite file');
assert.deepStrictEqual(greet.args[2], { t: 'object', ctor: null, props: { n: 1, arr: { t: 'array', length: 2, items: [true, null], truncated: false } } });
assert.ok(entries.some((e) => e.level === 'time' && /ms/.test(e.text)), 'timeEnd captured');
const uncaught = entries.find((e) => e.kind === 'error' && e.origin === 'uncaughtException');
assert.strictEqual(uncaught.line, 10, 'uncaught callsite line');
const ctrl = entries.find((e) => e.level === 'error' && e.kind === 'log');
assert.strictEqual(ctrl.args[1].t, 'error');
console.log('PASS runtime hook:', entries.length, 'entries');

// 2. CLI runner
const cliHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-cli-'));
res = run([path.join(root, 'packages/runtime/cli.cjs'), '--tool', 'smoke', '--', process.execPath, sample], { CONSOLE_LENS_HOME: cliHome });
assert.strictEqual(res.status, 1);
const cliFiles = fs.readdirSync(path.join(cliHome, 'projects'));
const cliEntries = fs
  .readFileSync(path.join(cliHome, 'projects', cliFiles[0]), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));
assert.ok(cliEntries.every((e) => e.tool === 'smoke'), 'tool label applied');
// CLI with "--" as first argument
const cliHome2 = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-cli2-'));
res = run([path.join(root, 'packages/runtime/cli.cjs'), '--', process.execPath, sample], { CONSOLE_LENS_HOME: cliHome2 });
assert.strictEqual(res.status, 1, 'cli -- form should run the app');
assert.ok(fs.readdirSync(path.join(cliHome2, 'projects')).some((f) => f.endsWith('.jsonl')), 'cli -- form writes logs');
fs.rmSync(cliHome2, { recursive: true, force: true });
console.log('PASS cli runner:', cliEntries.length, 'entries');

// 2a. console.trace captures clean user stack
const trHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-trace-'));
const trScript = path.join(trHome, 'trace-app.js');
fs.writeFileSync(trScript, "function inner() {\n  console.trace('marca');\n}\ninner();\n");
res = run(['--require', path.join(root, 'packages/runtime/hook.cjs'), trScript], { CONSOLE_LENS_HOME: trHome }, trHome);
assert.strictEqual(res.status, 0, 'trace app exits cleanly');
const trFiles = fs.readdirSync(path.join(trHome, 'projects')).filter((f) => f.endsWith('.jsonl'));
const trEntries = fs.readFileSync(path.join(trHome, 'projects', trFiles[0]), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const tr = trEntries.find((e) => e.level === 'trace');
assert.ok(tr && tr.stack && tr.stack.includes('trace-app.js:2'), 'trace stack points to user frame');
assert.ok(!tr.stack.includes('hook.cjs'), 'trace stack has no hook frames');
assert.strictEqual(tr.line, 2, 'trace callsite line');
console.log('PASS console.trace stack');
fs.rmSync(trHome, { recursive: true, force: true });

// 2b. Logpoints / tracepoints via inspector
const lpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-lp-'));
fs.writeFileSync(
  path.join(lpHome, 'logpoints.json'),
  JSON.stringify({
    version: 1,
    logpoints: [
      { id: 'lp1', file: path.join(root, 'examples/sample-app/app.js'), line: 2, expr: 'name', type: 'log', label: 'greet' },
      { id: 'lp2', file: path.join(root, 'examples/sample-app/app.js'), line: 3, expr: 'name.length', type: 'trace' }
    ]
  })
);
res = run(['--require', path.join(root, 'packages/runtime/hook.cjs'), sample], { CONSOLE_LENS_HOME: lpHome });
assert.strictEqual(res.status, 1);
const lpFiles = fs.readdirSync(path.join(lpHome, 'projects')).filter((f) => f.endsWith('.jsonl'));
const lpEntries = fs
  .readFileSync(path.join(lpHome, 'projects', lpFiles[0]), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));
assert.ok(lpEntries.some((e) => e.logpoint && e.logpoint.type === 'log' && e.text.includes('[logpoint] greet name = mundo')), 'logpoint captured');
const tp = lpEntries.find((e) => e.logpoint && e.logpoint.type === 'trace');
assert.ok(tp && tp.text.includes('[tracepoint] name.length = 5') && tp.stack, 'tracepoint captured with stack');
console.log('PASS logpoints:', lpEntries.filter((e) => e.logpoint).length, 'hits');
fs.rmSync(lpHome, { recursive: true, force: true });

// 2c. Network request logging
const netHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-net-'));
const netScript = path.join(netHome, 'net-app.js');
fs.writeFileSync(
  netScript,
  `const http = require('http');
const server = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => { b += c; });
  req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, echo: b })); });
});
server.listen(0, async () => {
  const port = server.address().port;
  await fetch('http://127.0.0.1:' + port + '/hello?x=1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'ana' }) });
  await fetch('http://127.0.0.1:' + port + '/hello?x=1');
  await new Promise((resolve) => http.get('http://127.0.0.1:' + port + '/get?q=2', (res) => { res.resume(); res.on('end', resolve); }));
  await new Promise((r) => setTimeout(r, 150));
  server.close();
});`
);
res = run(['--require', path.join(root, 'packages/runtime/hook.cjs'), netScript], { CONSOLE_LENS_HOME: netHome }, netHome);
assert.strictEqual(res.status, 0, 'network test app exits cleanly');
const netFiles = fs.readdirSync(path.join(netHome, 'projects')).filter((f) => f.endsWith('.jsonl'));
const netEntries = fs
  .readFileSync(path.join(netHome, 'projects', netFiles[0]), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));
const fetchNet = netEntries.find((e) => e.category === 'network' && e.network.url.endsWith('/hello?x=1') && e.network.method === 'POST');
assert.ok(fetchNet && fetchNet.network.status === 200, 'fetch POST logged');
assert.ok(fetchNet.network.requestBody && fetchNet.network.requestBody.includes('"name":"ana"'), 'fetch requestBody captured: ' + JSON.stringify(fetchNet.network));
assert.ok(fetchNet.network.responseBody && fetchNet.network.responseBody.includes('"ok":true'), 'fetch responseBody captured: ' + JSON.stringify(fetchNet.network));
assert.ok(fetchNet.network.requestHeaders && fetchNet.network.requestHeaders['content-type'] === 'application/json', 'fetch requestHeaders captured');
assert.ok(fetchNet.network.responseHeaders && String(fetchNet.network.responseHeaders['content-type']).includes('application/json'), 'fetch responseHeaders captured');
assert.ok(fetchNet.network.statusText, 'fetch statusText captured');
const httpNet = netEntries.find((e) => e.category === 'network' && e.network.url.endsWith('/get?q=2') && e.network.status === 200);
assert.ok(httpNet, 'http.get logged');
assert.ok(httpNet.network.responseBody && httpNet.network.responseBody.includes('"ok":true'), 'http responseBody captured: ' + JSON.stringify(httpNet.network));
assert.ok(httpNet.network.responseHeaders && String(httpNet.network.responseHeaders['content-type']).includes('application/json'), 'http responseHeaders captured');
console.log('PASS network logging:', netEntries.filter((e) => e.category === 'network').length, 'requests');
fs.rmSync(netHome, { recursive: true, force: true });

// 3. MCP server (bundled) handshake + tools/list + tools/call
const mcpPath = path.join(root, 'packages/mcp/dist/server.cjs');
assert.ok(fs.existsSync(mcpPath), 'mcp bundle exists (run npm run build first)');
const mcp = spawn(process.execPath, [mcpPath], { env: { ...process.env, CONSOLE_LENS_HOME: tmpHome }, stdio: ['pipe', 'pipe', 'pipe'] });
let out = '';
let err = '';
mcp.stdout.on('data', (d) => (out += d.toString()));
mcp.stderr.on('data', (d) => (err += d.toString()));
const send = (obj) => mcp.stdin.write(JSON.stringify(obj) + '\n');
send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke', version: '0.1.0' } } });
send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'console_lens_logs', arguments: { limit: 50, sinceMinutes: 0 } } });
send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'console_lens_query', arguments: { query: 'text:"Hola mundo"', limit: 20 } } });
send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'console_lens_explain_error', arguments: {} } });
await new Promise((r) => setTimeout(r, 1500));
mcp.kill();
const responses = out
  .split('\n')
  .filter((l) => l.trim().startsWith('{'))
  .map((l) => JSON.parse(l));
const listResp = responses.find((r) => r.id === 2);
assert.ok(listResp && listResp.result && listResp.result.tools, 'tools/list response; stderr=' + err);
const names = listResp.result.tools.map((t) => t.name);
for (const n of ['console_lens_logs', 'console_lens_errors', 'console_lens_projects', 'console_lens_clear', 'console_lens_runtimeErrors', 'console_lens_runtimeLogs', 'console_lens_runtimeLogsByLocation', 'console_lens_runtimeLogsAndErrors', 'console_lens_runtimeErrorByLocation', 'console_lens_runtimeErrorById', 'console_lens_query', 'console_lens_explain_error']) assert.ok(names.includes(n), 'tool ' + n);
const callResp = responses.find((r) => r.id === 3);
assert.ok(callResp && callResp.result && callResp.result.content && callResp.result.content[0].text.includes('Hola mundo'), 'logs tool returns captured log');
const queryResp = responses.find((r) => r.id === 4);
assert.ok(queryResp && queryResp.result && queryResp.result.content && queryResp.result.content[0].text.includes('Hola mundo'), 'query tool works: ' + JSON.stringify(queryResp && queryResp.result));
const explainResp = responses.find((r) => r.id === 5);
assert.ok(explainResp && explainResp.result && explainResp.result.content && explainResp.result.content[0].text.includes('ERROR:'), 'explain_error shows error: ' + JSON.stringify(explainResp && explainResp.result));
assert.ok(explainResp.result.content[0].text.includes('boom no capturado'), 'explain_error picks latest uncaught error');
console.log('PASS mcp server:', names.join(', '), '(+ query/explain)');

// 3b. Logs from processes/files outside the project are ignored (e.g. global CLI tools like ng)
const extHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-ext-'));
const extScript = path.join(extHome, 'global-cli.js');
fs.writeFileSync(extScript, "console.log('#compdef ng\\n###-begin-ng-completions-###');\n");
res = run(['--require', path.join(root, 'packages/runtime/hook.cjs'), extScript], { CONSOLE_LENS_HOME: extHome }, path.join(root, 'examples', 'sample-app'));
assert.strictEqual(res.status, 0, 'external script exits cleanly');
const extLogDir = path.join(extHome, 'projects');
const extEntries = fs.existsSync(extLogDir)
  ? fs.readdirSync(extLogDir).filter((f) => f.endsWith('.jsonl')).flatMap((f) => fs.readFileSync(path.join(extLogDir, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)))
  : [];
assert.ok(!extEntries.some((e) => String(e.text || '').includes('#compdef ng')), 'external CLI log filtered out');
console.log('PASS external file filter:', extEntries.length, 'entries kept');
fs.rmSync(extHome, { recursive: true, force: true });

// 4. V8 coverage generation (NODE_V8_COVERAGE consumed by the extension)
const covDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-cov-'));
const covHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-covhome-'));
res = run(['--require', path.join(root, 'packages/runtime/hook.cjs'), sample], { CONSOLE_LENS_HOME: covHome, NODE_V8_COVERAGE: covDir });
const covFiles = fs.readdirSync(covDir).filter((f) => f.endsWith('.json'));
assert.ok(covFiles.length >= 1, 'V8 coverage file generated');
const covAll = covFiles.flatMap((f) => {
  try { return JSON.parse(fs.readFileSync(path.join(covDir, f), 'utf8')).result || []; } catch { return []; }
});
assert.ok(covAll.some((r) => r.url.endsWith('/app.js')), 'coverage includes app.js');
console.log('PASS coverage data:', covFiles.length, 'file(s)');
fs.rmSync(covDir, { recursive: true, force: true });
fs.rmSync(covHome, { recursive: true, force: true });

// 5. Browser collector + Vite plugin
const cryptoMod = await import('crypto');
const brHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-browser-'));
const brProject = path.join(root, 'examples', 'sample-app');
const brScript = path.join(brHome, 'vite-like.js');
fs.writeFileSync(brScript, "setTimeout(() => {}, 2500);\n");
const brChild = spawn(process.execPath, ['--require', path.join(root, 'packages/runtime/hook.cjs'), brScript], {
  cwd: brProject,
  env: { ...process.env, CONSOLE_LENS_CDP: '0', CONSOLE_LENS_HOME: brHome, CONSOLE_LENS_PROJECT: brProject, CONSOLE_LENS_TOOL: 'vite' },
  stdio: 'ignore'
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const brId = cryptoMod.createHash('sha1').update(path.resolve(brProject)).digest('hex').slice(0, 16);
const brCfgFile = path.join(brHome, 'projects', brId + '.browser.json');
let brCfg = null;
for (let i = 0; i < 60 && !brCfg; i++) {
  try { brCfg = JSON.parse(fs.readFileSync(brCfgFile, 'utf8')); } catch { await sleep(50); }
}
assert.ok(brCfg && brCfg.port && brCfg.token, 'browser collector config written');
const brResp = await fetch('http://127.0.0.1:' + brCfg.port + '/collect', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    token: brCfg.token,
    entries: [
      { kind: 'log', level: 'warn', text: 'hola browser', args: ['hola browser'], fileUrl: 'http://localhost:5173/src/App.jsx', line: 12, column: 3 },
      { kind: 'log', level: 'info', category: 'network', text: 'HTTP GET /api 200 12ms', args: [], fileUrl: 'http://localhost:5173/src/App.jsx', line: 10, column: 1, network: { method: 'GET', url: '/api', status: 200, durationMs: 12 } }
    ]
  })
});
assert.strictEqual(brResp.status, 200, 'collector accepts valid token');
const badResp = await fetch('http://127.0.0.1:' + brCfg.port + '/collect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'bad', entries: [] }) });
assert.strictEqual(badResp.status, 403, 'collector rejects invalid token');
// Vite plugin injection
const vitePlugin = require(path.join(root, 'packages/vite-plugin/console-lens-vite.cjs'))({ projectDir: brProject, homeDir: brHome });
const tx = vitePlugin.transformIndexHtml('<html><head></head><body></body></html>');
assert.ok(tx && Array.isArray(tx.tags) && tx.tags.some((t) => String(t.children || '').includes('__CONSOLE_LENS_CONFIG')), 'vite plugin injects config');
assert.ok(tx.tags.some((t) => String(t.children || '').includes('__console_lens_browser_hook')), 'vite plugin injects browser hook');
await sleep(300);
brChild.kill('SIGTERM');
const brLog = path.join(brHome, 'projects', brId + '.jsonl');
const brEntries = fs.readFileSync(brLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const webLog = brEntries.find((e) => e.text === 'hola browser');
assert.ok(webLog, 'browser log stored in JSONL');
assert.strictEqual(webLog.level, 'warn');
assert.strictEqual(webLog.tool, 'browser');
assert.strictEqual(webLog.file, path.resolve(brProject, 'src/App.jsx'));
assert.strictEqual(webLog.line, 12);
const netLog = brEntries.find((e) => e.category === 'network');
assert.ok(netLog && netLog.network && netLog.network.status === 200, 'browser network entry stored');
console.log('PASS browser collector + vite plugin:', brEntries.length, 'entries');
fs.rmSync(brHome, { recursive: true, force: true });

fs.rmSync(tmpHome, { recursive: true, force: true });
fs.rmSync(cliHome, { recursive: true, force: true });
console.log('ALL SMOKE TESTS PASSED');
