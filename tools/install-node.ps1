param([string]$Root = '')

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

if ([string]::IsNullOrWhiteSpace($Root)) {
  $Root = Split-Path -Parent $PSScriptRoot
}

$architecture = if ($env:PROCESSOR_ARCHITEW6432) {
  $env:PROCESSOR_ARCHITEW6432
} else {
  $env:PROCESSOR_ARCHITECTURE
}
$arch = switch ($architecture) {
  'AMD64' { 'x64' }
  'ARM64' { 'arm64' }
  default { throw "Unsupported Windows architecture: $architecture" }
}
$runtime = Join-Path $Root 'runtime'
$nodeDir = Join-Path $runtime 'node'
$lockPath = Join-Path $runtime 'install.lock'
New-Item -ItemType Directory -Force -Path $runtime | Out-Null

# An exclusive file handle is released by Windows even if the installer is interrupted.
$lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
$stage = Join-Path $runtime ("node-download-" + [Guid]::NewGuid().ToString('N'))
$backup = "$stage-previous"

function Test-PortableNode([string]$Directory) {
  $exe = Join-Path $Directory 'node.exe'
  $npm = Join-Path $Directory 'node_modules\npm\bin\npm-cli.js'
  if (!(Test-Path -LiteralPath $exe) -or !(Test-Path -LiteralPath $npm)) { return $false }
  & $exe -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)"
  return ($LASTEXITCODE -eq 0)
}

function Install-PortableNode([string]$Version) {
  if ($Version -notmatch '^v[0-9]+\.[0-9]+\.[0-9]+$') { throw 'Invalid Node.js version.' }
  $folder = "node-$Version-win-$arch"
  $zipName = "$folder.zip"
  $zip = Join-Path $stage $zipName
  $base = "https://nodejs.org/dist/$Version"
  Write-Host "Downloading Node.js $Version ($arch)..."
  $checksums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt" -TimeoutSec 60).Content
  $line = $checksums -split "\r?\n" | Where-Object {
    $_ -match ("^[0-9a-f]{64}\s+" + [regex]::Escape($zipName) + '$')
  } | Select-Object -First 1
  if (!$line) { throw "Missing official checksum for $zipName." }
  Invoke-WebRequest -UseBasicParsing -Uri "$base/$zipName" -OutFile $zip -TimeoutSec 600
  if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne ($line -split '\s+')[0]) {
    throw 'Node.js download checksum mismatch.'
  }

  Expand-Archive -LiteralPath $zip -DestinationPath $stage -Force
  $extracted = Join-Path $stage $folder
  if (!(Test-PortableNode $extracted)) { throw 'Downloaded Node.js did not pass validation.' }
  if (Test-Path -LiteralPath $nodeDir) { Move-Item -LiteralPath $nodeDir -Destination $backup }
  try {
    Move-Item -LiteralPath $extracted -Destination $nodeDir
  } catch {
    if (Test-Path -LiteralPath $backup) { Move-Item -LiteralPath $backup -Destination $nodeDir }
    throw
  }
  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue }
}

try {
  if (Test-PortableNode $nodeDir) { exit 0 }
  New-Item -ItemType Directory -Path $stage | Out-Null
  $pinned = if ($env:BYYXT_NODE_VERSION) { $env:BYYXT_NODE_VERSION } else { 'v24.19.0' }
  try {
    Install-PortableNode $pinned
  } catch {
    Write-Warning "$pinned failed: $_"
    $lts = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 30 |
      Where-Object { $_.lts -and $_.files -contains "win-$arch-zip" } | Select-Object -First 1
    if (!$lts -or $lts.version -eq $pinned) { throw }
    Install-PortableNode $lts.version
  }
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
  $lock.Dispose()
}
