[CmdletBinding()]
param(
    [string]$TargetHost = $(if ($env:GIRAM_BACKUP_HOST) { $env:GIRAM_BACKUP_HOST } else { 'giram-ai' }),
    [string]$RemoteRoot = $(if ($env:GIRAM_BACKUP_ROOT) { $env:GIRAM_BACKUP_ROOT } else { '~/backups/giram-mobile-expo' })
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$normalizedRoot = $RemoteRoot.TrimEnd('/')
$remoteDirExpr = if ($normalizedRoot -match '^~/') {
    '$HOME/' + $normalizedRoot.Substring(2)
} else {
    $normalizedRoot
}

$bashLines = @(
    'set -u',
    "ROOT=""$remoteDirExpr""",
    'if [ ! -d "$ROOT" ]; then echo "[FAIL] root missing: $ROOT" >&2; exit 1; fi',
    'failures=0; checked=0',
    'for dir in "$ROOT"/*; do',
    '  [ -d "$dir" ] || continue',
    '  tag=$(basename "$dir")',
    '  shopt -s nullglob; sha_files=("$dir"/*.sha256); shopt -u nullglob',
    '  if [ ${#sha_files[@]} -eq 0 ]; then echo "[FAIL] $tag: .sha256 missing" >&2; failures=$((failures + 1)); continue; fi',
    '  for sha in "${sha_files[@]}"; do',
    '    checked=$((checked + 1))',
    '    if (cd "$dir" && sha256sum -c --status "$(basename "$sha")"); then echo "[OK]   $tag: $(basename "$sha")"; else echo "[FAIL] $tag: sha256sum failed ($(basename "$sha"))" >&2; failures=$((failures + 1)); fi',
    '  done',
    'done',
    'if [ "$checked" -eq 0 ]; then echo "[FAIL] no .sha256 files: $ROOT" >&2; exit 1; fi',
    'if [ "$failures" -gt 0 ]; then echo "[FAIL] failures: $failures" >&2; exit 1; fi',
    'echo "[DONE] verified $checked manifest(s)"'
)

$remoteScriptLf = (($bashLines -join "`n") -replace "`r", '') + "`n"
$encoded = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($remoteScriptLf))
& ssh -o BatchMode=yes $TargetHost "printf '%s' '$encoded' | base64 -d | bash -s"
$exitCode = $LASTEXITCODE
if ($exitCode -ne 0) {
    throw "Remote backup verification failed (exit code: $exitCode)"
}