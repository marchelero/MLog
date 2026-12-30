# PRD — Console Lens (alternativa propia a Console Ninja)

## Contexto
Console Ninja 1.0.552 (WallabyJs) exige suscripción paga y quedó bloqueado en Antigravity/VS Code.
Se reimplementa desde cero (clean-room) una versión propia: **Console Lens**, usando como
referencia de diseño la ingeniería inversa documentada en `docs/re/`.

## Objetivo
Ver logs/errores de runtime de una app Node (y próximamente navegador) inline en el editor y en
OpenCode, sin licencias ni dependencias del producto original.

## Alcance MVP
1. **Runtime hook** (`packages/runtime/hook.cjs`, cero dependencias)
   - Se activa con `NODE_OPTIONS="--require /ruta/hook.cjs"`.
   - Envuelve `console.log/info/warn/error/debug/trace/dir/table/time/timeEnd/assert`.
   - Captura callsite (archivo/línea/columna), serializa argumentos con límites seguros.
   - Registra `uncaughtExceptionMonitor` (errores no capturados).
   - Escribe JSONL en `~/.console-lens/projects/<projectId>.jsonl` y registra el proceso en
     `~/.console-lens/hostRegister.json`.
   - Variables: `CONSOLE_LENS_HOME`, `CONSOLE_LENS_LOG`, `CONSOLE_LENS_PROJECT`, `CONSOLE_LENS_TOOL`.
2. **CLI runner** (`packages/runtime/cli.cjs`): `console-lens-run -- node app.js` inyecta el hook.
3. **Extensión VS Code-compatible** (`packages/extension`, válida para VS Code, Antigravity IDE, Cursor)
   - Decoraciones inline en la línea del `console.*`.
   - Webview "Console Lens: Log Viewer" con filtros, limpieza y auto-refresh.
   - Comandos: abrir viewer, limpiar, activar/desactivar inline, alternar captura en terminales, ejecutar archivo actual.
   - Inyección de `NODE_OPTIONS`/`CONSOLE_LENS` en terminal integrada vía EnvironmentVariableCollection.
4. **Servidor MCP** (`packages/mcp`): tools `console_lens_logs`, `console_lens_errors`,
   `console_lens_projects`, `console_lens_clear` para OpenCode / Antigravity MCP / cualquier cliente MCP.
5. **Empaquetado**: VSIX instalable y configuración documentada para OpenCode.

## Fuera de alcance MVP (roadmap)
Browser/CDP, instrumentación de bundlers (Vite/Webpack/Next), coverage/logpoints, auto-log.
