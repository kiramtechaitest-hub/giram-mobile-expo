$ErrorActionPreference = "Stop"
$tmpDir = Join-Path $env:RUNNER_TEMP ("ai-smoke-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$tmpKey = Join-Path $tmpDir "id_ed25519_runner"
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

try {
  Copy-Item -Path $env:RUNNER_KEY_PATH -Destination $tmpKey -Force
  icacls $tmpKey /inheritance:r | Out-Null
  icacls $tmpKey /grant:r ($env:USERNAME + ":(R)") | Out-Null

  $promptB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:SMOKE_PROMPT))
  $lines = @(
    "set -euo pipefail",
    "echo '=== GATEWAY ==='",
    "for p in /healthz /docs /openapi.json; do c=`$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:8080`${p}); echo `"`${p} -> `${c}`"; done",
    "echo '=== OLLAMA PS ==='",
    "curl -fsS --max-time 10 http://127.0.0.1:11434/api/ps | head -c 240; echo ''",
    "echo '=== EMBED ==='",
    "curl -fsS --max-time 60 http://127.0.0.1:11434/api/embed -H 'Content-Type: application/json' -d '{\"model\":\"bge-m3:latest\",\"input\":\"ci-smoke\"}' | head -c 120; echo ''",
    "echo '=== GENERATE ==='",
    "P=`$(printf '%s' '$promptB64' | base64 -d)",
    "PAYLOAD=`$(SMOKE_P=`"`$P`" python3 -c 'import json,os;print(json.dumps({\"model\":\"qwen3:14b\",\"prompt\":os.environ[\"SMOKE_P\"],\"stream\":False,\"think\":False,\"options\":{\"num_predict\":16}}))')",
    "curl -fsS --max-time 180 http://127.0.0.1:11434/api/generate -H 'Content-Type: application/json' -d `"`$PAYLOAD`" | head -c 240; echo ''",
    "echo '=== GPU ==='",
    "nvidia-smi --query-gpu=index,memory.used,memory.free --format=csv,noheader"
  )
  $payload = (($lines -join "`n") -replace "`r", "").TrimStart([char]0xFEFF) + "`n"
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
  $scriptFile = Join-Path $tmpDir "remote.sh"
  [System.IO.File]::WriteAllBytes($scriptFile, $bytes)

  Get-Content -Path $scriptFile -Raw | ssh -i $tmpKey -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 $env:REMOTE_HOST "tr -d '\r' | sed '1s/^\xEF\xBB\xBF//' | bash -s"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
finally {
  Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
