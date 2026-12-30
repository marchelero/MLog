// Fast unit/security checks: hook consistency, MLOG_* aliases, redaction of headers/URLs, permissions.
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as assert from 'assert';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(root, 'packages/runtime/hook.cjs');
const baseEnv = { ...process.env };
for (const k of Object.keys(baseEnv)) {
  if (/^(NODE_OPTIONS|CONSOLE_LENS_|MLOG_)/.test(k)) delete baseEnv[k];
}

// 1. Hook copies consistency (source vs extension dist vs installed hook if present)
const distHook = path.join(root, 'packages/extension/dist/hook.cjs');
assert.ok(fs.existsSync(distHook), 'dist/hook.cjs exists (run npm run build)');
assert.strictEqual(fs.readFileSync(hook, 'utf8'), fs.readFileSync(distHook, 'utf8'), 'hook.cjs source == extension dist/hook.cjs');
console.log('PASS unit: hook copies consistent');

// 2. MLOG_HOME alias + permissions + header/URL redaction
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mlog-unit-'));
const proj = path.join(tmp, 'proj');
fs.mkdirSync(proj, { recursive: true });
const home = path.join(tmp, 'mlog-home');
const script = path.join(proj, 'app.js');
fs.writeFileSync(
  script,
  "console.log('headers', { 'x-api-key': 'secret123', 'x-auth-token': 'auth456', 'proxy-authorization': 'Basic dGVzdA==' }, 'https://api.test/x?token=secret999&ok=1');\n"
);
const res = spawnSync(process.execPath, ['--require', hook, script], {
  cwd: proj,
  env: { ...baseEnv, MLOG_HOME: home, MLOG_PROJECT: proj, MLOG_CDP: '0' },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(res.status, 0, 'alias script exits 0: ' + res.stderr);
const id = (await import('crypto')).createHash('sha1').update(path.resolve(proj)).digest('hex').slice(0, 16);
const logFile = path.join(home, 'projects', id + '.jsonl');
assert.ok(fs.existsSync(logFile), 'MLOG_HOME alias used for logs');
const raw = fs.readFileSync(logFile, 'utf8');
for (const secret of ['secret123', 'auth456', 'dGVzdA==', 'secret999']) {
  assert.ok(!raw.includes(secret), 'secret redacted: ' + secret + ' in ' + raw.slice(0, 400));
}
assert.ok(raw.includes('[REDACTED]'), 'redaction marker present');
const dirMode = fs.statSync(path.join(home, 'projects')).mode & 0o777;
const fileMode = fs.statSync(logFile).mode & 0o777;
assert.strictEqual(dirMode, 0o700, 'log dir permissions 700, got ' + dirMode.toString(8));
assert.strictEqual(fileMode, 0o600, 'log file permissions 600, got ' + fileMode.toString(8));
console.log('PASS unit: MLOG_HOME alias, header/URL redaction, permissions 700/600');

// 3. Lazy skip for global node_modules scripts outside project
const globalHome = path.join(tmp, 'lazy-home');
const outside = path.join(tmp, 'node_modules', 'fake-cli', 'bin.js');
fs.mkdirSync(path.dirname(outside), { recursive: true });
fs.writeFileSync(outside, "console.log('global cli output');\n");
const lazyRes = spawnSync(process.execPath, ['--require', hook, outside], {
  cwd: proj,
  env: { ...baseEnv, CONSOLE_LENS_HOME: globalHome, CONSOLE_LENS_PROJECT: proj, CONSOLE_LENS_CDP: '0' },
  encoding: 'utf8',
  timeout: 15000
});
assert.strictEqual(lazyRes.status, 0);
const lazyProj = path.join(globalHome, 'projects');
const lazyFiles = fs.existsSync(lazyProj) ? fs.readdirSync(lazyProj).filter((f) => f.endsWith('.jsonl')) : [];
assert.strictEqual(lazyFiles.length, 0, 'global node_modules CLI outside project skipped lazily');
console.log('PASS unit: lazy activation skips external global CLI');

// 4. Package metadata cleanup
const extPkg = JSON.parse(fs.readFileSync(path.join(root, 'packages/extension/package.json'), 'utf8'));
assert.ok(!extPkg.contributes.configuration.properties['consoleLens.autoLogReturns'], 'dead setting removed');
assert.strictEqual(extPkg.contributes.configuration.properties['consoleLens.cdpAutoDetect'].default, false, 'CDP opt-in by default');
assert.strictEqual(extPkg.version, '0.2.0', 'extension version 0.2.0');
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
assert.ok(rootPkg.scripts.typecheck, 'typecheck script exists');
console.log('PASS unit: package metadata cleanup (cdp opt-in, dead setting removed, v0.2.0)');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('ALL UNIT TESTS PASSED');
