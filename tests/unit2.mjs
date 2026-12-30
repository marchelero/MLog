// Tests for 0.3.0 hook integrations: knex/redis/mongoose, graphql, grpc, OTLP export, redactPaths.
import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import * as crypto from 'crypto';
import * as assert from 'assert';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(root, 'packages/runtime/hook.cjs');
const baseEnv = { ...process.env };
for (const k of Object.keys(baseEnv)) if (/^(NODE_OPTIONS|MLOG_|MLOG_)/.test(k)) delete baseEnv[k];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mlog-unit2-'));
const proj = path.join(tmp, 'proj');
fs.mkdirSync(proj, { recursive: true });
function writeMod(name, code) {
  const dir = path.join(proj, 'node_modules', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.js'), code);
}

writeMod('knex', "class Client { query(q, b) { return Promise.resolve({ rows: [1], rowCount: 1 }); } }\nfunction knex() { return new Client(); }\nknex()\nmodule.exports = knex; module.exports.Client = Client;\n");
writeMod('ioredis', "class Redis { constructor() {} call(cmd, ...args) { return Promise.resolve('OK'); } sendCommand(c) { return Promise.resolve('OK'); } }\nmodule.exports = Redis;\n");
writeMod('mongoose', "class Query { constructor() { this.op = 'find'; this.model = { modelName: 'User' }; } getFilter() { return { name: 'ana' }; } exec() { return Promise.resolve([{ name: 'ana' }]); } }\nmodule.exports = { Query };\n");
writeMod('graphql', "function graphql(q, v, op) { return Promise.resolve({ data: { ok: 1 } }); }\nfunction execute(a) { return Promise.resolve({ data: { ok: 1 } }); }\nmodule.exports = { graphql, execute };\n");
writeMod('@grpc/grpc-js', "function makeGenericClientConstructor() { return class Client { makeUnaryRequest(method, meta, ser, deser, cb) { if (typeof cb === 'function') cb(null, { ok: 1 }); return {}; } }; }\nmodule.exports = { makeGenericClientConstructor };\n");

const home = path.join(tmp, 'home');
const app = path.join(proj, 'app.js');
fs.writeFileSync(app, `
const knex = require('knex');
const Redis = require('ioredis');
const { Query } = require('mongoose');
const gql = require('graphql');
const grpc = require('@grpc/grpc-js');
async function main() {
  await knex().query('select * from users where id = ?', [7]);
  const r = new Redis();
  await r.call('get', 'my-key');
  await new Query().exec();
  await gql.graphql('query GetUser { user(id: 1) { id } }');
  const Ctor = grpc.makeGenericClientConstructor({});
  const c = new Ctor();
  await new Promise((res) => c.makeUnaryRequest('/pkg.Svc/Get', {}, (x) => x, (x) => x, () => res()));
  console.log('integrations done');
}
main();
`);
const res = spawnSync(process.execPath, ['--require', hook, app], {
  cwd: proj,
  env: { ...baseEnv, MLOG_HOME: home, MLOG_PROJECT: proj, MLOG_CDP: '0' },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(res.status, 0, 'integration script exits 0: ' + res.stderr);
const id = crypto.createHash('sha1').update(path.resolve(proj)).digest('hex').slice(0, 16);
const entries = fs.readFileSync(path.join(home, 'projects', id + '.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const dbs = entries.filter((e) => e.category === 'db').map((e) => e.db && e.db.db);
for (const db of ['knex', 'redis', 'mongodb']) assert.ok(dbs.includes(db), 'DB entry for ' + db + ', got ' + JSON.stringify(dbs));
assert.ok(entries.some((e) => e.category === 'graphql' && /GetUser/.test(e.text)), 'GraphQL operation logged');
assert.ok(entries.some((e) => e.category === 'grpc' && /\/pkg\.Svc\/Get/.test(e.text)), 'gRPC method logged');
console.log('PASS unit2: knex/redis/mongoose/graphql/grpc capture');

// redactPaths JSONPath-like
const home2 = path.join(tmp, 'home2');
const app2 = path.join(proj, 'redact.js');
fs.writeFileSync(app2, "console.log('payload', { customField: 'secretXYZ', nested: { card: '4111-1111' }, ok: 1 });\n");
const res2 = spawnSync(process.execPath, ['--require', hook, app2], {
  cwd: proj,
  env: { ...baseEnv, MLOG_HOME: home2, MLOG_PROJECT: proj, MLOG_CDP: '0', MLOG_CONFIG: JSON.stringify({ redactPaths: ['$.args[1].props.customField', '$.args[1].props.nested.props.card'] }) },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(res2.status, 0, res2.stderr);
const raw2 = fs.readFileSync(path.join(home2, 'projects', id + '.jsonl'), 'utf8');
assert.ok(!raw2.includes('secretXYZ'), 'customField redacted by redactPaths');
assert.ok(!raw2.includes('4111-1111'), 'nested.card redacted by redactPaths');
assert.ok(raw2.includes('[REDACTED]'), 'marker present');
console.log('PASS unit2: redactPaths (JSONPath-like)');

// OTLP HTTP export
let otlpBody = null;
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => { if (req.url === '/v1/logs') otlpBody = body; res.writeHead(200); res.end('{}'); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const home3 = path.join(tmp, 'home3');
const app3 = path.join(proj, 'otlp.js');
fs.writeFileSync(app3, "console.log('otlp-hola');\nsetTimeout(() => {}, 2300);\n");
const child = spawn(process.execPath, ['--require', hook, app3], {
  cwd: proj,
  env: { ...baseEnv, MLOG_HOME: home3, MLOG_PROJECT: proj, MLOG_CDP: '0', MLOG_OTLP_ENDPOINT: 'http://127.0.0.1:' + port },
  stdio: 'ignore'
});
await new Promise((r) => { const t = setInterval(() => { if (otlpBody) { clearInterval(t); r(); } }, 100); setTimeout(() => { clearInterval(t); r(); }, 4000); });
try { child.kill('SIGKILL'); } catch {}
server.close();
assert.ok(otlpBody, 'OTLP endpoint received /v1/logs');
const payload = JSON.parse(otlpBody);
const recs = payload.resourceLogs[0].scopeLogs[0].logRecords;
assert.ok(recs.some((r) => r.body.stringValue === 'otlp-hola'), 'OTLP log record body');
console.log('PASS unit2: OTLP export');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('ALL UNIT2 TESTS PASSED');
