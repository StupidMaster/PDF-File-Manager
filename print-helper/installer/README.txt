PDF File Manager Print Helper - Windows setup

1. Run PDF-Print-Helper-Setup-1.0.0.exe on the computer connected to the printer.
2. Open https://stupidmaster.github.io/PDF-File-Manager/ in Chrome, Edge or Brave.
3. Allow local-network access for the site if your browser requests it.
4. Open Stamp > Print Stamp Only and click Detect.

The helper starts immediately and at each Windows sign-in for the installing
user. Other Windows accounts need their own installation. This is a background
user application, not a system service. Keep this user signed in to print.

Choose the desired default printer in Windows. Printer drivers are not bundled.
Paper sizes, trays and mixed-size printing depend on the printer and its driver.

Start menu > PDF File Manager Print Helper contains a start shortcut, connection
status link and uninstall shortcut. Windows Settings > Apps can uninstall it too.
Only the installed helper's own process is stopped during updates/uninstall.
Uninstall retains config.json and diagnostic logs; no printer jobs are deleted.

Configuration: %LOCALAPPDATA%\Programs\PDF File Manager Print Helper\config.json
Default allowed sites: https://stupidmaster.github.io and https://soms.local.
Loopback browser origins are also supported. Do not add a wildcard.
Changes take effect after stopping and starting the helper.

If detection fails, check http://127.0.0.1:9100/health and the files helper.log,
helper-error.log and startup-error.log in the installation folder. If another
helper already occupies port 9100, close that older instance before starting
this one. This installer will not kill a different installation's process.

This installer is unsigned. Managed computers may require IT approval to run it.

Third-party components:
- Node.js 24.19.0: licenses/NODE-LICENSE.txt
- pdf-to-printer 5.8.0: node_modules/pdf-to-printer/LICENSE (MIT)
- SumatraPDF 3.4.6: licenses/SumatraPDF-3.4.6-source.zip contains corresponding
  source and license notices (COPYING, AUTHORS and third-party notices).
  Upstream: https://github.com/sumatrapdfreader/sumatrapdf/tree/3.4.6rel
The component licenses apply independently to their respective components.
