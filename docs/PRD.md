# PRD — MLog (alternativa propia a la herramienta original)

## Contexto
la herramienta original 1.0.552 (WallabyJs) exige suscripción paga y quedó bloqueado en Antigravity/VS Code.
Se reimplementa desde cero (clean-room) una versión propia: **MLog**, usando como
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
   - Escribe JSONL en `~/.mlog/projects/<projectId>.jsonl` y registra el proceso en
     `~/.mlog/hostRegister.json`.
   - Variables: `MLOG_HOME`, `MLOG_LOG`, `MLOG_PROJECT`, `MLOG_TOOL`.
2. **CLI runner** (`packages/runtime/cli.cjs`): `mlog-run -- node app.js` inyecta el hook.
3. **Extensión VS Code-compatible** (`packages/extension`, válida para VS Code, Antigravity IDE, Cursor)
   - Decoraciones inline en la línea del `console.*`.
   - Webview "MLog: Log Viewer" con filtros, limpieza y auto-refresh.
   - Comandos: abrir viewer, limpiar, activar/desactivar inline, alternar captura en terminales, ejecutar archivo actual.
   - Inyección de `NODE_OPTIONS`/`MLOG` en terminal integrada vía EnvironmentVariableCollection.
4. **Servidor MCP** (`packages/mcp`): tools `mlog_logs`, `mlog_errors`,
   `mlog_projects`, `mlog_clear` para OpenCode / Antigravity MCP / cualquier cliente MCP.
5. **Empaquetado**: VSIX instalable y configuración documentada para OpenCode.

## Fuera de alcance MVP (roadmap)
Browser/CDP, instrumentación de bundlers (Vite/Webpack/Next), coverage/logpoints, auto-log.
