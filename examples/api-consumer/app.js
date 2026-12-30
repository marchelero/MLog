/**
 * Ejemplo: consumo de una API pública con Console Lens.
 * Ejecutar desde la raíz del repo:
 *   node packages/runtime/cli.cjs --project examples/api-consumer -- node examples/api-consumer/app.js
 * o en terminal integrada del editor:
 *   node examples/api-consumer/app.js
 *
 * API pública usada: https://jsonplaceholder.typicode.com (GET, sin API key).
 * Qué mirar en Console Lens:
 *  - Cada console.log/table/warn/error aparece inline en su línea y en el Log Viewer.
 *  - Los GET de fetch se registran como entradas [network] con método, URL, status y duración.
 *  - El objeto del post se puede expandir en árbol en el viewer y comparar con otra entrada (diff).
 */
const BASE = 'https://jsonplaceholder.typicode.com';

async function getJson(path) {
  const res = await fetch(BASE + path, { headers: { accept: 'application/json' } });
  if (!res.ok) {
    console.warn(`GET ${path} -> respuesta ${res.status}`);
    return null;
  }
  return res.json();
}

async function main() {
  console.time('api-consumer');
  console.log('Consumiendo API pública:', BASE);

  const post = await getJson('/posts/1');
  if (post) {
    console.log('Post #1 recibido:', post);
  }

  const posts = await getJson('/posts?_limit=3');
  if (posts) {
    console.table(posts.map((p) => ({ id: p.id, userId: p.userId, title: p.title.slice(0, 30) })));
    console.log('Título del primer post:', posts[0].title);
  }

  console.log('GET inválido a propósito (404):');
  await getJson('/posts/999999');

  console.log('GET a un dominio inexistente (fallo de red):');
  try {
    await fetch('https://dominio-inexistente-console-lens.invalid/api');
  } catch (err) {
    console.error('Fallo de red controlado:', err);
  }

  console.timeEnd('api-consumer');
  console.info('Fin del ejemplo de consumo de API.');
}

main().catch((err) => {
  console.error('Error inesperado:', err);
  process.exitCode = 1;
});
