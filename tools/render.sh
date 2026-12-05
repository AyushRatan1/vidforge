#!/bin/bash
# Render a 3D Short: two shards of 3D clips side by side (one per CPU core), then compose the finished video.
#   tools/render.sh SPEC OUT
set -e
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SPEC="$(realpath "$1")"; OUT="$(realpath -m "$2")"
mkdir -p "$OUT"
cd "$HERE"
python3 tools/vf.py shard "$SPEC" "$OUT" 0 2 > "$OUT/shard0.log" 2>&1 &
P0=$!
python3 tools/vf.py shard "$SPEC" "$OUT" 1 2 > "$OUT/shard1.log" 2>&1 &
P1=$!
wait $P0 $P1
python3 run.py render "$SPEC" --out "$OUT" > "$OUT/compose.log" 2>&1
echo "RENDERDONE" >> "$OUT/compose.log"
