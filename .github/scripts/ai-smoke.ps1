$ErrorActionPreference = "Stop"
$tmpDir = Join-Path $env:RUNNER_TEMP ("ai-smoke-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$tmpKey = Join-Path $tmpDir "id_ed25519_runner"
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
try {
  Copy-Item -Path $env:RUNNER_KEY_PATH -Destination $tmpKey -Force
  icacls $tmpKey /inheritance:r | Out-Null
  icacls $tmpKey /grant:r ($env:USERNAME + ":(R)") | Out-Null
  $promptB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:SMOKE_PROMPT))
  $bashB64 = 'c2V0IC1ldW8gcGlwZWZhaWwKZWNobyAiPT09IEdBVEVXQVkgPT09Igpmb3IgdSBpbiAvaGVhbHRoeiAvZG9jcyAvb3BlbmFwaS5qc29uOyBkbwogIGM9JChjdXJsIC1zIC1vIC9kZXYvbnVsbCAtdyAiJXtodHRwX2NvZGV9IiAtLW1heC10aW1lIDMgImh0dHA6Ly8xMjcuMC4wLjE6ODA4MCR7dX0iKQogIGVjaG8gIiR7dX0gLT4gJHtjfSIKZG9uZQplY2hvICI9PT0gT0xMQU1BIFBTID09PSIKY3VybCAtZnNTIC0tbWF4LXRpbWUgMTAgaHR0cDovLzEyNy4wLjAuMToxMTQzNC9hcGkvcHMgfCBoZWFkIC1jIDI0MDsgZWNobyAiIgplY2hvICI9PT0gRU1CRUQgPT09IgpjdXJsIC1mc1MgLS1tYXgtdGltZSA2MCBodHRwOi8vMTI3LjAuMC4xOjExNDM0L2FwaS9lbWJlZCAtSCAiQ29udGVudC1UeXBlOiBhcHBsaWNhdGlvbi9qc29uIiAtZCAie1wibW9kZWxcIjpcImJnZS1tMzpsYXRlc3RcIixcImlucHV0XCI6XCJjaS1zbW9rZVwifSIgfCBoZWFkIC1jIDEyMDsgZWNobyAiIgplY2hvICI9PT0gR0VORVJBVEUgPT09IgpQUk9NUFQ9JChwcmludGYgIiVzIiAiJFNNT0tFX1BST01QVF9CNjQiIHwgYmFzZTY0IC1kKQpQQVlMT0FEPSQoU01PS0VfUD0iJFBST01QVCIgcHl0aG9uMyAtYyAiaW1wb3J0IGpzb24sb3M7cHJpbnQoanNvbi5kdW1wcyh7XCJtb2RlbFwiOlwicXdlbjM6MTRiXCIsXCJwcm9tcHRcIjpvcy5lbnZpcm9uW1wiU01PS0VfUFwiXSxcInN0cmVhbVwiOkZhbHNlLFwidGhpbmtcIjpGYWxzZSxcIm9wdGlvbnNcIjp7XCJudW1fcHJlZGljdFwiOjE2fX0pKSIpCmN1cmwgLWZzUyAtLW1heC10aW1lIDE4MCBodHRwOi8vMTI3LjAuMC4xOjExNDM0L2FwaS9nZW5lcmF0ZSAtSCAiQ29udGVudC1UeXBlOiBhcHBsaWNhdGlvbi9qc29uIiAtZCAiJFBBWUxPQUQiIHwgaGVhZCAtYyAyNDA7IGVjaG8gIiIKZWNobyAiPT09IEdQVSA9PT0iCm52aWRpYS1zbWkgLS1xdWVyeS1ncHU9aW5kZXgsbWVtb3J5LnVzZWQsbWVtb3J5LmZyZWUgLS1mb3JtYXQ9Y3N2LG5vaGVhZGVyCg=='
  $remoteCmd = "SMOKE_PROMPT_B64=" + $promptB64 + " bash -c ""`$(printf %s " + $bashB64 + " | base64 -d | tr -d '\r')"""
  ssh -i $tmpKey -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 $env:REMOTE_HOST $remoteCmd
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
