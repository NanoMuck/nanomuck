; NanoMuck installer hooks (bundle.windows.nsis.installerHooks in tauri.conf.json).
;
; The packaged service (nanomuckd.exe) runs as two processes: a launcher and the
; service itself. After the window is closed it ends by itself, in a few seconds or when the
; build that still runs is done; until then it keeps nanomuckd.exe locked. Without stopping it,
; an uninstall leaves the file behind and an upgrade cannot replace it, or the new app finds
; the old service on its port and uses it. Before installing or uninstalling, wait a moment
; for it, then stop every nanomuckd.exe started from this install folder, after asking: a
; running build or simulation stops; results already written to project folders stay.
!include LogicLib.nsh

; $0 becomes "10" when PROGRAM runs from this install folder and "0" when it does not. Everything else
; ("2", "error", "timeout") means the question could not be asked, which is never treated as "it runs".
; The folder travels in an environment variable: an apostrophe in it (a Windows account named O'Brien)
; would end the PowerShell text it was written into.
!macro NANOMUCK_FIND PROGRAM
  StrCpy $0 $INSTDIR
  System::Call 'kernel32::SetEnvironmentVariable(t "NANOMUCK_INSTALL_DIR", t r0)'
  ; The installer is 32-bit: its PowerShell cannot read a 64-bit process's path through
  ; Get-Process (empty), so ask WMI, which reports ExecutablePath across bitness.
  nsExec::ExecToStack `powershell.exe -NoProfile -NonInteractive -Command "try { $$d = $$env:NANOMUCK_INSTALL_DIR.TrimEnd('\') + '\'; if ($$d.Length -lt 4) { exit 2 }; if (Get-CimInstance Win32_Process -Filter 'Name=''${PROGRAM}''' -ErrorAction Stop | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$d, 'OrdinalIgnoreCase') }) { exit 10 }; exit 0 } catch { exit 2 }"`
  Pop $0
  Pop $1
!macroend

; Before anything is touched: an open window may hold unsaved edits, and its service stays while it is open.
; Not asked in a silent run or in an update the app started itself (it has closed by then; PassiveMode and
; UpdateMode are the template's).
!macro NANOMUCK_ASK_TO_CLOSE
  ${IfNot} ${Silent}
  ${AndIf} $PassiveMode <> 1
  ${AndIf} $UpdateMode <> 1
    nanomuck_open:
    !insertmacro NANOMUCK_FIND "nanomuck.exe"
    ${If} $0 == "10"
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "NanoMuck is open. Save your files and close its window, then choose Retry. If you have just closed it, wait a few seconds first. Nothing has been changed yet." IDRETRY nanomuck_open
      Abort
    ${EndIf}
  ${EndIf}
!macroend

; The window may have been closed a second ago: its service is on its way out. Up to six looks, about
; 15 seconds: each look is a start of PowerShell.
; An update that the program started itself meets no question: the program asked its service what runs just
; before, and nobody would be there to answer.
!macro NANOMUCK_STOP_SERVICE
  StrCpy $2 0
  ${Do}
    !insertmacro NANOMUCK_FIND "nanomuckd.exe"
    IntOp $2 $2 + 1
    ${If} $0 != "10"
    ${OrIf} $2 >= 6
      ${ExitDo}
    ${EndIf}
    ${If} $2 = 1
      DetailPrint "Waiting for the NanoMuck background service to end"
    ${EndIf}
    Sleep 1000
  ${Loop}
  ${If} $0 == "10"
    ${If} $UpdateMode <> 1
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "The NanoMuck background service is still running. A build or simulation that is running will stop; results already saved in your projects are kept.$\r$\n$\r$\nStop the service and continue?" /SD IDOK IDOK nanomuck_stop
      Abort
      nanomuck_stop:
    ${EndIf}
    nsExec::ExecToStack `powershell.exe -NoProfile -NonInteractive -Command "try { $$d = $$env:NANOMUCK_INSTALL_DIR.TrimEnd('\') + '\'; if ($$d.Length -lt 4) { exit 2 }; Get-CimInstance Win32_Process -Filter 'Name=''nanomuckd.exe''' -ErrorAction Stop | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$d, 'OrdinalIgnoreCase') } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 1500 } catch { exit 2 }"`
    Pop $0
    Pop $1
  ${EndIf}
!macroend

; Which program Windows opens a project file with, for this person only, as the installation is. Not Tauri's
; fileAssociations: it writes the path without quotes (an account name with a space), and after a second
; installation its uninstaller leaves the ending behind, pointing at nothing.
; .nanomuck is ours. .sbproj, the ending of older versions, belongs to MATLAB on many PCs: NanoMuck only
; stands in its "Open with" list, and its default is never written.
!ifndef NANOMUCK_CLASSES  ; a test runs these macros on a key of its own
  !define NANOMUCK_CLASSES "Software\Classes"
!endif

; Without this the Explorer shows the new picture only after the next sign-in (SHCNE_ASSOCCHANGED).
!macro NANOMUCK_TELL_EXPLORER
  !if "${NANOMUCK_CLASSES}" == "Software\Classes"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  !endif
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "${NANOMUCK_CLASSES}\NanoMuck.Project" "" "NanoMuck project"
  ; Windows hides the endings it knows, and the guides tell a project by its ending.
  WriteRegStr HKCU "${NANOMUCK_CLASSES}\NanoMuck.Project" "AlwaysShowExt" ""
  WriteRegStr HKCU "${NANOMUCK_CLASSES}\NanoMuck.Project\DefaultIcon" "" '"$INSTDIR\nanomuck.exe",0'
  WriteRegStr HKCU "${NANOMUCK_CLASSES}\NanoMuck.Project\shell\open\command" "" '"$INSTDIR\nanomuck.exe" "%1"'
  WriteRegStr HKCU "${NANOMUCK_CLASSES}\.nanomuck" "" "NanoMuck.Project"
  WriteRegStr HKCU "${NANOMUCK_CLASSES}\.nanomuck\OpenWithProgids" "NanoMuck.Project" ""
  WriteRegStr HKCU "${NANOMUCK_CLASSES}\.sbproj\OpenWithProgids" "NanoMuck.Project" ""
  !insertmacro NANOMUCK_TELL_EXPLORER
!macroend

; Takes back what is ours and nothing else. Not in an update: the new version is there in a moment.
!macro NANOMUCK_FORGET_FILES
  ${If} $UpdateMode <> 1
    ReadRegStr $0 HKCU "${NANOMUCK_CLASSES}\.nanomuck" ""
    ${If} $0 == "NanoMuck.Project"
      DeleteRegValue HKCU "${NANOMUCK_CLASSES}\.nanomuck" ""
    ${EndIf}
    DeleteRegValue HKCU "${NANOMUCK_CLASSES}\.nanomuck\OpenWithProgids" "NanoMuck.Project"
    DeleteRegValue HKCU "${NANOMUCK_CLASSES}\.sbproj\OpenWithProgids" "NanoMuck.Project"
    DeleteRegKey HKCU "${NANOMUCK_CLASSES}\NanoMuck.Project"
    DeleteRegKey /ifempty HKCU "${NANOMUCK_CLASSES}\.nanomuck\OpenWithProgids"
    DeleteRegKey /ifempty HKCU "${NANOMUCK_CLASSES}\.nanomuck"
    DeleteRegKey /ifempty HKCU "${NANOMUCK_CLASSES}\.sbproj\OpenWithProgids"
    DeleteRegKey /ifempty HKCU "${NANOMUCK_CLASSES}\.sbproj"
    !insertmacro NANOMUCK_TELL_EXPLORER
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro NANOMUCK_ASK_TO_CLOSE
  !insertmacro NANOMUCK_STOP_SERVICE
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro NANOMUCK_ASK_TO_CLOSE
  !insertmacro NANOMUCK_STOP_SERVICE
!macroend

; The uninstall section of the template deletes $INSTDIR\uninstall.exe near its end. That works when Windows
; (Settings, Apps) starts the uninstaller: NSIS then runs a copy of it from %TEMP%, so the original is not in
; use. It cannot work when the installer's "Already installed" page starts it ("Uninstall NanoMuck"): that
; page passes _?=<install folder>, which "stops the uninstaller from copying itself to the temporary directory"
; (NSIS manual, 3.2.2), so the uninstaller runs in place and a program that is running cannot be deleted. The
; template does not delete it afterwards either, so an 82 KB uninstall.exe stayed in the install folder (seen on
; this development PC after the owner's own uninstall of 0.5.0-beta.1). Windows does allow a running program to be
; moved within its volume, so move the file out of the install folder, into %TEMP%, and try to remove the folder
; (only an empty folder goes: the person's own files, such as the setup record, stay). If the move is refused
; (%TEMP% on another volume) nothing changes: the file stays, as before. When Windows starts the uninstaller the
; template's own Delete has already removed the file, so this does nothing.
; Not run on a real uninstall yet: it compiles (scripts/ notes in docs/BETA_VERIFICATION.md) and the Windows
; behaviour it relies on (delete refused, move allowed, for a running program) was measured on a copy of ping.exe.
!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro NANOMUCK_FORGET_FILES
  ${If} ${FileExists} "$INSTDIR\uninstall.exe"
    GetTempFileName $0
    Delete $0
    ClearErrors
    Rename "$INSTDIR\uninstall.exe" $0
    ${IfNot} ${Errors}
      Delete /REBOOTOK $0
      RMDir "$INSTDIR"
    ${EndIf}
  ${EndIf}
!macroend
