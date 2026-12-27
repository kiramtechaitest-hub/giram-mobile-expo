$ErrorActionPreference = "Stop"
$tmpDir = Join-Path $env:RUNNER_TEMP ("ai-smoke-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$tmpKey = Join-Path $tmpDir "id_ed25519_runner"
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
try {
  Copy-Item -Path $env:RUNNER_KEY_PATH -Destination $tmpKey -Force
  icacls $tmpKey /inheritance:r | Out-Null
  icacls $tmpKey /grant:r ($env:USERNAME + ":(R)") | Out-Null
  $promptB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:SMOKE_PROMPT))
  $b64 = "c2V0IC1ldW8gcGlwZWZhaWwKZm9yIHUgaW4gL2hlYWx0aHogL2RvY3MgL29wZW5hcGkuanNvbjsgZG8KICBjb2RlPSQoY3VybCAtcyAtbyAvZGV2L251bGwgLXcgIiV7aHR0cF9jb2RlfSIgLS1tYXgtdGltZSAzICJodHRwOi8vMTI3LjAuMC4xOjgwODAke3V9IikKICBwcmludGYgIkdXICVzPSVzXG4iICIkdSIgIiRjb2RlIgpkb25lCgpjdXJsIC1mc1MgLS1tYXgtdGltZSAxMCBodHRwOi8vMTI3LjAuMC4xOjExNDM0L2FwaS9wcyAtbyAvdG1wL3BzLmpzb24KcHl0aG9uMyAtYyAiaW1wb3J0IGpzb247IGQ9anNvbi5sb2FkKG9wZW4oJy90bXAvcHMuanNvbicpKTsgcHJpbnQoJ1BTX01PREVMUycsIFttLmdldCgnbmFtZScpIGZvciBtIGluIGQuZ2V0KCdtb2RlbHMnLCBbXSldKSIKCmN1cmwgLWZzUyAtLW1heC10aW1lIDYwIGh0dHA6Ly8xMjcuMC4wLjE6MTE0MzQvYXBpL2VtYmVkIC1IICJDb250ZW50LVR5cGU6IGFwcGxpY2F0aW9uL2pzb24iIC1kICd7Im1vZGVsIjoiYmdlLW0zOmxhdGVzdCIsImlucHV0IjoiY2ktc21va2UifScgLW8gL3RtcC9lbWJlZC5qc29uCnB5dGhvbjMgLWMgImltcG9ydCBqc29uOyBkPWpzb24ubG9hZChvcGVuKCcvdG1wL2VtYmVkLmpzb24nKSk7IGVtYj1kLmdldCgnZW1iZWRkaW5ncycsW10pOyBwcmludCgnRU1CRURfT0snLCBkLmdldCgnbW9kZWwnKSwgbGVuKGVtYiksIGxlbihlbWJbMF0pIGlmIGVtYiBlbHNlIDApIgoKUFJPTVBUPSQocHJpbnRmICIlcyIgIiRTTU9LRV9QUk9NUFRfQjY0IiB8IGJhc2U2NCAtZCkKU01PS0VfUD0iJFBST01QVCIgcHl0aG9uMyAtIDw8J1BZJyA+IC90bXAvZ2VuX3JlcS5qc29uCmltcG9ydCBqc29uLCBvcwpwcmludChqc29uLmR1bXBzKHsKICAgICJtb2RlbCI6ICJxd2VuMzoxNGIiLAogICAgInByb21wdCI6IG9zLmVudmlyb25bIlNNT0tFX1AiXSwKICAgICJzdHJlYW0iOiBGYWxzZSwKICAgICJ0aGluayI6IEZhbHNlLAogICAgIm9wdGlvbnMiOiB7Im51bV9wcmVkaWN0IjogMTZ9Cn0pKQpQWQpjb2RlPSQoY3VybCAtc1MgLS1tYXgtdGltZSAxODAgLXcgIiV7aHR0cF9jb2RlfSIgaHR0cDovLzEyNy4wLjAuMToxMTQzNC9hcGkvZ2VuZXJhdGUgLUggIkNvbnRlbnQtVHlwZTogYXBwbGljYXRpb24vanNvbiIgLS1kYXRhLWJpbmFyeSBAL3RtcC9nZW5fcmVxLmpzb24gLW8gL3RtcC9nZW4uanNvbikKZWNobyAiR0VOX0hUVFA9JGNvZGUiCmlmIFsgIiRjb2RlIiAtbHQgMjAwIF0gfHwgWyAiJGNvZGUiIC1nZSAzMDAgXTsgdGhlbgogIGNhdCAvdG1wL2dlbi5qc29uOyBlY2hvICIiCiAgY3VybCAtZnNTIC0tbWF4LXRpbWUgMTAgaHR0cDovLzEyNy4wLjAuMToxMTQzNC9hcGkvdGFncyB8IGhlYWQgLWMgNTAwOyBlY2hvICIiCiAgZXhpdCAxCmZpCnB5dGhvbjMgLWMgImltcG9ydCBqc29uOyBkPWpzb24ubG9hZChvcGVuKCcvdG1wL2dlbi5qc29uJykpOyBwcmludCgnR0VOX09LJywgcmVwcihkLmdldCgncmVzcG9uc2UnLCcnKVs6MTIwXSkpIgoKbnZpZGlhLXNtaSAtLXF1ZXJ5LWdwdT1pbmRleCxtZW1vcnkudXNlZCxtZW1vcnkuZnJlZSAtLWZvcm1hdD1jc3Ysbm9oZWFkZXIgfCBzZWQgJ3MvXi9HUFUgLycKcm0gLWYgL3RtcC9wcy5qc29uIC90bXAvZW1iZWQuanNvbiAvdG1wL2dlbl9yZXEuanNvbiAvdG1wL2dlbi5qc29uCg=="
  $remoteCmd = "printf '%s\n' 'export SMOKE_PROMPT_B64=" + $promptB64 + "' && printf '%s' '" + $b64 + "' | base64 -d | tr -d '\r'"
  $remoteCmd = "sh -c ""printf 'export SMOKE_PROMPT_B64=%s\n' " + $promptB64 + "; printf '%s' " + $b64 + " | base64 -d | tr -d '\r'"" | bash -s"
  ssh -i $tmpKey -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 $env:REMOTE_HOST $remoteCmd
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
