<#
  Starts the APT dev environment with one command:
    1. installs npm packages in renderer/ and main/ when missing or out of date
    2. starts the renderer (vite, http://localhost:5173), or reuses one already running
    3. waits until it answers, then runs the main process (Electron, rebuilds on change)
  Ctrl+C (or closing the overlay's dev process) stops both.

  Usage:  .\dev.cmd            (or .\dev.ps1 if scripts are allowed)
          .\dev.cmd -Install   force npm install in both folders first
#>
param([switch]$Install)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$rendererUrl = 'http://localhost:5173'

function Write-Step ($text) { Write-Host "[dev] $text" -ForegroundColor Cyan }

function Test-Renderer {
  try {
    Invoke-WebRequest -UseBasicParsing -Uri $rendererUrl -TimeoutSec 2 | Out-Null
    return $true
  } catch { return $false }
}

# npm install when node_modules is missing or older than package-lock.json
function Install-IfNeeded ($dir) {
  $lock = Join-Path $dir 'package-lock.json'
  $marker = Join-Path $dir 'node_modules\.package-lock.json'
  $stale = -not (Test-Path $marker) -or
    ((Test-Path $lock) -and (Get-Item $lock).LastWriteTime -gt (Get-Item $marker).LastWriteTime)
  if ($Install -or $stale) {
    Write-Step "npm install in $(Split-Path $dir -Leaf)/"
    Push-Location $dir
    try {
      & npm.cmd install
      if ($LASTEXITCODE -ne 0) { throw "npm install failed in $dir" }
    } finally { Pop-Location }
  }
}

if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  throw 'npm was not found. Install Node.js first.'
}

Install-IfNeeded (Join-Path $root 'renderer')
Install-IfNeeded (Join-Path $root 'main')

$renderer = $null
try {
  if (Test-Renderer) {
    Write-Step "renderer already running at $rendererUrl, reusing it"
  } else {
    Write-Step 'starting renderer (vite)'
    $renderer = Start-Process -FilePath 'npm.cmd' -ArgumentList 'run', 'dev' `
      -WorkingDirectory (Join-Path $root 'renderer') -NoNewWindow -PassThru

    $deadline = (Get-Date).AddSeconds(90)
    while (-not (Test-Renderer)) {
      if ($renderer.HasExited) { throw "renderer exited (code $($renderer.ExitCode)) before it was ready" }
      if ((Get-Date) -gt $deadline) { throw "renderer didn't answer at $rendererUrl within 90s" }
      Start-Sleep -Milliseconds 500
    }
    Write-Step "renderer ready at $rendererUrl"
  }

  Write-Step 'starting main process (Electron); Ctrl+C stops everything'
  Push-Location (Join-Path $root 'main')
  try { & npm.cmd run dev } finally { Pop-Location }
} finally {
  if ($renderer -and -not $renderer.HasExited) {
    Write-Step 'stopping renderer'
    # npm starts vite as a child process, so stop the whole tree
    & taskkill.exe /PID $renderer.Id /T /F | Out-Null
  }
}
