Option Explicit

Dim fso, shell, scriptDir, launcherScript, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
launcherScript = fso.BuildPath(scriptDir, "launch-hidden.ps1")

' Launch PowerShell completely hidden (0 = SW_HIDE); it creates an off-screen
' hidden desktop ("AgentQuotaHidden") and spawns node.exe there so even detached
' console grandchildren (e.g. agy.exe background checks) cannot flash on screen.
cmd = "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & launcherScript & """"
shell.Run cmd, 0, False
