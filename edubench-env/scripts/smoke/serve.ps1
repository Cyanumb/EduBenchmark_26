# Start, stop, or probe one plan model's llama-server.
#
# Usage:
#   pwsh edubench-env/scripts/smoke/serve.ps1 -Model qwen3.5-4b -Action start
#   pwsh edubench-env/scripts/smoke/serve.ps1 -Model qwen3.5-4b -Action probe
#   pwsh edubench-env/scripts/smoke/serve.ps1 -Model qwen3.5-4b -Action stop
#   pwsh edubench-env/scripts/smoke/serve.ps1 -Model qwen3.5-4b -Action status
#
# Only this script's own recorded PID is ever killed.
param(
  [Parameter(Mandatory = $true)][ValidateSet('qwen3.5-2b', 'qwen3.5-4b', 'minicpm-v-4.7-1b', 'lfm3-vl-2b')][string]$Model,
  [Parameter(Mandatory = $true)][ValidateSet('start', 'stop', 'status', 'probe')][string]$Action,
  [int]$CtxSize = 0,
  [int]$BatchSize = 512,
  [int]$UbatchSize = 128,
  [int]$ImageMaxTokens = 1024,
  [int]$ReadyTimeoutSeconds = 300
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$runtimeRoot = if ($env:LLAMA_RUNTIME_ROOT) { $env:LLAMA_RUNTIME_ROOT } else { Join-Path $root 'runtime' }
$serverB11669 = if ($env:LLAMA_SERVER_B11669) { $env:LLAMA_SERVER_B11669 } else { Join-Path $runtimeRoot 'llama-b11669\bin\llama-server.exe' }
$serverB12088 = if ($env:LLAMA_SERVER_B12088) { $env:LLAMA_SERVER_B12088 } else { Join-Path $runtimeRoot 'llama-b12088\llama-server.exe' }
$runtimes = @{ b11669 = $serverB11669; b12088 = $serverB12088 }
$logDir = Join-Path $root 'edubench-env\logs\smoke'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$pidFile = Join-Path $logDir "$Model.pid"

$profiles = @{
  'qwen3.5-2b'       = @{ ctx = 49152; port = 19101; runtime = 'b11669'; dir = 'qwen3.5-2b'; weights = 'Qwen3.5-2B-Q4_K_M.gguf'; mmproj = 'mmproj-F16.gguf' }
  'qwen3.5-4b'       = @{ ctx = 32768; port = 19102; runtime = 'b11669'; dir = 'qwen3.5-4b'; weights = 'Qwen3.5-4B-Q4_K_M.gguf'; mmproj = 'mmproj-F16.gguf' }
  'minicpm-v-4.7-1b' = @{ ctx = 49152; port = 19103; runtime = 'b11669'; dir = 'minicpm-v-4.7-1b'; weights = 'MiniCPM-V-4_7-1B-Q4_K_M.gguf'; mmproj = 'mmproj-model-f16.gguf' }
  'lfm3-vl-2b'       = @{ ctx = 49152; port = 19104; runtime = 'b12088'; dir = 'lfm3-vl-2b'; weights = 'LFM3-VL-2B-Q4_K_M.gguf'; mmproj = 'mmproj-LFM3-VL-2B-F16.gguf' }
}
$p = $profiles[$Model]
$exe = $runtimes[$p.runtime]
if ($CtxSize -le 0) { $CtxSize = $p.ctx }
$modelDir = Join-Path $root "models\$($p.dir)"
$base = "http://127.0.0.1:$($p.port)"

function Get-GpuUsed {
  return [int]((nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits) | Select-Object -First 1)
}

function Get-RecordedPid {
  if (-not (Test-Path $pidFile)) { return $null }
  $recorded = (Get-Content $pidFile -Raw).Trim()
  if (-not $recorded) { return $null }
  $process = Get-Process -Id ([int]$recorded) -ErrorAction SilentlyContinue
  if ($null -eq $process) { Remove-Item $pidFile -Force; return $null }
  return [int]$recorded
}

function Wait-Health([int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    $body = (& curl.exe -s -m 3 "$base/health") 2>$null
    if ($body -and $body -match '"status"\s*:\s*"ok"') { return $true }
    Start-Sleep -Milliseconds 1000
  }
  return $false
}

switch ($Action) {
  'start' {
    if (-not (Test-Path $exe)) { throw "llama-server not found: $exe (set LLAMA_SERVER_B11669 / LLAMA_SERVER_B12088 or place runtime/ under the repo root)" }
    if (Get-RecordedPid) { throw "$Model already running with PID $(Get-RecordedPid); run -Action stop first." }
    foreach ($name in @($p.weights, $p.mmproj)) {
      if (-not (Test-Path (Join-Path $modelDir $name))) { throw "Missing model file: $modelDir\$name" }
    }
    $serverArgs = @(
      '--model', (Join-Path $modelDir $p.weights),
      '--mmproj', (Join-Path $modelDir $p.mmproj),
      '--alias', $Model,
      '--host', '127.0.0.1',
      '--port', "$($p.port)",
      '--ctx-size', "$CtxSize",
      '--parallel', '1',
      '--n-gpu-layers', '99',
      '--batch-size', "$BatchSize",
      '--ubatch-size', "$UbatchSize",
      '--cache-type-k', 'q8_0',
      '--cache-type-v', 'q8_0',
      '--flash-attn', 'on',
      '--jinja',
      '--reasoning-format', 'deepseek',
      '--image-max-tokens', "$ImageMaxTokens",
      '--no-mmproj-offload',
      '--no-webui'
    )
    $serverArgs += @('--log-file', (Join-Path $logDir "$Model.server.log"), '--log-verbosity', '3')
    $server = Start-Process -FilePath $exe -ArgumentList $serverArgs -WindowStyle Hidden -PassThru
    Set-Content -Path $pidFile -Value $server.Id -NoNewline
    if (-not (Wait-Health $ReadyTimeoutSeconds)) {
      $tail = Get-Content (Join-Path $logDir "$Model.server.log") -Tail 15 -ErrorAction SilentlyContinue
      Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
      Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
      throw "llama-server did not become ready. stderr tail:`n$($tail -join "`n")"
    }
    Write-Output "ready model=$Model pid=$($server.Id) port=$($p.port) ctx=$CtxSize batch=$BatchSize/$UbatchSize image_max_tokens=$ImageMaxTokens gpu_memory_used_mib=$(Get-GpuUsed)"
  }
  'stop' {
    $recorded = Get-RecordedPid
    if ($recorded) {
      & taskkill /PID $recorded /T /F 2>&1 | Out-Null
      Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 3
      Write-Output "stopped model=$Model pid=$recorded gpu_memory_used_mib=$(Get-GpuUsed)"
    } else {
      Write-Output "not_running model=$Model gpu_memory_used_mib=$(Get-GpuUsed)"
    }
  }
  'status' {
    $recorded = Get-RecordedPid
    $healthy = $false
    if ($recorded) {
      try { $healthy = (Invoke-RestMethod -Uri "$base/health" -TimeoutSec 5).status -eq 'ok' } catch { $healthy = $false }
    }
    Write-Output "model=$Model pid=$recorded healthy=$healthy gpu_memory_used_mib=$(Get-GpuUsed)"
  }
  'probe' {
    if (-not (Get-RecordedPid)) { throw "$Model is not running; start it first." }
    $props = Invoke-RestMethod -Uri "$base/props" -TimeoutSec 15
    $models = Invoke-RestMethod -Uri "$base/v1/models" -TimeoutSec 15
    $probe = [ordered]@{
      model            = $Model
      endpoint         = $base
      gpuMemoryUsedMiB = Get-GpuUsed
      ctxSize          = $props.default_generation_settings.n_ctx
      chatTemplate     = ($props.chat_template | Out-String).Trim().Length
      templateTools    = [bool](($props.chat_template | Out-String) -match 'tool_calls|tools')
      servedModels     = @($models.data | ForEach-Object { $_.id })
      props            = $props
    }
    $probePath = Join-Path $logDir "$Model.probe.json"
    $probe | ConvertTo-Json -Depth 8 | Set-Content -Path $probePath
    Write-Output "probe model=$Model ctx=$($probe.ctxSize) chat_template_chars=$($probe.chatTemplate) template_mentions_tools=$($probe.templateTools) served=$($probe.servedModels -join ',') gpu_memory_used_mib=$($probe.gpuMemoryUsedMiB) file=$probePath"
  }
}
