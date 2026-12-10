param(
    [string]$TaskName = "EnglishDailyTraining10AM",
    [string]$TriggerTime = "10:00"
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$PythonW = Join-Path $ProjectRoot ".venv\Scripts\pythonw.exe"
$PythonExe = Join-Path $ProjectRoot ".venv\Scripts\python.exe"
$ScriptPath = Join-Path $ProjectRoot "scripts\generate_daily.py"

if (Test-Path $PythonW) {
    $Exec = $PythonW
} elseif (Test-Path $PythonExe) {
    $Exec = $PythonExe
} else {
    throw "未找到虚拟环境 Python: $PythonExe"
}

$Action = New-ScheduledTaskAction `
    -Execute $Exec `
    -Argument "`"$ScriptPath`"" `
    -WorkingDirectory $ProjectRoot

$Trigger = New-ScheduledTaskTrigger -Daily -At $TriggerTime

$Settings = New-ScheduledTaskSettingsSet `
    -StartWhenAvailable `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 15) `
    -MultipleInstances IgnoreNew

$Principal = New-ScheduledTaskPrincipal `
    -UserId $env:USERNAME `
    -LogonType Interactive `
    -RunLevel Limited

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $Action `
    -Trigger $Trigger `
    -Settings $Settings `
    -Principal $Principal `
    -Description "每天上午 10:00 自动解锁并生成当天东南亚差旅英语训练网页与语音（支持开机补跑）。" `
    -Force | Out-Null

$Task = Get-ScheduledTask -TaskName $TaskName
Write-Host "已成功注册 Windows 定时任务：$TaskName" -ForegroundColor Green
Write-Host "  触发时间：每日 $TriggerTime"
Write-Host "  开机补跑 (StartWhenAvailable)：$($Task.Settings.StartWhenAvailable)"
Write-Host "  电池模式允许运行：$((-not $Task.Settings.DisallowStartIfOnBatteries))"
Write-Host "  执行程序：$Exec `"$ScriptPath`""
