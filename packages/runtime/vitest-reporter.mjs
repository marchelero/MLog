// MLog custom Vitest reporter: summarizes captured runtime logs per test from MLog JSONL.
// Usage vitest.config.ts: test: { reporters: [['/ruta/mlog/packages/runtime/vitest-reporter.mjs', { project: process.cwd() }]] }
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
export default class MlogVitestReporter {
  constructor(options) { this.options = options || {}; }
  onFinished(_files, errors) {
    try {
      const project = path.resolve(this.options.project || process.cwd());
      const home = process.env.MLOG_HOME || process.env.MLOG_HOME || path.join(os.homedir(), '.mlog');
      const id = crypto.createHash('sha1').update(project).digest('hex').slice(0, 16);
      const file = path.join(home, 'projects', id + '.jsonl');
      if (!fs.existsSync(file)) return;
      const entries = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      const byTest = new Map();
      for (const e of entries) {
        const t = e.testName || '(sin test)';
        const g = byTest.get(t) || { logs: 0, errors: 0 };
        g.logs++;
        if (e.kind === 'error' || e.level === 'error') g.errors++;
        byTest.set(t, g);
      }
      console.log('\nMLog — runtime logs per test:');
      for (const [name, g] of byTest) console.log(`  ${g.errors ? 'ERROR ' : 'OK    '} ${name}: ${g.logs} logs, ${g.errors} errors`);
      if (errors && errors.length) {
        for (const err of errors.slice(0, 10)) {
          const title = (err && (err.name || err.message)) || '';
          const mine = entries.filter((e) => (e.testName || '').includes(title)).slice(-10);
          if (mine.length) console.log('  Logs for failure: ' + mine.map((e) => '[' + e.level + '] ' + (e.text || e.message || '')).join(' | '));
        }
      }
    } catch {}
  }
}
