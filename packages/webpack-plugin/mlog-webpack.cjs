'use strict';
/*
 * MLog Webpack plugin.
 * Injects the browser hook + collector config into client bundles so browser console.*,
 * errors and fetch/XHR requests are captured by the running Node hook.
 *
 * Usage (webpack.config.js):
 *   const MLogWebpackPlugin = require('/ruta/mlog-clone/packages/webpack-plugin/mlog-webpack.cjs');
 *   plugins: [ new MLogWebpackPlugin() ]
 *
 * Start webpack / dev-server from a terminal with the MLog hook (integrated terminal
 * in VS Code/Antigravity or `mlog-run -- npx webpack serve`).
 */
const fs = require('fs');
const path = require('path');
const { readBrowserConfig } = require('../vite-plugin/mlog-vite.cjs');

class MLogWebpackPlugin {
  constructor(options) {
    options = options || {};
    this.projectDir = options.projectDir || process.env.MLOG_PROJECT || process.cwd();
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
      '(function(){window.__MLOG_CONFIG=' +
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
      compiler.hooks.thisCompilation.tap('MLogWebpackPlugin', (compilation) => {
        compilation.hooks.processAssets.tap(
          { name: 'MLogWebpackPlugin', stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONS },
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
      compiler.hooks.emit.tap('MLogWebpackPlugin', (compilation) => {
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

module.exports = MLogWebpackPlugin;
module.exports.default = MLogWebpackPlugin;
module.exports.MLogWebpackPlugin = MLogWebpackPlugin;
