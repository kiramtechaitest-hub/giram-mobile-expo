$ErrorActionPreference = "Stop"
$tmpDir = Join-Path $env:RUNNER_TEMP ("ai-smoke-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$tmpKey = Join-Path $tmpDir "id_ed25519_runner"
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

try {
  Copy-Item -Path $env:RUNNER_KEY_PATH -Destination $tmpKey -Force
  icacls $tmpKey /inheritance:r | Out-Null
  icacls $tmpKey /grant:r ($env:USERNAME + ":(R)") | Out-Null

  $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($env:SMOKE_PROMPT))
  $remoteCmd = "set -euo pipefail; " +
    "echo '=== GATEWAY ==='; " +
    "for p in /healthz /docs /openapi.json; do c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:8080${p}); echo `${p} -> `${c}; done; " +
    "echo '=== OLLAMA PS ==='; curl -fsS --max-time 10 http://127.0.0.1:11434/api/ps | head -c 300; echo ''; " +
    "echo '=== EMBED ==='; curl -fsS --max-time 60 http://127.0.0.1:11434/api/embed -H 'Content-Type: application/json' -d '{\"model\":\"bge-m3:latest\",\"input\":\"ci-smoke\"}' | head -c 120; echo ''; " +
    "echo '=== GENERATE ==='; P=$(printf '%s' '$b64' | base64 -d); " +
    "PAYLOAD=$(python3 -c 'import json,sys; print(json.dumps({\"model\":\"qwen3:14b\",\"prompt\":sys.argv[1],\"stream\":False,\"think\":False,\"options\":{\"num_predict\":16}}))' `"`$P`"); " +
    "curl -fsS --max-time 180 http://127.0.0.1:11434/api/generate -H 'Content-Type: application/json' -d `"`$PAYLOAD`" | head -c 300; echo ''; " +
    "echo '=== GPU ==='; nvidia-smi --query-gpu=index,memory.used,memory.free --format=csv,noheader"

  ssh -i $tmpKey -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 $env:REMOTE_HOST $remoteCmd
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
finally {
  if (Test-Path $tmpDir) { Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
}