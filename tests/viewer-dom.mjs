// DOM test for the Log Viewer webview + hover decorations using jsdom and a mocked vscode API.
import Module from 'module';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as assert from 'assert';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extPath = path.join(root, 'packages/extension/dist/extension.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mlog-dom-'));
const projectDir = path.join(tmp, 'proj');
const home = path.join(tmp, 'home');
fs.mkdirSync(path.join(home, 'projects'), { recursive: true });
fs.mkdirSync(projectDir, { recursive: true });
process.env.MLOG_HOME = home;
const projectId = (await import('crypto')).createHash('sha1').update(path.resolve(projectDir)).digest('hex').slice(0, 16);
const now = Date.now();
const entries = [
  {
    v: 1, ts: now - 500000, project: projectDir, pid: 111, sessionId: 'old1', kind: 'log', level: 'log',
    text: 'log viejo', args: ['log viejo'], file: path.join(projectDir, 'app.js'), line: 1, column: 1
  },
  {
    v: 1, ts: now, project: projectDir, pid: 222, sessionId: 'new1', kind: 'log', level: 'log',
    text: 'Post #1 recibido: {userId: 1, id: 1, title: \'sunt\', body: \'quia\'}',
    args: [
      'Post #1 recibido:',
      { t: 'object', props: { userId: 1, id: 1, title: 'sunt', body: 'quia' } }
    ],
    file: path.join(projectDir, 'app.js'), line: 2, column: 1
  },
  {
    v: 1, ts: now + 1, project: projectDir, pid: 222, sessionId: 'new1', kind: 'log', level: 'log',
    text: 'Hola mundo {n: 1, arr: [true, null]}',
    args: ['Hola', 'mundo', { t: 'object', props: { n: 1, arr: { t: 'array', length: 2, items: [true, null], truncated: false } } }],
    file: path.join(projectDir, 'app.js'), line: 3, column: 1
  },
  {
    v: 1, ts: now + 2, project: projectDir, pid: 222, sessionId: 'new1', kind: 'log', level: 'info', category: 'network',
    text: 'HTTP POST http://api.local/users 201 42.5ms',
    args: ['HTTP POST http://api.local/users 201 42.5ms'],
    network: { method: 'POST', url: 'http://api.local/users', status: 201, statusText: 'Created', durationMs: 42.5,
      requestHeaders: { 'content-type': 'application/json' }, requestBody: '{"name":"ana"}',
      responseHeaders: { 'content-type': 'application/json' }, responseBody: '{"id":7,"ok":true}' },
    file: path.join(projectDir, 'app.js'), line: 5, column: 1
  },
  {
    v: 1, ts: now + 3, project: projectDir, pid: 222, sessionId: 'new1', kind: 'error', level: 'error',
    text: 'Error: boom', message: 'Error: boom', stack: 'Error: boom\\n    at app.js:3:1',
    args: [{ t: 'error', name: 'Error', message: 'boom', stack: 'Error: boom' }],
    file: path.join(projectDir, 'app.js'), line: 4, column: 1
  }
];
fs.writeFileSync(path.join(home, 'projects', projectId + '.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n');

const calls = { commands: new Map(), envReplace: [], lmTools: [], codeLens: [], chat: [] };
const disposable = () => ({ dispose() {} });
class EventEmitter {
  constructor() { this._listeners = []; this.event = (fn) => { this._listeners.push(fn); return { dispose: () => { this._listeners = this._listeners.filter((l) => l !== fn); } }; }; }
  fire(v) { for (const l of [...this._listeners]) { try { l(v); } catch (e) { console.error('EventEmitter listener error', e); } } }
  dispose() { this._listeners = []; }
}
class Disposable { constructor(fn) { this._fn = fn; } dispose() { try { this._fn && this._fn(); } catch {} } }
class CodeLens { constructor(r, c) { this.range = r; this.command = c; } }

let capturedHtml = '';
let webviewMsgHandler = null;
const panel = {
  webview: {
    set html(v) { capturedHtml = v; },
    get html() { return capturedHtml; },
    onDidReceiveMessage(cb) { webviewMsgHandler = cb; return disposable(); },
    postMessage(msg) { pendingWebviewMessages.push(msg); return Promise.resolve(true); },
    cspSource: 'vscode-webview:',
    asWebviewUri: (u) => u
  },
  onDidDispose: () => disposable(),
  reveal() {},
  dispose() {}
};
const pendingWebviewMessages = [];
const capturedDecorations = [];
const editor = {
  document: { uri: { scheme: 'file', fsPath: path.join(projectDir, 'app.js') }, lineCount: 5, lineAt: (i) => ({ text: ['console.log("log viejo");', 'console.log("Post #1 recibido:", post);', 'console.log("Hola", "mundo", { n: 1 });', 'console.error(new Error("boom"));', 'fetch("/users", { method: "POST" });'][i] || '' }) },
  setDecorations(type, opts) { capturedDecorations.push({ type, opts }); }
};
const configValues = {
  'mlog.logColor': '#4FC3F7',
  'mlog.recentHighlightSeconds': 180,
  'mlog.dimOldLogs': true,
  'mlog.showInlineDecorations': true,
  'mlog.autoInjectTerminalEnv': true,
  'mlog.vscodeBreakpointsAsLogpoints': false,
  'mlog.captureNetwork': true,
  'mlog.coverageEnabled': true
};
const vscodeMock = {
  EventEmitter, Disposable, CodeLens,
  WorkspaceEdit: class { insert() {} replace() {} delete() {} },
  StatusBarAlignment: { Right: 2 }, ConfigurationTarget: { Global: 1, Workspace: 2 },
  ViewColumn: { One: 1, Beside: -2 }, TextEditorRevealType: { InCenter: 2 }, DecorationRangeBehavior: { ClosedClosed: 1 },
  ThemeColor: class { constructor(id) { this.id = id; } },
  MarkdownString: class { constructor(v) { this.value = v || ''; this.isTrusted = false; this.supportHtml = false; } appendMarkdown(s) { this.value += s; return this; } appendText(s) { this.value += s; return this; } appendCodeblock(s, lang) { this.value += '```' + (lang || '') + '\n' + s + '\n```'; return this; } },
  Uri: { file: (p) => ({ fsPath: p, scheme: 'file' }), parse: (p) => ({ fsPath: p, scheme: 'file' }) },
  Position: class { constructor(l, c) { this.line = l; this.character = c; } },
  Range: class { constructor(a, b) { this.start = a; this.end = b; } },
  Selection: class { constructor(a, b) { this.start = a; this.end = b; } },
  window: {
    activeTextEditor: undefined,
    visibleTextEditors: [editor],
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {}, text: '', tooltip: '', command: '' }),
    onDidChangeVisibleTextEditors: () => disposable(),
    showInformationMessage: () => Promise.resolve(undefined),
    showWarningMessage: () => Promise.resolve(undefined),
    showErrorMessage: () => Promise.resolve(undefined),
    showTextDocument: () => Promise.resolve(),
    showInputBox: () => Promise.resolve(undefined), showQuickPick: () => Promise.resolve(undefined), showSaveDialog: () => Promise.resolve(undefined),
    createTextEditorDecorationType: (opts) => { const t = { opts, dispose() {} }; return t; },
    createOutputChannel: (name) => ({ name, appendLine() {}, append() {}, clear() {}, show() {}, dispose() {} }),
    createTerminal: () => ({ show() {}, sendText() {}, dispose() {} }),
    createWebviewPanel: () => panel
  },
  languages: { registerCodeLensProvider: (_s, p) => { calls.codeLens.push(p); return disposable(); } },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: projectDir } }],
    onDidChangeTextDocument: () => disposable(),
    onDidChangeConfiguration: () => disposable(),
    getConfiguration: (section) => ({
      get: (k, d) => {
        const full = section ? section + '.' + k : k;
        if (full in configValues) return configValues[full];
        if (k === 'logColor') return '#4FC3F7';
        if (k === 'recentHighlightSeconds') return 180;
        if (k === 'dimOldLogs') return true;
        if (k === 'viewerAutoScroll') return false;
        return d;
      },
      update: () => Promise.resolve()
    }),
    openTextDocument: () => Promise.resolve({ getText: () => '', lineCount: 0 })
  },
  commands: {
    registerCommand: (n, fn) => { calls.commands.set(n, fn); return disposable(); },
    executeCommand: () => Promise.resolve()
  },
  env: { clipboard: { writeText: () => Promise.resolve() } },
  extensions: { getExtension: () => undefined },
  lm: { registerTool: (n, d) => { calls.lmTools.push({ n, d }); return disposable(); } },
  chat: { createChatParticipant: (id, h) => { calls.chat.push({ id, h }); return disposable(); } },
  debug: { breakpoints: [], onDidChangeBreakpoints: () => disposable() },
  LanguageModelToolResult: class { constructor(p) { this.parts = p; } },
  LanguageModelTextPart: class { constructor(t) { this.text = t; } }
};
const origLoad = Module._load;
Module._load = function (request) {
  if (request === 'vscode') return vscodeMock;
  return origLoad.apply(this, arguments);
};
const ext = require(extPath);
const context = {
  subscriptions: [], extensionPath: path.join(root, 'packages/extension'), extensionUri: { fsPath: path.join(root, 'packages/extension') },
  globalState: { get: (_k, d) => d, update: () => Promise.resolve() },
  environmentVariableCollection: { description: '', persistent: false, replace() {}, prepend() {}, delete() {}, clear() {} }
};
try {
  ext.activate(context);
  // wait for LogStore scan (fs.watch/poll)
  await new Promise((r) => setTimeout(r, 1200));
  // open viewer
  await calls.commands.get('mlog.openViewer')();
  assert.ok(capturedHtml.includes('id="list"'), 'webview html generated');

  const jsErrors = [];
  let dom;
  dom = new JSDOM(capturedHtml, {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (webviewMsgHandler) webviewMsgHandler(m); }, setState() {}, getState() {} });
      window.addEventListener('error', (ev) => jsErrors.push(ev.error ? ev.error.stack : ev.message));
    }
  });
  for (const m of pendingWebviewMessages.splice(0)) {
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: m }));
  }
  await new Promise((r) => setTimeout(r, 200));
  const doc = dom.window.document;
  const rows = doc.querySelectorAll('#list .row');
  if (jsErrors.length) throw new Error('viewer JS errors: ' + jsErrors.join('; '));
  assert.ok(rows.length >= 5, 'all entries rendered, got ' + rows.length);
  const recentLog = doc.querySelector('#list .row.recent-log');
  assert.ok(recentLog, 'recent log row has recent-log class');
  const oldRow = doc.querySelector('#list .row.old');
  assert.ok(oldRow && oldRow.textContent.includes('log viejo'), 'old entry dimmed');
  const netBox = doc.querySelector('#list .net-box');
  assert.ok(netBox && netBox.textContent.includes('📡 Endpoint: POST http://api.local/users 201'), 'viewer network endpoint details present');
  assert.strictEqual(netBox.open, false, 'network endpoint collapsed by default');
  assert.ok([...doc.querySelectorAll('#list button')].some((b) => /cURL/i.test(b.textContent || '')), 'copy cURL button present for network entries');
  assert.ok(netBox.textContent.includes('"name": "ana"') && netBox.textContent.includes('"id": 7'), 'viewer shows request/response bodies');
  const lvlNet = doc.querySelector('#list .lvl');
  assert.ok(Array.from(doc.querySelectorAll('#list .lvl')).some((el) => el.textContent.includes('📡 net')), 'viewer antenna icon on network level');
  const jsonPre = doc.querySelector('#list .json-box pre.json-pretty');
  assert.ok(jsonPre && jsonPre.textContent.includes('"userId": 1'), 'formatted JSON block present: ' + (jsonPre && jsonPre.textContent.slice(0, 120)));
  assert.ok(jsonPre.textContent.includes('\n  "id": 1'), 'JSON pretty indented');

  // Hover decorations check
  const allOpts = capturedDecorations.flatMap((d) => d.opts || []);
  const hovers = allOpts.filter((o) => o.hoverMessage).map((o) => o.hoverMessage.value);
  const hoverJson = hovers.find((h) => h.includes('"userId"') && h.includes('1'));
  assert.ok(hoverJson, 'hover includes JSON for object log; hovers=' + JSON.stringify(hovers).slice(0, 400));
  assert.ok(hoverJson.includes('```json'), 'hover JSON uses colored json code block: ' + hoverJson.slice(0, 300));
  assert.ok(hoverJson.includes('color:#4FC3F7'), 'hover log text celeste');
  const netHover = hovers.find((h) => h.includes('📡') && h.includes('api.local') && h.includes('Request body'));
  assert.ok(netHover && netHover.includes('Created') && netHover.includes('"id": 7'), 'network hover shows status/body: ' + JSON.stringify(hovers).slice(0, 700));
  assert.ok(netHover.includes('mlog.copyCurl'), 'hover network offers copy cURL action');
  const inlineTexts = allOpts.filter((o) => o.renderOptions && o.renderOptions.after).map((o) => String(o.renderOptions.after.contentText || ''));
  assert.ok(inlineTexts.some((t) => t.includes('📡') && t.includes('POST') && t.includes('201')), 'inline antenna icon + endpoint: ' + JSON.stringify(inlineTexts));
  const inlineColors = allOpts.filter((o) => o.renderOptions && o.renderOptions.after).map((o) => o.renderOptions.after.color);
  assert.ok(inlineColors.some((c) => String(c).startsWith('#4FC3F7')), 'recent inline decoration celeste: ' + JSON.stringify(inlineColors));
  assert.ok(hoverJson.split('\n').length >= 4, 'hover JSON multiline');
  // "Ver esta entrada en el viewer": must scroll/reveal the exact entry row after entries arrive
  await calls.commands.get('mlog.openViewerAtEntry')(entries[2].ts);
  await new Promise((r) => setTimeout(r, 250));
  for (const m of pendingWebviewMessages.splice(0)) {
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: m }));
  }
  await new Promise((r) => setTimeout(r, 100));
  const focused = dom.window.document.querySelector('#list .row.focus-row');
  assert.ok(focused, 'target entry row gets focus-row class');
  assert.strictEqual(focused.dataset.ts, String(entries[2].ts), 'focus-row is the exact requested entry');
  assert.ok(focused.textContent.includes('Hola mundo'), 'focused entry contains expected text');

  console.log('PASS viewer DOM + hover decorations (rows=' + rows.length + ', reveal exact entry OK, hover celeste/json OK)');
  dom.window.close();
} finally {
  for (const d of context.subscriptions) { try { d && d.dispose && d.dispose(); } catch {} }
  try { ext.deactivate(); } catch {}
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}
process.exit(0);
