# Installs or updates VibeReview and registers it with Claude Code and Codex.
# irm https://github.com/Superwheat/vibereview-mcp/releases/latest/download/install.ps1 | iex
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $url = 'https://github.com/Superwheat/vibereview-mcp/releases/latest/download/vibereview-mcp.tgz'
  $dir = if ($env:VIBEREVIEW_APP) { $env:VIBEREVIEW_APP } else { Join-Path $HOME '.vibereview\app' }

  $ok = $false
  if (Get-Command node -ErrorAction SilentlyContinue) {
    node -e "const [a, b] = process.versions.node.split('.').map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)"
    $ok = $LASTEXITCODE -eq 0
  }
  if (-not $ok) {
    Write-Host 'VibeReview needs Node.js 22.13 or newer: https://nodejs.org' -ForegroundColor Red
    return
  }

  $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
  if (-not (Test-Path $tar)) { $tar = 'tar' }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('vibereview-' + [guid]::NewGuid())
  New-Item -ItemType Directory -Path "$tmp\app" | Out-Null
  try {
    Write-Host 'Downloading VibeReview...'
    Invoke-WebRequest -Uri $url -OutFile "$tmp\vibereview-mcp.tgz" -UseBasicParsing
    & $tar -xzf "$tmp\vibereview-mcp.tgz" -C "$tmp\app"
    if ($LASTEXITCODE -ne 0) { throw 'Could not unpack the download.' }
    New-Item -ItemType Directory -Force -Path (Split-Path $dir) | Out-Null
    if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
    Move-Item "$tmp\app" $dir
  } finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }
  $entry = Join-Path $dir 'src\index.js'
  Write-Host "Installed to $dir"

  $registered = @()
  $ErrorActionPreference = 'Continue'
  if (Get-Command claude -ErrorAction SilentlyContinue) {
    & claude mcp remove --scope user vibereview *> $null
    & claude mcp add --scope user vibereview '--' node $entry *> $null
    if ($LASTEXITCODE -eq 0) { $registered += 'Claude Code' }
  }
  if (Get-Command codex -ErrorAction SilentlyContinue) {
    & codex mcp remove vibereview *> $null
    & codex mcp add vibereview '--' node $entry *> $null
    if ($LASTEXITCODE -eq 0) { $registered += 'Codex' }
  }

  if ($registered) { Write-Host "Registered with $($registered -join ' and '). Open a new chat to use it." -ForegroundColor Green }
  Write-Host "For other MCP clients, run: node `"$entry`""
}
