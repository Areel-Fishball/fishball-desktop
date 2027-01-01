; The installer for Windows: for the user who runs it, without administrator rights. Made by scripts/package-windows.mjs, which
; defines NAME (what people see), PROGRAM (for folders, the program and the registry), VERSION, NUMBERS, APP_ID, APP (the app's folder), ICON, SIZE (in kB), OUT, and TEST for a build of the branch `staging`.
; NSIS makes the uninstaller by itself. To have it signed, KEEP_UNINSTALLER takes a copy of it, and UNINSTALLER brings the signed one back.
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
Name "$(TITLE)"
OutFile "${OUT}"
; Not to be chosen: what is in this folder is replaced as a whole by an update.
InstallDir "$LOCALAPPDATA\Programs\${PROGRAM}"
ShowInstDetails nevershow
ShowUninstDetails nevershow
VIProductVersion "${NUMBERS}"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "${NAME}"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey LegalCopyright "Copyright 2026 Arrosin"

!include MUI2.nsh
!include x64.nsh
!include FileFunc.nsh
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${PROGRAM}.exe"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PROGRAM}"
!define NOTIFIER "Software\Classes\AppUserModelId\${APP_ID}"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE English
!insertmacro MUI_LANGUAGE SimpChinese
!ifdef TEST
  LangString TITLE ${LANG_ENGLISH} "${NAME} (test version)"
  LangString TITLE ${LANG_SIMPCHINESE} "${NAME} 测试版"
!else
  LangString TITLE ${LANG_ENGLISH} "${NAME}"
  LangString TITLE ${LANG_SIMPCHINESE} "${NAME}"
!endif
!ifdef KEEP_UNINSTALLER
  !uninstfinalize 'cp "%1" "${KEEP_UNINSTALLER}"'
!endif
LangString STILL_OPEN ${LANG_ENGLISH} "${NAME} is still running. Quit it and try again."
LangString STILL_OPEN ${LANG_SIMPCHINESE} "${NAME} 还在运行，请先退出再重试。"
LangString NEEDS_X64 ${LANG_ENGLISH} "${NAME} needs a 64-bit Windows 10 or 11."
LangString NEEDS_X64 ${LANG_SIMPCHINESE} "${NAME} 需要 64 位的 Windows 10 或 11。"

; Asks a running app to quit in its own way, and waits until Windows lets go of its program.
!macro QuitApp un
Function ${un}QuitApp
  IfFileExists "$INSTDIR\${PROGRAM}.exe" 0 gone
  again:
  Exec '"$INSTDIR\${PROGRAM}.exe" --quit'
  StrCpy $R0 0
  wait:
    Sleep 500
    IntOp $R0 $R0 + 1
    ClearErrors
    ; It can only be renamed when nothing runs it.
    Rename "$INSTDIR\${PROGRAM}.exe" "$INSTDIR\${PROGRAM}.old.exe"
    IfErrors 0 free
    IntCmp $R0 60 0 wait
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(STILL_OPEN)" /SD IDCANCEL IDRETRY again
  SetErrorLevel 2
  Abort
  free:
    Rename "$INSTDIR\${PROGRAM}.old.exe" "$INSTDIR\${PROGRAM}.exe"
  gone:
FunctionEnd
!macroend
!insertmacro QuitApp ""
!insertmacro QuitApp "un."

; NSIS itself cannot remove paths of more than 260 characters. Links are removed, not followed.
!macro RemoveFolder path
  nsExec::Exec 'cmd.exe /d /c rd /s /q "\\?\${path}"'
  Pop $0
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "$(NEEDS_X64)" /SD IDOK
    Abort
  ${EndIf}
  ; Also when it was given on the command line, as the folder is emptied.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${PROGRAM}"
FunctionEnd

Section
  Call QuitApp
  !insertmacro RemoveFolder "$INSTDIR"
  SetOutPath "$INSTDIR"
  File /r "${APP}/*"
  !ifdef UNINSTALLER
    File "/oname=Uninstall.exe" "${UNINSTALLER}"
  !else
    WriteUninstaller "$INSTDIR\Uninstall.exe"
  !endif
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\${PROGRAM}.exe"
  ; Windows shows notifications only from programs that it knows by a name.
  WriteRegStr HKCU "${NOTIFIER}" DisplayName "${NAME}"
  WriteRegStr HKCU "${NOTIFIER}" IconUri "$INSTDIR\resources\app\icon.png"
  WriteRegStr HKCU "${UNINSTALL}" DisplayName "$(TITLE)"
  WriteRegStr HKCU "${UNINSTALL}" DisplayVersion "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" DisplayIcon "$INSTDIR\${PROGRAM}.exe"
  WriteRegStr HKCU "${UNINSTALL}" Publisher "Arrosin"
  WriteRegStr HKCU "${UNINSTALL}" InstallLocation "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" UninstallString '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL}" QuietUninstallString '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL}" EstimatedSize ${SIZE}
  WriteRegDWORD HKCU "${UNINSTALL}" NoModify 1
  WriteRegDWORD HKCU "${UNINSTALL}" NoRepair 1
SectionEnd

; Takes the app and the downloaded kernels. The user's conversations and settings stay, for a later installation.
Section Uninstall
  Call un.QuitApp
  SetOutPath "$TEMP"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  !insertmacro RemoveFolder "$LOCALAPPDATA\${PROGRAM}\runtimes"
  !insertmacro RemoveFolder "$LOCALAPPDATA\${PROGRAM}\downloads"
  !insertmacro RemoveFolder "$LOCALAPPDATA\Programs\${PROGRAM}"
  DeleteRegKey HKCU "${NOTIFIER}"
  DeleteRegKey HKCU "${UNINSTALL}"
SectionEnd
