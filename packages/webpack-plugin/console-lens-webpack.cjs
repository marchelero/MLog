'use strict';
/*
 * Console Lens Webpack plugin.
 * Injects the browser hook + collector config into client bundles so browser console.*,
 * errors and fetch/XHR requests are captured by the running Node hook.
 *
 * Usage (webpack.config.js):
 *   const ConsoleLensWebpackPlugin = require('/ruta/console-lens-clone/packages/webpack-plugin/console-lens-webpack.cjs');
 *   plugins: [ new ConsoleLensWebpackPlugin() ]
 *
 * Start webpack / dev-server from a terminal with the Console Lens hook (integrated terminal
 * in VS Code/Antigravity or `console-lens-run -- npx webpack serve`).
 */
const fs = require('fs');
const path = require('path');
const { readBrowserConfig } = require('../vite-plugin/console-lens-vite.cjs');

class ConsoleLensWebpackPlugin {
  constructor(options) {
    options = options || {};
    this.projectDir = options.projectDir || process.env.CONSOLE_LENS_PROJECT || process.cwd();
    this.homeDir = options.homeDir;
    this.exclude = options.exclude || null;
    this.browserHookSource = '';
    try {
      this.browserHookSource = fs.readFileSync(path.join(__dirname, '..', 'browser', 'browser-hook.js'), 'utf8');
    } catch (_) {}
  }

  getBanner() {
    const cfg = readBrowserConfig(this.projectDir, this.homeDir);
    if (!cfg) return '';
    const config = { endpoint: 'http://' + (cfg.host || '127.0.0.1') + ':' + cfg.port, token: cfg.token };
    return (
      '(function(){window.__CONSOLE_LENS_CONFIG=' +
      JSON.stringify(config).replace(/</g, '\\u003c') +
      ';' +
      this.browserHookSource +
      '})();\n'
    );
  }

  apply(compiler) {
    const isNode =
      compiler.options && compiler.options.target && String(compiler.options.target).includes('node');
    if (isNode) return;
    if (typeof compiler.webpack !== 'undefined') {
      const { Compilation, sources } = compiler.webpack;
      compiler.hooks.thisCompilation.tap('ConsoleLensWebpackPlugin', (compilation) => {
        compilation.hooks.processAssets.tap(
          { name: 'ConsoleLensWebpackPlugin', stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONS },
          () => {
            const banner = this.getBanner();
            if (!banner) return;
            for (const assetName of Object.keys(compilation.assets)) {
              if (!/\.(m?js)$/.test(assetName)) continue;
              if (this.exclude && this.exclude.test(assetName)) continue;
              if (assetName.endsWith('hot-update.js')) continue;
              const asset = compilation.getAsset(assetName);
              if (!asset) continue;
              const updated = new sources.ConcatSource(banner, asset.source);
              compilation.updateAsset(assetName, updated);
            }
          }
        );
      });
    } else {
      // Webpack 4 fallback via compilation.mainTemplate hook is not supported; warn once.
      compiler.hooks.emit.tap('ConsoleLensWebpackPlugin', (compilation) => {
        const banner = this.getBanner();
        if (!banner) return;
        for (const [name, asset] of Object.entries(compilation.assets)) {
          if (!/\.(m?js)$/.test(name) || name.endsWith('hot-update.js')) continue;
          if (this.exclude && this.exclude.test(name)) continue;
          const src = asset.source();
          try {
            asset.source = () => banner + (typeof src === 'string' ? src : src().toString('utf8'));
          } catch (_) {}
        }
      });
    }
  }
}

module.exports = ConsoleLensWebpackPlugin;
module.exports.default = ConsoleLensWebpackPlugin;
module.exports.ConsoleLensWebpackPlugin = ConsoleLensWebpackPlugin;
