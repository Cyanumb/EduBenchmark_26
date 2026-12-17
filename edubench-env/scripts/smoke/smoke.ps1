# Drives one smoke-16 run for one model and thinking level, then stops the server.
#
# Usage:
#   pwsh edubench-env/scripts/smoke/smoke.ps1 -Model qwen3.5-4b -Thinking off
#   pwsh edubench-env/scripts/smoke/smoke.ps1 -Model qwen3.5-4b -Thinking high -Resume
#
# Evidence: edubench-env/runs/smoke/<model>/<thinking>/<run-*>/ plus cli.log and the
# server/probe logs in edubench-env/logs/smoke/. One line per run is appended to
# edubench-env/runs/smoke/smoke-results.jsonl.
param(
  [Parameter(Mandatory = $true)][ValidateSet('qwen3.5-2b', 'qwen3.5-4b', 'minicpm-v-4.7-1b', 'lfm3-vl-2b')][string]$Model,
  [Parameter(Mandatory = $true)][ValidateSet('off', 'high')][string]$Thinking,
  [int]$Concurrency = 1,
  [switch]$SkipStart,
  [switch]$KeepServer,
  [switch]$Resume,
  [int]$CtxSize = 0,
  [int]$BatchSize = 512,
  [int]$UbatchSize = 128,
  [int]$ImageMaxTokens = 1024,
  [string]$Dataset = '',
  [string]$OutRoot = ''
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$pi = Join-Path $root 'pi-1.6.0'
$serve = Join-Path $PSScriptRoot 'serve.ps1'
if (-not $OutRoot) { $OutRoot = Join-Path $root 'edubench-env\runs\smoke' }
if (-not $Dataset) { $Dataset = Join-Path $root 'data\高考数学题库\smoke-16.jsonl' }
$out = Join-Path $OutRoot "$Model\$Thinking"
New-Item -ItemType Directory -Force -Path $out | Out-Null
$started = Get-Date
$code = 1

try {
  if (-not $SkipStart) {
    $serveArgs = @{ Model = $Model; Action = 'start'; BatchSize = $BatchSize; UbatchSize = $UbatchSize; ImageMaxTokens = $ImageMaxTokens }
    if ($CtxSize -gt 0) { $serveArgs.CtxSize = $CtxSize }
    & pwsh -NoProfile -File $serve @serveArgs
    if ($LASTEXITCODE -ne 0) { throw "Failed to start $Model; a stale server may be holding port $($serveArgs.Port)" }
  }
  & pwsh -NoProfile -File $serve -Model $Model -Action probe

  $cli = @(
    '--import', './packages/coding-agent/src/experimental/source-resolver.ts',
    './packages/edubench/src/cli.ts', 'run',
    '--dataset', $Dataset,
    '--provider', 'local-llamacpp',
    '--model', $Model,
    '--agent-dir', (Join-Path $root "edubench-env\config\agent-dirs\$Model"),
    '--no-shuffle',
    '--concurrency', "$Concurrency",
    '--thinking', $Thinking
  )
  if ($Resume) {
    $existing = Get-ChildItem (Join-Path $out 'run-*') -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike '*.lock' } | Sort-Object LastWriteTime | Select-Object -Last 1
    if (-not $existing) { throw "No run to resume in $out" }
    $cli += @('--resume', $existing.FullName)
  } else {
    $cli += @('--out', $out)
  }

  Push-Location $pi
  try {
    & node @cli 2>&1 | Tee-Object -FilePath (Join-Path $out 'cli.log')
    $code = $LASTEXITCODE
  } finally {
    Pop-Location
  }

  $logText = Get-Content (Join-Path $out 'cli.log') -Raw
  if ($logText -notmatch 'Run directory (.+)') { throw 'The CLI did not print its run directory' }
  $runDir = [pscustomobject]@{ FullName = $matches[1].Trim() }
  $gate = (& node (Join-Path $PSScriptRoot 'check-report.mjs') (Join-Path $runDir.FullName 'report.json') 2>&1) -join ' '
  $gateCode = $LASTEXITCODE
  $summary = [ordered]@{
    model                = $Model
    thinking             = $Thinking
    concurrency          = $Concurrency
    clusterExit          = $code
    gateExit             = $gateCode
    minutes              = [math]::Round(((Get-Date) - $started).TotalMinutes, 1)
    runDirectory         = $runDir.FullName
    gate                 = $gate
    ctxSize              = if ($CtxSize -gt 0) { $CtxSize } else { "model-default" }
    batchSizes           = "$BatchSize/$UbatchSize"
    imageMaxTokens       = $ImageMaxTokens
    finishedAt           = (Get-Date).ToString('s')
  }
  $summary | ConvertTo-Json -Compress | Add-Content -Path (Join-Path $OutRoot 'smoke-results.jsonl')
  Write-Output ($summary | ConvertTo-Json -Compress)
  if ($code -ne 0 -or $gateCode -ne 0) { exit 1 }
} finally {
  if (-not $KeepServer -and -not $SkipStart) {
    & pwsh -NoProfile -File $serve -Model $Model -Action stop
  }
}
