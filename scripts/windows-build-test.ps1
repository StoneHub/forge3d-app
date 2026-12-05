$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# This runbook targets the dedicated checkout and portable tools on priscilla.
$root = 'E:\Forge3D'
$repo = Join-Path $root 'forge3d-app'
$node = Join-Path $root 'tools\node-v22.23.5-win-x64'
$python = Join-Path $root 'tools\python-3.11.9\python.exe'
$openscad = Join-Path $root 'tools\openscad\openscad-2021.01\openscad.com'
$origin = 'https://github.com/StoneHub/forge3d-app.git'

function Invoke-Checked {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Program $($Arguments -join ' ') exited $LASTEXITCODE"
    }
}

if ([Environment]::UserName -ne 'monroe') {
    throw 'Connect as the monroe account.'
}
foreach ($file in @("$node\node.exe", "$node\npm.cmd", $python, $openscad)) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) {
        throw "Missing prerequisite: $file. See docs/BUILD-WINDOWS.md."
    }
}

$env:Path = "$node;E:\BuildTools\Git\cmd;$env:Path"
$env:PYTHON = $python
$env:FORGE3D_OPENSCAD_BIN = $openscad
$env:npm_config_cache = Join-Path $root 'npm-cache'
$env:ELECTRON_CACHE = Join-Path $root 'electron-cache'
$env:ELECTRON_BUILDER_CACHE = Join-Path $root 'builder-cache'

if (!(Test-Path -LiteralPath $repo)) {
    Invoke-Checked git @('clone', '--branch', 'main', $origin, $repo)
}
Push-Location $repo
try {
    $remote = Invoke-Checked git @('remote', 'get-url', 'origin')
    $branch = Invoke-Checked git @('branch', '--show-current')
    $changes = Invoke-Checked git @('status', '--porcelain')
    if ($remote -ne $origin -or $branch -ne 'main' -or $changes) {
        throw 'Expected the dedicated, clean Forge3D main checkout.'
    }
    Invoke-Checked git @('fetch', 'origin', 'main')
    Invoke-Checked git @('merge', '--ff-only', 'origin/main')
    $revision = Invoke-Checked git @('rev-parse', 'HEAD')
    if ($revision -ne (Invoke-Checked git @('rev-parse', 'origin/main'))) {
        throw 'The checkout has local commits; not building them as origin/main.'
    }
    "Forge3D revision: $revision"
    Invoke-Checked node @('--version')
    Invoke-Checked npm.cmd @('--version')
    Invoke-Checked npm.cmd @('ci')
    Invoke-Checked npm.cmd @('run', 'test:node')
    Invoke-Checked npm.cmd @('run', 'dist', '--', '--win', '--x64', '--publish', 'never')

    $version = Invoke-Checked node @('-p', "require('./package.json').version")
    $installer = Join-Path $repo "release\Forge3D Setup $version.exe"
    $app = Join-Path $repo 'release\win-unpacked\Forge3D.exe'
    Get-FileHash -LiteralPath $installer -ErrorAction Stop
    Invoke-Checked node @(
        'scripts/mcp-demo.mjs', '--app', $app, '--output', (Join-Path $root 'smoke')
    )
} finally {
    Pop-Location
}
