'use strict';
/*
 * MLog adapter for Next.js.
 * Usage (next.config.js):
 *   const { withMLog } = require('/ruta/mlog-clone/packages/next-plugin/mlog-next.cjs');
 *   module.exports = withMLog({ reactStrictMode: true });
 *
 * Requires the Next.js dev server to run with the MLog Node hook (integrated terminal
 * or `mlog-run -- next dev`). Captures browser logs/errors/network via the injected
 * webpack plugin and Node-side logs via the runtime hook.
 */
const MLogWebpackPlugin = require('../webpack-plugin/mlog-webpack.cjs');

function withMLog(nextConfig, options) {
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
          new MLogWebpackPlugin({
            projectDir: options.projectDir || (ctx && ctx.dir) || process.env.MLOG_PROJECT || process.cwd(),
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

module.exports = withMLog;
module.exports.withMLog = withMLog;
module.exports.default = withMLog;
