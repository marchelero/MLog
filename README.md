# MLog — runtime logs, errors & network para tu editor, terminal y agentes IA

Alternativa clean-room a Console Ninja: captura `console.*`, errores, red, SQL, WebSockets/SSE y navegador; los muestra inline, en un Log Viewer, en la terminal (CLI) y vía MCP/OpenCode.

Repositorio: https://github.com/marchelero/MLog

## Inicio rápido

```bash
npm install
npm run typecheck      # tsc (MCP + extensión)
npm run build          # hook + extensión + MCP bundle
npm test               # smoke, features, advanced, extensión, viewer DOM, unit, CDP live
npm run package        # dist/mlog-0.2.0.vsix
```

Instalar en el editor:

```bash
# VS Code
code --install-extension dist/mlog-0.2.0.vsix --force
# Antigravity / Antigravity IDE: copiar packages/extension/{package.json,README.md,LICENSE,dist}
# a ~/.antigravity-ide/extensions/local.mlog-0.2.0 (y ~/.antigravity/extensions/local.mlog-0.2.0)

# Instalador CLI (copia binarios a ~/.console-lens/bin y opcionalmente instala VSIX)
node packages/runtime/cli.cjs install --editor code
node packages/runtime/cli.cjs update
node packages/runtime/cli.cjs uninstall --extension
```

Uso diario:
1. Abre una terminal integrada (MLog inyecta `NODE_OPTIONS=--require hook.cjs --enable-source-maps`) y ejecuta tu app: `node app.js`, `npm run dev`, Vite/Next/Nuxt/Webpack.
2. Comandos: **MLog: Open Log Viewer**, **MLog: Run Current File**, **MLog: Add Logpoint at Cursor**, **MLog: Suggest Logpoints**, **MLog: Error Summary**, **MLog: Browser CDP Status**, **MLog: Show Diagnostics**, **MLog: Compare Runs**, **MLog: Export Bundle** (el resto de comandos están en la Command Palette solo si los buscas por ID o vía keybinding).
3. CLI en cualquier terminal: `node packages/runtime/cli.cjs tail -f`, `... check --baseline baseline.json --bundle report.html`.
4. OpenCode / agentes: MCP server `packages/mcp/dist/server.cjs` (en `~/.config/opencode/console-lens/server.cjs`), tools `console_lens_runtime*`, `console_lens_query`, `console_lens_explain_error` (legacy `console_lens_logs/errors` como alias).

## Configuración del proyecto (`.mlog.json`)

Versionable en la raíz del workspace:

```json
{
  "redact": true,
  "redactEmails": true,
  "redactPatterns": [{ "regex": "sk-[A-Za-z0-9]+", "flags": "g", "replacement": "[REDACTED]" }],
  "redactKeys": ["internalId"],
  "ignoreFiles": ["node_modules", "dist"],
  "ignoreLevels": ["debug"],
  "sampleRate": 1,
  "maxPerSecond": 0,
  "captureDb": true,
  "alertRules": [{ "pattern": "ERROR|panic", "level": "error" }]
}
```

Variables de entorno soportadas por el hook: `MLOG_HOME`/`CONSOLE_LENS_HOME`, `MLOG_PROJECT`, `MLOG_TOOL`, `MLOG_LOG`, `MLOG_CONFIG`, `MLOG_CDP` (opt-in), `MLOG_DISABLED`, además de `CONSOLE_LENS_*` por compatibilidad.

## Estructura

```
packages/runtime/    hook.cjs (runtime), cli.cjs (run/tail/check/install/update/uninstall), hook.mjs, helpers jest/vitest/playwright
packages/extension/  extensión VS Code compatible (Antigravity, Cursor, etc.)
packages/mcp/        servidor MCP (12 tools, alias incluidos)
packages/browser/    browser-hook.js (console, errores + snapshot DOM/componentStack, fetch/XHR/WS/SSE)
packages/vite-plugin/ webpack-plugin/ next-plugin/ nuxt-module/
packages/opencode-plugin/
tests/               smoke, features, advanced, extension-activate, viewer-dom, unit, cdp-live
docs/                PRD, auditoría, guía completa (README-COMPLETO.md), informes de ingeniería inversa
```

Ver [CHANGELOG.md](CHANGELOG.md), [docs/README-COMPLETO.md](docs/README-COMPLETO.md) y [docs/re/AUDITORIA-FEATURES.md](docs/re/AUDITORIA-FEATURES.md).
