[CmdletBinding()]
param(
  [switch]$PurgeConfig
)

$ErrorActionPreference = "Stop"
$taskName = "AgentQuotaSync"

$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing) {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  Write-Host "已移除计划任务：$taskName" -ForegroundColor Green
} else {
  Write-Host "未找到计划任务：$taskName" -ForegroundColor Yellow
}

Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine -like "*windows\sync.mjs*" -and $_.CommandLine -like "*--watch*" } |
  ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Host "已停止后台同步进程 (PID=$($_.ProcessId))" -ForegroundColor Green
  }

$configDir = Join-Path $env:LOCALAPPDATA "AgentQuota"
if ($PurgeConfig -and (Test-Path -LiteralPath $configDir)) {
  Remove-Item -LiteralPath $configDir -Recurse -Force
  Write-Host "已删除本地配置目录：$configDir" -ForegroundColor Green
} elseif (Test-Path -LiteralPath $configDir) {
  Write-Host "本地配置保留在：$configDir（如需一并删除请加 -PurgeConfig 参数）"
}
