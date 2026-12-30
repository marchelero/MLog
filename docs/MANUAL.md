# Manual de MLog

## Instalación rápida
1. `mlog install` (copia CLI+hook a `~/.mlog/bin`, instala el VSIX con `code --install-extension`).
2. Recarga VS Code/Antigravity; abre una terminal integrada y ejecuta `node app.js` o `npm run dev`.
3. Abre **MLog: Open Log Viewer** desde la paleta o clic en la barra de estado.

## Comandos principales
- `mlog tail [--follow] [--project] [--level] [--file] [--request] [--lines N]` — ver logs en terminal (colores).
- `mlog check [--project] [--since 10m] [--baseline file] [--update-baseline file] [--patterns "a,b"] [--bundle out.html] [--json]` — CI, falla por errores nuevos/patrones.
- `mlog watch [--project] [--interval 500] [--check]` — streaming en vivo.
- `mlog explain [--project]` — explicación LLM opcional (`MLOG_AI_ENDPOINT`, `MLOG_AI_KEY`, `MLOG_AI_MODEL`).
- `mlog doctor` — diagnóstico de entorno/instalación.
- `mlog install|update|uninstall [--extension] [--vsix]`.
- `mlog run -- node app.js` — inyecta el hook en cualquier comando.

## Configuración por proyecto `.mlog.json`
```json
{
  "redact": true,
  "redactPaths": ["$.network.requestBody.password"],
  "ignoreFiles": ["dist/.*"],
  "ignoreLevels": ["debug"],
  "sampleRate": 1,
  "maxPerSecond": 200,
  "retentionDays": 7,
  "captureDb": true,
  "otlpEndpoint": "http://localhost:4318",
  "alertRules": ["Unhandled", "ECONNREFUSED"],
  "profiles": {
    "staging": { "sampleRate": 0.5, "otlpEndpoint": "https://otel.staging/v1/logs" }
  }
}
```
Selecciona perfil con `MLOG_PROFILE=staging` o `NODE_ENV=staging`.

## Settings `mlog.*` (VS Code)
Los antiguos `mlog.*` se migran automáticamente a `mlog.*` la primera vez y siguen funcionando como fallback. Principales:
- `mlog.logColor` (#4FC3F7), `mlog.recentHighlightSeconds` (180), `mlog.dimOldLogs`.
- `mlog.captureNetwork`, `mlog.captureDb`, `mlog.requestCorrelation`, `mlog.cdpAutoDetect` (false), `mlog.cdpPort`.
- `mlog.ignoreFiles`, `mlog.ignoreLevels`, `mlog.sampleRate`, `mlog.maxPerSecond`, `mlog.retentionDays`.
- `mlog.redact`, `mlog.redactEmails`, `mlog.browserBindHost`, `mlog.browserPublicHost`, `mlog.allowedHosts`.
- `mlog.aiEndpoint`, `mlog.aiKey`, `mlog.aiModel`, `mlog.otlpEndpoint`.

## Visor
- Filtros nivel/texto/archivo/líneas/request/sesión/último run; búsqueda incluye traceId, route, category.
- Vistas: lista, mapa por archivo, waterfall red/DB/requests.
- Cada entrada: árbol de objetos, JSON formateado, Copiar valor/JSON, diff con anterior, screenshot/snapshot DOM/component stack en errores de navegador.
- Exportar logs/bundle/HAR, comparar runs, replay, highlights, dedupe.

## Logpoints y breakpoints
- F9 → Add Conditional Breakpoint → **Log Message**: `x = {x}`, `trace: ...`, `time: ...`, `time-start: name` / `time-end: name`, `assert: expr`.
- CodeLens auto-log por función; comandos `MLog: Add Logpoint at Cursor`, `List/Edit/Remove Logpoint`.
- Soporta inspector Node y CDP navegador.

## Integraciones
- Navegador: Vite/Webpack/Next/Nuxt plugins + browser hook + CDP (`MLOG_CDP`).
- DB: pg, mysql2, sqlite3, better-sqlite3, redis/ioredis, mongoose, knex. APIs: GraphQL, gRPC.
- MCP: 12 tools (`mlog_*`) incluyendo `mlog_query` y `mlog_explain_error`.
- OpenCode: plugin + MCP config.
