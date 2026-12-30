# Changelog — MLog

## 0.2.0 (2026-12-30)
### Seguridad
- Permisos `700` en directorios de datos y `600` en logs/estado (`~/.console-lens`).
- Redacción ampliada: headers sensibles (`x-api-key`, `x-auth-token`, `proxy-authorization`, `x-session-id`, etc.) y tokens en query strings (`?token=`, `?api_key=`, ...).
- Collector del navegador: CORS restringido a orígenes locales o `allowedHosts` configurados (sin `*` por defecto para orígenes remotos).
- `browserUrlToLocal` restringido a rutas dentro del proyecto (sin `file://` arbitrario).
- CDP ahora es **opt-in** (`consoleLens.cdpAutoDetect` default `false`).
- Hook con activación perezosa: scripts globales fuera del proyecto (p. ej. `ng` en node_modules) ya no se instrumentan.

### Rendimiento
- `writeEntry` bufferizado (cola + flush cada 40ms, inmediato en errores, flush en `exit`).
- Log Viewer: paginación (300/500/1000/todas), caché de JSON por entrada, debounce en filtros.
- Decoraciones: debounce en refresh por cambios.
- Hook: soporte de aliases `MLOG_HOME`, `MLOG_PROJECT`, `MLOG_TOOL`, `MLOG_CONFIG`, `MLOG_CDP`, `MLOG_DISABLED`.

### Correcciones
- `installCli` copia `hook.cjs` junto a `cli.cjs`; wrappers `mlog`, `mlog-run`, `console-lens`, `console-lens-run` funcionan.
- `cli.cjs` busca el hook en `__dirname`, carpeta padre, `~/.console-lens` y `~/.mlog`.
- `vitest-setup.mjs` importa `expect`; `playwright-setup.cjs` ya no falla si falta `@playwright/test` (peer opcional).

### Nuevas features
- Snapshot DOM y React `componentStack` en errores de navegador (browser hook + collector + visor).
- Source maps aplicados también a stacks de navegador con archivos locales.
- CLI instalador: `mlog install [--vsix]`, `mlog update`, `mlog uninstall [--extension]`.
- CI ejecuta `npm run typecheck` y `npm ci`.
- `npm test` incluye `tests/unit.mjs` (seguridad, aliases, permisos, lazy, metadata).

### Limpieza
- Setting muerto `consoleLens.autoLogReturns` eliminado.
- Comandos secundarios ocultos de la Command Palette (siguen disponibles vía keybindings/API/status menu).
- MCP tools legacy marcados como alias; se recomienda `console_lens_runtime*`, `console_lens_query`, `console_lens_explain_error`.

## 0.1.0
- Versión inicial: hook runtime, extensión VS Code/Antigravity, MCP, plugins Vite/Webpack/Next/Nuxt, captura de red/DB/OTel/WS/SSE/CDP, logpoints, coverage, chat/LM tools, endpoints 📡 con request/response.
