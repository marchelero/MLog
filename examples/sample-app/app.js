function greet(name) {
  console.log('Hola', name, { n: 1, arr: [true, null] });
  console.warn('cuidado', 42);
  return name.length;
}
console.time('greet');
greet('mundo');
console.timeEnd('greet');
try { null.x; } catch (e) { console.error('fallo controlado', e); }
setTimeout(() => { throw new Error('boom no capturado'); }, 10);

