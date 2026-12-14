[CmdletBinding()]
param(
  [string]$CloudUrl,
  [string]$InviteCode,
  [string]$WriteToken,
  [string]$IcloudDir,
  [string]$ProxyUrl,
  [int]$IntervalMinutes = 5,
  [switch]$SkipTest
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$syncScript = Join-Path $scriptDir "sync.mjs"
$hiddenVbs = Join-Path $scriptDir "run-hidden.vbs"
$taskName = "AgentQuotaSync"

function Get-DetectedProxy {
  foreach ($name in @("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy")) {
    $val = [Environment]::GetEnvironmentVariable($name)
    if ($val -and $val.Trim()) { return $val.Trim() }
  }
  try {
    $reg = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction Stop
    if ($reg.ProxyEnable -eq 1 -and $reg.ProxyServer) {
      $raw = [string]$reg.ProxyServer
      $candidate = $raw.Trim()
      if ($candidate -match 'https=([^;]+)') {
        $candidate = $Matches[1].Trim()
      } elseif ($candidate -match 'http=([^;]+)') {
        $candidate = $Matches[1].Trim()
      } elseif ($candidate -match ';') {
        $candidate = ($candidate -split ';')[0].Trim()
      }
      if ($candidate -and $candidate -notmatch '^[a-zA-Z][a-zA-Z0-9+.-]*://') {
        $candidate = "http://$candidate"
      }
      return $candidate
    }
  } catch {}
  return ""
}

function Read-SecretPrompt([string]$Prompt) {
  $secure = Read-Host $Prompt -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr).Trim()
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw "未找到 node.exe，请先安装 Node.js 22+。"
}
$nodeBin = $nodeCmd.Source

$agyCmd = Get-Command agy -ErrorAction SilentlyContinue
$agyBin = if ($agyCmd) { $agyCmd.Source } else { "" }

$configDir = Join-Path $env:LOCALAPPDATA "AgentQuota"
$configPath = Join-Path $configDir "config.json"

$existing = $null
if (Test-Path -LiteralPath $configPath) {
  try {
    $existing = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {}
}

$detectedProxy = Get-DetectedProxy
$issuedReadToken = ""

if (-not $CloudUrl -and -not $IcloudDir) {
  Write-Host "=== Agent Quota Windows 无黑框静默同步安装 ===" -ForegroundColor Cyan
  Write-Host ""
  $defaultUrl = if ($existing -and $existing.cloudUrl) { [string]$existing.cloudUrl } else { "" }
  if ($defaultUrl) {
    $inputUrl = (Read-Host "Cloudflare 网址（直接回车沿用 $defaultUrl）").Trim()
    $CloudUrl = if ($inputUrl) { $inputUrl } else { $defaultUrl }
  } else {
    $CloudUrl = (Read-Host "请输入中转服务网址（例如 https://agent-quota-relay.xxx.workers.dev，不启用云端请直接回车）").Trim()
  }
}

if (-not $ProxyUrl) {
  $defaultProxy = if ($detectedProxy) { $detectedProxy } elseif ($existing -and $existing.proxyUrl) { [string]$existing.proxyUrl } else { "" }
  if ($defaultProxy) {
    $enteredProxy = (Read-Host "代理地址（自动检测到 $defaultProxy，直接回车使用；不需要代理请输入 none）").Trim()
    if ($enteredProxy -eq "none") {
      $ProxyUrl = ""
    } elseif ($enteredProxy) {
      $ProxyUrl = $enteredProxy
    } else {
      $ProxyUrl = $defaultProxy
    }
  }
}

if ($CloudUrl -and -not $WriteToken) {
  $hasExistingToken = $existing -and $existing.writeToken
  if (-not $InviteCode) {
    if ($hasExistingToken) {
      Write-Host "检测到本机已有同步密钥：直接回车沿用；输入邀请码可重新申请新配对；也可留空后手工填 WRITE_TOKEN。" -ForegroundColor Gray
    } else {
      Write-Host "配对方式：有朋友给的【邀请码】直接输入即可自动生成专属密钥；自建用户请直接回车改填 WRITE_TOKEN。" -ForegroundColor Gray
    }
    $InviteCode = (Read-Host "邀请码（没有请直接回车）").Trim()
  }

  if ($InviteCode) {
    Write-Host "正在使用邀请码申请你的专属隔离密钥..." -ForegroundColor Yellow
    $prevNoProxy = $env:NO_PROXY
    $prevHttpsProxy = $env:HTTPS_PROXY
    $prevHttpProxy = $env:HTTP_PROXY
    $prevInvite = $env:AGENT_QUOTA_INVITE_CODE
    try {
      $env:NO_PROXY = "127.0.0.1,localhost"
      if ($ProxyUrl) {
        $env:HTTPS_PROXY = $ProxyUrl
        $env:HTTP_PROXY = $ProxyUrl
      }
      $env:AGENT_QUOTA_INVITE_CODE = $InviteCode
      $regRaw = & $nodeBin --use-env-proxy $syncScript --register $CloudUrl
      if ($LASTEXITCODE -ne 0) {
        throw "邀请码注册失败，请检查邀请码、网址和代理设置。"
      }
      $regJson = $regRaw | ConvertFrom-Json
      $WriteToken = [string]$regJson.writeToken
      $issuedReadToken = [string]$regJson.readToken
      Write-Host "已成功申请你的专属配对密钥！" -ForegroundColor Green
    } finally {
      $env:NO_PROXY = $prevNoProxy
      $env:HTTPS_PROXY = $prevHttpsProxy
      $env:HTTP_PROXY = $prevHttpProxy
      $env:AGENT_QUOTA_INVITE_CODE = $prevInvite
    }
  } else {
    $promptToken = if ($hasExistingToken) {
      "写入密钥 WRITE_TOKEN（直接回车沿用已保存密钥，或重新输入）"
    } else {
      "请输入写入密钥 WRITE_TOKEN（输入时隐藏显示）"
    }
    $enteredToken = Read-SecretPrompt $promptToken
    $WriteToken = if ($enteredToken) { $enteredToken } elseif ($hasExistingToken) { [string]$existing.writeToken } else { "" }
  }
}

if (-not $IcloudDir -and -not $PSBoundParameters.ContainsKey("IcloudDir")) {
  $defaultIcloud = if ($existing -and $existing.icloudDir) { [string]$existing.icloudDir } else { "" }
  $icloudPrompt = if ($defaultIcloud) {
    "可选：iCloud Drive 文件夹（直接回车沿用 $defaultIcloud）"
  } else {
    "可选：如需同时同步到本地 iCloud Drive 文件夹，请粘贴路径（不需要请直接回车）"
  }
  $enteredIcloud = (Read-Host $icloudPrompt).Trim()
  $IcloudDir = if ($enteredIcloud) { $enteredIcloud } else { $defaultIcloud }
}

if (-not $CloudUrl -and -not $IcloudDir) {
  throw "至少需要配置中转网址或本地 iCloud 文件夹之一。"
}

if ($CloudUrl) {
  if ($CloudUrl -notmatch '^https://') {
    throw "中转网址必须以 https:// 开头。"
  }
  if (-not $WriteToken) {
    throw "配置中转网址时必须填写邀请码或 WRITE_TOKEN。"
  }
}

if ($IcloudDir -and -not (Test-Path -LiteralPath $IcloudDir -PathType Container)) {
  throw "指定的 iCloud 文件夹不存在：$IcloudDir"
}

New-Item -ItemType Directory -Path $configDir -Force | Out-Null

$config = [ordered]@{
  cloudUrl        = $CloudUrl
  writeToken      = $WriteToken
  icloudDir       = $IcloudDir
  proxyUrl        = $ProxyUrl
  nodeBin         = $nodeBin
  agyBin          = $agyBin
  intervalMinutes = [Math]::Max(1, $IntervalMinutes)
}

$json = $config | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($configPath, $json + "`n", (New-Object System.Text.UTF8Encoding($false)))

# 仅允许当前 Windows 用户读写配置文件
& icacls $configPath /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null

Write-Host "已保存私有配置到：$configPath" -ForegroundColor Green

if (-not $SkipTest) {
  Write-Host "正在试跑一次同步以验证配置..." -ForegroundColor Yellow
  $prevNoProxy = $env:NO_PROXY
  $prevHttpsProxy = $env:HTTPS_PROXY
  $prevHttpProxy = $env:HTTP_PROXY
  try {
    $env:NO_PROXY = "127.0.0.1,localhost"
    if ($ProxyUrl) {
      $env:HTTPS_PROXY = $ProxyUrl
      $env:HTTP_PROXY = $ProxyUrl
    }
    & $nodeBin --use-env-proxy $syncScript --config $configPath
    if ($LASTEXITCODE -ne 0) {
      throw "首次同步失败，请检查网址、密钥、代理设置与网络后重试。"
    }
  } finally {
    $env:NO_PROXY = $prevNoProxy
    $env:HTTPS_PROXY = $prevHttpsProxy
    $env:HTTP_PROXY = $prevHttpProxy
  }
}

# 清理旧的后台同步进程，避免重复运行
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine -like "*windows\sync.mjs*" -and $_.CommandLine -like "*--watch*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "//B //NoLogo `"$hiddenVbs`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 2)

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description "Agent Quota 后台静默同步（无黑框）" `
  -Force | Out-Null

Start-ScheduledTask -TaskName $taskName

# Windows 11 默认终端为 Windows Terminal 时，agy.exe 内部的后台自检子进程可能被 DCOM 委派弹出闪框。
# 仅在检测到默认终端不是 Windows Console Host 时给出友好询问，不静默修改其他用户的系统设置。
try {
  $consoleHostGuid = "{B23D10C0-E52E-411E-9D5B-C09FDF709C7D}"
  $startupKey = "HKCU:\Console\%%Startup"
  $cur = Get-ItemProperty -Path $startupKey -ErrorAction SilentlyContinue
  if (-not $cur -or $cur.DelegationConsole -ne $consoleHostGuid -or $cur.DelegationTerminal -ne $consoleHostGuid) {
    Write-Host ""
    Write-Host "提示：Windows 11 默认终端委派给 Windows Terminal 时，agy.exe 约每 15 分钟的后台自检可能闪一下终端。" -ForegroundColor Yellow
    $ans = (Read-Host "是否将「默认终端应用程序」设为 Windows 控制台主机以彻底消除闪框？（不影响手动打开 Windows Terminal）[Y/n]").Trim()
    if (-not $ans -or $ans -match '^(y|yes)$') {
      if (-not (Test-Path -LiteralPath $startupKey)) {
        New-Item -Path $startupKey -Force | Out-Null
      }
      Set-ItemProperty -Path $startupKey -Name "DelegationConsole" -Value $consoleHostGuid
      Set-ItemProperty -Path $startupKey -Name "DelegationTerminal" -Value $consoleHostGuid
      Write-Host "已将默认终端设为 Windows 控制台主机（随时可在 Windows Terminal → 设置 → 启动 中改回）。" -ForegroundColor Green
    }
  }
} catch {}

Write-Host ""
Write-Host "安装完成！Agent Quota 已在隐藏桌面静默运行，以后开机登录也会自动启动（无黑框窗口）。" -ForegroundColor Green

if ($issuedReadToken) {
  Write-Host ""
  Write-Host "================ 手机端配置信息（请妥善保存） ================" -ForegroundColor Cyan
  Write-Host "中转网址 : $CloudUrl" -ForegroundColor White
  Write-Host "读取密码 : $issuedReadToken" -ForegroundColor Yellow
  Write-Host "提示：请把上面两行填到 iPhone (Scriptable) 或 Android (Agent Quota App) 里。" -ForegroundColor Gray
  Write-Host "      读取密码仅显示这一次，请复制到手机或备忘录，切勿公开分享。" -ForegroundColor Gray
  Write-Host "==============================================================" -ForegroundColor Cyan
}

Write-Host ""
Write-Host "如需停止并卸载，请运行：powershell -ExecutionPolicy Bypass -File windows\uninstall-task.ps1"
