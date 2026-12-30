# Evidencia REA — comandos y resultados

Todas las herramientas se invocaron a través del MCP `rea` (v6.8.0) y del CLI
`~/.nvm/versions/node/v22.23.4/bin/node ~/.nvm/versions/node/v22.23.4/lib/node_modules/rea-agents/scripts/rea.mjs`.

## 1. Análisis de aplicación JavaScript (JAG)

- `rea.analyze_javascript_application` sobre el directorio de la extensión 1.0.552 con
  `source_paths` = los 9 bundles principales y `max_semantic_nodes=40000`, timeout 120 s:
  - Resultado: `provider_timeout` a los 120 s; **evidence parcial retenida**
    `ev_b3d5e517064bf9632c494735549225d4b0b7eed854c45bcea14d32a00b6aa68a`
    (recuperable vía `get_evidence_bundle` summary).
  - Demuestra que el análisis completo del árbol requiere más presupuesto; se optó por archivo único.
- `rea.analyze_javascript_application` sobre `out/runtimeHook/errorHandler.js` (timeout 120 s,
  `max_semantic_nodes=5000`):
  - Evidence: `ev_83ac3eec9dfbc5bddea8846445c1e1643ee08a7e4d840574f8cef57667e9e14a`
  - Parent evidence: `ev_4054f0632f157484a89ce610bc350e91ae1dd5c1a11e12d95f484be1c75c0d97`
  - `inspect_analysis_view` summary: cobertura 1/64 archivos examinados, 1507 relaciones call-flow,
    1468 data-flow, 182 unknowns de aplicación, 1725 semánticos.
  - Limitaciones declaradas por REA: extracción de límites cubre coerciones JSON/globales y candidatos
    parse/validate; 188 archivos fuera de alcance; fingerprints estáticos no prueban equivalencia.
  - Este evidence es la base de que el hook es un módulo autocontenido que parchea `console.error` y
    listeners de proceso/window y envía eventos por WS.

## 2. Recuperación de fuentes JavaScript (Wakaru)

Proveedor: **Wakaru 1.14.0** (`tools/node_modules/@wakaru/cli-linux-x64/wakaru`),
configurado con `REA_WAKARU_COMMAND`.

- `rea recover-javascript-sources` sobre `out/runtimeHook/errorHandler.js`:
  - Evidence: `ev_554dce6443ab798474affc1d1bc3ffe6577fa2c7c14334426278e8a2d73ff977`
  - Salida en `evidence/recovered/errorHandler/` (inputs, modules, provenance, manifest).
  - Resultado: sintaxis embellecida; el string-array sigue presente (Wakaru no deobfusca ofuscación
    tipo javascript-obfuscator).
- Se completó con `webcrack` para resolver string-array/rotación y obtener los archivos legibles en
  `evidence/recovered/wc/out_<archivo>/deobfuscated.js`.
  (El proyecto instaló `wakaru@1.14.0` y `webcrack` en `tools/`.)

## 3. Evidencia textual clave (deobfuscada)

- `out_runtimeHook_tracer.js/deobfuscated.js`:
  - líneas 154-200: fábrica de cliente WS; URL `ws://host:port`; reconexión 500 ms; parsing JSON
    `{method, args}` → `eventReceivedCallback`.
  - líneas 927-952: mensaje `{method:"log", version, args:[{ts, session, args:[serializados], id, context}]}`.
  - líneas 990-1103: API `globalThis._console_ninja` (`consoleLog`, `consoleTrace`, `consoleError`,
    `consoleTime`, `consoleTimeEnd`, `autoLog`, `autoLogMany`, `autoTraceMany`, `coverage`, ...).
  - líneas 842-857: límites por defecto/reducidos de serialización.
- `out_runtimeHook_errorHandler.js/deobfuscated.js`:
  - líneas 240-323: instalación de error handler, mensajes `errorHandlerInstalled` y `error`.
  - líneas 58: WS a `ws://<host>:<port>` (Docker: `gateway.docker.internal`).
- `out_buildHook_index.js/deobfuscated.js`:
  - líneas 122413-122470: generación de helpers inyectados y su código fuente.
  - líneas 122472-122704: instrumentación de llamadas `console.*`, autoLogs y coverage.
  - líneas 122706-122709: formato de logpoint ID y códigos de tipo.
  - líneas 124407-124431: inyección de `globalThis._console_ninja` y sustitución de placeholders
    (`<HOST>`, `<PORTS>`, `<NODE_MODULES>`, `<VERSION>`, `<TOOL>`, `<TOOL_START_TS>`, `<ALLOWED_HOSTS>`,
    `<DOCKERIZED_APP>`, `<SHOW_WELCOME_MESSAGE>`, `<LOG_LIMITS>`, `<RUNTIME_TRAITS>`).
- `out_mcpServer_index.js/deobfuscated.js`:
  - líneas 12203-12274: definición de las 6 tools `console-ninja_runtime*`.
  - líneas 19002-19009: rutas de estado en `~/.console-ninja`.
  - líneas 19609-19760: lectura de `hostRegister.json` y conexión WS al host activo.
- `out_host-worker_index.js/deobfuscated.js`:
  - líneas 5192-5205: rutas `~/.console-ninja` y nombre del addon nativo por plataforma.
  - cola del archivo: procesamiento/formateo de entradas, escritura a archivo y API del worker.

## 4. Archivos de evidencia en el proyecto

- `evidence/recovered/wc/` — 9 bundles deobfuscados con webcrack.
- `evidence/recovered/errorHandler/` — salida de REA + Wakaru (provenance).
- `evidence/recovered/errorHandler-webcrack/` — comparación.
- `evidence/recovered/wc/out_buildHook_index.js/deobfuscated.js` — 4.5 MB.
- Este informe y `docs/re/INFORME-INGENIERIA-INVERSA.md`.
