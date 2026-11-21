import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APP_DATA_DIR_NAME = 'cd-clone-copilot';

let appDataOverride: string | null = null;

export function setAppDataOverrideForTests(dir: string | null): void {
  appDataOverride = dir ? path.resolve(dir) : null;
}

export function getAppDataOverrideForTests(): string | null {
  return appDataOverride;
}

export function getDataDir(): string {
  if (appDataOverride) {
    return appDataOverride;
  }

  const envOverride = process.env.CD_CLONE_DATA_DIR?.trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }

  if (process.platform === 'win32') {
    const appData =
      process.env.APPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, APP_DATA_DIR_NAME);
  }

  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', APP_DATA_DIR_NAME);
  }

  const xdgConfig =
    process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config');
  return path.join(xdgConfig, APP_DATA_DIR_NAME);
}

export function ensureDataDir(): string {
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

let atomicSeq = 0;

/**
 * Atomically writes UTF-8 text to disk by writing a sibling temp file and renaming it into place.
 * Prevents half-written/corrupted JSON stores on crashes, AV scans, or cloud-sync interruptions.
 */
export function writeFileAtomicSync(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${++atomicSeq}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.rmSync(tmpPath, { force: true });
      }
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

export function getSettingsPath(): string {
  return path.join(getDataDir(), 'settings.json');
}

export function getSecretsPath(): string {
  return path.join(getDataDir(), 'secrets.enc.json');
}

export function getChatsPath(): string {
  return path.join(getDataDir(), 'chats.json');
}

export function getLimitsPath(): string {
  return path.join(getDataDir(), 'limits.json');
}

export function getProfilePath(): string {
  return path.join(getDataDir(), 'profile.json');
}

export function getSkillsDir(): string {
  return path.join(getDataDir(), 'skills');
}
