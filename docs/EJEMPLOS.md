# Ejemplos de Console Lens

Todos se ejecutan desde la raíz del repo (`/home/marcelo/dev/console-ninja-clone`):

```bash
node packages/runtime/cli.cjs --project examples/<ejemplo> -- node examples/<ejemplo>/app.js
```

O abre una terminal integrada del editor (el hook se inyecta automáticamente) y corre `node examples/<ejemplo>/app.js`.

| Ejemplo | Archivo | Qué demuestra |
|---|---|---|
| API pública | `examples/api-consumer/app.js` | `fetch` GET a `jsonplaceholder.typicode.com`: logs de objetos anidados, `console.table`, `console.warn` en 404, `console.error` con error de red, `console.time/timeEnd`, y entradas `[network]` con método/URL/status/duración (200, 404 y fallo de red). |
| Objetos y consolas | `examples/objects-showcase/app.js` | Árbol expandible en el viewer (`objeto` anidado, `Map`, `Set`, `Buffer`, símbolo, `Date`, `RegExp`, circular `[Circular]`), `console.assert`, `console.trace` con stack limpio, `warn/info/time`. |
| Errores | `examples/errors-demo/app.js` | `console.error` con `SyntaxError` + stack y error no capturado (`origin: uncaughtException`) que además marca la línea en rojo en coverage. |
| Básico | `examples/sample-app/app.js` | `log`, `warn`, `error` controlado, `time/timeEnd` y error no capturado. |

## Qué se ve al consumir la API pública (`api-consumer`)

Entradas registradas en el JSONL y visibles en el editor / Log Viewer / panel Output:

```
[time]    timer api-consumer started
[log]     Consumiendo API pública: https://jsonplaceholder.typicode.com
[network] HTTP GET https://jsonplaceholder.typicode.com/posts/1 200 328.0ms
[log]     Post #1 recibido: {userId: 1, id: 1, title: 'sunt aut...', body: '...'}
[network] HTTP GET https://jsonplaceholder.typicode.com/posts?_limit=3 200 228.9ms
[log]     [{id: 1, userId: 1, title: ...}, ...]   ← console.table
[log]     Título del primer post: sunt aut facere...
[log]     GET inválido a propósito (404):
[network] HTTP GET https://jsonplaceholder.typicode.com/posts/999999 404 234.4ms
[warn]    GET /posts/999999 -> respuesta 404
[log]     GET a un dominio inexistente (fallo de red):
[network] HTTP GET https://dominio-inexistente-console-lens.invalid/api failed after 40.5ms: fetch failed
[error]   Fallo de red controlado: TypeError: fetch failed (+ stack)
[time]    timer api-consumer: 857.329ms
[info]    Fin del ejemplo de consumo de API.
```

En el editor:
- La línea de `console.log('Post #1 recibido:', post)` muestra inline `◀ Post #1 recibido: {userId: 1, id: 1, ...}`; hover muestra detalles + stack.
- El viewer permite expandir/colapsar el objeto del post, filtrar nivel `network` para ver solo los GET, o buscar `404`.
- Seleccionando dos entradas en el viewer → **Comparar seleccionados** abre un diff side-by-side.
- El panel Output (canal **Console Lens**) muestra el resumen y todas las entradas en orden cronológico.

## Notas
- El ejemplo `api-consumer` requiere internet para llegar a `jsonplaceholder.typicode.com` (API pública, sin key).
- Se puede cambiar la URL base por cualquier API pública (GitHub API, fakestoreapi, etc.) y los GET aparecerán como entradas `[network]`.
