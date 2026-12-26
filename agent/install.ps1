# Chạy PowerShell (Run as Administrator) trong thư mục agent, đăng nhập đúng user sẽ dùng PC
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$user = "$env:USERDOMAIN\$env:USERNAME"
foreach ($f in 'config.json','ca.crt') { if (-not (Test-Path "$dir\$f")) { throw "Thiếu $f" } }
Push-Location $dir
try { npm ci --omit=dev; if ($LASTEXITCODE -ne 0) { throw "npm ci thất bại" } } finally { Pop-Location }
# chỉ user này, Administrators và SYSTEM được sửa thư mục agent
icacls $dir /inheritance:r /grant:r "${user}:(OI)(CI)M" "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null
$node = (Get-Command node).Source
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" `"$dir\agent.js`"" -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$set = New-ScheduledTaskSettingsSet -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit 0 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'IoTAgent' -Action $action -Trigger $trigger -Settings $set -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName 'IoTAgent'
Write-Host "Đã cài. Xem log: $dir\agent.log"
