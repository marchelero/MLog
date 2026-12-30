// ESM/preload entry for MLog (Node --import, Bun --preload, Deno npm compat docs).
// Usage: node --import /path/to/hook.mjs app.mjs
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
require('./hook.cjs');
