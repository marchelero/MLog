# MLog Benchmark

Generado con `npm run bench` (Node v22.23.4, Linux, 5000 `console.log` con objeto, hook con captura de callsite + serialización + cola bufferizada a JSONL).

| Métrica | Valor |
|---|---|
| Logs | 5000 |
| Sin hook | 255.22 ms |
| Con hook | 809.63 ms |
| Overhead total | 554.41 ms |
| Overhead por log | **110.88 µs** |

> Nota: el overhead incluye captura de stack (`Error().stack`) y serialización; el volcado a disco está bufferizado (flush cada 40 ms). Para cargas de alto volumen usa `sampleRate` / `maxPerSecond` o `ignoreLevels` en `.mlog.json`.
