# Proves that an image question reaches llama-server with real image bytes.
# Starts the model, puts the recording proxy in front of it, runs a one-question
# dataset through a wire-recording agent dir, then counts image_url parts in the
# recorded request bodies.
#
# Usage: pwsh edubench-env/scripts/smoke/image-proof.ps1 -Model qwen3.5-4b
param(
  [Parameter(Mandatory = $true)][ValidateSet('qwen3.5-2b', 'qwen3.5-4b', 'minicpm-v-4.7-1b', 'lfm3-vl-2b')][string]$Model,
  [string]$QuestionId = 'official-js2018-math-q10'
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$serve = Join-Path $PSScriptRoot 'serve.ps1'
$bench = Join-Path $root 'edubench-env'
$ports = @{ 'qwen3.5-2b' = 19101; 'qwen3.5-4b' = 19102; 'minicpm-v-4.7-1b' = 19103; 'lfm3-vl-2b' = 19104 }
$port = $ports[$Model]
$proxyPort = $port + 1000
$evidence = Join-Path $bench "runs\evidence\$Model"
New-Item -ItemType Directory -Force -Path $evidence | Out-Null
$wireLog = Join-Path $evidence 'wire.jsonl'
Remove-Item $wireLog -Force -ErrorAction SilentlyContinue
$dataset = Join-Path $root "data\高考数学题库\probe-image-1.jsonl"
$agentDir = Join-Path $bench "runs\agent-dirs\$Model-wire"
$proxyProcess = $null

try {
  Push-Location $root
  node (Join-Path $PSScriptRoot 'make-image-probe.mjs') $QuestionId $dataset | Out-Null
  Pop-Location

  New-Item -ItemType Directory -Force -Path $agentDir | Out-Null
  node (Join-Path $PSScriptRoot 'gen-configs.mjs') $Model | Out-Null
  $config = Get-Content (Join-Path $bench "config\agent-dirs\$Model\models.json") -Raw
  $config = $config.Replace("http://127.0.0.1:$port/v1", "http://127.0.0.1:$proxyPort/v1")
  Set-Content -Path (Join-Path $agentDir 'models.json') -Value $config -NoNewline

  & pwsh -NoProfile -File $serve -Model $Model -Action start | Write-Output
  $proxyProcess = Start-Process -FilePath node -ArgumentList @(
    (Join-Path $PSScriptRoot 'recording-proxy.mjs'),
    '--listen', "$proxyPort",
    '--upstream', "http://127.0.0.1:$port",
    '--log', $wireLog
  ) -WindowStyle Hidden -PassThru
  Start-Sleep -Seconds 2

  Push-Location (Join-Path $root 'pi-1.6.0')
  try {
    node --import ./packages/coding-agent/src/experimental/source-resolver.ts ./packages/edubench/src/cli.ts run `
      --dataset $dataset --provider local-llamacpp --model $Model --agent-dir $agentDir `
      --no-shuffle --concurrency 1 --thinking off --out $evidence 2>&1 | Tee-Object -FilePath (Join-Path $evidence 'cli.log')
  } finally {
    Pop-Location
  }

  $records = Get-Content $wireLog | ForEach-Object { $_ | ConvertFrom-Json }
  $chats = $records | Where-Object { $_.path -match '/v1/chat' }
  $imageParts = 0
  $imageBytes = 0
  $mimeTypes = @{}
  foreach ($record in $chats) {
    foreach ($message in $record.body.messages) {
      if ($message.content -isnot [System.Array]) { continue }
      foreach ($part in $message.content) {
        if ($part.type -ne 'image_url') { continue }
        $imageParts += 1
        $url = $part.image_url.url
        $mime = ($url -split ';')[0] -replace '^data:', ''
        $mimeTypes[$mime] = $true
        $imageBytes += [math]::Round(($url.Length - $url.IndexOf(',') - 1) * 0.75)
      }
    }
  }
  $summary = [ordered]@{
    model = $Model
    questionId = $QuestionId
    chatRequests = @($chats).Count
    imageParts = $imageParts
    decodedImageBytes = $imageBytes
    mimeTypes = @($mimeTypes.Keys)
    wireLog = $wireLog
  }
  $summary | ConvertTo-Json | Set-Content -Path (Join-Path $evidence 'image-proof.json')
  Write-Output ($summary | ConvertTo-Json -Compress)
  if ($imageParts -lt 1 -or $imageBytes -lt 1000) { throw "No image payload recorded for $Model" }
} finally {
  if ($proxyProcess) { Stop-Process -Id $proxyProcess.Id -Force -ErrorAction SilentlyContinue }
  & pwsh -NoProfile -File $serve -Model $Model -Action stop | Out-Null
}
