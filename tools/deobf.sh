#!/usr/bin/env bash
set -u
BASE=/home/marcelo/.antigravity-ide/extensions/wallabyjs.console-ninja-1.0.552-universal
OUT=/home/marcelo/dev/console-ninja-clone/evidence/recovered/wc
WC=/home/marcelo/dev/console-ninja-clone/tools/node_modules/.bin/webcrack
LOG=/home/marcelo/dev/console-ninja-clone/logs/deobf.log
: > "$LOG"
for rel in out/runtimeHook/errorHandler.js out/runtimeHook/tracer.js out/runtimeHook/networkLoggingHandler.js out/loader/index.js out/mcpServer/index.js out/host-worker/index.js out/uninstall/index.js out/extension/index.js out/buildHook/index.js; do
  name=$(echo "$rel" | tr '/' '_')
  echo "=== $rel $(date +%T) ===" >> "$LOG"
  timeout 900 "$WC" "$BASE/$rel" -o "$OUT/$name" --force >> "$LOG" 2>&1
  echo "exit=$? $(date +%T)" >> "$LOG"
done
echo "ALL DONE" >> "$LOG"
