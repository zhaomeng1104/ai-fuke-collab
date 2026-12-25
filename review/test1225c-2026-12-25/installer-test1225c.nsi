Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"

!define APPNAME "AI批量复刻"
!define APPVER "7.15.37"
!define PAYLOAD "F:\2026-12-24-22-41-52\test1225c\payload"
!define ICON "C:\Users\Administrator\Documents\deepseek-harness\default-workspace\aifuke-71537-test\build\bluepurple.ico"

Name "${APPNAME} v${APPVER} test1225c"
OutFile "D:\AI-fuke-7.15.37-test1225c-setup.exe"
InstallDir "D:\AI批量复刻-7.15.37"
RequestExecutionLevel user
SetCompress force
SetCompressor zlib
SetDatablockOptimize on
ShowInstDetails show
ShowUninstDetails show
BrandingText "${APPNAME} v${APPVER}"

VIProductVersion "7.15.37.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "FileVersion" "${APPVER}"
VIAddVersionKey "ProductVersion" "${APPVER}"
VIAddVersionKey "FileDescription" "${APPNAME} v${APPVER} test1225c NSIS 单文件安装包"
VIAddVersionKey "LegalCopyright" "${APPNAME}"

Icon "${ICON}"
UninstallIcon "${ICON}"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\AI批量复刻.exe"
!define MUI_FINISHPAGE_RUN_TEXT "运行 AI批量复刻"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Var MyUninstallKey
Var MyDesktopLink
Var MyStartMenu
Var MyQA

Function .onInit
  StrCpy $MyUninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\AI批量复刻-7.15.37-test1225c"
  StrCpy $MyDesktopLink "AI批量复刻.lnk"
  StrCpy $MyStartMenu "AI批量复刻-7.15.37-test1225c"
  StrCpy $MyQA "0"
  ReadEnvStr $0 "AIFUKE_QA_ISOLATED"
  ${If} $0 == "1"
    StrCpy $MyQA "1"
    StrCpy $MyUninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\AI批量复刻-7.15.37-test1225c-QA"
    StrCpy $MyDesktopLink "AI批量复刻-7.15.37-test1225c验证.lnk"
    StrCpy $MyStartMenu "AI批量复刻-7.15.37-test1225c-QA验证"
  ${EndIf}
FunctionEnd

Section "安装 AI批量复刻 v${APPVER} test1225c" SecMain
  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD}\*.*"
  File "/oname=AI批量复刻.ico" "${ICON}"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKCU "$MyUninstallKey" "DisplayName" "${APPNAME} v${APPVER} test1225c"
  WriteRegStr HKCU "$MyUninstallKey" "DisplayVersion" "${APPVER}"
  WriteRegStr HKCU "$MyUninstallKey" "Publisher" "${APPNAME}"
  WriteRegStr HKCU "$MyUninstallKey" "DisplayIcon" "$INSTDIR\AI批量复刻.ico,0"
  WriteRegStr HKCU "$MyUninstallKey" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "$MyUninstallKey" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKCU "$MyUninstallKey" "NoModify" 1
  WriteRegDWORD HKCU "$MyUninstallKey" "NoRepair" 1
  CreateShortcut "$DESKTOP\$MyDesktopLink" "$INSTDIR\AI批量复刻.exe" "" "$INSTDIR\AI批量复刻.ico" 0
  CreateDirectory "$SMPROGRAMS\$MyStartMenu"
  CreateShortcut "$SMPROGRAMS\$MyStartMenu\${APPNAME}.lnk" "$INSTDIR\AI批量复刻.exe" "" "$INSTDIR\AI批量复刻.ico" 0
  CreateShortcut "$SMPROGRAMS\$MyStartMenu\卸载 ${APPNAME}.lnk" "$INSTDIR\uninstall.exe" "" "$INSTDIR\AI批量复刻.ico" 0
  ${If} $MyQA == "1"
    FileOpen $0 "$INSTDIR\QA_ISOLATED.flag" w
    FileWrite $0 "AI-FUKE 7.15.37 test1225c QA isolated install"
    FileClose $0
  ${Else}
    Delete "$INSTDIR\QA_ISOLATED.flag"
  ${EndIf}
SectionEnd

Section "un.卸载" Uninstall
  StrCpy $MyUninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\AI批量复刻-7.15.37-test1225c"
  StrCpy $MyDesktopLink "AI批量复刻.lnk"
  StrCpy $MyStartMenu "AI批量复刻-7.15.37-test1225c"
  ${If} ${FileExists} "$INSTDIR\QA_ISOLATED.flag"
    StrCpy $MyUninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\AI批量复刻-7.15.37-test1225c-QA"
    StrCpy $MyDesktopLink "AI批量复刻-7.15.37-test1225c验证.lnk"
    StrCpy $MyStartMenu "AI批量复刻-7.15.37-test1225c-QA验证"
  ${EndIf}
  Delete "$DESKTOP\$MyDesktopLink"
  Delete "$SMPROGRAMS\$MyStartMenu\${APPNAME}.lnk"
  Delete "$SMPROGRAMS\$MyStartMenu\卸载 ${APPNAME}.lnk"
  RMDir "$SMPROGRAMS\$MyStartMenu"
  ${If} $INSTDIR != ""
  ${AndIf} $INSTDIR != "C:\"
  ${AndIf} $INSTDIR != "$PROFILE"
    RMDir /r "$INSTDIR"
  ${EndIf}
  DeleteRegKey HKCU "$MyUninstallKey"
SectionEnd
