'use strict';
/*
 * Console Lens adapter for Next.js.
 * Usage (next.config.js):
 *   const { withConsoleLens } = require('/ruta/console-lens-clone/packages/next-plugin/console-lens-next.cjs');
 *   module.exports = withConsoleLens({ reactStrictMode: true });
 *
 * Requires the Next.js dev server to run with the Console Lens Node hook (integrated terminal
 * or `console-lens-run -- next dev`). Captures browser logs/errors/network via the injected
 * webpack plugin and Node-side logs via the runtime hook.
 */
const ConsoleLensWebpackPlugin = require('../webpack-plugin/console-lens-webpack.cjs');

function withConsoleLens(nextConfig, options) {
  const cfg = Object.assign({}, nextConfig || {});
  options = options || {};
  const prev = cfg.webpack;
  cfg.webpack = function (config, ctx) {
    if (typeof prev === 'function') config = prev(config, ctx) || config;
    try {
      const isServer = !!ctx.isServer;
      // Only instrument client bundles; server bundles run in Node where the hook is already active.
      if (!isServer && config && Array.isArray(config.plugins)) {
        config.plugins.push(
          new ConsoleLensWebpackPlugin({
            projectDir: options.projectDir || (ctx && ctx.dir) || process.env.CONSOLE_LENS_PROJECT || process.cwd(),
            homeDir: options.homeDir,
            exclude: options.exclude
          })
        );
      }
    } catch (_) {}
    return config;
  };
  return cfg;
}

module.exports = withConsoleLens;
module.exports.withConsoleLens = withConsoleLens;
module.exports.default = withConsoleLens;
