/**
 * Ejemplo: errores controlados vs. error no capturado.
 * Ejecutar:
 *   node packages/runtime/cli.cjs --project examples/errors-demo -- node examples/errors-demo/app.js
 *
 * Nota: el proceso termina con código 1 a propósito por el error no capturado.
 * Qué mirar:
 *  - console.error con un Error: entrada [error] con stack en el hover y en el viewer (checkbox stacks).
 *  - Error no capturado: se registra como kind "error" con origen uncaughtException.
 *  - En coverage, la línea del error se marca en rojo; en el viewer se puede ir al código con click.
 */
function parseConfig(raw) {
  try {
    return JSON.parse(raw);
  } catch (err) {
    console.error('Configuración JSON inválida:', err);
    return null;
  }
}

parseConfig('{ "puerto": 3000, }');

console.warn('Usando configuración por defecto tras el fallo');

setTimeout(() => {
  throw new Error('Error no capturado de ejemplo (se registra en Console Lens)');
}, 150);
