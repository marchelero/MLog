// MLog — optional Playwright helper. Requires @playwright/test as peer dependency in your project.
// Usage: const { test, expect } = require('/ruta/mlog/packages/runtime/playwright-setup.cjs');
let pw = null;
try { pw = require('@playwright/test'); } catch (_) {}
if (!pw || typeof pw.test !== 'function') {
  module.exports = { test: null, expect: null, error: 'Install @playwright/test in your project to use this helper' };
} else {
  const { test: base, expect } = pw;
  const test = base.extend({
    mlogTest: async ({}, use, testInfo) => {
      if (globalThis.__mlog_setTest) globalThis.__mlog_setTest(testInfo.titlePath.join(' > '));
      await use(testInfo);
      if (globalThis.__mlog_setTest) globalThis.__mlog_setTest(null);
    }
  });
  async function tagPage(page, name) {
    try { await page.evaluate((n) => { try { window.__mlogTestName = n; } catch (e) {} }, String(name || '')); } catch (_) {}
  }
  module.exports = { test, expect, tagPage };
}
