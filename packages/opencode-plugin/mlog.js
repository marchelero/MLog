/*
 * MLog plugin for OpenCode.
 * Auto-injects the runtime hook (NODE_OPTIONS=--require ~/.mlog/hook.cjs) into shell
 * commands executed by OpenCode so Node apps started there are captured automatically.
 *
 * Install: copy this file to ~/.config/opencode/plugin/mlog.js (or .opencode/plugin/).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const MLogPlugin = async () => ({
  'shell.env': async (input, output) => {
    try {
      const home = output.env.MLOG_HOME || process.env.MLOG_HOME || path.join(os.homedir(), '.mlog');
      const candidates = [process.env.MLOG_HOOK, path.join(home, 'hook.cjs'), path.join(os.homedir(), '.mlog', 'hook.cjs')].filter(Boolean);
      const hookPath = candidates.find((p) => {
        try { return fs.existsSync(p); } catch { return false; }
      });
      if (!hookPath) return;
      const req = '--require "' + String(hookPath).replace(/"/g, '\\"') + '"';
      const prev = output.env.NODE_OPTIONS ?? process.env.NODE_OPTIONS ?? '';
      output.env.NODE_OPTIONS = String(prev).includes(hookPath) ? prev : prev ? prev + ' ' + req : req;
      if (!output.env.MLOG) output.env.MLOG = '1';
      if (!output.env.MLOG_PROJECT) output.env.MLOG_PROJECT = (input && input.cwd) || process.cwd();
      if (!output.env.MLOG_TOOL) output.env.MLOG_TOOL = 'opencode';
      if (!output.env.MLOG_HOME) output.env.MLOG_HOME = home;
    } catch {}
  }
});

export default MLogPlugin;
