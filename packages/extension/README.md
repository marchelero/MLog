# MLog

Muestra los `console.log/warn/error/...` y errores no capturados de tu app Node
inline en el editor (al final de la línea que los originó) y en un Log Viewer.

Alternativa clean-room a Console Ninja. Sin licencias, sin suscripción, sin telemetría.

## Uso

1. Instala la extensión (VS Code, Antigravity IDE, Cursor, etc.).
2. Abre una terminal integrada y ejecuta tu app normalmente:
   `node app.js`, `npm run dev`, `vite`, etc.
   La extensión inyecta `NODE_OPTIONS=--require .../hook.cjs` y `CONSOLE_LENS=1`
   en las terminales integradas (config `consoleLens.autoInjectTerminalEnv`).
3. Los logs aparecen inline y en el comando **MLog: Open Log Viewer**.

Para terminales externas u OpenCode:

```bash
NODE_OPTIONS="--require /ruta/a/console-lens/dist/hook.cjs" node app.js
# o
console-lens-run -- node app.js
```

Los datos se guardan en `~/.console-lens/projects/<projectId>.jsonl`.

## Comandos

- `MLog: Open Log Viewer`
- `MLog: Clear Logs`
- `MLog: Toggle Inline Decorations`
- `MLog: Toggle Terminal Hook`
- `MLog: Run Current File`
- `MLog: Show Terminal Hook Instructions`

## Configuración

- `consoleLens.showInlineDecorations` (true)
- `consoleLens.autoInjectTerminalEnv` (true)
- `consoleLens.maxInlineLength` (160)
- `consoleLens.maxEntries` (5000)
- `consoleLens.pollIntervalMs` (600)
