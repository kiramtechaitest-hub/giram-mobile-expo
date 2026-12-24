[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$ZipPath,

    [string]$ShaPath = '',

    [Parameter(Mandatory = $true)]
    [string]$TagName,

    [string]$TargetHost = $(if ($env:GIRAM_BACKUP_HOST) { $env:GIRAM_BACKUP_HOST } else { 'giram-ai' }),
    [string]$SshUser = $env:GIRAM_BACKUP_USER,
    [string]$RemoteRoot = $(if ($env:GIRAM_BACKUP_ROOT) { $env:GIRAM_BACKUP_ROOT } else { '~/backups/giram-mobile-expo' }),
    [string]$KeyPath = $(if ($env:GIRAM_BACKUP_KEY) { $env:GIRAM_BACKUP_KEY } else { '' }),
    [switch]$IncludeMetadata
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { (Get-Location).Path }

$resolvedZip = if ([System.IO.Path]::IsPathRooted($ZipPath)) { $ZipPath } else { Join-Path $repoRoot $ZipPath }
$resolvedZip = (Resolve-Path -LiteralPath $resolvedZip).Path

$resolvedSha = if ([string]::IsNullOrWhiteSpace($ShaPath)) {
    "$resolvedZip.sha256"
} elseif ([System.IO.Path]::IsPathRooted($ShaPath)) {
    $ShaPath
} else {
    Join-Path $repoRoot $ShaPath
}
$resolvedSha = (Resolve-Path -LiteralPath $resolvedSha).Path

# 1. 로컬 SHA-256 사전 대조
$actualHash = (Get-FileHash -LiteralPath $resolvedZip -Algorithm SHA256).Hash.ToUpperInvariant()
$manifestLine = (Get-Content -LiteralPath $resolvedSha -Raw).Trim()
$expectedHash = ($manifestLine -split '\s+')[0].ToUpperInvariant()
if ($actualHash -ne $expectedHash) {
    throw "로컬 SHA-256 불일치: expected=$expectedHash actual=$actualHash"
}
Write-Output "[OK] 로컬 SHA-256 확인: $actualHash"

# 2. Windows ssh-agent 상태 및 선택적 키 적재 확인
$agent = Get-Service -Name 'ssh-agent' -ErrorAction SilentlyContinue
if ($agent) {
    if ($agent.StartType -eq 'Disabled') { Set-Service -Name 'ssh-agent' -StartupType Manual }
    if ($agent.Status -ne 'Running') { Start-Service -Name 'ssh-agent' }
}

if (-not [string]::IsNullOrWhiteSpace($KeyPath) -and (Test-Path -LiteralPath $KeyPath)) {
    $keyLeaf = Split-Path -Leaf $KeyPath
    $loadedKeys = & ssh-add -l 2>$null
    if ($LASTEXITCODE -ne 0 -or ($loadedKeys -notmatch [regex]::Escape($keyLeaf))) {
        Write-Output "[INFO] ssh-agent에 키 적재 중: $KeyPath"
        & ssh-add $KeyPath
        if ($LASTEXITCODE -ne 0) { throw "ssh-add 실패 (exit=$LASTEXITCODE)" }
    }
}

# 3. 원격 경로 정규화 (별칭 giram-ai는 ~/.ssh/config의 User/HostName/IdentityFile 사용)
$normalizedRoot = $RemoteRoot.TrimEnd('/')
$scpRemotePath  = "$normalizedRoot/$TagName"
$sshRemotePath  = if ($scpRemotePath -match '^~/') {
    '$HOME/' + $scpRemotePath.Substring(2)
} else {
    $scpRemotePath
}

$target = if ([string]::IsNullOrWhiteSpace($SshUser)) {
    $TargetHost
} else {
    "$SshUser@$TargetHost"
}

$filesToUpload = @($resolvedZip, $resolvedSha)
if ($IncludeMetadata) {
    foreach ($metaName in @('COMMIT_MSG.txt', 'release-checksum.json')) {
        $metaPath = Join-Path $repoRoot $metaName
        if (Test-Path -LiteralPath $metaPath) { $filesToUpload += $metaPath }
    }
}

& ssh -o BatchMode=yes $target "mkdir -p `"$sshRemotePath`""
if ($LASTEXITCODE -ne 0) { throw "원격 디렉터리 생성 실패: $sshRemotePath" }

& scp -o BatchMode=yes @filesToUpload "${target}:${scpRemotePath}/"
if ($LASTEXITCODE -ne 0) { throw "SCP 업로드 실패: ${target}:${scpRemotePath}/" }

# 4. 서버 측 sha256sum 무결성 검증
$shaName = Split-Path -Leaf $resolvedSha
$zipName = Split-Path -Leaf $resolvedZip
& ssh -o BatchMode=yes $target "cd `"$sshRemotePath`" && sha256sum -c `"$shaName`" && ls -lh `"$zipName`" `"$shaName`""
if ($LASTEXITCODE -ne 0) { throw "원격 sha256sum 검증 실패: $sshRemotePath/$shaName" }

Write-Output "[DONE] 무인증 백업 및 검증 완료: ${target}:${scpRemotePath}"
