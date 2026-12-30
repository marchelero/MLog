# Auditoría de features — Console Lens vs documentación de Console Ninja

Fecha: 2026-12-30 (actualizada tras segunda iteración)
Leyenda: ✅ funcionando y probado · 🟡 parcial · ❌ no implementado

## Resultado de pruebas automáticas (`npm test`)
```
PASS runtime hook: 6 entries
PASS cli runner: 6 entries
PASS console.trace stack
PASS logpoints: 2 hits
PASS network logging: 2 requests
PASS mcp server: 10 tools (4 propias + 6 paridad)
PASS coverage data: 1 file(s)
PASS browser collector + vite plugin: 2 entries
PASS extension activation (commands: 23, env: NODE_V8_COVERAGE, lmTools: 6)
```

## Matriz

| Feature docs Console Ninja | Estado | Detalle en Console Lens |
|---|---|---|
| console.log inline + hover + viewer | ✅ | Args/callsite, decoración inline, hover Markdown, viewer. UI verificada por mock (no visual). |
| console.trace | ✅ | Stack limpio de frames del hook; inline `[trace]`; hover/viewer con stack. |
| console.time / timeEnd | ✅ | `timer label: X ms` en línea del timeEnd. |
| warn / info / debug | ✅ | Nivel y color del tema en inline + viewer. |
| Svelte `$inspect` | ❌ | No se transforma. |
| Network logging | ✅/🟡 | Node (`http/https/fetch`): método/URL/status/duración. Navegador (Vite plugin + browser-hook): fetch/XHR con request/response body truncado (4 KB), CORS/error, token local. Falta captura browser por CDP en sitios arbitrarios y WebSocket/SSE. |
| Vite plugin browser capture | ✅ | `packages/vite-plugin/console-lens-vite.cjs` + `packages/browser/browser-hook.js`; inyecta config+script en HTML; colector HTTP en hook Node escribe entradas `tool:'browser'` mapeando `/src/...` a archivo local. Probado end-to-end. |
| Hover actions (copy/show/highlight/diff/watch/filter) | 🟡 | Hover informativo; comandos `Copy Line Log Value`, `Toggle Log Highlight`, `Search Logs`, `Show Logs in Output Panel`. Faltan íconos de acción en hover y Watch Value. |
| Log viewer cronológico | ✅ | Webview con filtros (nivel, errores, network, logpoints, texto/archivo), árbol expand/collapse de args, breadcrumb al click, stacks, timestamp modes (hora/fecha/relativo/delta), auto-scroll. |
| Log viewer highlighting | ✅ | `Toggle Log Highlight at Cursor` / `Clear All Log Highlights`; badge `#N` con color en viewer ("Both console.log y logpoints"). |
| Log entry filtering file/line | 🟡 | Búsqueda de texto incluye archivo:línea; sin filtro estructurado file/line. |
| Log entry diff | ✅ | Selección de 2 entradas en viewer → diff side-by-side (JSON). |
| Date/time display modes | ✅ | Selector hora / fecha+hora / relativo al inicio / delta anterior. |
| Log Map / agrupar por ubicación | 🟡 | Toggle "agrupar" en viewer agrupa por archivo:línea con contador; no es una vista dedicada en tiempo real. |
| CLI prefix / PATH | ✅/🟡 | `console-lens-run -- cmd`; `Install CLI in PATH` crea `~/.console-lens/bin/{console-lens,console-lens-run}` y agrega al PATH de terminales. Falta modo `source console-lens` para sesión de shell. |
| logCaptureOptions | 🟡 | Límites fijos en hook (depth 6, 100 props/items, strings 10k); sin settings de resolveGetters/reducePolicy. |
| Logpoints | 🟡 | Propios (comandos + `logpoints.json` + inspector): log/trace/time funcionando y probados. No usa breakpoints VS Code F9/Shift+F9, falta function/class/React hooks y ⚡ gutter. |
| Tracepoints | ✅ | Valor + stack vía inspector, probados. |
| Timepoints | 🟡 | Mide Δt entre hits del mismo punto; no pares inicio/fin. |
| Code coverage | ✅/🟡 | `NODE_V8_COVERAGE` en terminales + parser V8 en extensión: marcadores `■` antes de línea (verde ejecutada, amarillo parcial, gris no ejecutada, rojo línea de error), Toggle File Code Coverage, Toggle Uncovered Regions (fondo), Clear Coverage. Probado JSON V8 generado/parseable; UI coverage por mock, no visual. |
| Output filtering | ✅ | Settings `consoleLens.filter.showErrors`, `.onlyLogpoints`, `.onlyOpenFiles` aplicados a inline/viewer/Output/LM/MCP-extension. Merge multi-tool ya ocurre al combinar entradas de todos los procesos del workspace. |
| Quick Search | ✅ | `Search Logs`: input → QuickPick con resultados; abrir código o ver todos en viewer filtrado. |
| Copilot / AI | 🟡 | 6 languageModelTools registradas (mock verde). Falta chat participant `@console-lens` e Investigate with AI. |
| MCP server | ✅ | 4 tools propias + 6 de paridad con nombres Console Lens (`console_lens_runtimeErrors/Logs/LogsByLocation/LogsAndErrors/ErrorByLocation/ErrorById`), probado handshake stdio. |
| Output panel tab | ✅ | Canal `Console Lens` con cabecera resumen y entradas; `Show Logs in Output Panel`. |
| Auto-show Output panel | ✅ | Setting `consoleLens.autoShowOutput` + comando `Toggle Auto Show Output Panel` (debounce 250ms). |
| Predictive logging | ❌ | No implementado. |
| Function / Class logpoints, React hooks | ❌ | No implementado. |
| Interactive Value Graphs | ❌ | No implementado (sí árbol colapsable y diff). |
| Troubleshooting status/trace/verbose | 🟡 | Status bar con contadores; sin diálogo de estado, trace.log ni verbose. |
| Multi-root select project | 🟡 | Filtra por workspace folders; falta comando de selección explícita. |
| Install bin to PATH | ✅ | `consoleLens.installBinToPath` + comando; wrappers en `~/.console-lens/bin`. |

## Segunda ola implementada (todas las mejoras pedidas)

| Feature | Estado |
|---|---|
| Auto-log por función con CodeLens | ✅ `autolog.ts` + `consoleLens.addAutoLog/removeAutoLog` |
| Source maps en logs | ✅ `sourcemaps.ts` en `LogStore.scan()` + `--enable-source-maps` |
| Logpoints con condición | ✅ `condition` en hook + `logpoints.ts` + `editLogpoint` |
| CodeLens para logpoints (editar/eliminar) | ✅ `registerCodeLenses` |
| Webpack / Next / Nuxt | ✅ `packages/webpack-plugin`, `packages/next-plugin`, `packages/nuxt-module` |
| Captura CDP Chrome/Edge | ✅ `setupCdpCapture()` en hook + `openBrowserDebug` |
| Hover actions | ✅ copiar valor / filtrar / viewer / editar logpoint |
| Filtros viewer por archivo/línea/sesión/última ejecución | ✅ `logViewer.ts` |
| Vista mapa de logs por archivo | ✅ `renderMap` |
| Export JSON/CSV + resumen compartible | ✅ `exportLogs`, `copyShareSummary` |
| Coverage en editor | ✅ `coverage.ts` (toggle/highlight/clear) |
| Chat participant / LM tools | ✅ `chat.ts` + 6 `consoleLens_*` |
| Docker/hosts/allowedHosts | ✅ `browserBindHost`, `browserPublicHost`, `allowedHosts` |
| Performance marks/measures | ✅ `setupPerformanceCapture` |
| `console.group/count/dirxml` | ✅ hook Node y browser hook |
| Límites y rotación de logs | ✅ `maxTextLength`, `maxStringLength`, `maxLogMB`, `ignoreFiles`, `ignoreLevels` |
| Diagnóstico integrado | ✅ `consoleLens.showDiagnostics` |
| Tests nuevos | ✅ `tests/features.mjs`, `tests/smoke.mjs`, `tests/extension-activate.mjs` |

## Tercera ola implementada y verificada

| Feature | Estado |
|---|---|
| Logpoints desde breakpoints VS Code (F9 + Log Message) | ✅ `vscodeBreakpoints.ts`, sync automático en `onDidChangeBreakpoints` |
| Timepoints por pares start/end | ✅ Node + CDP, `durationMs`, `pair`/`role`|
| Svelte `$inspect` | ✅ transform en Vite plugin + `CONSOLE_LENS_SVELTE_INSPECT` |
| WebSocket/SSE navegador | ✅ `browser-hook.js` (WebSocket, EventSource) |
| WebSocket/SSE Node | ✅ `setupWebSocketCapture` + SSE en `fetch` |
| CDP probado en vivo | ✅ `tests/cdp-live.mjs` con Chrome headless real (consola + error + red + logpoint) |

## Cuarta ola (roadmap extendido)

| Área | Implementado |
|---|---|
| OTel traceparent / traceId / spanId | ✅ hook + viewer badge/búsqueda |
| Rutas Express/Fastify/Nest (Express/Fastify req.route) | ✅ request enrichment |
| DB capture pg/mysql2/sqlite3/better-sqlite3 | ✅ `setupDbCapture` + `category:'db'` |
| `.mlog.json` + redacción configurable | ✅ extension + hook |
| Waterfall red/DB/requests | ✅ `renderWaterfall` en viewer |
| Chat AI `/investigate`, `/query`, NL | ✅ `chat.ts` |
| Suggest logpoints + error summary + CDP status | ✅ 3 comandos nuevos |
| `mlog check` CI + baseline + bundle HTML | ✅ `cli.cjs` + `tests/advanced.mjs` |
| ESM/Bun preload + reporters Jest/Vitest/Playwright | ✅ `hook.mjs`, setups |
| Benchmark + CI workflow | ✅ `scripts/benchmark.mjs`, `.github/workflows/ci.yml` |
| Pendientes menores | 🟡 snapshot DOM en errores browser, React component stack, virtualización real >1500 filas, captura instrumentada de Deno |

## Ola de auditoría 0.2.0 (implementada)

- Bugs: hook copiado por `installCli`, resolución de hook en CLI, helpers vitest/playwright, snapshot DOM y componentStack implementados.
- Limpieza: setting muerto eliminado, comandos secundarios ocultos de la paleta, MCP legacy marcado como alias.
- Rendimiento: hook lazy para CLIs globales, buffer de escritura, viewer con paginación/caché/debounce, decoraciones con debounce, CDP opt-in.
- Seguridad: permisos 700/600, redacción de headers/URLs sensibles, CORS restringido, `browserUrlToLocal` confinado al proyecto.
- CI/entrega: `typecheck` en CI, `npm ci`, tests unitarios, CLI `install/update/uninstall`, versión 0.2.0, README reestructurado + CHANGELOG.
- Source maps en stacks de navegador.
