import * as vscode from 'vscode';

export const MODERN_NS = 'mlog';
export const LEGACY_NS = 'mlog';

export const KNOWN_KEYS: string[] = [
  'showInlineDecorations', 'autoInjectTerminalEnv', 'maxInlineLength', 'maxEntries', 'pollIntervalMs',
  'captureNetwork', 'captureDb', 'viewerAutoScroll', 'coverageEnabled', 'showFileCoverage', 'highlightUncovered',
  'clearCoverageOnStart', 'installBinToPath', 'autoShowOutput', 'ignoreFiles', 'ignoreLevels', 'maxTextLength',
  'maxStringLength', 'maxLogMB', 'logpointsEnabled', 'cdpAutoDetect', 'cdpPort', 'browserBindHost',
  'browserPublicHost', 'allowedHosts', 'svelteInspect', 'logColor', 'recentHighlightSeconds', 'dimOldLogs',
  'dedupeRepeated', 'redact', 'redactEmails', 'sampleRate', 'maxPerSecond', 'requestCorrelation', 'alertRules',
  'retentionDays', 'vscodeBreakpointsAsLogpoints', 'logpoints', 'suggestions', 'openViewerKeybinding'
];

/** Configuration wrapper: reads mlog.* first, falls back to legacy mlog.* settings. */
export function getConfig(): vscode.WorkspaceConfiguration {
  const modern = vscode.workspace.getConfiguration(MODERN_NS);
  const legacy = vscode.workspace.getConfiguration(LEGACY_NS);
  return {
    get<T>(key: string, defaultValue?: T): T {
      const m = modern.get<T>(key);
      if (m !== undefined) return m;
      const l = legacy.get<T>(key);
      if (l !== undefined) return l;
      return defaultValue as T;
    },
    has(key: string): boolean {
      return modern.has(key) || legacy.has(key);
    },
    inspect<T>(key: string) {
      return modern.inspect<T>(key) || legacy.inspect<T>(key);
    },
    update(key: string, value: any, target?: vscode.ConfigurationTarget) {
      return modern.update(key, value, target);
    }
  } as unknown as vscode.WorkspaceConfiguration;
}

/** Copies legacy mlog.* user settings into mlog.* (non-destructive: legacy keys are kept). */
export async function migrateLegacySettings(): Promise<number> {
  let migrated = 0;
  try {
    const modern = vscode.workspace.getConfiguration(MODERN_NS);
    const legacy = vscode.workspace.getConfiguration(LEGACY_NS);
    for (const key of KNOWN_KEYS) {
      try {
        const m = modern.inspect(key);
        if (m && (m.globalValue !== undefined || m.workspaceValue !== undefined || m.workspaceFolderValue !== undefined)) continue;
        const l = legacy.inspect(key);
        if (!l) continue;
        if (l.globalValue !== undefined) {
          await modern.update(key, l.globalValue, vscode.ConfigurationTarget.Global);
          migrated++;
        } else if (l.workspaceValue !== undefined) {
          await modern.update(key, l.workspaceValue, vscode.ConfigurationTarget.Workspace);
          migrated++;
        }
      } catch {}
    }
  } catch {}
  return migrated;
}
