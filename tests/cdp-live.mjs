// Live CDP test: launches headless Chrome with remote debugging, an HTTP page with repeated
// console/network/exception activity, and a Node process running the MLog hook.
// Skipped automatically when no Chrome/Chromium binary is available.
import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as net from 'net';
import * as crypto from 'crypto';
import * as assert from 'assert';
import { fileURLToPath } from 'url';

for (const k of ['NODE_OPTIONS','MLOG','MLOG_PROJECT','MLOG_TOOL','MLOG_NETWORK','MLOG_LOGPOINTS','MLOG_CDP','MLOG_BROWSER','MLOG_CONFIG','MLOG_REQUESTS','MLOG_DB']) delete process.env[k];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(root, 'packages/runtime/hook.cjs');

const chromeCandidates = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge'
].filter(Boolean);
const chrome = chromeCandidates.find((p) => {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
});
if (!chrome) {
  console.log('SKIP cdp live: no Chrome/Chromium binary found');
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mlog-cdp-'));
const projectDir = path.join(tmp, 'project');
const home = path.join(tmp, 'home');
fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
fs.mkdirSync(home, { recursive: true });

const appJs = [
  'let count = 0;',
  'function tick() {',
  '  count += 1;',
  "  console.log('cdp tick', count);",
  "  fetch('/data').then(function (r) { return r.text(); }).then(function (t) { console.log('cdp fetched', t); });",
  '}',
  'setInterval(tick, 300);',
  "setTimeout(function () { console.warn('cdp warn'); throw new Error('cdp boom'); }, 5000);"
].join('\n');
fs.writeFileSync(path.join(projectDir, 'src', 'app.js'), appJs + '\n');
fs.writeFileSync(
  path.join(projectDir, 'index.html'),
  '<!doctype html><html><head><title>cdp</title></head><body><script src="/src/app.js"></script></body></html>'
);
fs.writeFileSync(
  path.join(home, 'logpoints.json'),
  JSON.stringify({
    version: 1,
    logpoints: [{ id: 'cdp1', file: path.join(projectDir, 'src', 'app.js'), line: 3, expr: 'count', type: 'log' }]
  })
);

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

const http = await import('http');
const webServer = http.createServer((req, res) => {
  if (req.url === '/src/app.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    res.end(appJs);
  } else if (req.url === '/data') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('hola-data');
  } else {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><html><head><title>cdp</title></head><body><script src="/src/app.js"></script></body></html>');
  }
});
await new Promise((resolve) => webServer.listen(0, '127.0.0.1', resolve));
const webPort = webServer.address().port;

const debugPort = await freePort();
const profile = path.join(tmp, 'chrome-profile');
const holder = path.join(tmp, 'holder.js');
fs.writeFileSync(holder, 'setTimeout(function () {}, 12000);\n');

const nodeChild = spawn(process.execPath, ['--require', hook, holder], {
  cwd: projectDir,
  env: {
    ...process.env,
    MLOG_HOME: home,
    MLOG_PROJECT: projectDir,
    MLOG_CDP: String(debugPort),
    MLOG_BROWSER: '0',
    MLOG_LOGPOINTS: '1'
  },
  stdio: 'ignore'
});

const chromeChild = spawn(
  chrome,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    `http://127.0.0.1:${webPort}/`
  ],
  { stdio: 'ignore' }
);

let entries = [];
let logFile = null;
const deadline = Date.now() + 12000;
let ok = false;
try {
  while (Date.now() < deadline) {
    await sleep(400);
    try {
      if (!logFile) {
        const dir = path.join(home, 'projects');
        if (fs.existsSync(dir)) {
          const f = fs.readdirSync(dir).find((x) => x.endsWith('.jsonl'));
          if (f) logFile = path.join(dir, f);
        }
      }
      if (!logFile) continue;
      const raw = fs.readFileSync(logFile, 'utf8').trim();
      if (raw) {
        entries = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
      }
    } catch {}
    const cdp = entries.filter((e) => e.source === 'cdp');
    const hasTick = cdp.some((e) => /cdp tick/.test(e.text || ''));
    const hasNet = entries.some((e) => e.category === 'network' && e.tool === 'browser' && /\/data/.test(e.network && e.network.url || e.text || ''));
    const hasError = cdp.some((e) => e.kind === 'error' && /cdp boom/.test(e.text || ''));
    const hasLogpoint = cdp.some((e) => e.logpoint && /count = \d+/.test(e.text || ''));
    if (hasTick && hasNet && hasError && hasLogpoint) {
      ok = true;
      break;
    }
  }
  const cdpEntries = entries.filter((e) => e.source === 'cdp');
  const texts = cdpEntries.map((e) => e.text);
  assert.ok(cdpEntries.some((e) => /cdp tick/.test(e.text || '')), 'CDP console.log captured; kinds=' + JSON.stringify([...new Set(cdpEntries.map((e) => e.level + ':' + e.kind))]) + ' texts=' + JSON.stringify(texts.slice(0, 8)));
  assert.ok(cdpEntries.some((e) => e.kind === 'error' && /cdp boom/.test(e.text || '')), 'CDP uncaught exception captured');
  assert.ok(entries.some((e) => e.category === 'network' && e.tool === 'browser' && e.source === 'cdp' && /\/data/.test((e.network && e.network.url) || '')), 'CDP network response captured');
  assert.ok(cdpEntries.some((e) => e.logpoint && /count = \d+/.test(e.text || '')), 'CDP logpoint captured; entries=' + JSON.stringify(cdpEntries.filter((e) => e.logpoint).map((e) => e.text)));
  const errWithShot = cdpEntries.find((e) => e.kind === 'error' && /cdp boom/.test(e.text || ''));
  assert.ok(errWithShot && errWithShot.screenshot, 'CDP exception captured screenshot path: ' + JSON.stringify(errWithShot));
  assert.ok(fs.existsSync(errWithShot.screenshot) && fs.readFileSync(errWithShot.screenshot).slice(0, 4).toString('hex') === '89504e47', 'PNG screenshot file written');
  console.log('PASS cdp live: ' + cdpEntries.length + ' CDP entries (' + entries.length + ' total): console, error, network, logpoint');
} catch (err) {
  if (!ok) {
    console.error('CDP live entries:', JSON.stringify(entries.map((e) => ({ src: e.source, lvl: e.level, kind: e.kind, text: (e.text || '').slice(0, 120), lp: !!e.logpoint })), null, 2));
  }
  throw err;
} finally {
  try { chromeChild.kill('SIGKILL'); } catch {}
  try { nodeChild.kill('SIGKILL'); } catch {}
  try { webServer.close(); } catch {}
  await sleep(150);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}
