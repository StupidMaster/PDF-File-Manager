param(
    [Parameter(Mandatory=$true)][string]$Compiler,
    [Parameter(Mandatory=$true)][string]$NodeExe,
    [Parameter(Mandatory=$true)][string]$PrinterPackage,
    [Parameter(Mandatory=$true)][string]$NodeLicense,
    [Parameter(Mandatory=$true)][string]$SumatraSource
)
$ErrorActionPreference = 'Stop'
$helper = Split-Path $PSScriptRoot -Parent
$build = Join-Path $helper 'build'
$payload = Join-Path $build ('payload-' + [guid]::NewGuid().ToString('N'))
$dist = Join-Path $helper 'dist'
New-Item -ItemType Directory -Force $payload,$dist,(Join-Path $payload 'runtime'),(Join-Path $payload 'node_modules'),(Join-Path $payload 'licenses') | Out-Null
if ((& $NodeExe --version) -ne 'v24.19.0') { throw 'Expected Node.js v24.19.0. Update notices and validate before changing the runtime.' }
$package = Get-Content (Join-Path $PrinterPackage 'package.json') -Raw | ConvertFrom-Json
if ($package.name -ne 'pdf-to-printer' -or $package.version -ne '5.8.0') { throw 'Expected pdf-to-printer 5.8.0.' }
Copy-Item $NodeExe (Join-Path $payload 'runtime\node.exe')
Copy-Item $PrinterPackage (Join-Path $payload 'node_modules\pdf-to-printer') -Recurse
Copy-Item (Join-Path $helper 'server.js') $payload
foreach ($name in @('start-helper.ps1','stop-helper.ps1','config.json','README.txt')) {
    Copy-Item (Join-Path $PSScriptRoot $name) $payload
}
Copy-Item $NodeLicense (Join-Path $payload 'licenses\NODE-LICENSE.txt')
Copy-Item $SumatraSource (Join-Path $payload 'licenses\SumatraPDF-3.4.6-source.zip')
$manifest = Get-ChildItem $payload -File -Recurse | ForEach-Object {
    [pscustomobject]@{ path=$_.FullName.Substring($payload.Length+1); sha256=(Get-FileHash $_.FullName -Algorithm SHA256).Hash }
}
$manifest | ConvertTo-Json | Set-Content (Join-Path $payload 'payload-sha256.json') -Encoding UTF8
& $Compiler "/DPayloadDir=$payload" "/DOutputPath=$dist" (Join-Path $PSScriptRoot 'setup.iss')
if ($LASTEXITCODE -ne 0) { throw "Compiler failed: $LASTEXITCODE" }
$exe = Join-Path $dist 'PDF-Print-Helper-Setup-1.0.0.exe'
(Get-FileHash $exe -Algorithm SHA256).Hash + '  ' + [IO.Path]::GetFileName($exe) | Set-Content ($exe + '.sha256') -Encoding ASCII
Write-Output "Built: $exe"
