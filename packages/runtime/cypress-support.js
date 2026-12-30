// MLog support helper for Cypress (import in cypress/support/e2e.js):
//   import '/ruta/mlog/packages/runtime/cypress-support.js';
// Tags MLog browser entries with the current Cypress test name (requires the app/browser to be
// instrumented with the MLog Vite/Webpack plugin or CDP capture).
if (typeof Cypress !== 'undefined') {
  try {
    Cypress.on('test:before:run', (attrs) => {
      try { cy.window({ log: false }).then((win) => { win.__mlogTestName = attrs && (attrs.fullTitle || attrs.title) || ''; }); } catch (e) {}
    });
    Cypress.on('test:after:run', () => {
      try { cy.window({ log: false }).then((win) => { win.__mlogTestName = ''; }); } catch (e) {}
    });
  } catch (e) {}
}
