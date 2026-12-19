import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, desktopCapturer, session } from 'electron';
import {
  registerIpcHandlers,
  type RegisteredIpcRuntime,
} from './ipc/registerHandlers';
import { disposeOcrWorker } from './platform/windowsOcr';
import { logError, logInfo } from './storage/logger';
import { setAppDataOverrideForTests } from './storage/paths';
import { loadSettings } from './storage/settingsStore';
import { WindowCoordinator } from './windows/windowCoordinator';

const isSmokeTest = process.argv.includes('--smoke-test');

process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
  logError('main', `Unhandled promise rejection: ${msg}`);
});

process.on('uncaughtException', (err) => {
  logError('main', `Uncaught exception: ${err.stack || err.message}`);
});

let windowCoordinator: WindowCoordinator | null = null;
let ipcRuntime: RegisteredIpcRuntime | null = null;
let smokeTempDir: string | null = null;
let cleaningUp = false;

const ALLOWED_PERMISSIONS = new Set([
  'media',
  'display-capture',
  'clipboard-read',
  'clipboard-sanitized-write',
]);

function configureDisplayMediaHandler(): void {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });

  if (!process.env.VITE_DEV_SERVER_URL?.trim()) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      const csp =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob: mediastream:; connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none';";
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [csp],
        },
      });
    });
  }

  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then((sources) => {
        if (sources.length > 0) {
          callback({ video: sources[0], audio: 'loopback' });
        } else {
          callback({});
        }
      })
      .catch(() => {
        callback({});
      });
  });
}

async function cleanupRuntime(): Promise<void> {
  if (cleaningUp) return;
  cleaningUp = true;

  try {
    if (ipcRuntime) {
      await ipcRuntime.dispose();
      ipcRuntime = null;
    }
  } catch {
    // ignore
  }

  try {
    disposeOcrWorker();
  } catch {
    // ignore
  }

  try {
    if (windowCoordinator) {
      windowCoordinator.dispose();
      windowCoordinator = null;
    }
  } catch {
    // ignore
  }

  if (smokeTempDir) {
    try {
      fs.rmSync(smokeTempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    setAppDataOverrideForTests(null);
    smokeTempDir = null;
  }
}

function readWin32WindowChecks(
  windows: Electron.BrowserWindow[],
): { affinities: Record<string, string>; exStyles: Record<string, string> } | null {
  if (process.platform !== 'win32') return null;
  const hwnds = windows.map((win) => {
    const buf = win.getNativeWindowHandle();
    return buf.length === 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
  });
  const ps = [
    'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public class AffinityCheck { [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr hWnd, out uint dwAffinity); [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex); }\'',
    `$hwnds = @(${hwnds.join(',')})`,
    '$affs = @{}',
    '$exs = @{}',
    'for ($i = 0; $i -lt $hwnds.Count; $i++) { $h = [IntPtr]::new($hwnds[$i]); [uint32]$aff = 0; [void][AffinityCheck]::GetWindowDisplayAffinity($h, [ref]$aff); $ex = [AffinityCheck]::GetWindowLong($h, -20); $affs[$i.ToString()] = ("0x" + $aff.ToString("X")); $exs[$i.ToString()] = ("0x" + $ex.ToString("X")) }',
    '@{ affinities = $affs; exStyles = $exs } | ConvertTo-Json -Compress',
  ].join('; ');
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10_000,
    }).trim();
    return JSON.parse(out) as {
      affinities: Record<string, string>;
      exStyles: Record<string, string>;
    };
  } catch {
    return null;
  }
}

async function runSmokeTest(): Promise<void> {
  try {
    configureDisplayMediaHandler();

    const initialSettings = loadSettings();
    windowCoordinator = new WindowCoordinator(initialSettings.stealth);
    const stealthStatus = windowCoordinator.createAllWindows(initialSettings);

    ipcRuntime = registerIpcHandlers(windowCoordinator, {
      skipGlobalShortcuts: true,
    });

    const windows = windowCoordinator.getAllWindows();
    if (windows.length !== 4) {
      throw new Error(`Expected 4 HUD windows, got ${windows.length}`);
    }

    // Briefly open hidden HUD surfaces so Windows DWM materializes display affinity on all 4 HWNDs.
    windowCoordinator.openAnswer();
    windowCoordinator.openSnipper();
    windowCoordinator.openSettings();
    await new Promise((resolve) => setTimeout(resolve, 120));

    const winChecks = readWin32WindowChecks(windows);
    const affinities = winChecks?.affinities ?? null;
    const exStyles = winChecks?.exStyles ?? null;

    windowCoordinator.closeSnipper();
    windowCoordinator.closeAnswer();
    if (initialSettings.onboardingCompleted) {
      windowCoordinator.closeSettings();
    }

    const bootstrap = ipcRuntime.buildBootstrapPayload();
    if (!stealthStatus.captureExcluded) {
      throw new Error('Expected stealth.captureExcluded to be true');
    }
    if (!bootstrap.settings || bootstrap.chats.length === 0 || !bootstrap.limits) {
      throw new Error('app:bootstrap payload integrity check failed');
    }

    const marker = {
      ok: true,
      os: bootstrap.os,
      version: bootstrap.version,
      windowCount: windows.length,
      captureExcluded: stealthStatus.captureExcluded,
      affinities,
      exStyles,
      nonActivating: stealthStatus.nonActivating,
      clickThrough: bootstrap.settings.stealth.clickThrough,
      launchAtLogin: Boolean(bootstrap.settings.launchAtLogin),
      activeChatId: bootstrap.activeChatId,
      skillsReady: Boolean(bootstrap.settings.activeSkill),
    };

    console.log(`SMOKE_OK ${JSON.stringify(marker)}`);
    await cleanupRuntime();
    app.exit(0);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`SMOKE_FAIL ${msg}`);
    await cleanupRuntime();
    app.exit(1);
  }
}

function bootDesktop(): void {
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.cdclone.copilot');
  }
  configureDisplayMediaHandler();

  const initialSettings = loadSettings();
  windowCoordinator = new WindowCoordinator(initialSettings.stealth);
  windowCoordinator.createAllWindows(initialSettings);
  ipcRuntime = registerIpcHandlers(windowCoordinator);

  logInfo(
    'main',
    `Desktop copilot booted (onboardingCompleted=${String(initialSettings.onboardingCompleted)})`,
  );
}

if (isSmokeTest) {
  smokeTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-clone-smoke-'));
  setAppDataOverrideForTests(smokeTempDir);
  app.setPath('userData', path.join(smokeTempDir, 'userData'));

  app.whenReady().then(() => {
    void runSmokeTest();
  });
} else {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (!windowCoordinator) return;
      ipcRuntime?.clearClickThrough();
      const currentSettings = ipcRuntime ? ipcRuntime.getSettings() : loadSettings();
      windowCoordinator.restoreOnSecondInstance(currentSettings.onboardingCompleted);
    });

    app.whenReady().then(() => {
      try {
        bootDesktop();
      } catch (err) {
        logError(
          'main',
          `Failed to boot desktop HUD: ${err instanceof Error ? err.message : String(err)}`,
        );
        app.exit(1);
      }
    });
  }
}

app.on('window-all-closed', () => {
  // Stealth HUD stays alive until explicit Quit or before-quit.
});

app.on('before-quit', (event) => {
  if (!cleaningUp && (ipcRuntime || windowCoordinator)) {
    event.preventDefault();
    void cleanupRuntime().finally(() => {
      app.exit(0);
    });
  }
});
