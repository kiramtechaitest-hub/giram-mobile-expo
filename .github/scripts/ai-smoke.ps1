$ErrorActionPreference = "Stop"
$tmpDir = Join-Path $env:RUNNER_TEMP ("ai-smoke-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$tmpKey = Join-Path $tmpDir "id_ed25519_runner"
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
try {
  Copy-Item -Path $env:RUNNER_KEY_PATH -Destination $tmpKey -Force
  icacls $tmpKey /inheritance:r | Out-Null
  icacls $tmpKey /grant:r ($env:USERNAME + ":(R)") | Out-Null
  $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:SMOKE_PROMPT))
  $remote = "set -euo pipefail; curl -fsS --max-time 3 http://127.0.0.1:8080/healthz >/dev/null && echo GW_OK; curl -fsS --max-time 10 http://127.0.0.1:11434/api/ps | head -c 200; echo ''; P=`$(printf '%s' '$b64' | base64 -d); curl -fsS --max-time 180 http://127.0.0.1:11434/api/generate -H 'Content-Type: application/json' -d `"`$(python3 -c 'import json,sys;print(json.dumps({\"model\":\"qwen3:14b\",\"prompt\":sys.argv[1],\"stream\":False,\"think\":False,\"options\":{\"num_predict\":16}}))' `"`$P`")`" | head -c 240; echo ''; nvidia-smi --query-gpu=index,memory.used,memory.free --format=csv,noheader"
  ssh -i $tmpKey -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 $env:REMOTE_HOST $remote
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
