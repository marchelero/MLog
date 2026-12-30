/**
 * Ejemplo: cómo se ven objetos complejos y distintos console.* en Console Lens.
 * Ejecutar:
 *   node packages/runtime/cli.cjs --project examples/objects-showcase -- node examples/objects-showcase/app.js
 *
 * Qué mirar:
 *  - En el Log Viewer (checkbox "árbol") los objetos/arrays/Map/Set/Error se expanden y colapsan;
 *    click en un valor muestra el breadcrumb de su ruta.
 *  - Hover sobre la decoración inline muestra el detalle y stack.
 *  - Selecciona dos entradas en el viewer y pulsa "Comparar seleccionados" para ver el diff.
 */
const circular = { name: 'root' };
circular.self = circular;
circular.nested = { level: 1, items: [1, 2, 3], when: new Date('2026-01-01T12:00:00Z') };

const user = {
  id: 7,
  name: 'Ada',
  roles: ['admin', 'dev'],
  meta: { active: true, tags: new Set(['a', 'b']), limits: { max: 100, warnAt: 80 } },
  scores: new Map([
    ['math', 10],
    ['cs', 9]
  ])
};

console.log('Objeto de usuario:', user);
console.log('Objeto circular (se marca [Circular]):', circular);
console.log('Tipos especiales:', 123n, Symbol('id'), /ab+c/gi, Buffer.from('hola'));
console.log('Mapa:', user.scores);
console.log('Set:', user.meta.tags);

console.assert(1 === 2, 'console.assert falla y queda registrado como error');
console.warn('Warning de ejemplo con contexto:', { paso: 'validación', esperado: 1, recibido: 2 });
console.info('Info de ejemplo:', ['a', 'b', 'c']);

function validarUsuario(u) {
  console.trace('Punto de rastreo dentro de validarUsuario');
  return u.id > 0;
}
validarUsuario(user);

console.time('calculo-lento');
for (let i = 0; i < 1_000_000; i++) {
  // trabajo simulado
}
console.timeEnd('calculo-lento');

console.log('Fin del ejemplo de objetos.');
