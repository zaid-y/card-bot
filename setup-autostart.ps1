# Starts the bot hidden when you sign in to Windows, and stops it cleanly (offline message + hide trap
# channel) when you shut down or restart. Run once:  powershell -ExecutionPolicy Bypass -File setup-autostart.ps1
# Undo:  powershell -ExecutionPolicy Bypass -File setup-autostart.ps1 -Remove
param([switch]$Remove)
$dir = $PSScriptRoot
$node = (Get-Command node).Source

Unregister-ScheduledTask -TaskName 'Card Bot', 'Card Bot Stop' -Confirm:$false -ErrorAction SilentlyContinue
if ($Remove) { 'Removed both tasks.'; return }

$me = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive
# No time limit (the default kills tasks after 3 days), keep running on battery, restart if it fails to start.
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

$start = New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $dir `
  -Argument "-NoProfile -WindowStyle Hidden -Command `"& '$dir\start-hidden.cmd'`""
Register-ScheduledTask -TaskName 'Card Bot' -Action $start -Trigger (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME") `
  -Principal $me -Settings $settings -Description 'Starts the Discord card bot when you sign in.' | Out-Null

# Event 1074 (User32) is written the moment a shutdown or restart begins, before apps are closed.
$class = Get-CimClass -Namespace root/Microsoft/Windows/TaskScheduler -ClassName MSFT_TaskEventTrigger
$onShutdown = New-CimInstance -CimClass $class -ClientOnly
$onShutdown.Enabled = $true
$onShutdown.Subscription = '<QueryList><Query Id="0" Path="System"><Select Path="System">*[System[Provider[@Name=''User32''] and EventID=1074]]</Select></Query></QueryList>'
$stop = New-ScheduledTaskAction -Execute $node -WorkingDirectory $dir -Argument "-e `"require('fs').writeFileSync('stop.flag','')`""
Register-ScheduledTask -TaskName 'Card Bot Stop' -Action $stop -Trigger $onShutdown -Principal $me `
  -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries) `
  -Description 'Tells the Discord card bot to go offline cleanly when Windows shuts down.' | Out-Null

'Done. "Card Bot" starts at sign-in; "Card Bot Stop" runs on shutdown/restart.'
