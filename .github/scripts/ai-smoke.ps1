$ErrorActionPreference = "Stop"
$tmpDir = Join-Path $env:RUNNER_TEMP ("ai-smoke-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$tmpKey = Join-Path $tmpDir "id_ed25519_runner"
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
try {
  Copy-Item -Path $env:RUNNER_KEY_PATH -Destination $tmpKey -Force
  icacls $tmpKey /inheritance:r | Out-Null
  icacls $tmpKey /grant:r ($env:USERNAME + ":(R)") | Out-Null
  $promptB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:SMOKE_PROMPT))
  $remoteCmd = "SMOKE_PROMPT_B64=" + $promptB64 + " bash -c ""set +x; `$(printf %s " + $bashB64 + " | base64 -d | tr -d '\r')"""
  ssh -i $tmpKey -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 $env:REMOTE_HOST $remoteCmd
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
