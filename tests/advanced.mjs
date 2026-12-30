// Advanced tests: OTel trace/route enrichment, DB capture + custom redaction, CLI mlog check.
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import * as assert from 'assert';
import { fileURLToPath } from 'url';

for (const k of ['NODE_OPTIONS','CONSOLE_LENS','CONSOLE_LENS_PROJECT','CONSOLE_LENS_TOOL','CONSOLE_LENS_NETWORK','CONSOLE_LENS_LOGPOINTS','CONSOLE_LENS_CDP','CONSOLE_LENS_BROWSER','CONSOLE_LENS_CONFIG','CONSOLE_LENS_REQUESTS','CONSOLE_LENS_DB']) delete process.env[k];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(root, 'packages/runtime/hook.cjs');
const cli = path.join(root, 'packages/runtime/cli.cjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-adv-'));

// 1. DB + OTel + route + custom redaction
const proj = path.join(tmp, 'proj');
fs.mkdirSync(path.join(proj, 'node_modules', 'pg'), { recursive: true });
fs.writeFileSync(
  path.join(proj, 'node_modules', 'pg', 'index.js'),
  `class Client { query(sql, cb) { if (typeof cb === 'function') { cb(null, { rowCount: 2, rows: [] }); return; } return Promise.resolve({ rowCount: 2, rows: [] }); } }\nmodule.exports = { Client, Pool: Client };\n`
);
const app = path.join(proj, 'app.js');
fs.writeFileSync(
  app,
  `const http = require('http');
const { Client } = require('pg');
const client = new Client();
const server = http.createServer((req, res) => {
  req.route = { path: '/users/:id' };
  req.baseUrl = '/api';
  console.log('handler secret=abc123 email john.doe@example.com code CUSTOM-777', { customKey: 'my-secret-value', ok: true });
  client.query("SELECT * FROM users WHERE token='tok_abc' AND code='CUSTOM-999'", (err, r) => {
    res.end('ok');
  });
});
server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  const req = http.request({ port, host: '127.0.0.1', path: '/users/42?x=1', headers: { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01', 'x-request-id': 'req-42' } }, (res) => {
    res.resume();
    res.on('end', () => setTimeout(() => process.exit(0), 150));
  });
  req.end();
});
`
);
const advHome = path.join(tmp, 'home-adv');
const res = spawnSync(process.execPath, ['--require', hook, app], {
  cwd: proj,
  env: {
    ...process.env,
    CONSOLE_LENS_HOME: advHome,
    CONSOLE_LENS_CDP: '0',
    CONSOLE_LENS_BROWSER: '0',
    CONSOLE_LENS_CONFIG: JSON.stringify({ redactPatterns: [{ regex: 'CUSTOM-\\d+', replacement: '[CUSTOM]' }], redactKeys: ['customKey'] })
  },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(res.status, 0, 'app exits 0: ' + res.stderr);
const logFile = path.join(advHome, 'projects', fs.readdirSync(path.join(advHome, 'projects')).find((f) => f.endsWith('.jsonl')));
const entries = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
const logEntry = entries.find((e) => e.text && e.text.includes('handler'));
assert.ok(logEntry, 'handler log captured');
assert.strictEqual(logEntry.traceId, traceId, 'log inherits traceId from traceparent');
assert.strictEqual(logEntry.requestId, 'req-42', 'log inherits requestId');
assert.ok(!logEntry.text.includes('john.doe@'), 'email redacted: ' + logEntry.text);
assert.ok(!logEntry.text.includes('abc123'), 'secret redacted: ' + logEntry.text);
assert.ok(!logEntry.text.includes('CUSTOM-777'), 'custom pattern redacted: ' + logEntry.text);
const argsText = JSON.stringify(logEntry.args);
assert.ok(!argsText.includes('my-secret-value'), 'custom key redacted in args: ' + argsText);
const reqEntry = entries.find((e) => e.category === 'request');
assert.ok(reqEntry, 'request entry written');
assert.strictEqual(reqEntry.traceId, traceId, 'request entry traceId');
assert.strictEqual(reqEntry.route, '/api/users/:id', 'express/fastify route enriched: ' + reqEntry.route);
assert.ok(reqEntry.text.includes('[/api/users/:id]'), 'route shown in request text: ' + reqEntry.text);
const dbEntry = entries.find((e) => e.category === 'db');
assert.ok(dbEntry && dbEntry.db && dbEntry.db.db === 'postgres', 'pg query captured: ' + JSON.stringify(dbEntry));
assert.strictEqual(dbEntry.db.rows, 2, 'rowCount captured');
assert.strictEqual(dbEntry.db.durationMs >= 0, true, 'duration captured');
assert.ok(!dbEntry.text.includes('tok_abc'), 'SQL secret redacted: ' + dbEntry.text);
assert.ok(!dbEntry.text.includes('CUSTOM-999'), 'SQL custom pattern redacted: ' + dbEntry.text);
assert.strictEqual(dbEntry.traceId, traceId, 'db entry inherits traceId');
console.log('PASS advanced hook: OTel trace + route + DB capture + custom redaction');

// 2. CLI mlog check with baseline and bundle
const chkHome = path.join(tmp, 'home-check');
const chkProj = path.join(tmp, 'chkproj');
fs.mkdirSync(path.join(chkHome, 'projects'), { recursive: true });
fs.mkdirSync(chkProj, { recursive: true });
const chkId = crypto.createHash('sha1').update(path.resolve(chkProj)).digest('hex').slice(0, 16);
const chkLog = path.join(chkHome, 'projects', chkId + '.jsonl');
const mkErr = (msg, ts) => JSON.stringify({ v: 1, ts: ts || Date.now(), project: chkProj, kind: 'error', level: 'error', text: msg, message: msg, file: path.join(chkProj, 'a.js'), line: 10, stack: 'Error: ' + msg });
fs.writeFileSync(chkLog, mkErr('Error: timeout 123 at /x') + '\n' + JSON.stringify({ v: 1, ts: Date.now(), project: chkProj, kind: 'log', level: 'log', text: 'ok', args: ['ok'], file: path.join(chkProj, 'a.js'), line: 2 }) + '\n');
const baseline = path.join(tmp, 'baseline.json');
const bundle = path.join(tmp, 'report.html');
let r = spawnSync(process.execPath, [cli, 'check', '--project', chkProj, '--baseline', baseline, '--update-baseline', baseline, '--bundle', bundle, '--json'], { env: { ...process.env, CONSOLE_LENS_HOME: chkHome }, encoding: 'utf8' });
assert.strictEqual(r.status, 1, 'first check fails without baseline entries');
let out = JSON.parse(r.stdout);
assert.strictEqual(out.errors, 1);
assert.ok(fs.existsSync(baseline), 'baseline written');
assert.ok(fs.existsSync(bundle) && fs.readFileSync(bundle, 'utf8').includes('MLog Report'), 'HTML bundle written');
r = spawnSync(process.execPath, [cli, 'check', '--project', chkProj, '--baseline', baseline, '--json'], { env: { ...process.env, CONSOLE_LENS_HOME: chkHome }, encoding: 'utf8' });
assert.strictEqual(r.status, 0, 'second check passes with baseline: ' + r.stdout);
assert.strictEqual(JSON.parse(r.stdout).newErrors, 0);
fs.appendFileSync(chkLog, '\n' + mkErr('Error: brand new failure 456 at /y') + '\n');
r = spawnSync(process.execPath, [cli, 'check', '--project', chkProj, '--baseline', baseline, '--json'], { env: { ...process.env, CONSOLE_LENS_HOME: chkHome }, encoding: 'utf8' });
assert.strictEqual(r.status, 1, 'new error fails baseline check');
assert.strictEqual(JSON.parse(r.stdout).newErrors, 1);
r = spawnSync(process.execPath, [cli, 'check', '--project', chkProj, '--patterns', 'timeout,new failure', '--json'], { env: { ...process.env, CONSOLE_LENS_HOME: chkHome }, encoding: 'utf8' });
assert.strictEqual(r.status, 1, 'pattern match fails check');
assert.ok(JSON.parse(r.stdout).patterns.length >= 2);
const hookMjs = path.join(root, 'packages/runtime/hook.mjs');
const mjsApp = path.join(tmp, 'esm-app.mjs');
fs.writeFileSync(mjsApp, "console.log('from esm import hook');\n");
const esmHome = path.join(tmp, 'home-esm');
r = spawnSync(process.execPath, ['--import', hookMjs, mjsApp], { cwd: tmp, env: { ...process.env, CONSOLE_LENS_HOME: esmHome, CONSOLE_LENS_CDP: '0', CONSOLE_LENS_BROWSER: '0' }, encoding: 'utf8' });
assert.strictEqual(r.status, 0, 'ESM --import preload works: ' + r.stderr);
const esmFile = path.join(esmHome, 'projects', fs.readdirSync(path.join(esmHome, 'projects')).find((f) => f.endsWith('.jsonl')));
assert.ok(fs.readFileSync(esmFile, 'utf8').includes('from esm import hook'), 'ESM log captured');
console.log('PASS cli check (baseline, bundle, patterns) + ESM preload');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('ALL ADVANCED TESTS PASSED');
