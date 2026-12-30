// MLog — Jest setupFilesAfterEnv helper: sets the test name in runtime log entries.
// Usage in jest.config.js: setupFilesAfterEnv: ['/ruta/mlog/packages/runtime/jest-setup.cjs']
try {
  if (typeof beforeEach === 'function' && typeof expect === 'function' && typeof expect.getState === 'function') {
    beforeEach(() => {
      try {
        const name = expect.getState().currentTestName;
        if (name && globalThis.__console_lens_setTest) globalThis.__console_lens_setTest(name);
      } catch (_) {}
    });
    if (typeof afterEach === 'function') {
      afterEach(() => {
        try { if (globalThis.__console_lens_setTest) globalThis.__console_lens_setTest(null); } catch (_) {}
      });
    }
  }
} catch (_) {}
