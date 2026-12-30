// MLog overhead benchmark: measures logging throughput with and without the runtime hook.
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(root, 'packages/runtime/hook.cjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mlog-bench-'));
const app = path.join(tmp, 'bench-app.js');
const N = Number(process.env.BENCH_LOGS || 5000);
fs.writeFileSync(app, `const N = ${N};\nconst t0 = process.hrtime.bigint();\nfor (let i = 0; i < N; i++) console.log('log line', i, { i, ok: true });\nconst ms = Number(process.hrtime.bigint() - t0) / 1e6;\nprocess.stdout.write('LOOP_MS=' + ms.toFixed(2) + '\\n');\n`);
function run(withHook) {
  const env = { ...process.env, CONSOLE_LENS_HOME: path.join(tmp, 'home'), CONSOLE_LENS_CDP: '0', CONSOLE_LENS_BROWSER: '0', CONSOLE_LENS_NETWORK: '0' };
  const args = withHook ? ['--require', hook, app] : [app];
  const res = spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 60000 });
  if (res.status !== 0) throw new Error('bench failed: ' + res.stderr);
  const m = /LOOP_MS=([\d.]+)/.exec(res.stdout || '');
  return { loopMs: Number(m[1]), rssKb: Number((res.stdout.match(/RSS_KB=(\d+)/) || [])[1] || 0) };
}
const without = run(false);
const withHook = run(true);
const perLogUs = ((withHook.loopMs - without.loopMs) * 1000) / N;
console.log(JSON.stringify({ logs: N, withoutHookMs: without.loopMs, withHookMs: withHook.loopMs, overheadMs: Number((withHook.loopMs - without.loopMs).toFixed(2)), overheadUsPerLog: Number(perLogUs.toFixed(2)), note: 'Includes stack capture + JSONL write; lower is better.' }, null, 2));
fs.rmSync(tmp, { recursive: true, force: true });
