param([ValidateRange(1024,65535)][int]$Port = 9100)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$log = Join-Path $root 'helper-error.log'
try {
    $config = Get-Content (Join-Path $root 'config.json') -Raw | ConvertFrom-Json
    $origins = @($config.allowedOrigins)
    if (!$origins.Count -or $origins -contains '*') { throw 'Invalid allowedOrigins in config.json.' }
    $env:PDF_PRINT_HELPER_ALLOWED_ORIGINS = $origins -join ','
    $env:PDF_PRINT_HELPER_PORT = "$Port"
    # Do not replace another helper or interfere with its queued print jobs.
    $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($listener) {
        $health = Invoke-RestMethod "http://127.0.0.1:$Port/health" -TimeoutSec 5
        if ($health.service -ne 'PDF File Manager Print Helper') { throw "Port $Port is used by another application." }
        $null = Invoke-WebRequest "http://127.0.0.1:$Port/health" -Headers @{Origin='https://stupidmaster.github.io'} -UseBasicParsing -TimeoutSec 5
        exit 0
    }
    $node = Join-Path $root 'runtime\node.exe'
    $server = Join-Path $root 'server.js'
    $child = Start-Process -FilePath $node -ArgumentList ('"' + $server + '"') -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput (Join-Path $root 'helper.log') -RedirectStandardError $log -PassThru
    for ($attempt=0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Milliseconds 200
        $child.Refresh()
        if ($child.HasExited) { throw 'The helper stopped. See helper-error.log for details.' }
        try {
            $health = Invoke-RestMethod "http://127.0.0.1:$Port/health" -Headers @{Origin='https://stupidmaster.github.io'} -TimeoutSec 1
            if ($health.ok) { exit 0 }
        } catch { }
    }
    throw 'The helper did not respond within 6 seconds. See helper-error.log.'
} catch {
    $message = "Could not start PDF File Manager Print Helper: $($_.Exception.Message)`r`nIf an older helper is running, close it before starting this installation."
    Add-Content -LiteralPath (Join-Path $root 'startup-error.log') -Value "$(Get-Date -Format o) $message"
    # Interactive starts explain errors; unattended startup keeps a diagnostic log.
    if ($env:PDF_HELPER_SHOW_ERRORS -eq '1') {
        Add-Type -AssemblyName System.Windows.Forms
        [Windows.Forms.MessageBox]::Show($message, 'PDF File Manager Print Helper') | Out-Null
    }
    exit 1
}
