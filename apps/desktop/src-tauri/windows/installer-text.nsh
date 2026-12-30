!define MUI_WELCOMEPAGE_TITLE "$(OMD_WELCOME_TITLE)"
!define MUI_WELCOMEPAGE_TEXT "$(OMD_WELCOME_TEXT)"

!define MUI_FINISHPAGE_TITLE "$(OMD_FINISH_TITLE)"
!define MUI_FINISHPAGE_TEXT "$(OMD_FINISH_TEXT)"

!define OMD_LEGACY_PUBLISHER "oh-my-md Contributors"

!macro NSIS_HOOK_PREINSTALL
  ; Explicit 64-bit registry view: the installer is a 32-bit process and the
  ; MSI (built as x64) registers in the 64-bit view. The template's .onInit
  ; SetContext already sets this for ARCH=x64; restate it here so the hook
  ; stays correct independent of that initialization order. Do NOT reset to 32
  ; afterwards — the rest of the install expects 64.
  SetRegView 64
  StrCpy $0 0
  StrCpy $2 0
  omd_msi_loop:
    EnumRegKey $1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" omd_msi_done
    IntOp $0 $0 + 1
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "Publisher"
    StrCmp "$R0$R1" "${PRODUCTNAME}${MANUFACTURER}" 0 omd_msi_legacy
    StrCpy $2 1
    Goto omd_msi_match
  omd_msi_legacy:
    StrCmp "$R0$R1" "${PRODUCTNAME}${OMD_LEGACY_PUBLISHER}" 0 omd_msi_loop
    StrCpy $2 2
  omd_msi_match:
    ; Only installations that are uninstalled through `msiexec` were installed
    ; by WiX. StrLoc yields "" when the marker is absent, so compare against
    ; the empty string rather than offset 0.
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    ${StrCase} $R1 $R0 "L"
    ${StrLoc} $R0 $R1 "msiexec" ">"
    StrCmp $R0 "" omd_msi_loop omd_msi_found
  omd_msi_found:
    ; $2: 1 = the built-in reinstall page already offered to remove this MSI,
    ;     so an interactive user may deliberately keep it; 2 = legacy publisher,
    ;     invisible to that page.
    ${If} ${Silent}
      StrCpy $OMD_EXIT 1603
      DetailPrint "$(OMD_SILENT_MSI_BLOCK)"
      Abort
    ${ElseIf} $2 == 2
      StrCpy $OMD_EXIT 1603
      MessageBox MB_ICONSTOP "$(OMD_MSI_REMNANT_BLOCK)"
      Abort
    ${EndIf}
    Goto omd_msi_done
  omd_msi_done:
!macroend

; Custom exit code for silent MSI-remnant blocking; empty otherwise.
Var OMD_EXIT

; Abort inside a section raises install-failed; re-assert our exit code
; here because the default failure path resets it.
Function .onInstFailed
  ${If} $OMD_EXIT != ""
    SetErrorLevel $OMD_EXIT
  ${EndIf}
FunctionEnd
