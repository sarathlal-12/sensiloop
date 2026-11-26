; Sensiloop installer hooks.
; PawnIO (the driver for CPU temperature, fans and voltages) can't be bundled: its installer has no
; redistribution licence. So after installing, offer to fetch it from the official source with winget.

!macro NSIS_HOOK_POSTINSTALL
  SetRegView 64
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO" "DisplayName"
  StrCmp $0 "" 0 sensiloop_pawnio_done
  MessageBox MB_YESNO|MB_ICONQUESTION "Sensiloop reads CPU temperature, fans and voltages through PawnIO, a small free signed driver by namazso.$\r$\n$\r$\nDownload and install PawnIO now from its official release (needs internet)? By choosing Yes you accept PawnIO's licence.$\r$\n$\r$\nYou can skip this. Everything else in Sensiloop works without it." /SD IDNO IDNO sensiloop_pawnio_done
  DetailPrint "Installing PawnIO with winget..."
  nsExec::ExecToLog 'winget install --id namazso.PawnIO --exact --source winget --silent --accept-package-agreements --accept-source-agreements'
  Pop $1
  StrCmp $1 "0" sensiloop_pawnio_done
  MessageBox MB_OK|MB_ICONINFORMATION "PawnIO could not be installed automatically. The PawnIO website will open so you can install it yourself." /SD IDOK
  ExecShell "open" "https://pawnio.eu/"
  sensiloop_pawnio_done:
  SetRegView lastused
!macroend
