param([Parameter(Mandatory=$true)][string]$Installer, [Parameter(Mandatory=$true)][string]$TestDirectory)
$ErrorActionPreference = 'Stop'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$runName = 'PDFFileManagerPrintHelper'
$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{0C83159D-4485-4423-80FA-AD41030A923C}_is1'
function Assert($Condition, $Message) { if (!$Condition) { throw $Message }; Write-Output "PASS: $Message" }
Assert (!(Test-Path $TestDirectory)) 'Test installation directory is new'
Assert (!(Test-Path $uninstallKey)) 'No existing installer-managed installation'
Assert (!(Get-ItemProperty $runKey -Name $runName -ErrorAction SilentlyContinue)) 'No existing startup value will be replaced'
$shortcutDir = Join-Path ([Environment]::GetFolderPath('Programs')) 'PDF File Manager Print Helper'
Assert (!(Test-Path $shortcutDir)) 'No existing Start menu shortcuts will be replaced'
$production = Get-NetTCPConnection -LocalPort 9100 -State Listen
$null = Invoke-RestMethod 'http://127.0.0.1:9100/health' -Headers @{Origin='https://stupidmaster.github.io'}
Assert (!(Get-NetTCPConnection -LocalPort 19100 -State Listen -ErrorAction SilentlyContinue)) 'Isolated test port is free'
try {
    $p = Start-Process -FilePath $Installer -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART',('/DIR="' + $TestDirectory + '"')) -WindowStyle Hidden -Wait -PassThru
    Assert ($p.ExitCode -eq 0) 'Silent install succeeds'
    $startup = (Get-ItemProperty $runKey -Name $runName).$runName
    Assert ($startup.Contains($TestDirectory) -and $startup.Contains('start-helper.ps1')) 'Automatic sign-in startup points at installed helper'
    Assert (Test-Path (Join-Path $shortcutDir 'Start Print Helper.lnk')) 'Start menu shortcut is created'
    $configPath = Join-Path $TestDirectory 'config.json'
    $config = Get-Content $configPath -Raw | ConvertFrom-Json
    Assert ($config.allowedOrigins -contains 'https://stupidmaster.github.io') 'GitHub Pages is allowed without machine-specific environment settings'
    $config | Add-Member -NotePropertyName testMarker -NotePropertyValue 'preserved'
    $config | ConvertTo-Json | Set-Content $configPath -Encoding UTF8
    $start = Join-Path $TestDirectory 'start-helper.ps1'
    $p = Start-Process powershell.exe -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $start + '"'),'-Port','19100') -WindowStyle Hidden -PassThru
    $p.WaitForExit()
    Assert ($p.ExitCode -eq 0) 'Bundled runtime starts on isolated port'
    foreach ($origin in @('https://stupidmaster.github.io','https://soms.local')) {
        $response = Invoke-WebRequest 'http://127.0.0.1:19100/printers' -Headers @{Origin=$origin} -UseBasicParsing
        Assert ($response.StatusCode -eq 200 -and $response.Headers['Access-Control-Allow-Origin'] -eq $origin) "Printer detection accepts $origin"
        $inventory = $response.Content | ConvertFrom-Json
        Assert ($inventory.ok -and $inventory.recommendedPrinter.name) 'Windows printer inventory succeeds'
    }
    $status=0
    try { Invoke-WebRequest 'http://127.0.0.1:19100/health' -Headers @{Origin='https://example.com'} -UseBasicParsing | Out-Null } catch { $status = [int]$_.Exception.Response.StatusCode }
    Assert ($status -eq 403) 'Unrelated website remains blocked'
    $preflight = Invoke-WebRequest 'http://127.0.0.1:19100/print' -Method Options -Headers @{Origin='https://stupidmaster.github.io';'Access-Control-Request-Method'='POST';'Access-Control-Request-Headers'='content-type';'Access-Control-Request-Private-Network'='true'} -UseBasicParsing
    Assert ($preflight.StatusCode -eq 204 -and $preflight.Headers['Access-Control-Allow-Private-Network'] -eq 'true') 'Browser print preflight succeeds without printing'
    $p = Start-Process -FilePath $Installer -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART',('/DIR="' + $TestDirectory + '"')) -WindowStyle Hidden -Wait -PassThru
    Assert ($p.ExitCode -eq 0) 'Reinstall stops only the bundled runtime and updates successfully'
    Assert ((Get-Content $configPath -Raw | ConvertFrom-Json).testMarker -eq 'preserved') 'Reinstall preserves user configuration'
    $p = Start-Process powershell.exe -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $start + '"'),'-Port','19100') -WindowStyle Hidden -PassThru
    $p.WaitForExit()
    Assert ($p.ExitCode -eq 0) 'Updated helper starts successfully'
} finally {
    $uninstaller = Join-Path $TestDirectory 'unins000.exe'
    if (Test-Path $uninstaller) {
        $p = Start-Process $uninstaller -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART') -WindowStyle Hidden -Wait -PassThru
        Assert ($p.ExitCode -eq 0) 'Uninstall succeeds'
    }
}
Assert (!(Get-ItemProperty $runKey -Name $runName -ErrorAction SilentlyContinue)) 'Uninstall removes startup registration'
Assert (!(Test-Path (Join-Path $TestDirectory 'runtime\node.exe'))) 'Uninstall removes bundled runtime'
Assert (!(Get-NetTCPConnection -LocalPort 19100 -State Listen -ErrorAction SilentlyContinue)) 'Uninstall stops its own helper'
Assert ((Get-NetTCPConnection -LocalPort 9100 -State Listen).OwningProcess -eq $production.OwningProcess) 'Existing production helper is untouched'
Write-Output 'Installer validation complete. No print jobs were submitted.'
