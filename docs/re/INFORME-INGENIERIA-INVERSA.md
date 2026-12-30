# Ingeniería inversa de Console Ninja (Wallaby.js) — Informe

Fecha: 2026-12-30
Proyecto: `console-ninja-clone` (implementación propia, clean-room)
Objetivo: entender por qué la extensión dejó de funcionar y extraer la arquitectura/protocolo
para construir una versión propia que funcione en Antigravity IDE (VS Code compatible) y en OpenCode.

> Nota legal/ética: este informe documenta comportamiento observable y estructura para una
> reimplementación propia. No se copia código propietario ni se distribuye la extensión original.
> No se implementa ningún bypass de licencia/suscripción.

## 1. Artefactos analizados

| Artefacto | Ruta | Versión |
|---|---|---|
| Extensión en Antigravity | `/home/marcelo/.antigravity/extensions/wallabyjs.console-ninja-1.0.540-universal` | 1.0.540 |
| Extensión en Antigravity IDE | `/home/marcelo/.antigravity-ide/extensions/wallabyjs.console-ninja-1.0.552-universal` | 1.0.552 |
| Extensión en VS Code | `/home/marcelo/.vscode/extensions/wallabyjs.console-ninja-1.0.552` | 1.0.552 |
| VSIX en caché | `/home/marcelo/.config/Code/CachedExtensionVSIXs/wallabyjs.console-ninja-1.0.552` | 1.0.552 |
| Datos de runtime | `/home/marcelo/.console-ninja/` | — |
| Servidor MCP instalado | `/home/marcelo/.console-ninja/mcp/index.js` | — |

Hashes SHA-256 de la versión analizada (1.0.552):

```
db70f41b1431edd47d6a42ad2c6b068181ba727a03e53591891278d23947f390  out/extension/index.js        (1.3 MB)
76d0255ccb0c82a6519a86833541834afab6274ad058f79fda98c5ea4c5792a6  out/runtimeHook/tracer.js     (45 KB)
a1701e0b470f18bf58445d76f5f13238c918b05ab0c2852d86db09244032c133  out/runtimeHook/errorHandler.js (15 KB)
b70390cae2216d02c57349522b0b2b9befd28c8e9f82a31f25c26d766aaee927  out/runtimeHook/networkLoggingHandler.js (53 KB)
4d3a8f66e64db2782b0afb53fd47c8a7f73de7994a7c8d64e1acc8732a58d164  out/host-worker/index.js      (221 KB)
15fb3ed0647429a4f3c161bfd7ed9754f586c713c7af6919ff04d364d50d531e  out/mcpServer/index.js        (643 KB)
cdb695de5c33164cc357e2d8f974fc4dd387b87e53e0e375398b5e9b1ada02ac  out/buildHook/index.js        (4.27 MB)
849ca499cf03cdb7b3e69aae84750a67b9687462510eb777e4db3b00c749faf1  out/loader/index.js           (133 B)
59c8cdbaeb2f255de837b3435a3022e04158891c1db5fbcdc3d11245ac834ed1  out/console-ninja-fs-hooks.linux-x64-gnu.node
```

Estructura del paquete:

```
package.json            nombre console-ninja, publisher WallabyJs, main ./out/extension/index.js
out/extension/index.js  extensión VS Code (bundle ofuscado, 1.3 MB)
out/buildHook/index.js  instrumentador de build tools (webpack/vite/next/angular/jest/...)
out/host-worker/index.js servidor local (WS) por proyecto + almacenamiento de logs
out/runtimeHook/*.js    hooks inyectados en el código de la app (tracer, errorHandler, network)
out/loader/index.js     loader mínimo que arranca buildHook
out/mcpServer/index.js  servidor MCP (6 tools) para agentes de IA
out/ui/ + webview/      UI React del panel "Log Viewer" / "Start View"
out/uninstall/index.js  limpieza al desinstalar
out/console-ninja-fs-hooks.*.node  addon nativo N-API (Rust/napi) para parchear fs
```

## 2. Por qué dejó de funcionar

- `readme.md` de **1.0.552** (línea 48):
  > "Console Ninja requires an active paid subscription."
- En el código de la extensión (1.0.552) aparecen los textos:
  - "An active Console Ninja subscription is required."
  - "...currently unavailable because no active license was found. If you already have a subscription, activate your license..."
  - Estado `subscriptionRequired` y comandos `console-ninja.manageLicense` / `console-ninja.activateLicense`.
- La versión **1.0.540** (copia en `~/.antigravity`) todavía hablaba de feature set **Community** vs **PRO** con trial (`requestTrialLicense`); la 1.0.552 cambió a suscripción obligatoria.
- Hay indicios en `~/.console-ninja/usageFile.json` de features marcadas `*_free` y `host_antigravity`, y en `~/.config/Code/User/settings.json`: `"console-ninja.featureSet": "Community"`.
- Conclusión: la actualización 1.0.552 exige suscripción activa y bloquea el uso sin licencia. No se intenta evadir esa comprobación.

## 3. Ofuscación

- Los bundles JS están ofuscados con el patrón clásico de `javascript-obfuscator`:
  - string array + IIFE de rotación (`while(!![]){...push(shift())}`)
  - función decodificadora (`_0xe8d6`, `_0x4a78`, ...) y accesos `obj[_0xdecoder(0xNN)]`
  - identificadores hexadecimales
  - sin source maps incluidos.
- Pipeline usado (REA):
  1. `rea recover-javascript-sources` con proveedor **Wakaru 1.14.0** (`REA_WAKARU_COMMAND`) → beautify/estructura, pero no resuelve el string-array.
  2. `webcrack` (deobfuscate) → resuelve string array, rota y reemplaza strings; salida legible en
     `evidence/recovered/wc/out_<archivo>/deobfuscated.js`.
  3. `rea analyze-javascript-application` para grafo estático (JAG) — ver `EVIDENCIA-REA.md`.
- Los nombres de variables siguen siendo hex (`_0x...`), pero las propiedades/strings ya son legibles.

## 4. Arquitectura (alto nivel)

```
┌────────────────────────┐   1) spawnea por proyecto    ┌──────────────────────────┐
│ Extensión VS Code      │ ───────────────────────────▶ │ host-worker (Node)       │
│ out/extension/index.js │ ◀── WS (API RPC) ─────────── │ out/host-worker/index.js │
│  - comandos/decorations│    puerto + ui-token          │  - servidor WebSocket    │
│  - webview Log Viewer  │                               │  - buffer de logs/errores│
│  - patchea build tools │                               │  - escribe hostRegister  │
└──────────┬─────────────┘                               └───────────▲──────────────┘
           │ instrumenta (buildHook)                                 │ WS
           ▼                                                         │
┌────────────────────────┐                               ┌────────────┴──────────────┐
│ build tool del usuario │                               │ runtime hooks (en la app) │
│ vite/webpack/next/...  │                               │ tracer.js / errorHandler  │
│ + buildHook/index.js   │                               │ networkLoggingHandler.js  │
└──────────┬─────────────┘                               └───────────▲──────────────┘
           │ código transformado con llamadas al tracer               │
           └──────────────────────────────────────────────────────────┘

┌────────────────────────┐   lee ~/.console-ninja/hostRegister.json
│ MCP server / agentes   │ ── WS ──▶ host-worker (último proyecto activo)
│ out/mcpServer/index.js │
└────────────────────────┘
```

Componentes:

1. **Extensión** (`out/extension/index.js`):
   - 40 comandos (`console-ninja.start/pause/clearOutput/showOutput/...`).
   - Contribuye vistas `console-ninja.output` (Log Viewer) y panel `console-ninja.panel` (webview).
   - Configuración (`console-ninja.*`): `toolsToEnableSupportAutomaticallyFor`, `allowedHosts`,
     `outputMode`, `logCaptureOptions`, `predictiveLoggingEnabled`, `showNetworkRequests`, etc.
   - `chatParticipants: ["console-ninja"]` y 6 `languageModelTools` (integración con Copilot/agentes).
   - Spawnea el `host-worker` y se conecta por WebSocket para recibir/empujar datos.
   - Aplica decoraciones inline (`TextEditorDecorationType`) y actualiza la webview.
   - Inyecta/parcha los `node_modules` de las build tools para instrumentar con `buildHook`.

2. **host-worker** (`out/host-worker/index.js`):
   - Proceso Node por proyecto; imprime `port:[N]` y `ui-token:[...]` en stdout para que la extensión se conecte.
   - Servidor WebSocket local (acepta hooks de runtime y la extensión/MCP).
   - Mantiene índice de entradas de log/errores, formatea texto/tokens para el Log Viewer y persiste en disco.
   - Registro global en `~/.console-ninja/hostRegister.json`:
     ```json
     {
       "entries": [{ "ts": ..., "port": 42825, "project": "/ruta/proyecto",
                     "buildHookStartOptions": {...}, "cacheDir": "...", "lastActiveInEditorTs": ... }],
       "projects": { "/ruta/proyecto": { "paused": false, "lastUsedPort": 42013, "forcedStart": false } }
     }
     ```
   - Otros archivos: `stateFile.json`, `usageFile.json`, `ui.json`, `trace*.log`, `.tid`, `.sm`, `mcp/`.

3. **buildHook** (`out/buildHook/index.js`):
   - Se integra con build tools soportados (vite, angular, jest, webpack, next.js, nest.js, cypress,
     http-server, serve, live-server, nuxt, remix, qwik, hydrogen, serverless, astro, react-native).
   - Parsea cada archivo (Babel parser) y detecta llamadas `console.*` / puntos automáticos / coverage.
   - Inyecta en el archivo una función que devuelve `globalThis._console_ninja` y helpers
     (`consoleLog`, `consoleTrace`, `consoleError`, `consoleTime`, `consoleTimeEnd`, `autoLog`,
     `autoLogMany`, `autoTrace`, `autoTraceMany`, `autoTime`, `autoTimeEnd`, `coverage`).
   - Reemplaza llamadas para preservar el comportamiento original:
     - `console.log(a,b)` → `console.log(...__cn_consoleLog("<id>", a, b))`
     - `console.error(...)` → `console.error(...__cn_consoleError("<id>", ...))`
     - `console.warn/info/debug/trace` → `consoleTrace(...)`
     - `console.time` / `console.timeEnd` → funciones equivalentes
   - ID de logpoint: `"<projectHash>_<startLine>_<startCol>_<endLine>_<endCol>_<typeCode>"`
     con códigos: coverage=`""`, autoLog=1, autoTrace=2, autoTime=3, console.log=4, console.trace=5,
     console.time=6, console.timeEnd=7, console.warn=8, console.info=9, console.debug=10, console.error=11.
   - Sustituye placeholders en el hook inyectado: `<HOST>`, `<PORTS>`, `<NODE_MODULES>`, `<VERSION>`,
     `<TOOL>`, `<TOOL_START_TS>`, `<ALLOWED_HOSTS>`, `<DOCKERIZED_APP>`, `<SHOW_WELCOME_MESSAGE>`,
     `<LOG_LIMITS>`, `<RUNTIME_TRAITS>`, `<CAPTURE_FUNCTIONS>`.
   - `logPoints` (id + loc + context + source) se comunican al host para mapear id → archivo/línea al mostrar.
   - `out/loader/index.js`: `createRequire("<REPLACE>")("./index.js").default({ tool: "node" })`
     (se inyecta como loader/preload para instrumentar en runtime Node).

4. **runtime hooks** (`out/runtimeHook/`):
   - `tracer.js`: implementa `globalThis._console_ninja` (API de logging), serializador de valores
     (límites configurables: props, elements, strLength, totalStrLength, autoExpandLimit, autoExpandDepth,
     reducción adaptativa por tasa de logs) y transporte WebSocket.
   - `errorHandler.js`: parchea `console.error`, `process.on("uncaughtException"|"unhandledRejection")`
     o `window` `error`/`unhandledrejection`; envía `method:"error"` y `method:"errorHandlerInstalled"`.
   - `networkLoggingHandler.js`: captura requests de red (fetch/XHR/http) y envía eventos de red.
   - `tracer.js`/`errorHandler.js` contienen un cliente WebSocket propio que:
     - conecta a `ws://<HOST>:<puerto>` (elige uno de `<PORTS>`; en Docker usa `gateway.docker.internal`)
     - reconecta con backoff fijo 500 ms, máx. 20 intentos
     - envía JSON `{ method, version, args }`
     - recibe JSON `{ method, args }` → callback (p. ej. `method:"reload"` recarga la página)
     - en Node usa `ws` desde `<NODE_MODULES>` (o `process._WebSocket`/global `WebSocket` en browser/edge).

5. **MCP server** (`out/mcpServer/index.js`, también copiado a `~/.console-ninja/mcp/`):
   - Servidor stdio MCP (SDK `@modelcontextprotocol/sdk`).
   - Lee `~/.console-ninja/hostRegister.json`, elige la entrada más reciente por `lastActiveInEditorTs`
     y se conecta por WS al host-worker (`127.0.0.1:<port>` o `gateway.docker.internal`).
   - Tools: `console-ninja_runtimeErrors`, `console-ninja_runtimeLogs`,
     `console-ninja_runtimeLogsByLocation`, `console-ninja_runtimeLogsAndErrors`,
     `console-ninja_runtimeErrorByLocation`, `console-ninja_runtimeErrorById`.

6. **Addon nativo** `console-ninja-fs-hooks.<platform>.node`:
   - Addon N-API escrito en Rust (`packages/fs-hooks/src/*.rs`, `napi-rs`), intercepta operaciones fs
     (probablemente para detectar/aplicar hooks sin tocar `node_modules` en algunos runtimes).
   - Compilado para linux-x64/arm64, darwin-x64/arm64, win32-x64/arm64.

## 5. Protocolo (resumen)

- Transporte: WebSocket sin TLS en `127.0.0.1:<puerto>` (puerto por proyecto, efímero; el host lo publica).
- Runtime → host (`{method, version, args:[...]}`):
  - `errorHandlerInstalled`: `args: [session, extra?]`
  - `error`: `args: [{ ts, session, message, stack, generatedStack?, stackTraceLimit?, origin? }]`
  - `log`: `args: [{ ts, session, args: [valorSerializado...], id, context }]`
    (también para `trace`, `error`, `time`, `timeEnd` cambiando el origen del logpoint)
  - `coverage`: `args: [{ id }]`
- Host → runtime (`{method, args}`): p. ej. `reload` (en browser ejecuta `location.reload()`).
- Serialización de valores: árbol tipo "console-feed" (type, value, preview/children) con límites y
  reducción adaptativa.
- Extensión ↔ host-worker y MCP ↔ host-worker: RPC por WS con `{method, args}` y `sequenceNumber`
  (cliente envía llamada, servidor responde `{sequenceNumber, result|error}`).

## 6. Feature set observado (README + package.json)

- `console.log` inline junto a la línea, hover, Log Viewer, errores runtime inline.
- `console.trace`, `console.time`/`timeEnd`, `warn/info/debug`, `$inspect` (Svelte runes).
- Logpoints / function logpoints / class logpoints, Tracepoints, Timepoints.
- Watchpoints (valores en tiempo real), comparación con valor anterior, cobertura de archivo.
- Predicción de logs, filtros, búsqueda rápida, grafo interactivo de valores.
- Network logging, `console.trace` stack.
- Integración GitHub Copilot (`chatParticipants`, 6 language model tools) y MCP server.
- Soporte universal Node apps, Docker, React Native/Expo, Next.js, Vite, Angular, etc.

## 7. Implicaciones para la versión propia

Para el MVP propio se puede evitar la parte más invasiva (parchar `node_modules` de cada build tool):

1. **Runtime hook por `NODE_OPTIONS=--require hook.cjs`**: intercepta `console.*`, captura stack con
   `Error.prepareStackTrace` para obtener archivo/línea/columna real del callsite, serializa argumentos
   de forma segura y escribe eventos al host.
2. **Transporte simple y robusto**: archivo JSONL por sesión + WebSocket local opcional.
   Para el MVP usamos JSONL append-only (sin dependencias, funciona en Node 18+), y la extensión lo
   sigue con `fs.watch`/polling. El mismo archivo lo puede leer un plugin de OpenCode.
3. **Extensión VS Code compatible** (funciona en Antigravity y VS Code):
   - Decora cada línea con el último log/error (contentText inline, color según nivel).
   - Vista webview "Log Viewer" con lista, filtros y navegación a la fuente.
   - Comandos Start/Pause/Clear/Toggle, configuración.
   - Autoconfigura `NODE_OPTIONS` en terminales integradas.
4. **Plugin/adaptador OpenCode**: expone tools para consultar logs/errores desde el archivo JSONL.
5. Roadmap: WS server + UI web, browser logs vía CDP/Vite plugin, instrumentación de build tools,
   coverage, logpoints.

Ver `docs/PRD.md` y `packages/`.
