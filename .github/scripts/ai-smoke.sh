#!/usr/bin/env bash
set -euo pipefail

echo "=== GATEWAY HEALTH ==="
for p in /healthz /docs /openapi.json; do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 "http://127.0.0.1:8080${p}")
  echo "$p -> $code"
done

echo "=== OLLAMA PS ==="
curl -fsS --max-time 10 http://127.0.0.1:11434/api/ps | head -c 300
echo ""

echo "=== EMBED (bge-m3) ==="
curl -fsS --max-time 60 http://127.0.0.1:11434/api/embed \
  -H "Content-Type: application/json" \
  -d '{"model":"bge-m3:latest","input":"ci-smoke"}' | head -c 120
echo ""

echo "=== GENERATE (qwen3:14b) ==="
PROMPT="${SMOKE_PROMPT:-Reply with OK only.}"
PAYLOAD=$(python3 -c 'import json,sys; print(json.dumps({"model":"qwen3:14b","prompt":sys.argv[1],"stream":False,"think":False,"options":{"num_predict":16}}))' "$PROMPT")
curl -fsS --max-time 180 http://127.0.0.1:11434/api/generate \
  -H "Content-Type: application/json" \
  -d "$PAYLOAD" | head -c 300
echo ""

echo "=== GPU ==="
nvidia-smi --query-gpu=index,memory.used,memory.free --format=csv,noheader