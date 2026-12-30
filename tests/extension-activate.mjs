// Loads the bundled extension with a minimal mocked 'vscode' module to verify activation wiring.
import Module from 'module';
import * as path from 'path';
import * as assert from 'assert';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as os from 'os';

const require = createRequire(import.meta.url);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extPath = path.join(root, 'packages/extension/dist/extension.js');

const calls = { commands: [], envReplace: [], envClear: 0, lmTools: [], codeLensProviders: [], chatParticipants: [] };
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'console-lens-exttest-'));
process.env.CONSOLE_LENS_HOME = tmpHome;
const disposable = () => ({ dispose() {} });

class EventEmitter {
  constructor() { this.event = () => disposable(); this._listeners = []; }
  fire(v) { for (const l of this._listeners) { try { l(v); } catch {} } }
  dispose() {}
}

class Disposable {
  constructor(fn) { this._fn = fn; }
  dispose() { try { this._fn && this._fn(); } catch {} }
}

class CodeLens {
  constructor(range, command) { this.range = range; this.command = command; }
}

const vscodeMock = {
  EventEmitter,
  Disposable,
  CodeLens,
  WorkspaceEdit: class { insert() {} replace() {} delete() {} },
  StatusBarAlignment: { Right: 2 },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  ViewColumn: { One: 1, Beside: -2 },
  TextEditorRevealType: { InCenter: 2 },
  DecorationRangeBehavior: { ClosedClosed: 1 },
  ThemeColor: class { constructor(id) { this.id = id; } },
  MarkdownString: class { constructor() { this.value = ''; this.isTrusted = false; } appendMarkdown(s) { this.value += s; } appendCodeblock(s) { this.value += s; } },
  Uri: { file: (p) => ({ fsPath: p, scheme: 'file' }), parse: (p) => ({ fsPath: p, scheme: 'file' }) },
  Position: class { constructor(l, c) { this.line = l; this.character = c; } },
  Range: class { constructor(a, b) { this.start = a; this.end = b; } },
  Selection: class { constructor(a, b) { this.start = a; this.end = b; } },
  window: {
    activeTextEditor: undefined,
    visibleTextEditors: [],
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {}, text: '', tooltip: '', command: '' }),
    onDidChangeVisibleTextEditors: () => disposable(),
    showInformationMessage: () => Promise.resolve(undefined),
    showWarningMessage: () => Promise.resolve(undefined),
    showErrorMessage: () => Promise.resolve(undefined),
    showTextDocument: () => Promise.resolve(),
    showInputBox: () => Promise.resolve(undefined),
    showQuickPick: () => Promise.resolve(undefined),
    showSaveDialog: () => Promise.resolve(undefined),
    createTextEditorDecorationType: () => ({ dispose() {} }),
    createOutputChannel: (name) => ({ name, appendLine() {}, append() {}, clear() {}, show() {}, dispose() {} }),
    createTerminal: () => ({ show() {}, sendText() {}, dispose() {} }),
    createWebviewPanel: () => { throw new Error('webview not expected in activation test'); }
  },
  languages: {
    registerCodeLensProvider: (_selector, provider) => { calls.codeLensProviders.push(provider); return disposable(); }
  },
  workspace: {
    workspaceFolders: [],
    onDidChangeTextDocument: () => disposable(),
    onDidChangeConfiguration: () => disposable(),
    getConfiguration: () => ({ get: (_k, d) => d, update: () => Promise.resolve() }),
    openTextDocument: () => Promise.resolve({ getText: () => '', lineCount: 0 })
  },
  commands: {
    registerCommand: (name, fn) => { calls.commands.push(name); return disposable(); },
    executeCommand: () => Promise.resolve()
  },
  env: { clipboard: { writeText: () => Promise.resolve() } },
  extensions: { getExtension: () => undefined },
  lm: {
    registerTool: (name, def) => { calls.lmTools.push({ name, def }); return disposable(); }
  },
  chat: {
    createChatParticipant: (id, handler) => { calls.chatParticipants.push({ id, handler }); return { dispose() {} }; }
  },
  debug: {
    breakpoints: [
      { enabled: true, location: { uri: { fsPath: '/tmp/proj/src/a.js', scheme: 'file' }, range: { start: { line: 9 } } }, logMessage: 'valor = {x}', condition: 'x > 0' },
      { enabled: true, location: { uri: { fsPath: '/tmp/proj/src/a.js', scheme: 'file' }, range: { start: { line: 19 } } }, logMessage: 'time-start: db' },
      { enabled: true, location: { uri: { fsPath: '/tmp/proj/src/a.js', scheme: 'file' }, range: { start: { line: 29 } } }, logMessage: 'time-end: db' }
    ],
    onDidChangeBreakpoints: (cb) => { calls.onBreakpoints = cb; return disposable(); }
  },
  LanguageModelToolResult: class { constructor(parts) { this.parts = parts; } },
  LanguageModelTextPart: class { constructor(text) { this.text = text; } }
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscodeMock;
  return origLoad.apply(this, arguments);
};

const ext = require(extPath);
const context = {
  subscriptions: [],
  extensionPath: path.join(root, 'packages/extension'),
  extensionUri: { fsPath: path.join(root, 'packages/extension') },
  globalState: { get: (_k, d) => d, update: () => Promise.resolve() },
  environmentVariableCollection: {
    description: '',
    persistent: false,
    replace: (k, v) => calls.envReplace.push([k, v]),
    prepend: (k, v) => calls.envReplace.push(['prepend:' + k, v]),
    delete: () => {},
    clear: () => { calls.envClear++; }
  }
};

try {
  ext.activate(context);

  const expected = [
    'consoleLens.openViewer', 'consoleLens.clearLogs', 'consoleLens.toggleInline', 'consoleLens.toggleTerminalHook',
    'consoleLens.runCurrentFile', 'consoleLens.installHook', 'consoleLens.configureCodeRunner',
    'consoleLens.addLogpoint', 'consoleLens.removeLogpoint', 'consoleLens.listLogpoints', 'consoleLens.goToLatestError',
    'consoleLens.copyLineValue', 'consoleLens.searchLogs', 'consoleLens.toggleNetworkLogging', 'consoleLens.toggleAutoScroll',
    'consoleLens.showOutput', 'consoleLens.toggleCoverage', 'consoleLens.toggleFileCoverage', 'consoleLens.toggleUncovered',
    'consoleLens.clearCoverage', 'consoleLens.toggleLogHighlight', 'consoleLens.clearLogHighlights', 'consoleLens.toggleAutoShowOutput',
    'consoleLens.installCli', 'consoleLens.addAutoLog', 'consoleLens.removeAutoLog', 'consoleLens.editLogpoint',
    'consoleLens.removeLogpointById', 'consoleLens.toggleLogpoints', 'consoleLens.copyEntryValue',
    'consoleLens.filterViewerByFile', 'consoleLens.openViewerAtEntry', 'consoleLens.exportLogs',
    'consoleLens.copyShareSummary', 'consoleLens.showDiagnostics', 'consoleLens.openBrowserDebug', 'consoleLens.syncVscodeBreakpoints', 'consoleLens.copyEntryJson', 'consoleLens.statusMenu', 'consoleLens.compareRuns', 'consoleLens.exportBundle', 'consoleLens.exportHar', 'consoleLens.comparePreviousValue', 'consoleLens.selectProject', 'consoleLens.clearAllLogs'
  ];
  for (const c of expected) assert.ok(calls.commands.includes(c), c + ' registered');
  assert.ok(calls.commands.length >= expected.length, 'commands registered: ' + calls.commands.length);

  assert.ok(calls.envReplace.some(([k, v]) => k === 'CONSOLE_LENS' && v === '1'), 'CONSOLE_LENS injected');
  assert.ok(calls.envReplace.some(([k, v]) => k === 'NODE_OPTIONS' && v.includes('hook.cjs')), 'NODE_OPTIONS injected');
  assert.ok(calls.envReplace.some(([k, v]) => k === 'NODE_OPTIONS' && v.includes('--enable-source-maps')), 'source maps enabled in NODE_OPTIONS');
  assert.ok(calls.envReplace.some(([k, v]) => k === 'CONSOLE_LENS_CONFIG' && String(v).includes('ignoreFiles')), 'hook config injected');
  assert.ok(calls.envReplace.some(([k, v]) => k === 'CONSOLE_LENS_CDP' && String(v).length > 0), 'CDP env injected');
  assert.ok(context.subscriptions.length >= 5, 'subscriptions registered');

  assert.strictEqual(calls.lmTools.length, 6, 'six language model tools registered');
  assert.strictEqual(calls.codeLensProviders.length, 1, 'code lens provider registered');
  assert.strictEqual(calls.chatParticipants.length, 1, 'chat participant registered');
  assert.strictEqual(calls.chatParticipants[0].id, 'mlog.chat');

  const logsTool = calls.lmTools.find((t) => t.name === 'consoleLens_runtimeLogs');
  const r = await logsTool.def.invoke({ input: { limit: 5 } });
  assert.ok(r && r.parts && typeof r.parts[0].text === 'string' && r.parts[0].text.length > 0, 'lm tool returns a text answer');

  // VS Code breakpoints synced as logpoints (F9 > Log Message)
  const syncedFile = path.join(tmpHome, 'logpoints.json');
  assert.ok(fs.existsSync(syncedFile), 'logpoints.json written from VS Code breakpoints');
  const synced = JSON.parse(fs.readFileSync(syncedFile, 'utf8')).logpoints;
  const bpLog = synced.find((lp) => lp.line === 10 && lp.source === 'vscode');
  assert.ok(bpLog && bpLog.type === 'log' && bpLog.condition === 'x > 0', 'breakpoint logpoint synced with condition');
  // (copy icons are rendered in hover HTML)
  assert.ok(bpLog.expr.includes('"valor = "') && bpLog.expr.includes('(x)'), 'log message interpolated: ' + bpLog.expr);
  const pairStart = synced.find((lp) => lp.role === 'start' && lp.pair === 'db');
  const pairEnd = synced.find((lp) => lp.role === 'end' && lp.pair === 'db');
  assert.ok(pairStart && pairEnd && pairStart.type === 'time' && pairEnd.type === 'time', 'time-start/time-end breakpoints synced as pair');
  assert.ok(typeof calls.onBreakpoints === 'function', 'breakpoint change listener registered');

  // CodeLens provider smoke: empty doc should not throw
  const lenses = calls.codeLensProviders[0].provideCodeLenses({
    uri: { fsPath: path.join(root, 'examples/sample-app/app.js'), scheme: 'file' },
    getText: () => 'function greet(name) {\n  return name;\n}\n',
    lineCount: 3,
    lineAt: (i) => ({ text: ['function greet(name) {', '  return name;', '}'][i] || '' })
  });
  assert.ok(Array.isArray(lenses), 'code lens provider returns array');

  console.log(
    'PASS extension activation (commands:', calls.commands.length + ', env keys:', calls.envReplace.map((x) => x[0]).join(',') +
      ', lmTools:', calls.lmTools.length + ', codeLens:', lenses.length + ', chat:', calls.chatParticipants.length + ')'
  );
} finally {
  for (const d of context.subscriptions) {
    try { d && typeof d.dispose === 'function' && d.dispose(); } catch {}
  }
  ext.deactivate();
  try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch {}
}
process.exit(0);
