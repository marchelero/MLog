// MLog custom Jest reporter: summarizes captured runtime logs per test from the MLog JSONL store.
// Usage jest.config.js: reporters: [['/ruta/mlog/packages/runtime/jest-reporter.cjs', { project: process.cwd() }]]
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
class MlogJestReporter {
  constructor(globalConfig, options) {
    this._globalConfig = globalConfig || {};
    this._options = options || {};
  }
  onRunComplete(_contexts, results) {
    try {
      const project = path.resolve(this._options.project || this._globalConfig.rootDir || process.cwd());
      const home = process.env.MLOG_HOME || process.env.MLOG_HOME || path.join(os.homedir(), '.mlog');
      const id = crypto.createHash('sha1').update(project).digest('hex').slice(0, 16);
      const file = path.join(home, 'projects', id + '.jsonl');
      if (!fs.existsSync(file)) return;
      const entries = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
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
      const failedWithLogs = (results.testResults || []).flatMap((tr) => tr.testResults || []).filter((t) => t.status === 'failed');
      for (const t of failedWithLogs) {
        const name = t.fullName || t.title;
        const mine = entries.filter((e) => (e.testName || '').includes(t.title || '__none__')).slice(-10);
        if (mine.length) {
          console.log('  Logs for failed test "' + name + '":');
          for (const e of mine) console.log('    [' + e.level + '] ' + (e.text || e.message || ''));
        }
      }
      if (this._options.reportFile) fs.writeFileSync(this._options.reportFile, JSON.stringify([...byTest.entries()].map(([name, g]) => ({ name, ...g })), null, 2));
    } catch (_) {}
  }
}
module.exports = MlogJestReporter;
module.exports.default = MlogJestReporter;
