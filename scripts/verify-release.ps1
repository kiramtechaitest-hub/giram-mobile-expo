Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$checksumPath = Join-Path $repoRoot 'release-checksum.json'
if (-not (Test-Path $checksumPath)) {
  throw "체크섬 파일이 없습니다: $checksumPath"
}

$baseline = @((Get-Content -Path $checksumPath -Raw -Encoding UTF8 | ConvertFrom-Json))
$mismatches = 0

$results = foreach ($entry in $baseline) {
  $relPath = ($entry.File -replace '/', '\')
  $fullPath = Join-Path $repoRoot $relPath

  if (-not (Test-Path $fullPath)) {
    $mismatches++
    [PSCustomObject]@{
      File     = $relPath
      Expected = $entry.SHA256
      Actual   = 'MISSING'
      Match    = $false
    }
    continue
  }

  $actualHash = (Get-FileHash -Path $fullPath -Algorithm SHA256).Hash
  $isMatch = ($actualHash -ieq $entry.SHA256)
  if (-not $isMatch) { $mismatches++ }

  [PSCustomObject]@{
    File     = $relPath
    Expected = $entry.SHA256
    Actual   = $actualHash
    Match    = $isMatch
  }
}

$results | Format-Table -AutoSize

if ($mismatches -gt 0) {
  Write-Error "체크섬 불일치 항목이 $mismatches 건 발견되어 테스트를 중단합니다."
  exit 1
}

$testExitCode = 0
try {
  npm run test:session
  $testExitCode = $LASTEXITCODE
} finally {
  $testDist = Join-Path $repoRoot '.test-dist'
  if (Test-Path $testDist) {
    Remove-Item $testDist -Recurse -Force -ErrorAction SilentlyContinue
  }
}

exit $testExitCode
