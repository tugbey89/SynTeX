# Puts a "SynTeX (dev)" shortcut on the desktop that opens SynTeX from this repository, with
# its latest code (launch.ps1). The installed SynTeX and its shortcuts stay as they are.
# To remove: powershell -ExecutionPolicy Bypass -File desktop\scripts\install-windows-launcher.ps1 -Uninstall
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$shortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'SynTeX (dev).lnk'

if ($Uninstall) {
  if (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut }
  Write-Output 'SynTeX (dev) shortcut removed.'
  exit 0
}

# Shortcuts need an .ico: the logo at 256 px, as a PNG inside an .ico
Add-Type -AssemblyName System.Drawing
$dist = Join-Path $repo 'desktop\dist'
[void](New-Item -ItemType Directory -Force -Path $dist)
$ico = Join-Path $dist 'icon.ico'
$logo = [System.Drawing.Image]::FromFile((Join-Path $repo 'desktop\build\icon.png'))
$small = New-Object System.Drawing.Bitmap $logo, 256, 256
$png = New-Object System.IO.MemoryStream
$small.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
$small.Dispose()
$logo.Dispose()
$out = New-Object System.IO.BinaryWriter ([System.IO.File]::Create($ico))
# Header: one icon; then its entry (0 = 256 px wide and high, 32 bits, PNG size, offset 22)
foreach ($n in 0, 1, 1) { $out.Write([uint16]$n) }
foreach ($n in 0, 0, 0, 0) { $out.Write([byte]$n) }
foreach ($n in 1, 32) { $out.Write([uint16]$n) }
foreach ($n in $png.Length, 22) { $out.Write([uint32]$n) }
$out.Write($png.ToArray())
$out.Close()

$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
$link.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$link.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $PSScriptRoot 'launch.ps1')`""
$link.WorkingDirectory = $repo
$link.WindowStyle = 7 # minimized, so no console flashes up
$link.IconLocation = "$ico,0"
$link.Description = 'SynTeX from the repository, with its latest code'
$link.Save()
Write-Output "Shortcut created: $shortcut"
