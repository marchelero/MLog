# Deno, Bun, WSL y Windows

## Bun
Bun soporta `--preload`:
```bash
bun --preload /ruta/mlog/packages/runtime/hook.cjs run app.ts
# o con ESM:
bun --preload /ruta/mlog/packages/runtime/hook.mjs app.ts
```
`.mlog.json` y `MLOG_*` funcionan igual (`MLOG_HOME`, `MLOG_PROJECT`, `MLOG_LOG`). La captura de `http`/`fetch`/`console` es compatible; DB capture (`pg`, `mysql2`, etc.) funciona si Bun usa `require`/`import` de esos módulos.

## Deno
Deno 2 con Node compat:
```bash
deno run --allow-all --node-options="--require /ruta/mlog/packages/runtime/hook.cjs" app.ts
```
Requiere `--allow-read --allow-write --allow-env --allow-net` (o `--allow-all`). La captura CDP y browser collector funcionan en 127.0.0.1.

## WSL
- VS Code/Antigravity en modo WSL (`code .` desde WSL) inyecta `NODE_OPTIONS` en la terminal Linux; los logs quedan en `~/.mlog` dentro de WSL.
- El collector del navegador escucha en `127.0.0.1` de WSL: usa `browserBindHost: "0.0.0.0"` y `browserPublicHost` con la IP de WSL si el navegador corre en Windows, o usa `allowedHosts` con el host de origen.
- Para Chrome en Windows con CDP: `MLOG_CDP=host.docker.internal` no aplica; usa `MLOG_CDP=http://<ip-windows>:9222` en la práctica el hook solo consulta `127.0.0.1`; expón el puerto con `socat` o corre Chrome dentro de WSL.

## Windows (PowerShell)
```powershell
$env:NODE_OPTIONS = "--require C:\ruta\mlog\packages\runtime\hook.cjs --enable-source-maps"
$env:MLOG_PROJECT = (Get-Location).Path
node app.js
```
La extensión inyecta el hook automáticamente en terminales integradas (PowerShell/cmd). Permisos 700/600 se aplican best-effort (Windows ignora chmod).

## Matriz de pruebas manuales recomendada
| Entorno | Comando |
|---|---|
| Node 22 Linux | `node packages/runtime/cli.cjs -- node examples/sample-app/app.js` |
| Bun | `bun --preload packages/runtime/hook.cjs examples/sample-app/app.js` |
| Deno | `deno run --allow-all --node-options="--require packages/runtime/hook.cjs" examples/sample-app/app.js` |
| WSL | `code .` + terminal integrada WSL + `node app.js` |
| Windows | terminal integrada PowerShell + `node app.js` |
