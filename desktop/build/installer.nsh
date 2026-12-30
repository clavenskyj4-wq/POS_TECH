!include "FileFunc.nsh"

!macro customUnInit
  ${ifNot} ${isUpdated}
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}

    IfSilent posTechSkipExportPrompt
    IfFileExists "$APPDATA\pos-tech-desktop\data\pos_tech_store.json" 0 posTechSkipExportPrompt
    MessageBox MB_YESNO|MB_ICONQUESTION "Voulez-vous exporter vos donnees POS_TECH vers Documents avant la desinstallation ?$\r$\n$\r$\nOui : exporter la base et les sauvegardes automatiques.$\r$\nNon : supprimer les donnees sans export." IDYES posTechExportData
    Goto posTechSkipExportPrompt

    posTechExportData:
      ${GetTime} "" "L" $0 $1 $2 $3 $4 $5 $6
      StrCpy $R9 "$DOCUMENTS\POS_TECH_Sauvegarde_$0$1$2_$4$5$6"
      CreateDirectory "$R9"
      CopyFiles /SILENT "$APPDATA\pos-tech-desktop\data\pos_tech_store.json" "$R9\pos_tech_store.json"
      IfFileExists "$R9\pos_tech_store.json" 0 posTechExportFailed
      IfFileExists "$APPDATA\pos-tech-desktop\data\backups\*.json" 0 posTechExportSuccess
      CreateDirectory "$R9\backups"
      CopyFiles /SILENT "$APPDATA\pos-tech-desktop\data\backups\*.json" "$R9\backups"

    posTechExportSuccess:
      MessageBox MB_OK|MB_ICONINFORMATION "Export termine dans :$\r$\n$R9"
      Goto posTechSkipExportPrompt

    posTechExportFailed:
      RMDir /r "$R9"
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "L'export a echoue. OK pour poursuivre la desinstallation sans sauvegarde (les donnees seront supprimees), ou Annuler pour interrompre la desinstallation et conserver les donnees." IDOK posTechSkipExportPrompt IDCANCEL posTechCancelUninstall

    posTechCancelUninstall:
      Abort

    posTechSkipExportPrompt:
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    RMDir /r "$APPDATA\pos-tech-desktop"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endIf}
!macroend
