'use strict';
/*
 * Console Lens Vite plugin.
 * Usage in vite.config.{js,mjs,ts}:
 *   import consoleLens from '/ruta/a/console-lens-clone/packages/vite-plugin/console-lens-vite.cjs';
 *   export default defineConfig({ plugins: [consoleLens()] });
 *
 * Requires the Node process (vite) to run with the Console Lens runtime hook,
 * which happens automatically in the VS Code / Antigravity integrated terminal.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PLUGIN_NAME = 'console-lens';

function homeDir() {
  return process.env.CONSOLE_LENS_HOME || path.join(os.homedir(), '.console-lens');
}

function projectId(projectDir) {
  return crypto.createHash('sha1').update(path.resolve(projectDir)).digest('hex').slice(0, 16);
}

function readBrowserConfig(projectDir, homeDirOverride) {
  const file = path.join(homeDirOverride || homeDir(), 'projects', projectId(projectDir) + '.browser.json');
  try {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cfg && cfg.port && cfg.token) return cfg;
  } catch (_) {}
  return null;
}


// ---- Svelte 5 $inspect(...) support ----
function findClosingParen(code, openIdx) {
  let depth = 0;
  let quote = null;
  let i = openIdx;
  while (i < code.length) {
    const c = code[i];
    const next = code[i + 1];
    if (quote) {
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '/' && next === '/') {
      const nl = code.indexOf('\n', i + 2);
      i = nl === -1 ? code.length : nl + 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? code.length : end + 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      i++;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

function transformSvelteInspect(code) {
  if (!code || code.indexOf('$inspect(') === -1) return code;
  let out = '';
  let i = 0;
  let segStart = 0;
  let changed = false;
  while (i < code.length) {
    const c = code[i];
    const n = code[i + 1];
    if (c === '/' && n === '/') {
      const nl = code.indexOf('\n', i + 2);
      i = nl === -1 ? code.length : nl + 1;
      continue;
    }
    if (c === '/' && n === '*') {
      const e = code.indexOf('*/', i + 2);
      i = e === -1 ? code.length : e + 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      i++;
      while (i < code.length) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (c === '$' && code.startsWith('$inspect(', i)) {
      const prev = i > 0 ? code[i - 1] : '';
      if (!(prev && /[A-Za-z0-9_$.\\]/.test(prev))) {
        const openIdx = i + '$inspect'.length;
        const closeIdx = findClosingParen(code, openIdx);
        if (closeIdx !== -1) {
          const after = code.slice(closeIdx + 1);
          if (!/^\s*\.with\s*\(/.test(after)) {
            out += code.slice(segStart, i);
            const args = code.slice(openIdx + 1, closeIdx);
            const label = JSON.stringify('$inspect(' + args.trim().replace(/\s+/g, ' ') + ')');
            out +=
              '$inspect(' +
              args +
              ').with(function(__cl_type, __cl_value){ try { console.log("[svelte $inspect]", ' +
              label +
              ', __cl_type, __cl_value); } catch (e) {} })';
            i = closeIdx + 1;
            segStart = i;
            changed = true;
            continue;
          }
        }
      }
    }
    i++;
  }
  if (!changed) return code;
  out += code.slice(segStart);
  return out;
}

function consoleLensVite(options) {
  options = options || {};
  const projectDir = options.projectDir || process.env.CONSOLE_LENS_PROJECT || process.cwd();
  let browserHookSource = '';
  try {
    browserHookSource = fs.readFileSync(path.join(__dirname, '..', 'browser', 'browser-hook.js'), 'utf8');
  } catch (_) {}

  const svelteInspect = options.svelteInspect !== false && process.env.CONSOLE_LENS_SVELTE_INSPECT !== '0';
  return {
    name: PLUGIN_NAME,
    enforce: 'pre',
    apply: 'serve',
    transform(code, id) {
      if (!svelteInspect) return null;
      const file = String(id || '').split('?')[0];
      if (!/\.svelte$/.test(file) && !/\.svelte\.[cm]?[jt]s$/.test(file)) return null;
      const next = transformSvelteInspect(code);
      if (next === code) return null;
      return { code: next, map: null };
    },
    transformIndexHtml(html) {
      if (!browserHookSource) return html;
      const cfg = readBrowserConfig(projectDir, options.homeDir);
      if (!cfg) return html;
      const configScript =
        'window.__CONSOLE_LENS_CONFIG=' +
        JSON.stringify({ endpoint: 'http://' + (cfg.host || '127.0.0.1') + ':' + cfg.port, token: cfg.token }).replace(/</g, '\\u003c') +
        ';';
      return {
        html: html,
        tags: [
          {
            tag: 'script',
            attrs: { 'data-console-lens': 'config' },
            children: configScript,
            injectTo: 'head-prepend'
          },
          {
            tag: 'script',
            attrs: { 'data-console-lens': 'hook' },
            children: browserHookSource,
            injectTo: 'head-prepend'
          }
        ]
      };
    }
  };
}

module.exports = consoleLensVite;
module.exports.default = consoleLensVite;
module.exports.consoleLensVite = consoleLensVite;
module.exports.readBrowserConfig = readBrowserConfig;
module.exports.projectId = projectId;
module.exports.transformSvelteInspect = transformSvelteInspect;
