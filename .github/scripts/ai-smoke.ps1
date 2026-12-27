$ErrorActionPreference = "Stop"
$tmpDir = Join-Path $env:RUNNER_TEMP ("ai-smoke-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$tmpKey = Join-Path $tmpDir "id_ed25519_runner"
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
try {
  Copy-Item -Path $env:RUNNER_KEY_PATH -Destination $tmpKey -Force
  icacls $tmpKey /inheritance:r | Out-Null
  icacls $tmpKey /grant:r ($env:USERNAME + ":(R)") | Out-Null
  $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:SMOKE_PROMPT))
  $cmd = "set -euo pipefail; for u in /healthz /docs /openapi.json; do printf 'GW %s=%s\n' ""$u"" ""$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:8080${u})""; done; curl -fsS --max-time 60 http://127.0.0.1:11434/api/embed -H 'Content-Type: application/json' -d '{\"model\":\"bge-m3:latest\",\"input\":\"ci-smoke\"}' | head -c 80; echo ''; P=$(printf '%s'  | base64 -d); PAY=$(SMOKE_P=""$P"" python3 -c 'import json,os;print(json.dumps({\"model\":\"qwen3:14b\",\"prompt\":os.environ[\"SMOKE_P\"],\"stream\":False,\"think\":False,\"options\":{\"num_predict\":16}}))'); curl -fsS --max-time 180 http://127.0.0.1:11434/api/generate -H 'Content-Type: application/json' -d ""$PAY"" | head -c 160; echo ''; nvidia-smi --query-gpu=index,memory.used,memory.free --format=csv,noheader"
  ssh -i $tmpKey -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 $env:REMOTE_HOST $cmd
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
