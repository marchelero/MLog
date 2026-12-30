/*
 * MLog module for Nuxt 3.
 * Usage (nuxt.config.ts):
 *   export default defineNuxtConfig({
 *     modules: ['/ruta/mlog-clone/packages/nuxt-module/mlog-nuxt.mjs']
 *   })
 *
 * The Nuxt dev server must run with the MLog Node hook (integrated terminal or
 * `mlog-run -- npx nuxi dev`). Works with Vite (default) and Webpack builders.
 */
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import * as path from 'path';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default function mlogNuxtModule(_inlineOptions, nuxt) {
  const projectDir =
    (nuxt && (nuxt.options && (nuxt.options.rootDir || nuxt.options.srcDir))) || process.env.MLOG_PROJECT || process.cwd();
  const vitePluginPath = path.join(__dirname, '..', 'vite-plugin', 'mlog-vite.cjs');
  const webpackPluginPath = path.join(__dirname, '..', 'webpack-plugin', 'mlog-webpack.cjs');
  let options = _inlineOptions || {};

  nuxt.hook('vite:extendConfig', (config) => {
    try {
      const mlogVite = require(vitePluginPath);
      config.plugins = config.plugins || [];
      // Inject into the client build only (ssr: false)
      const env = config.env || {};
      config.plugins.push(mlogVite({ projectDir: options.projectDir || projectDir, homeDir: options.homeDir }));
    } catch {}
  });

  nuxt.hook('webpack:config', (configs) => {
    try {
      const MLogWebpackPlugin = require(webpackPluginPath);
      for (const config of configs || []) {
        if (config && config.name === 'server') continue;
        config.plugins = config.plugins || [];
        config.plugins.push(new MLogWebpackPlugin({ projectDir: options.projectDir || projectDir, homeDir: options.homeDir }));
      }
    } catch {}
  });
}
