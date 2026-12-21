' Stops the TV Display Manager running in the background.
' TVs keep showing their last data until it is started again.
Option Explicit
Dim sh, port, http, ok

Set sh = CreateObject("WScript.Shell")
port = sh.ExpandEnvironmentStrings("%PORT%")
If port = "%PORT%" Or port = "" Then port = "8090"

ok = False
On Error Resume Next
Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
http.SetTimeouts 1000, 1000, 2000, 5000
http.Open "POST", "http://localhost:" & port & "/api/server/stop", False
http.Send
If Err.Number = 0 Then
  If http.Status = 200 Then ok = True
End If
On Error GoTo 0

If ok Then
  MsgBox "The TV Display Manager has stopped.", vbInformation, "TV Display Manager"
Else
  MsgBox "The TV Display Manager was not running.", vbInformation, "TV Display Manager"
End If
