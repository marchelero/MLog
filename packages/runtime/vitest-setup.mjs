// MLog — Vitest setup file: sets the test name in runtime log entries.
// Usage in vitest.config.ts: test: { setupFiles: ['/ruta/mlog/packages/runtime/vitest-setup.mjs'] }
import { beforeEach, afterEach, expect } from 'vitest';
beforeEach(() => {
  try {
    const current = expect.getState && expect.getState().currentTestName;
    if (current && globalThis.__mlog_setTest) globalThis.__mlog_setTest(current);
  } catch {}
});
afterEach(() => {
  try { if (globalThis.__mlog_setTest) globalThis.__mlog_setTest(null); } catch {}
});
