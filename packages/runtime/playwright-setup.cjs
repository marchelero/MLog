// MLog — Playwright fixture helper: requires the app to be started with the hook and
// the browser hooked via Vite/Webpack plugin or CDP (CONSOLE_LENS_CDP).
const { test: base, expect } = require('@playwright/test');
const test = base.extend({
  mlogTest: async ({}, use, testInfo) => {
    // Browser-side capture via window.__console_lens_setTest is not injected by default;
    // Node-side logs get the test name.
    if (globalThis.__console_lens_setTest) globalThis.__console_lens_setTest(testInfo.titlePath.join(' > '));
    await use(testInfo);
  }
});
module.exports = { test, expect };
