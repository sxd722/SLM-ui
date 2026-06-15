param(
  [Parameter(Mandatory = $true)]
  [string]$Prompt,
  [string]$Id = 'manual.prompt',
  [string]$Profile = 'qwen05b_fast',
  [string]$OutDir = 'reports/manual-prompt'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$generatedDir = Join-Path $root 'data/generated'
$generatedPath = Join-Path $generatedDir "$Id.jsonl"
$reportDir = Join-Path $root $OutDir

New-Item -ItemType Directory -Force $generatedDir | Out-Null

Push-Location $root
try {
  if (-not (Test-Path (Join-Path $root 'dist/index.html'))) {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) {
      throw "build failed with exit code $LASTEXITCODE"
    }
  }

  & npm.cmd run generate:a2ui -- --prompt $Prompt --id $Id --profile $Profile --output $generatedPath
  if ($LASTEXITCODE -ne 0) {
    throw "generation failed with exit code $LASTEXITCODE"
  }

  & .\node_modules\.bin\tsx.cmd tools/evaluate.ts $generatedPath $reportDir
  if ($LASTEXITCODE -ne 0) {
    throw "evaluation failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}

Write-Host "Generated JSONL: $generatedPath"
Write-Host "Evaluation JSON: $(Join-Path $reportDir 'evaluation.json')"
Write-Host "Spreadsheet: $(Join-Path $reportDir 'spreadsheets/evaluation.xlsx')"
Write-Host "Screenshots: $(Join-Path $reportDir 'screenshots')"
