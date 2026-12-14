$ErrorActionPreference = "Stop"

# 避免重复启动多个后台同步实例
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -like "*windows\sync.mjs*" -and $_.CommandLine -like "*--watch*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$syncScript = Join-Path $scriptDir "sync.mjs"
$configPath = Join-Path (Join-Path $env:LOCALAPPDATA "AgentQuota") "config.json"

$nodeBin = "node.exe"
$proxyUrl = ""

if (Test-Path -LiteralPath $configPath) {
  try {
    $cfg = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($cfg.nodeBin) { $nodeBin = [string]$cfg.nodeBin }
    if ($cfg.proxyUrl) { $proxyUrl = [string]$cfg.proxyUrl }
  } catch {}
}

if (-not $proxyUrl) {
  try {
    $reg = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction Stop
    if ($reg.ProxyEnable -eq 1 -and $reg.ProxyServer) {
      $candidate = ([string]$reg.ProxyServer).Trim()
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
      $proxyUrl = $candidate
    }
  } catch {}
}

$env:NO_PROXY = "127.0.0.1,localhost"
$env:AGENT_QUOTA_HIDDEN_CONSOLE = "1"
if ($proxyUrl) {
  $env:HTTPS_PROXY = $proxyUrl
  $env:HTTP_PROXY = $proxyUrl
}

$cmdLine = "`"$nodeBin`" --use-env-proxy `"$syncScript`" --watch --config `"$configPath`""

$cs = @'
using System;
using System.Runtime.InteropServices;

public static class HiddenDesktopLauncher
{
    private const uint GENERIC_ALL = 0x10000000;
    private const uint STARTF_USESHOWWINDOW = 0x00000001;
    private const uint CREATE_NEW_CONSOLE = 0x00000010;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const short SW_HIDE = 0;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public uint dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateDesktop(
        string lpszDesktop, IntPtr lpszDevice, IntPtr pDevmode,
        uint dwFlags, uint dwDesiredAccess, IntPtr lpsa);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseDesktop(IntPtr hDesktop);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(
        string lpApplicationName, string lpCommandLine,
        IntPtr lpProcessAttributes, IntPtr lpThreadAttributes,
        bool bInheritHandles, uint dwCreationFlags,
        IntPtr lpEnvironment, string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    public static uint Launch(string commandLine, string desktopName)
    {
        IntPtr hDesktop = CreateDesktop(desktopName, IntPtr.Zero, IntPtr.Zero, 0, GENERIC_ALL, IntPtr.Zero);
        var si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.dwFlags = STARTF_USESHOWWINDOW;
        si.wShowWindow = SW_HIDE;
        uint flags;
        if (hDesktop != IntPtr.Zero)
        {
            si.lpDesktop = "WinSta0\\" + desktopName;
            flags = CREATE_NEW_CONSOLE;
        }
        else
        {
            flags = CREATE_NO_WINDOW;
        }

        PROCESS_INFORMATION pi;
        bool ok = CreateProcess(null, commandLine, IntPtr.Zero, IntPtr.Zero, false, flags, IntPtr.Zero, null, ref si, out pi);
        if (!ok)
        {
            int err = Marshal.GetLastWin32Error();
            if (hDesktop != IntPtr.Zero) CloseDesktop(hDesktop);
            throw new System.ComponentModel.Win32Exception(err);
        }
        if (hDesktop != IntPtr.Zero)
        {
            // Keep the hidden desktop alive until node.exe and its conhost.exe attach to it.
            System.Threading.Thread.Sleep(1500);
            CloseDesktop(hDesktop);
        }
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        return pi.dwProcessId;
    }
}
'@

Add-Type -TypeDefinition $cs -Language CSharp
[void][HiddenDesktopLauncher]::Launch($cmdLine, "AgentQuotaHidden")
