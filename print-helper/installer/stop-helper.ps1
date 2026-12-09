$ErrorActionPreference = 'Stop'
$node = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'runtime\node.exe'))
# Only stop this installation's private runtime, never system Node or a different helper.
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
    $_.ExecutablePath -and [IO.Path]::GetFullPath($_.ExecutablePath) -eq $node
} | ForEach-Object { Stop-Process -Id $_.ProcessId -ErrorAction Stop }
