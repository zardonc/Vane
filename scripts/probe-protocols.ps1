param(
  [ValidateSet('codex', 'agy', 'all')][string]$Driver = 'all',
  [switch]$Live,
  [switch]$HandshakeOnly,
  [switch]$McpOnly,
  [string]$OutputDirectory = 'target/protocol-probes'
)
$ErrorActionPreference = 'Stop'
if (-not $Live) { throw 'Real CLI probes require -Live. Each lifecycle probe makes one model turn.' }
if ($McpOnly -and $Driver -ne 'codex') { throw '-McpOnly requires -Driver codex (zero model calls).' }
$repoRoot = Split-Path $PSScriptRoot -Parent
Push-Location $repoRoot
try {
  New-Item -ItemType Directory -Force $OutputDirectory | Out-Null
  $drivers = if ($Driver -eq 'all') { @('codex', 'agy') } else { @($Driver) }
  foreach ($currentDriver in $drivers) {
    $probeArgs = @('--import', 'tsx', 'packages/agent-gateway/src/probe/cli.ts', '--live', $currentDriver, '--opt-in')
    if ($HandshakeOnly) { $probeArgs += '--handshake-only' }
    if ($McpOnly) { $probeArgs += '--mcp-only' }
    if ($currentDriver -eq 'codex') {
      $launcher = (Get-Command codex.ps1 -ErrorAction Stop).Source
      $command = (Get-Command pwsh.exe -ErrorAction Stop).Source
      $launchArgs = @('-NoProfile', '-NonInteractive', '-File', $launcher, 'app-server', '--stdio')
      $version = & $launcher --version
    } else {
      $installed = Get-Command agy.exe -ErrorAction SilentlyContinue
      $command = if ($installed) { $installed.Source } else { Join-Path $HOME '.gemini/bin/agy.exe' }
      if (-not (Test-Path -LiteralPath $command)) { throw 'Installed agy.exe is unavailable.' }
      $launchArgs = @('acp', '--stdio', '--disable-telemetry')
      $version = & $command --version
    }
    $output = & node @probeArgs -- $command @launchArgs
    $probeExit = $LASTEXITCODE
    $record = $output | ConvertFrom-Json
    $record | Add-Member -NotePropertyName observedVersion -NotePropertyValue ($version -join "`n")
    $record | ConvertTo-Json -Depth 100 | Set-Content -LiteralPath (Join-Path $OutputDirectory "$currentDriver.json") -Encoding utf8
    Write-Output "$currentDriver $version : ok=$($record.ok), configUnchanged=$($record.configUnchanged)"
    if ($probeExit -ne 0 -or -not $record.ok) { throw "$currentDriver probe failed; inspect its sanitized recording." }
  }
} finally { Pop-Location }
