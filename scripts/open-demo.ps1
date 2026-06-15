param(
  [string]$Prompt = '帮我订一张明天从上海到深圳的机票',
  [string]$Profile = 'qwen05b_fast',
  [string]$ApiBase = 'http://127.0.0.1:8787',
  [string]$UiBase = 'http://127.0.0.1:5173'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

function Test-Url {
  param([string]$Url)
  try {
    $response = Invoke-WebRequest -Uri $Url -TimeoutSec 2 -UseBasicParsing
    return $response.StatusCode -ge 200 -and $response.StatusCode -lt 500
  } catch {
    return $false
  }
}

function Wait-Url {
  param(
    [string]$Url,
    [int]$TimeoutSeconds = 45
  )

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Url $Url) {
      return $true
    }
    Start-Sleep -Milliseconds 500
  }

  throw "Timed out waiting for $Url"
}

function Start-HiddenProcess {
  param(
    [string]$Name,
    [string[]]$ArgumentList
  )

  Start-Process -WindowStyle Hidden -FilePath 'npm.cmd' -ArgumentList $ArgumentList -WorkingDirectory $root | Out-Null
  Write-Host "Started $Name"
}

function Get-ChromePath {
  $candidates = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "$env:ProgramFiles(x86)\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  )

  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path $candidate)) {
      return $candidate
    }
  }

  return $null
}

if (-not (Test-Url "$ApiBase/api/models")) {
  Start-HiddenProcess -Name 'inference server' -ArgumentList @('run', 'serve:inference')
}

if (-not (Test-Url $UiBase)) {
  Start-HiddenProcess -Name 'ui dev server' -ArgumentList @('run', 'dev')
}

[void](Wait-Url "$ApiBase/api/models" 120)
[void](Wait-Url $UiBase 60)

$encodedPrompt = [uri]::EscapeDataString($Prompt)
$encodedProfile = [uri]::EscapeDataString($Profile)
$encodedApiBase = [uri]::EscapeDataString($ApiBase)
$targetUrl = "$UiBase/?prompt=$encodedPrompt&profile=$encodedProfile&api=$encodedApiBase"

$chrome = Get-ChromePath
if ($chrome) {
  Start-Process -FilePath $chrome -ArgumentList $targetUrl | Out-Null
  Write-Host "Opened Chrome: $targetUrl"
} else {
  Start-Process $targetUrl | Out-Null
  Write-Host "Opened default browser: $targetUrl"
}

Write-Host "Inference API: $ApiBase"
Write-Host "UI: $UiBase"
