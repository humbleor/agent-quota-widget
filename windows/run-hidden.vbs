Option Explicit

Dim fso, shell, scriptDir, syncScript, localAppData, configPath, nodeBin, proxyUrl, cmd, procEnv
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
syncScript = fso.BuildPath(scriptDir, "sync.mjs")
localAppData = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%")
configPath = fso.BuildPath(fso.BuildPath(localAppData, "AgentQuota"), "config.json")

nodeBin = "node.exe"
proxyUrl = ""

If fso.FileExists(configPath) Then
  Dim stream, text, re, matches
  Set stream = fso.OpenTextFile(configPath, 1, False)
  text = stream.ReadAll()
  stream.Close

  Set re = New RegExp
  re.Pattern = """nodeBin""\s*:\s*""([^""]+)"""
  Set matches = re.Execute(text)
  If matches.Count > 0 Then
    nodeBin = Replace(matches(0).SubMatches(0), "\\", "\")
  End If

  re.Pattern = """proxyUrl""\s*:\s*""([^""]*)"""
  Set matches = re.Execute(text)
  If matches.Count > 0 Then
    proxyUrl = Replace(matches(0).SubMatches(0), "\\", "\")
  End If
End If

If proxyUrl = "" Then
  On Error Resume Next
  Dim proxyEnable, proxyServer
  proxyEnable = shell.RegRead("HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings\ProxyEnable")
  If Err.Number = 0 And proxyEnable = 1 Then
    proxyServer = Trim(CStr(shell.RegRead("HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings\ProxyServer")))
    If Err.Number = 0 And proxyServer <> "" Then
      Dim regRe, regMatch
      Set regRe = New RegExp
      regRe.IgnoreCase = True
      regRe.Pattern = "https=([^;]+)"
      Set regMatch = regRe.Execute(proxyServer)
      If regMatch.Count > 0 Then
        proxyServer = Trim(regMatch(0).SubMatches(0))
      Else
        regRe.Pattern = "http=([^;]+)"
        Set regMatch = regRe.Execute(proxyServer)
        If regMatch.Count > 0 Then
          proxyServer = Trim(regMatch(0).SubMatches(0))
        ElseIf InStr(proxyServer, ";") > 0 Then
          proxyServer = Trim(Split(proxyServer, ";")(0))
        End If
      End If
      If InStr(proxyServer, "://") = 0 Then
        proxyUrl = "http://" & proxyServer
      Else
        proxyUrl = proxyServer
      End If
    End If
  End If
  Err.Clear
  On Error GoTo 0
End If

Set procEnv = shell.Environment("PROCESS")
procEnv("NO_PROXY") = "127.0.0.1,localhost"
procEnv("AGENT_QUOTA_HIDDEN_CONSOLE") = "1"
If proxyUrl <> "" Then
  procEnv("HTTPS_PROXY") = proxyUrl
  procEnv("HTTP_PROXY") = proxyUrl
End If

cmd = """" & nodeBin & """ --use-env-proxy """ & syncScript & """ --watch --config """ & configPath & """"
' 0 = SW_HIDE (completely hidden, no terminal window)
shell.Run cmd, 0, False
