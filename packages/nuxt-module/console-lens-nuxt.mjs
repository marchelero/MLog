/*
 * Console Lens module for Nuxt 3.
 * Usage (nuxt.config.ts):
 *   export default defineNuxtConfig({
 *     modules: ['/ruta/console-lens-clone/packages/nuxt-module/console-lens-nuxt.mjs']
 *   })
 *
 * The Nuxt dev server must run with the Console Lens Node hook (integrated terminal or
 * `console-lens-run -- npx nuxi dev`). Works with Vite (default) and Webpack builders.
 */
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import * as path from 'path';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default function consoleLensNuxtModule(_inlineOptions, nuxt) {
  const projectDir =
    (nuxt && (nuxt.options && (nuxt.options.rootDir || nuxt.options.srcDir))) || process.env.CONSOLE_LENS_PROJECT || process.cwd();
  const vitePluginPath = path.join(__dirname, '..', 'vite-plugin', 'console-lens-vite.cjs');
  const webpackPluginPath = path.join(__dirname, '..', 'webpack-plugin', 'console-lens-webpack.cjs');
  let options = _inlineOptions || {};

  nuxt.hook('vite:extendConfig', (config) => {
    try {
      const consoleLensVite = require(vitePluginPath);
      config.plugins = config.plugins || [];
      // Inject into the client build only (ssr: false)
      const env = config.env || {};
      config.plugins.push(consoleLensVite({ projectDir: options.projectDir || projectDir, homeDir: options.homeDir }));
    } catch {}
  });

  nuxt.hook('webpack:config', (configs) => {
    try {
      const ConsoleLensWebpackPlugin = require(webpackPluginPath);
      for (const config of configs || []) {
        if (config && config.name === 'server') continue;
        config.plugins = config.plugins || [];
        config.plugins.push(new ConsoleLensWebpackPlugin({ projectDir: options.projectDir || projectDir, homeDir: options.homeDir }));
      }
    } catch {}
  });
}
