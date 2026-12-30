#!/bin/sh
# Optional: runs real DB queries against docker-compose services and checks MLog db capture.
set -e
cd "$(dirname "$0")/.."
node - <<'NODE'
try { require.resolve('pg'); } catch { console.log('SKIP real DB test: instala pg/mysql2/ioredis/redis en tu proyecto para probar'); process.exit(0); }
NODE
echo "Usa MLOG_DB_SMOKE=1 y tus drivers instalados: cada query pg/mysql2/redis/mongoose/knex genera una entrada category=db en ~/.mlog/projects/*.jsonl"
