[CmdletBinding()]
param(
    [string]$TargetHost = $(if ($env:GIRAM_BACKUP_HOST) { $env:GIRAM_BACKUP_HOST } else { 'giram-ai' }),
    [string]$RemoteRoot = $(if ($env:GIRAM_BACKUP_ROOT) { $env:GIRAM_BACKUP_ROOT } else { '~/backups/giram-mobile-expo' }),
    [string[]]$TagFilter = @(),
    [string]$KeyPath = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$normalizedRoot = $RemoteRoot.TrimEnd('/')
$remoteDirExpr = if ($normalizedRoot -match '^~/') {
    '$HOME/' + $normalizedRoot.Substring(2)
} else {
    $normalizedRoot
}

$filterLf = (($TagFilter -join "`n") -replace "`r", '')
$filterB64 = if ($TagFilter.Count -gt 0) {
    [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($filterLf))
} else {
    ''
}

$bashLines = @(
    'set -u',
    "ROOT=""$remoteDirExpr""",
    "FILTER_B64=""$filterB64""",
    'if [ ! -d "$ROOT" ]; then echo "[FAIL] root missing: $ROOT" >&2; exit 1; fi',
    'mapfile -t FILTERS < <(if [ -n "$FILTER_B64" ]; then printf "%s" "$FILTER_B64" | base64 -d; fi)',
    'matches_filter() {',
    '  local tag="$1"',
    '  if [ "${#FILTERS[@]}" -eq 0 ]; then return 0; fi',
    '  local pat',
    '  for pat in "${FILTERS[@]}"; do',
    '    [ -z "$pat" ] && continue',
    '    case "$tag" in $pat) return 0 ;; esac',
    '  done',
    '  return 1',
    '}',
    'failures=0; checked=0; matched_dirs=0',
    'for dir in "$ROOT"/*; do',
    '  [ -d "$dir" ] || continue',
    '  tag=$(basename "$dir")',
    '  matches_filter "$tag" || continue',
    '  matched_dirs=$((matched_dirs + 1))',
    '  shopt -s nullglob; sha_files=("$dir"/*.sha256); shopt -u nullglob',
    '  if [ ${#sha_files[@]} -eq 0 ]; then echo "[FAIL] $tag: .sha256 missing" >&2; failures=$((failures + 1)); continue; fi',
    '  for sha in "${sha_files[@]}"; do',
    '    checked=$((checked + 1))',
    '    if (cd "$dir" && sha256sum -c --status "$(basename "$sha")"); then echo "[OK]   $tag: $(basename "$sha")"; else echo "[FAIL] $tag: sha256sum failed ($(basename "$sha"))" >&2; failures=$((failures + 1)); fi',
    '  done',
    'done',
    'if [ "${#FILTERS[@]}" -gt 0 ] && [ "$matched_dirs" -eq 0 ]; then echo "[FAIL] no tag matched filter" >&2; exit 1; fi',
    'if [ "$checked" -eq 0 ]; then echo "[FAIL] no .sha256 files matched under $ROOT" >&2; exit 1; fi',
    'if [ "$failures" -gt 0 ]; then echo "[FAIL] failures: $failures" >&2; exit 1; fi',
    'echo "[DONE] verified $checked manifest(s)"'
)

$remoteScriptLf = (($bashLines -join "`n") -replace "`r", '') + "`n"
$encoded = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($remoteScriptLf))
$keyPath = if ($KeyPath) { $KeyPath } elseif ($env:SSH_KEY_PATH) { $env:SSH_KEY_PATH } elseif ($env:GIRAM_SSH_KEY_PATH) { $env:GIRAM_SSH_KEY_PATH } else { $null }
$sshArgs = @('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new')
if ($keyPath -and (Test-Path -LiteralPath $keyPath -PathType Leaf)) {
    $sshArgs += @('-i', $keyPath, '-o', 'IdentitiesOnly=yes')
}
$remoteCmd = "printf '%s' '$encoded' | base64 -d | bash -s"
& ssh @sshArgs $TargetHost $remoteCmd
$exitCode = $LASTEXITCODE
if ($exitCode -ne 0) {
    throw "Remote backup verification failed (exit code: $exitCode)"
}
