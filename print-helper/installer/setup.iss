#ifndef PayloadDir
  #error PayloadDir must point to the prepared payload directory
#endif
#ifndef OutputPath
  #define OutputPath "output"
#endif
[Setup]
AppId={{0C83159D-4485-4423-80FA-AD41030A923C}
AppName=PDF File Manager Print Helper
AppVersion=1.0.0
AppPublisher=StupidMaster
AppPublisherURL=https://github.com/StupidMaster/PDF-File-Manager
DefaultDirName={localappdata}\Programs\PDF File Manager Print Helper
DefaultGroupName=PDF File Manager Print Helper
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputPath}
OutputBaseFilename=PDF-Print-Helper-Setup-1.0.0
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes
UninstallDisplayName=PDF File Manager Print Helper
CloseApplications=no
InfoBeforeFile=install-info.txt

[Files]
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "config.json"
Source: "{#PayloadDir}\config.json"; DestDir: "{app}"; Flags: onlyifdoesntexist uninsneveruninstall

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "PDFFileManagerPrintHelper"; ValueData: """{sys}\WindowsPowerShell\v1.0\powershell.exe"" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\start-helper.ps1"""; Flags: uninsdeletevalue; Check: not IsTestMode

[Icons]
Name: "{group}\Start Print Helper"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\start-helper.ps1"""; WorkingDir: "{app}"; Check: not IsTestMode
Name: "{group}\PDF File Manager"; Filename: "https://stupidmaster.github.io/PDF-File-Manager/"; Check: not IsTestMode
Name: "{group}\Helper connection status"; Filename: "http://127.0.0.1:9100/health"; Check: not IsTestMode
Name: "{group}\Setup instructions"; Filename: "{app}\README.txt"; Check: not IsTestMode
Name: "{group}\Uninstall Print Helper"; Filename: "{uninstallexe}"; Check: not IsTestMode

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\stop-helper.ps1"""; Flags: runhidden waituntilterminated; RunOnceId: "StopPrivateHelper"

[Code]
function IsTestMode: Boolean;
begin
  Result := ExpandConstant('{param:TESTMODE|0}') = '1';
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var Code: Integer;
begin
  Result := '';
  if FileExists(ExpandConstant('{app}\stop-helper.ps1')) then begin
    if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\stop-helper.ps1') + '"',
      '', SW_HIDE, ewWaitUntilTerminated, Code) then
      Result := 'Could not stop the previous helper. Close it and try again.'
    else if Code <> 0 then
      Result := 'The previous helper could not be stopped. Close it and try again.';
  end;
end;

procedure CheckHelperStarted;
var Code: Integer;
begin
  if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + ExpandConstant('{app}\start-helper.ps1') + '"',
    '', SW_HIDE, ewWaitUntilTerminated, Code) then Code := 1;
  if Code <> 0 then
    MsgBox('Installed, but the helper could not start. An older helper may already use port 9100. See startup-error.log in the installation folder, then use Start Print Helper from the Start menu.', mbError, MB_OK);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep = ssPostInstall) and not IsTestMode then CheckHelperStarted;
end;
