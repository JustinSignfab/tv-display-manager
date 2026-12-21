' Starts the TV Display Manager in the background (no window, nothing on the taskbar)
' and opens the admin console. If it is already running, just opens the admin console.
Option Explicit
Dim sh, fso, root, port, url, logDir, logFile, i

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = root

' Port 8080 is used by another program on this PC, so 8090 is the default.
port = sh.ExpandEnvironmentStrings("%PORT%")
If port = "%PORT%" Or port = "" Then port = "8090"
url = "http://localhost:" & port

If IsRunning() Then
  ' An update may have been extracted while the old version kept running in the background.
  If RunningVersion() = DiskVersion() Then
    OpenAdmin
    WScript.Quit 0
  End If
  If Not StopServer() Then
    MsgBox "An older version of the TV Display Manager is still running and could not be stopped." & vbCrLf & vbCrLf & _
      "Open Task Manager (Ctrl+Shift+Esc), end ""Node.js JavaScript Runtime"", then open the TV Display Manager again.", vbExclamation, "TV Display Manager"
    WScript.Quit 1
  End If
  ' Wait for the old one to close.
  For i = 1 To 20
    WScript.Sleep 500
    If Not IsRunning() Then Exit For
  Next
End If

If sh.Run("cmd /c where node", 0, True) <> 0 Then
  MsgBox "Node.js is not installed on this PC." & vbCrLf & vbCrLf & _
    "Install the LTS version from https://nodejs.org and try again.", vbExclamation, "TV Display Manager"
  WScript.Quit 1
End If

' First start only: install packages. This window is shown so you can see progress.
If Not fso.FolderExists(root & "\node_modules") Then
  If sh.Run("cmd /c title TV Display Manager - first-time setup & echo Installing what the program needs. This takes about a minute... & npm install --omit=dev", 1, True) <> 0 Then
    MsgBox "First-time setup failed. Check the internet connection and try again.", vbExclamation, "TV Display Manager"
    WScript.Quit 1
  End If
End If

' Server messages go to data\server.log (kept under about 5 MB).
logDir = root & "\data"
If Not fso.FolderExists(logDir) Then fso.CreateFolder logDir
logFile = logDir & "\server.log"
If fso.FileExists(logFile) Then
  If fso.GetFile(logFile).Size > 5000000 Then
    If fso.FileExists(logFile & ".old") Then fso.DeleteFile logFile & ".old"
    fso.MoveFile logFile, logFile & ".old"
  End If
End If

' Start the server hidden (window style 0) and don't wait for it.
sh.Environment("Process")("PORT") = port
sh.Run "cmd /c node server\index.js >> """ & logFile & """ 2>&1", 0, False

' Wait up to 30 seconds for it to answer.
For i = 1 To 60
  WScript.Sleep 500
  If IsRunning() Then
    OpenAdmin
    WScript.Quit 0
  End If
Next

MsgBox "The TV Display Manager did not start." & vbCrLf & vbCrLf & _
  "Details are in:" & vbCrLf & logFile, vbExclamation, "TV Display Manager"
WScript.Quit 1

Function IsRunning()
  Dim http
  IsRunning = False
  On Error Resume Next
  Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
  http.SetTimeouts 1000, 1000, 1000, 2000
  http.Open "GET", url & "/check", False
  http.Send
  If Err.Number = 0 Then
    If http.Status = 200 Then IsRunning = True
  End If
  Err.Clear
  On Error GoTo 0
End Function

' Version the running server reports ("" if it is too old to say).
Function RunningVersion()
  Dim http
  RunningVersion = ""
  On Error Resume Next
  Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
  http.SetTimeouts 1000, 1000, 1000, 2000
  http.Open "GET", url & "/api/version", False
  http.Send
  If Err.Number = 0 Then
    If http.Status = 200 Then RunningVersion = Trim(http.ResponseText)
  End If
  Err.Clear
  On Error GoTo 0
End Function

' Version of the files in this folder (version.txt).
Function DiskVersion()
  DiskVersion = "missing"
  On Error Resume Next
  DiskVersion = Trim(Replace(Replace(fso.OpenTextFile(root & "\version.txt", 1).ReadAll, vbCr, ""), vbLf, ""))
  On Error GoTo 0
End Function

Function StopServer()
  Dim http
  StopServer = False
  On Error Resume Next
  Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
  http.SetTimeouts 1000, 1000, 2000, 5000
  http.Open "POST", url & "/api/server/stop", False
  http.Send
  If Err.Number = 0 Then
    If http.Status = 200 Then StopServer = True
  End If
  Err.Clear
  On Error GoTo 0
End Function

Sub OpenAdmin()
  sh.Run url & "/admin/", 1, False
End Sub
