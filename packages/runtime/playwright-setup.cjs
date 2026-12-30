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
      if (globalThis.__console_lens_setTest) globalThis.__console_lens_setTest(testInfo.titlePath.join(' > '));
      await use(testInfo);
      if (globalThis.__console_lens_setTest) globalThis.__console_lens_setTest(null);
    }
  });
  module.exports = { test, expect };
}
