; Remove the ignow:// link handler, but only if it still opens this copy.
; An update runs the uninstaller too; IG-Now registers again on its next start.
!macro NSIS_HOOK_POSTUNINSTALL
  Push $R0
  Push $R1
  Push $R2
  ReadRegStr $R0 HKCU "Software\Classes\ignow\shell\open\command" ""
  StrCpy $R1 '"$INSTDIR\'
  StrLen $R2 $R1
  StrCpy $R0 $R0 $R2
  ${If} $R0 == $R1
    DeleteRegKey HKCU "Software\Classes\ignow"
  ${EndIf}
  Pop $R2
  Pop $R1
  Pop $R0
!macroend
