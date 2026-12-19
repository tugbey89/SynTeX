# Starts the development build of SynTeX on Windows, for the "SynTeX (dev)" shortcut
# (install-windows-launcher.ps1). Like launch.sh: rebuilds only what changed since the last
# build, then runs Electron directly. Runs without a console, so problems show in a message box.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$electron = Join-Path $repo 'node_modules\electron\dist\electron.exe'

function Show-Message([string]$text, [string]$buttons, [string]$icon) {
  [System.Windows.Forms.MessageBox]::Show($text, 'SynTeX (dev)', $buttons, $icon)
}

# True if any file under the given paths is newer than $out (or $out doesn't exist).
function Test-Stale([string]$out, [string[]]$sources) {
  $outFile = Join-Path $repo $out
  if (-not (Test-Path -LiteralPath $outFile)) { return $true }
  $built = (Get-Item -LiteralPath $outFile).LastWriteTimeUtc
  $paths = $sources | ForEach-Object { Join-Path $repo $_ }
  $newer = Get-ChildItem -LiteralPath $paths -Recurse -File | Where-Object { $_.LastWriteTimeUtc -gt $built } | Select-Object -First 1
  return $null -ne $newer
}

# Runs a build command in a folder of the repository; its output goes into the error if it fails.
function Invoke-Build([string]$folder, [string]$command) {
  $log = [System.IO.Path]::GetTempFileName()
  Push-Location -LiteralPath (Join-Path $repo $folder)
  try {
    cmd /c "$command > `"$log`" 2>&1"
    if ($LASTEXITCODE -ne 0) {
      $tail = (Get-Content -LiteralPath $log -Tail 20) -join "`n"
      throw "Building $folder failed ($command):`n`n$tail"
    }
  } finally {
    Pop-Location
    Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue
  }
}

try {
  if (-not (Test-Path -LiteralPath $electron)) { throw "Electron isn't installed. Run `"npm install`" in $repo first." }

  $webStale = Test-Stale 'web\dist\index.html' 'web\src', 'web\public', 'web\index.html', 'web\vite.config.ts', 'shared'
  $desktopStale = Test-Stale 'desktop\dist\main.mjs' 'desktop\src', 'desktop\build.mjs', 'server\src', 'shared'

  # Only one SynTeX runs at a time (they share projects and settings): with one open, starting this
  # one would just bring that window to the front, without the changes.
  while ($true) {
    $running = $null
    if (Get-Process -Name SynTeX -ErrorAction SilentlyContinue) {
      $running = 'The installed SynTeX is open. Close it, then choose Retry to open the development version.'
    } elseif (($webStale -or $desktopStale) -and (Get-Process -Name electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $electron })) {
      $running = 'The code has changed since this SynTeX was opened. Close it, then choose Retry to open it with the changes.'
    }
    if (-not $running) { break }
    if ((Show-Message $running 'RetryCancel' 'Information') -ne 'Retry') { exit 0 }
  }

  if ($webStale) { Invoke-Build 'web' 'npx vite build --logLevel warn' }
  if ($desktopStale) { Invoke-Build 'desktop' 'node build.mjs' }

  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  Start-Process -FilePath $electron -ArgumentList "`"$(Join-Path $repo 'desktop')`"" -WorkingDirectory $repo
} catch {
  [void](Show-Message $_.Exception.Message 'OK' 'Error')
  exit 1
}
