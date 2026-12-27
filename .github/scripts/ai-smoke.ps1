$ErrorActionPreference = "Stop"
$tmpDir = Join-Path $env:RUNNER_TEMP ("ai-smoke-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$tmpKey = Join-Path $tmpDir "id_ed25519_runner"
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
try {
  Copy-Item -Path $env:RUNNER_KEY_PATH -Destination $tmpKey -Force
  icacls $tmpKey /inheritance:r | Out-Null
  icacls $tmpKey /grant:r ($env:USERNAME + ":(R)") | Out-Null
  $promptB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:SMOKE_PROMPT))
  $b64 = "c2V0IC1ldW8gcGlwZWZhaWwKZm9yIHUgaW4gL2hlYWx0aHogL2RvY3MgL29wZW5hcGkuanNvbjsgZG8KICBjb2RlPSQoY3VybCAtcyAtbyAvZGV2L251bGwgLXcgIiV7aHR0cF9jb2RlfSIgLS1tYXgtdGltZSAzICJodHRwOi8vMTI3LjAuMC4xOjgwODAke3V9IikKICBwcmludGYgIkdXICVzPSVzXG4iICIkdSIgIiRjb2RlIgpkb25lCmN1cmwgLWZzUyAtLW1heC10aW1lIDEwIGh0dHA6Ly8xMjcuMC4wLjE6MTE0MzQvYXBpL3BzIHwgaGVhZCAtYyAyMDA7IGVjaG8gIiIKY3VybCAtZnNTIC0tbWF4LXRpbWUgNjAgaHR0cDovLzEyNy4wLjAuMToxMTQzNC9hcGkvZW1iZWQgLUggIkNvbnRlbnQtVHlwZTogYXBwbGljYXRpb24vanNvbiIgLWQgJ3sibW9kZWwiOiJiZ2UtbTM6bGF0ZXN0IiwiaW5wdXQiOiJjaS1zbW9rZSJ9JyB8IGhlYWQgLWMgMTIwOyBlY2hvICIiClBST01QVD0kKHByaW50ZiAiJXMiICIkU01PS0VfUFJPTVBUX0I2NCIgfCBiYXNlNjQgLWQpClBBWUxPQUQ9JChTTU9LRV9QPSIkUFJPTVBUIiBweXRob24zIC0gPDwnUFknCmltcG9ydCBqc29uLCBvcwpwcmludChqc29uLmR1bXBzKHsKICAgICJtb2RlbCI6ICJxd2VuMzoxNGIiLAogICAgInByb21wdCI6IG9zLmVudmlyb25bIlNNT0tFX1AiXSwKICAgICJzdHJlYW0iOiBGYWxzZSwKICAgICJ0aGluayI6IEZhbHNlLAogICAgIm9wdGlvbnMiOiB7Im51bV9wcmVkaWN0IjogMTZ9Cn0pKQpQWQopCmN1cmwgLWZzUyAtLW1heC10aW1lIDE4MCBodHRwOi8vMTI3LjAuMC4xOjExNDM0L2FwaS9nZW5lcmF0ZSAtSCAiQ29udGVudC1UeXBlOiBhcHBsaWNhdGlvbi9qc29uIiAtZCAiJFBBWUxPQUQiIHwgaGVhZCAtYyAyMDA7IGVjaG8gIiIKbnZpZGlhLXNtaSAtLXF1ZXJ5LWdwdT1pbmRleCxtZW1vcnkudXNlZCxtZW1vcnkuZnJlZSAtLWZvcm1hdD1jc3Ysbm9oZWFkZXIK"
  $remoteCmd = "SMOKE_PROMPT_B64=" + $promptB64 + " printf %s " + $b64 + " | base64 -d | tr -d '\r' | bash -s"
  ssh -i $tmpKey -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 $env:REMOTE_HOST $remoteCmd
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
