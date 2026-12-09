const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const {
  print,
  getPrinters: getLegacyPrinters,
  getDefaultPrinter: getLegacyDefaultPrinter,
} = require('pdf-to-printer');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PDF_PRINT_HELPER_PORT || 9100);
const MAX_BODY_BYTES = Number(process.env.PDF_PRINT_HELPER_MAX_BODY_MB || 512) * 1024 * 1024;
const TMP_DIR = path.join(os.tmpdir(), 'pdf-file-manager-print-helper');
const TEMP_FILE_TTL_MS = 5 * 60 * 1000;
const CONFIGURED_ALLOWED_ORIGINS = new Set(
  String(process.env.PDF_PRINT_HELPER_ALLOWED_ORIGINS || '')
    .split(',')
    .map(value => value.trim().replace(/\/$/, ''))
    .filter(Boolean)
);

function isAllowedOrigin(origin) {
  if (!origin) return true; // Local CLI/native clients do not send Origin.
  if (origin === 'null') return false;

  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) return false;
  if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname)) return true;

  return CONFIGURED_ALLOWED_ORIGINS.has(origin.replace(/\/$/, ''));
}

function requestOriginAllowed(req) {
  const origin = String(req.headers.origin || '').trim();
  // Browsers correctly label localhost:3000 -> 127.0.0.1:9100 as cross-site
  // because the host names differ. The exact Origin allowlist is the security
  // boundary; rejecting Sec-Fetch-Site= cross-site would block this approved
  // loopback bridge (and every explicitly configured LAN origin).
  return isAllowedOrigin(origin);
}

fs.mkdirSync(TMP_DIR, { recursive: true });

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: false, timeout: 10000 },
      (error, stdout, stderr) => {
        if (error) {
          error.message = stderr?.trim() || error.message;
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

function launchDetached(command, args) {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        shell: false,
      });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve({ pid: child.pid });
      });
    } catch (error) {
      reject(error);
    }
  });
}

function parsePrinterInventoryJson(stdout) {
  const parsed = JSON.parse(String(stdout || '').replace(/^\uFEFF/, '').trim() || '[]');
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows
    .filter(row => row && (row.name || row.deviceId))
    .map(row => ({
      deviceId: String(row.deviceId || row.name || ''),
      name: String(row.name || row.deviceId || ''),
      paperSizes: Array.isArray(row.paperSizes)
        ? row.paperSizes.map(value => String(value))
        : (row.paperSizes ? [String(row.paperSizes)] : []),
      isDefault: row.isDefault === true,
      driverName: String(row.driverName || ''),
      portName: String(row.portName || ''),
      workOffline: row.workOffline === true,
      printerStatus: Number(row.printerStatus || 0),
    }));
}

async function discoverPrinterInventory() {
  const script = `
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$printers = @(Get-CimInstance Win32_Printer | ForEach-Object {
  [PSCustomObject]@{
    deviceId = [string]$_.DeviceID
    name = [string]$_.Name
    paperSizes = @($_.PrinterPaperNames)
    isDefault = [bool]$_.Default
    driverName = [string]$_.DriverName
    portName = [string]$_.PortName
    workOffline = [bool]$_.WorkOffline
    printerStatus = [int]$_.PrinterStatus
  }
})
[Console]::Out.Write(($printers | ConvertTo-Json -Compress -Depth 4))
`;

  try {
    const { stdout } = await runPowerShell(script);
    const printers = parsePrinterInventoryJson(stdout);
    return {
      printers,
      defaultPrinter: printers.find(printer => printer.isDefault) || null,
      discoveryMethod: 'utf8-json',
      discoveryWarning: '',
    };
  } catch (error) {
    const [printers, defaultPrinter] = await Promise.all([
      getLegacyPrinters(),
      getLegacyDefaultPrinter().catch(() => null),
    ]);
    return {
      printers,
      defaultPrinter,
      discoveryMethod: 'legacy-text-fallback',
      discoveryWarning: 'UTF-8 printer discovery was unavailable; printer names containing symbols may require renaming in Windows.',
    };
  }
}

function vbsString(value) {
  return String(value || '').replace(/"/g, '""');
}

function sendJson(res, status, data) {
  const body = status === 204 ? '' : JSON.stringify(data);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Private-Network': 'true',
    'Vary': 'Origin',
  };
  if (res.somsCorsOrigin) {
    headers['Access-Control-Allow-Origin'] = res.somsCorsOrigin;
  }
  res.writeHead(status, headers);
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;

    req.on('data', chunk => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (tooLarge) {
        const error = new Error(`Print payload is too large. Maximum request size is ${Math.round(MAX_BODY_BYTES / 1024 / 1024)} MB.`);
        error.statusCode = 413;
        reject(error);
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });

    req.on('error', reject);
  });
}

function safeInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function normalizePrintOptions(input = {}) {
  const options = {
    silent: true,
    scale: input.scale || 'noscale',
  };

  if (input.printer) options.printer = String(input.printer);
  if (input.pages) options.pages = String(input.pages);
  if (input.paperSize) options.paperSize = String(input.paperSize);
  if (input.paperKind) options.paperKind = safeInt(input.paperKind, undefined, 1, 1000);
  if (input.orientation === 'portrait' || input.orientation === 'landscape') {
    options.orientation = input.orientation;
  }
  if (input.monochrome === true) options.monochrome = true;
  if (input.monochrome === false) options.monochrome = false;
  if (input.subset === 'odd' || input.subset === 'even') options.subset = input.subset;
  if (input.side) options.side = String(input.side);
  if (input.bin) options.bin = String(input.bin);
  if (input.printDialog === true) options.printDialog = true;
  if (input.copies) options.copies = safeInt(input.copies, 1, 1, 99);

  return options;
}

function getFirstPdfMediaBox(pdfBytes) {
  const text = pdfBytes.toString('latin1', 0, Math.min(pdfBytes.length, 1024 * 1024));
  const match = text.match(/\/MediaBox\s*\[\s*[-.0-9]+\s+[-.0-9]+\s+([-.0-9]+)\s+([-.0-9]+)\s*\]/);
  if (!match) return null;
  const width = Number.parseFloat(match[1]);
  const height = Number.parseFloat(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  return { width, height, orientation: width > height ? 'landscape' : 'portrait' };
}

function resolveKnownPaperLabel(paperSize) {
  const key = normalizePaperText(paperSize);
  const labels = {
    a4: 'A4 210 x 297 mm',
    photo4x6: '10 x 15 cm (4 x 6 in)',
    photo5x7: '13 x 18 cm (5 x 7 in)',
    a6: 'A6 105 x 148 mm',
    a5: 'A5 148 x 210 mm',
    b5: 'B5 182 x 257 mm',
    b6: 'B6 128 x 182 mm',
    photo35x5: '9 x 13 cm (3.5 x 5 in)',
    photo5x8: '5 x 8 in (127 x 203 mm)',
    photo8x10: '20 x 25 cm (8 x 10 in)',
    wide16x9: '16:9 wide (4 x 7.11 in)',
    postcard100x148: '100 x 148 mm',
    envelope10: 'Envelope #10 105 x 241 mm',
    envelopedl: 'Envelope DL 110 x 220 mm',
    envelopec6: 'Envelope C6 114 x 162 mm',
    letter: 'Letter 8.5 x 11 in (216 x 279 mm)',
    legal: 'Legal 8.5 x 14 in (216 x 356 mm)',
    '85x11': 'Letter 8.5 x 11 in (216 x 279 mm)',
    '85x13': '8.5 x 13 in',
    long: '8.5 x 13 in',
    folio: '8.5 x 13 in',
    indianlegal: 'Indian-Legal 215 x 345 mm',
    sixteenk: '16K 195 x 270 mm',
    '16k': '16K 195 x 270 mm',
    short: '8.5 x 13 in',
  };
  return labels[key] || paperSize;
}

function normalizePaperText(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function normalizePrinterName(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function isVirtualPrinter(printer) {
  const name = normalizePrinterName(printer?.name || printer?.deviceId);
  return [
    /(^|\s|\()fax(\)|\s|$)/,
    /onenote/,
    /microsoft print to pdf/,
    /xps document writer/,
    /adobe pdf/,
    /pdf24/,
    /pdfcreator/,
    /dopdf/,
    /cute\s*pdf/,
    /bullzip/,
  ].some(pattern => pattern.test(name));
}

function printerFamilyName(printer) {
  return normalizePrinterName(printer?.name || printer?.deviceId)
    .replace(/[\s([]*fax[\s)\]]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function selectPrinter(printers, defaultPrinter, requestedPrinterName = '') {
  const available = Array.isArray(printers) ? printers.filter(printer => printer?.name || printer?.deviceId) : [];
  const requested = normalizePrinterName(requestedPrinterName);
  const exactRequested = requested
    ? available.find(printer => [printer.name, printer.deviceId].some(value => normalizePrinterName(value) === requested))
    : null;

  if (exactRequested) {
    return { printer: exactRequested, resolution: 'requested', warning: '' };
  }

  const defaultName = normalizePrinterName(defaultPrinter?.name || defaultPrinter?.deviceId);
  const installedDefault = available.find(printer => [printer.name, printer.deviceId].some(value => normalizePrinterName(value) === defaultName))
    || (defaultPrinter?.name || defaultPrinter?.deviceId ? defaultPrinter : null);
  let recommended = installedDefault;

  if (!recommended || isVirtualPrinter(recommended)) {
    const defaultFamily = printerFamilyName(recommended);
    recommended = available.find(printer => !isVirtualPrinter(printer) && defaultFamily !== '' && printerFamilyName(printer) === defaultFamily)
      || available.find(printer => !isVirtualPrinter(printer))
      || installedDefault
      || available[0]
      || null;
  }

  if (!recommended) {
    return { printer: null, resolution: 'none', warning: 'No installed printer was found.' };
  }

  if (requested) {
    return {
      printer: recommended,
      resolution: 'requested-missing-fallback',
      warning: `The requested printer "${requestedPrinterName}" is no longer installed. Using "${recommended.name || recommended.deviceId}" instead.`,
    };
  }

  if (installedDefault && recommended !== installedDefault) {
    return {
      printer: recommended,
      resolution: 'virtual-default-fallback',
      warning: `Windows default "${installedDefault.name || installedDefault.deviceId}" is a virtual or fax queue. Using "${recommended.name || recommended.deviceId}" instead.`,
    };
  }

  return { printer: recommended, resolution: 'system-default', warning: '' };
}

function paperAliases(paperSize) {
  const key = normalizePaperText(paperSize);
  const aliases = {
    a4: ['a4', 'a4210x297mm'],
    a5: ['a5', 'a5148x210mm'],
    letter: ['letter', 'northamericaletter', '85x11'],
    legal: ['legal', '85x14'],
    '85x13': ['85x13', 'long', 'folio'],
    long: ['85x13', 'long', 'folio'],
    short: ['85x13', 'long', 'folio'],
  };
  return aliases[key] || [key];
}

function resolvePaperSizeForPrinter(requestedPaperSize, printer) {
  if (!requestedPaperSize) {
    return { ok: true, paperSize: undefined };
  }

  const knownLabel = resolveKnownPaperLabel(requestedPaperSize);
  const supported = Array.isArray(printer?.paperSizes) ? printer.paperSizes : [];
  if (!supported.length) {
    return { ok: true, paperSize: knownLabel };
  }

  const requestedAliases = paperAliases(knownLabel);
  const match = supported.find(paper => {
    const normalized = normalizePaperText(paper);
    return requestedAliases.some(alias => normalized.includes(alias) || alias.includes(normalized));
  });

  if (match) {
    return { ok: true, paperSize: match };
  }

  // Some Epson drivers expose the full paper list in Printer Properties but
  // Win32_Printer only returns a shortened list. Let Sumatra/driver try the
  // exact display label instead of falsely rejecting supported paper sizes.
  return {
    ok: true,
    paperSize: knownLabel,
    warning: `Printer discovery did not report "${knownLabel}", so the helper is passing the exact paper name to the driver.`,
  };
}

async function getTargetPrinter(printerName) {
  const inventory = await discoverPrinterInventory();
  const { printers, defaultPrinter } = inventory;

  return {
    ...inventory,
    ...selectPrinter(printers, defaultPrinter, printerName),
  };
}

async function handlePrint(req, res) {
  let tmpFile = '';
  try {
    const body = await readJsonBody(req);
    if (!body.pdfBase64 || typeof body.pdfBase64 !== 'string') {
      sendJson(res, 400, { ok: false, error: 'Missing pdfBase64' });
      return;
    }

    const pdfBytes = Buffer.from(body.pdfBase64.replace(/^data:application\/pdf;base64,/, ''), 'base64');
    if (!pdfBytes.length || pdfBytes.subarray(0, 4).toString('ascii') !== '%PDF') {
      sendJson(res, 400, { ok: false, error: 'Invalid PDF payload' });
      return;
    }

    tmpFile = path.join(TMP_DIR, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.pdf`);
    fs.writeFileSync(tmpFile, pdfBytes);

    const options = normalizePrintOptions(body.options);
    const requestedPrinter = options.printer || '';
    const {
      printer,
      resolution,
      warning: printerWarning,
      discoveryMethod,
      discoveryWarning,
    } = await getTargetPrinter(requestedPrinter);
    if (!printer?.name) {
      sendJson(res, 404, { ok: false, error: 'No installed printer was found. Reinstall or enable a printer, then refresh the print window.' });
      return;
    }
    const paperResult = resolvePaperSizeForPrinter(options.paperSize, printer);
    if (!paperResult.ok) {
      sendJson(res, 422, { ok: false, error: paperResult.error, printer });
      return;
    }
    if (paperResult.paperSize) {
      options.paperSize = paperResult.paperSize;
    } else {
      delete options.paperSize;
    }
    // Always replace a stale/default browser value with the queue that was
    // resolved from the current Windows printer list immediately before print.
    options.printer = printer.name;

    await print(tmpFile, options);
    sendJson(res, 200, {
      ok: true,
      printed: true,
      printer,
      requestedPrinter: requestedPrinter || null,
      printerResolution: resolution,
      selectionWarning: printerWarning || null,
      discoveryMethod,
      discoveryWarning: discoveryWarning || null,
      options,
      warning: [printerWarning, discoveryWarning, paperResult.warning].filter(Boolean).join(' ') || null,
    });
  } catch (error) {
    sendJson(res, error.statusCode || 500, { ok: false, error: error.message || String(error) });
  } finally {
    if (tmpFile) {
      setTimeout(() => fs.rm(tmpFile, { force: true }, () => {}), TEMP_FILE_TTL_MS);
    }
  }
}

async function handlePrinters(res) {
  try {
    const inventory = await discoverPrinterInventory();
    const { printers, defaultPrinter, discoveryMethod, discoveryWarning } = inventory;
    const recommended = selectPrinter(printers, defaultPrinter);
    sendJson(res, 200, {
      ok: true,
      defaultPrinter,
      recommendedPrinter: recommended.printer,
      recommendationReason: recommended.resolution,
      discoveryMethod,
      discoveryWarning: discoveryWarning || null,
      warning: [recommended.warning, discoveryWarning].filter(Boolean).join(' ') || null,
      printers,
    });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message || String(error) });
  }
}

async function handlePreferences(req, res) {
  try {
    const body = await readJsonBody(req);
    const { printer } = await getTargetPrinter(body.printer);
    if (!printer?.name) {
      sendJson(res, 404, { ok: false, error: 'No printer found' });
      return;
    }

    const scriptPath = path.join(TMP_DIR, `printer-preferences-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.vbs`);
    const script = `
Option Explicit
Dim printerName, shellApp, folder, item, verb, verbName, found
printerName = "${vbsString(printer.name)}"
found = False
Set shellApp = CreateObject("Shell.Application")
Set folder = shellApp.Namespace(4)
If folder Is Nothing Then WScript.Quit 2
For Each item In folder.Items
  If item.Name = printerName Then
    For Each verb In item.Verbs
      verbName = Replace(verb.Name, "&", "")
      verbName = Trim(verbName)
      If InStr(1, verbName, "Printing Preferences", 1) > 0 Or InStr(1, verbName, "Preferences", 1) > 0 Or InStr(1, verbName, "Printing defaults", 1) > 0 Then
        verb.DoIt
        found = True
        WScript.Sleep 700
        On Error Resume Next
        shellApp.AppActivate printerName
        shellApp.AppActivate "EPSON"
        shellApp.AppActivate "Printing Preferences"
        On Error GoTo 0
        WScript.Sleep 600000
        Exit For
      End If
    Next
    Exit For
  End If
Next
If found Then
  WScript.Quit 0
Else
  WScript.Quit 3
End If
`;
    fs.writeFileSync(scriptPath, script, 'utf8');
    console.log(`Opening printing preferences for "${printer.name}" with wscript Shell.Application verb`);
    const launch = await launchDetached('wscript.exe', [scriptPath]);
    setTimeout(() => fs.rm(scriptPath, { force: true }, () => {}), 11 * 60 * 1000);
    sendJson(res, 200, { ok: true, printer, launched: true, method: 'wscript-printing-preferences', pid: launch.pid });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message || String(error) });
  }
}

const server = http.createServer(async (req, res) => {
  const origin = String(req.headers.origin || '').trim();
  if (!requestOriginAllowed(req)) {
    console.warn(`Blocked print-helper request from origin: ${origin || '(missing origin)'}; sec-fetch-site=${req.headers['sec-fetch-site'] || ''}`);
    sendJson(res, 403, { ok: false, error: 'Origin is not allowed to use the local print helper.' });
    return;
  }
  res.somsCorsOrigin = origin;

  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {});
    return;
  }

  const url = new URL(req.url, `http://${HOST}:${PORT}`);

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health' || url.pathname === '/print')) {
    sendJson(res, 200, { ok: true, service: 'PDF File Manager Print Helper', port: PORT });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/printers') {
    await handlePrinters(res);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/print') {
    await handlePrint(req, res);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/preferences') {
    await handlePreferences(req, res);
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Not found' });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`PDF print helper listening on http://${HOST}:${PORT}`);
  });
}

module.exports = {
  isAllowedOrigin,
  requestOriginAllowed,
  parsePrinterInventoryJson,
  discoverPrinterInventory,
  isVirtualPrinter,
  printerFamilyName,
  selectPrinter,
};
