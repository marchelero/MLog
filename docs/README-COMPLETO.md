# MLog — versión propia (clean-room) de Console Ninja

Ingeniería inversa de Console Ninja 1.0.552 (Antigravity IDE / VS Code) + implementación propia
sin licencia ni dependencias del original.

- Informe de ingeniería inversa: [`docs/re/INFORME-INGENIERIA-INVERSA.md`](docs/re/INFORME-INGENIERIA-INVERSA.md)
- Evidencia REA: [`docs/re/EVIDENCIA-REA.md`](docs/re/EVIDENCIA-REA.md)
- PRD: [`docs/PRD.md`](docs/PRD.md)
- Evidencia de deobfuscación: local en `evidence/` (no se versiona en el repo público por contener bundles de terceros).

## Estructura

```
packages/runtime/    hook.cjs (cero deps) + cli.cjs (console-lens-run)
packages/extension/  extensión VS Code-compatible (VS Code, Antigravity IDE, Cursor…)
packages/mcp/        servidor MCP (stdio) para OpenCode y otros clientes
tests/smoke.mjs      pruebas end-to-end (hook, CLI, MCP)
dist/                VSIX empaquetado
```

## Ejemplos
Más ejemplos en [`docs/EJEMPLOS.md`](docs/EJEMPLOS.md):
- `examples/api-consumer/app.js` — consume `https://jsonplaceholder.typicode.com` con GET (logs, `console.table`, `[network]` 200/404/fallo, `timeEnd`).
- `examples/objects-showcase/app.js` — objetos profundos, `Map`, `Set`, circular, `console.trace`, `console.assert`.
- `examples/errors-demo/app.js` — error controlado + error no capturado.
- `examples/sample-app/app.js` — básico.

```bash
node packages/runtime/cli.cjs --project examples/api-consumer -- node examples/api-consumer/app.js
```

## Build

```bash
npm install
npm run build      # extensión + hook + mcp bundle
npm test           # smoke tests
npm run package    # genera dist/console-lens-0.1.0.vsix
```

## 1. Editor (VS Code / Antigravity IDE / Cursor)

Instalar el VSIX:

```bash
# VS Code
code --install-extension dist/console-lens-0.1.0.vsix
# Antigravity IDE (ajusta el binario si tu CLI tiene otro nombre)
antigravity --install-extension dist/console-lens-0.1.0.vsix
```

O copiar `packages/extension` a `~/.vscode/extensions/local.console-lens-0.1.0` /
`~/.antigravity-ide/extensions/local.console-lens-0.1.0` y reiniciar el editor.

Luego:
- Abre una terminal integrada y ejecuta tu app con `node` / `npm run dev`; el hook se inyecta
  automáticamente (`NODE_OPTIONS=--require .../dist/hook.cjs`, config `consoleLens.autoInjectTerminalEnv`).
- Comando **MLog: Open Log Viewer** para ver/filtrar logs y errores.
- Los logs también aparecen inline al final de la línea del `console.*`.

Para terminales externas: `NODE_OPTIONS="--require /ruta/console-lens-clone/packages/extension/dist/hook.cjs" node app.js`
o `node packages/runtime/cli.cjs -- node app.js`.

## 2. OpenCode (MCP)

Registrar el servidor MCP en `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "mcp": {
    "servers": {
      "console-lens": {
        "type": "local",
        "command": ["node", "/home/marcelo/dev/console-ninja-clone/packages/mcp/dist/server.cjs"],
        "environment": { "CONSOLE_LENS_HOME": "/home/marcelo/.console-lens" },
        "timeout": { "startup": 30000, "catalog": 30000 }
      }
    }
  }
}
```

Tools disponibles en OpenCode:
- `console_lens_projects` — proyectos con logs y procesos activos
- `console_lens_logs` — logs filtrables por proyecto/archivo/nivel/texto/tiempo
- `console_lens_errors` — errores con stack trace
- `console_lens_clear` — limpiar logs (requiere `confirm: true`)

Para capturar logs desde apps lanzadas dentro de OpenCode:
`NODE_OPTIONS="--require /home/marcelo/dev/console-ninja-clone/packages/runtime/hook.cjs" node app.js`
o `node packages/runtime/cli.cjs -- node app.js`.

## Variables de entorno del runtime

| Variable | Uso |
|---|---|
| `CONSOLE_LENS_HOME` | directorio de datos (default `~/.console-lens`) |
| `CONSOLE_LENS_LOG` | archivo JSONL explícito |
| `CONSOLE_LENS_PROJECT` | ruta/label del proyecto (default `cwd`) |
| `CONSOLE_LENS_TOOL` | label de herramienta (default `node`) |
| `CONSOLE_LENS_DISABLED=1` | desactiva la captura |
| `CONSOLE_LENS_NO_REGISTER=1` | no escribe `hostRegister.json` |

## Features adicionales (iteración 2)
- **Coverage**: `NODE_V8_COVERAGE` automático en terminales; comandos `Toggle Coverage Collection`, `Toggle File Code Coverage`, `Toggle Uncovered Code Regions`, `Clear Coverage`; marcadores `■` verde/amarillo/gris/rojo en el editor.
- **Browser logs (Vite)**: agregar el plugin en `vite.config`:
  ```js
  import consoleLens from '/home/marcelo/dev/console-ninja-clone/packages/vite-plugin/console-lens-vite.cjs';
  export default { plugins: [consoleLens()] };
  ```
  Captura `console.*`, errores y `fetch`/`XMLHttpRequest` del navegador (request/response body truncado) y los mezcla en el mismo visor.
- **Viewer**: árbol expand/collapse de objetos, breadcrumb, diff entre 2 entradas seleccionadas, highlights `#N` por ubicación, agrupación por ubicación, modos de hora/fecha/relativo/delta.
- **Filtros**: `consoleLens.filter.showErrors`, `consoleLens.filter.onlyLogpoints`, `consoleLens.filter.onlyOpenFiles`.
- **Output**: `consoleLens.autoShowOutput`; comando `MLog: Toggle Auto Show Output Panel`.
- **CLI en PATH**: comando `MLog: Install CLI in PATH` → `~/.console-lens/bin/console-lens` y `console-lens-run`.
- **MCP**: 10 tools (4 propias + 6 de paridad `console_lens_runtime*`).

## Privacidad / licencia

Todo el código propio es MIT y fue escrito desde cero a partir del comportamiento observable
documentado en la ingeniería inversa. No incluye código, assets ni ofuscación de WallabyJs.
Console Ninja ya no permite uso gratuito (requiere suscripción); esta implementación no
evade ni modifica esa licencia: es un producto independiente nuevo.

## Segunda ola de mejoras (v0.1.0)

### Editor
- **Auto-log por función** con CodeLens (``auto-log``): inserta `console.log("[auto-log] fn", {params}); /*console-lens-auto-log*/` y lo quita con un click.
- **Source maps**: el Log Viewer y las decoraciones mapean posiciones generadas a los `.ts/.tsx/.jsx` originales (source maps inline o `.map`, `--enable-source-maps` activado en el hook).
- **Logpoints con condición y límites**: `{ id, file, line, expr, condition?, type: log|trace|time }`, CodeLens para editar/eliminar, máximo 200 logpoints y 10000 hits.
- **Hover actions**: copiar valor, filtrar viewer por archivo, abrir entrada en viewer, editar/eliminar logpoint.
- **Viewer**: filtros por archivo, rango de líneas, sesión y última ejecución; modo lista / **mapa de archivos** (logs, errores, duración media); exportar JSON/CSV; copiar resumen de sesión.
- **Chat participant** `@console-lens` (`/logs`, `/errors`, `/clear`, `/help`) y 6 Language Model Tools para Copilot/agentes.
- **Performance API**: `performance.mark/measure` capturados como entradas `performance`.
- **Diagnóstico** (`MLog: Show Diagnostics`) y **abrir Chrome con CDP** (`MLog: Open Browser Debug`).
- **Consola completa**: `group`, `groupCollapsed`, `groupEnd`, `dirxml`, `count`, `countReset`.
- **Hooks configurables**: `ignoreFiles`, `ignoreLevels`, `maxTextLength`, `maxStringLength`, `maxLogMB` (rotación `.1`), `browserBindHost`, `browserPublicHost`, `allowedHosts`, `cdpAutoDetect`, `cdpPort`, `logpointsEnabled`.

### Navegador y bundlers
- **CDP automático**: el hook Node escucha Chrome/Edge en `127.0.0.1:9222/9223` (configurable `CONSOLE_LENS_CDP`) y captura consola, excepciones, red y logpoints del navegador.
- **Plugins**: `packages/vite-plugin/console-lens-vite.cjs`, `packages/webpack-plugin/console-lens-webpack.cjs`, `packages/next-plugin/console-lens-next.cjs` (`withConsoleLens`), `packages/nuxt-module/console-lens-nuxt.mjs`.
- **Browser hook** ampliado (grupos, contadores) y soporte de host público para Docker/port-forwarding.

```js
// next.config.js
const { withConsoleLens } = require('/home/marcelo/dev/console-ninja-clone/packages/next-plugin/console-lens-next.cjs');
module.exports = withConsoleLens({ /* tu config */ });

// webpack.config.js
plugins: [new (require('/home/marcelo/dev/console-ninja-clone/packages/webpack-plugin/console-lens-webpack.cjs'))()]
```

```ts
// nuxt.config.ts
export default defineNuxtConfig({ modules: ['/home/marcelo/dev/console-ninja-clone/packages/nuxt-module/console-lens-nuxt.mjs'] })
```

Tests: `npm test` cubre hook, CLI, logpoints, red, MCP (10 tools), coverage, collector browser, Vite/Webpack/Next plugins, auto-log, source maps, condiciones de logpoints, filtros de configuración y activación de la extensión (36 comandos).

## Tercera ola: breakpoints F9, timepoint pairs, Svelte, WebSocket/SSE y CDP verificado

- **Breakpoints de VS Code como logpoints**: crea un breakpoint con **Log Message** (F9 → Add Conditional Breakpoint → Log Message), p. ej. `valor = {x}`, y MLog lo sincroniza a `~/.console-lens/logpoints.json` (`source: vscode`). Prefijos especiales en el mensaje:
  - `trace: x = {x}` → tracepoint con stack.
  - `time: {x}` → timepoint (Δt entre ejecuciones).
  - `time-start: db` / `time-end: db` → timepoint por pares (calcula Δt inicio→fin; `pair` = `db`).
  - Breakpoint normal sin mensaje → registra `breakpoint`.
  - Setting `consoleLens.vscodeBreakpointsAsLogpoints` (default `true`) y comando `MLog: Sync VS Code Breakpoints as Logpoints`.
- **Timepoint pairs** en hook Node y CDP: `{ type: 'time', pair: 'job', role: 'start'|'end' }`; la entrada final incluye `durationMs` y `(pair Δ Xms)`.
- **Svelte 5 `$inspect`**: el plugin de Vite transforma `$inspect(...)` en `$inspect(...).with(...)` que loguea `[svelte $inspect]`.

```ts
// vite.config.ts
import consoleLens from '/home/marcelo/dev/console-ninja-clone/packages/vite-plugin/console-lens-vite.cjs';
export default defineConfig({ plugins: [consoleLens()] }); // svelteInspect: true por defecto
```

- **WebSocket / SSE**:
  - Navegador: `browser-hook.js` envuelve `WebSocket` y `EventSource` (connect/send/receive/error/close como `category: 'network'`).
  - Node: el hook envuelve `globalThis.WebSocket` y detecta respuestas SSE en `fetch` (`text/event-stream`, loguea conexión y chunks, máx. 50).
- **CDP probado en vivo** con Chrome headless real (`tests/cdp-live.mjs`): captura consola, excepción no capturada, red y logpoint de navegador. Se ejecuta en `npm test` si hay Chrome instalado.

Tests totales: `npm test` = smoke + features + activación de extensión (37 comandos) + CDP live.

## Color de logs recientes (celeste) y logs antiguos apagados

- Los logs recientes se muestran en **celeste** (`#4FC3F7` por defecto) inline, en el hover y en el Log Viewer.
- Pasado `consoleLens.recentHighlightSeconds` (default 180s) los logs se **atenúan** (opacidad reducida).
- `error` sigue en rojo y `warn` en amarillo; el resto (`log`, `info`, `debug`, `trace`, `time`, logpoints, `$inspect`) usa el celeste.
- Settings: `consoleLens.logColor` (`#4FC3F7`), `consoleLens.recentHighlightSeconds` (180), `consoleLens.dimOldLogs` (true).

## JSON formateado en hover y Log Viewer

- Hover de logs: el texto se muestra en celeste y, si hay objetos/arrays/JSON, se agrega debajo el **JSON formateado** (multilínea, monoespaciado, celeste).
- Log Viewer: además del árbol de objetos, cada entrada con objeto/JSON tiene un desplegable **JSON formateado** en celeste.

## Cuarta ola: valor extra (no estaba en Console Ninja)

- **Redacción de secretos/PII** antes de escribir (default `redact=true`): Bearer/Basic, password, secret, token, api_key, authorization, cookies, access/refresh token, client_secret y emails (`m***@dominio`). Settings: `redact`, `redactEmails`.
- **Dedupe de logs repetidos** en el Log Viewer: checkbox `dedupe` (default on) colapsa logs idénticos consecutivos con contador `×N` y muestra última hora; toggle `dedupeRepeated`.
- **Correlación por request HTTP**: el hook parchea `http.Server` con `AsyncLocalStorage`; cada log/red dentro de un handler lleva `requestId` (respeta `x-request-id`/`x-correlation-id` o genera `req-N`), y al terminar agrega una entrada `category: request` (`→ GET /api/test?x=1 200 31ms`). En el viewer: campo **Request ID** y badge `req ...` clickeable. Desactivable con `requestCorrelation: false` / `CONSOLE_LENS_REQUESTS=0`.
- **Comparar runs**: comando `MLog: Compare Last Two Runs` y botón **Comparar runs** en el viewer; muestra errores nuevos/resueltos, variación de logs/red y duración media en el canal `MLog: Run Diff`.
- **Consulta y explicación para agentes (MCP)**: tools `console_lens_query` (DSL `level:error file:app line>10 line<50 text:"timeout" request:req-1 test:"name" category:network since:10m`) y `console_lens_explain_error` (error + stack + code frame + logs/red relacionados).
- **Sesiones/replay/bundle**: botón **Replay** en viewer (reproduce las entradas filtradas paso a paso), botón **Bundle** y comando `Export Session Bundle` (HTML/JSON).
- **Captura de tests**: el hook expone `globalThis.__console_lens_setTest(name)` y adjunta `testName` a cada entrada; usar `packages/runtime/jest-setup.cjs` (Jest `setupFilesAfterEnv`) o `packages/runtime/vitest-setup.mjs` (Vitest `setupFiles`). El viewer muestra el badge `test: ...`.
- **Workers/child processes**: cada entrada incluye `worker`/`threadId` cuando aplica; los hijos heredan `NODE_OPTIONS`.
- **Assert points**: nuevo tipo de logpoint `assertpoint` (o prefijo `assert:` en Log Message de VS Code): si la expresión es falsy registra un error `[assert] ... FAILED` con stack sin alterar el flujo.
- **Compare with previous value**: ícono diff en el hover y comando `Compare With Previous Value` (diff lado a lado contra la entrada anterior de la misma línea).
- **Exportar red como HAR**: comando `Export Network as HAR` (HAR 1.2 desde entradas `category: network`).
- **Filtro/sampling**: settings `sampleRate` (0..1), `maxPerSecond` (0 = ilimitado), y `overheadUs` por entrada para medir coste de captura.
- **Multi-proyecto**: comando `Select Project` (filtra logs por proyecto aunque no sea el workspace actual).
- **Retención y borrado total**: setting `retentionDays` (default 7, 0 = nunca) y comando `Clear All Logs (All Projects)` con confirmación modal.
- **CLI tail**: `console-lens tail [--follow] [--level error] [--file app] [--request req-1] [--lines 50]` con colores (celeste para logs, rojo errores, amarillo warn, magenta red).
- **OpenCode plugin**: `packages/opencode-plugin/console-lens.js` (instalado en `~/.config/opencode/plugin/console-lens.js`) usa el hook `shell.env` para inyectar `NODE_OPTIONS=--require ~/.console-lens/hook.cjs` en los comandos bash de OpenCode. La extensión actualiza `~/.console-lens/hook.cjs` al activarse.

## Cuarta ola (roadmap completo)

- **OpenTelemetry**: `traceparent` entrante → `traceId`/`spanId` heredados por logs, red, DB y request; filtro búsqueda/trace en viewer. **Rutas**: `route` de Express/Fastify (`req.route`, `baseUrl`, `routerPath`, `routeOptions.url`) en entrada `request` y texto.
- **Base de datos**: captura `pg`, `mysql2`/`mysql2/promise`, `sqlite3`, `better-sqlite3` (`category: 'db'`, SQL redactado, duración, filas, error); `CONSOLE_LENS_DB=0` / setting `captureDb` para desactivar.
- **Redacción configurable**: `redactPatterns` (regex) y `redactKeys` en `CONSOLE_LENS_CONFIG` / `.mlog.json`.
- **`.mlog.json` por proyecto** (raíz del workspace): `redact`, `redactPatterns`, `redactKeys`, `redactEmails`, `ignoreFiles`, `ignoreLevels`, `sampleRate`, `maxPerSecond`, `captureDb`, `retentionDays`, `alertRules`. Ejemplo: `docs/mlog-config.example.json`.
- **Viewer**: vista **waterfall** (red/DB/requests con barras de duración), badges de `trace`/`route`/`request`, búsqueda por traceId/requestId/categoría; JSON formateado; copiar valor/JSON; dedupe; replay; bundle/HAR.
- **Chat `@mlog`**: `/investigate` (error + stack + code frame + logs relacionados por request/traza/±5s), `/query <dsl>`, `/suggest`, consultas en lenguaje natural, `/errors`, `/logs`, `/clear`.
- **Predictivo**: comando `MLog: Suggest Logpoints` (funciones auto-log y `catch` → logpoint), agrupación semántica de errores (`MLog: Error Summary`), estado CDP (`MLog: Browser CDP Status`).
- **CLI `mlog check`**: análisis para CI (`--project`, `--since`, `--patterns`, `--baseline`, `--update-baseline`, `--max-errors`, `--bundle report.html`, `--json`); exit 1 si hay errores nuevos, patrones o supera máximo. `mlog tail`. Binarios `mlog`, `mlog-run`, `console-lens`, `console-lens-run`.
- **Preload ESM/Bun/Deno**: `packages/runtime/hook.mjs` (`node --import hook.mjs app.mjs`; Bun `--preload`).
- **Testing/CI**: `packages/runtime/jest-setup.cjs`, `vitest-setup.mjs`, `playwright-setup.cjs`; workflow `.github/workflows/ci.yml`.
- **Benchmark**: `npm run bench` (5000 logs ≈ 70 µs/log de overhead con stack + JSONL).
- Tests: `tests/advanced.mjs` (OTel, rutas, DB, redacción custom, `mlog check`, baseline, bundle, ESM).

## Endpoints de red con icono 📡 y detalle completo

- Inline en el editor y en el Log Viewer: las llamadas de red muestran `📡 METHOD host/path status duración` (host/path abreviado, rojo si error).
- Hover y Log Viewer (bloque `📡 Endpoint` desplegado): **Enviado** (request headers + request body), **Recibido** (response headers + response body, JSON formateado si aplica), status + statusText, duración y error con código cuando falla.
- Cobertura: Node `http/https` (incluye `req.write/end` y respuesta), `fetch`, navegador (browser hook fetch/XHR), SSE y WebSocket.
