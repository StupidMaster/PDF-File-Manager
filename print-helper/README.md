# Windows print helper installer

[Download installer](https://github.com/StupidMaster/PDF-File-Manager/releases/download/print-helper-v1.0.0/PDF-Print-Helper-Setup-1.0.0.exe) · [Release notes and checksum](https://github.com/StupidMaster/PDF-File-Manager/releases/tag/print-helper-v1.0.0)

Run `PDF-Print-Helper-Setup-1.0.0.exe` on each Windows 10/11 x64 computer that
needs direct printing from PDF File Manager. No Node.js or XAMPP setup is needed.
Install the printer's Windows driver separately and select its default printer.

The installer starts the helper immediately and adds a **current-user sign-in**
startup entry. It allows `https://stupidmaster.github.io` and `https://soms.local`
without setting global environment variables. It only listens on `127.0.0.1:9100`.
The browser may still ask for local-network permission; the installer does not
change browser security settings. Origins cover the entire host, not a URL path.

Use **Detect** inside Stamp / Print Stamp Only to check the connection. Start menu
shortcuts include connection status and manual startup. Uninstall from Settings /
Apps. User configuration and logs are retained, while startup registration and
installed runtime are removed. No Windows printer queues or drivers are modified.

The installer is unsigned; managed machines may require IT approval.

## Build

`server.js` is the standalone copy of the SOMS root `print-helper/server.js`.
Keep these in sync when changing the printing protocol. Source files and build
scripts are versioned here; large runtime/build artifacts are ignored.

Run `installer/build.ps1` with paths to:

- `-Compiler`: Inno Setup 6.7.4 `ISCC.exe` (official https://jrsoftware.org/isdl.php)
- `-NodeExe`: Node.js **24.19.0** Windows x64 `node.exe`
- `-PrinterPackage`: installed **pdf-to-printer 5.8.0** package directory
- `-NodeLicense`: Node.js v24.19.0 complete `LICENSE`
- `-SumatraSource`: source ZIP for SumatraPDF tag **3.4.6rel**

Source archive: https://codeload.github.com/sumatrapdfreader/sumatrapdf/zip/refs/tags/3.4.6rel
Node notices: https://raw.githubusercontent.com/nodejs/node/v24.19.0/LICENSE

The installer embeds third-party licenses and the matching SumatraPDF source
archive. Output is in `dist/`, with a SHA-256 checksum. No secrets, printer names,
PDF documents, or local SOMS configuration are packaged.

For isolated validation use `/TESTMODE=1 /DIR="<temporary-directory>"` to suppress
startup registration, shortcuts, and immediate startup. This still exercises
installation/uninstallation. Start the installed script with `-Port 19100` to
test without replacing the normal helper. Production installs use port 9100.

Publish the EXE and checksum as release assets when ready; the static Pages
deployment itself cannot host or execute a helper process on a visitor's PC.
