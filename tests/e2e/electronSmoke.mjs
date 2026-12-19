import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const require = createRequire(import.meta.url);

const SMOKE_TIMEOUT_MS = 25_000;
const SANDBOX_CRASH_CODES = new Set([2147483651, 3221225477]);

function resolveElectronBinary() {
  try {
    const resolved = require('electron');
    if (typeof resolved === 'string' && resolved.trim().length > 0 && fs.existsSync(resolved)) {
      return resolved;
    }
  } catch {
    // Fallback below
  }

  const binCandidate =
    process.platform === 'win32'
      ? path.join(rootDir, 'node_modules', '.bin', 'electron.cmd')
      : path.join(rootDir, 'node_modules', '.bin', 'electron');

  if (fs.existsSync(binCandidate)) {
    return binCandidate;
  }

  throw new Error('Could not locate Electron binary via require("electron") or node_modules/.bin');
}

function buildCleanEnv(smokeDataDir) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.CD_CLONE_DATA_DIR = smokeDataDir;
  return env;
}

function spawnElectronSmoke(electronBin, args, smokeDataDir) {
  let stdout = '';
  let stderr = '';
  let timedOut = false;

  return new Promise((resolve, reject) => {
    const child = spawn(electronBin, args, {
      cwd: rootDir,
      env: buildCleanEnv(smokeDataDir),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new Error(`Electron ${args.join(' ')} timed out after ${SMOKE_TIMEOUT_MS}ms`));
    }, SMOKE_TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) return;
      if (signal) {
        reject(new Error(`Electron ${args.join(' ')} exited with signal ${signal}`));
        return;
      }
      resolve({ exitCode: code ?? -1, stdout, stderr });
    });
  });
}

function findSmokeLine(stdout) {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith('SMOKE_OK'));
}

async function runSmokeTest() {
  const mainBundle = path.join(rootDir, 'dist-electron', 'main.cjs');
  const preloadBundle = path.join(rootDir, 'dist-electron', 'preload.cjs');
  const rendererIndex = path.join(rootDir, 'dist', 'index.html');

  assert.ok(fs.existsSync(mainBundle), `Missing built main bundle: ${mainBundle}`);
  assert.ok(fs.existsSync(preloadBundle), `Missing built preload bundle: ${preloadBundle}`);
  assert.ok(fs.existsSync(rendererIndex), `Missing built renderer bundle: ${rendererIndex}`);

  const electronBin = resolveElectronBinary();
  const smokeDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-clone-smoke-'));

  try {
    let usedSandboxFallback = false;
    let runResult;

    if (process.env.ELECTRON_NO_SANDBOX === '1') {
      usedSandboxFallback = true;
      console.log('[electronSmoke] ELECTRON_NO_SANDBOX=1 set; launching with --no-sandbox --smoke-test');
      runResult = await spawnElectronSmoke(
        electronBin,
        ['.', '--no-sandbox', '--smoke-test'],
        smokeDataDir,
      );
    } else {
      runResult = await spawnElectronSmoke(electronBin, ['.', '--smoke-test'], smokeDataDir);
      const hasSmokeOk = Boolean(findSmokeLine(runResult.stdout));
      if (!hasSmokeOk && SANDBOX_CRASH_CODES.has(runResult.exitCode)) {
        usedSandboxFallback = true;
        console.log(
          `[electronSmoke] Electron exited with sandbox code ${runResult.exitCode}; retrying with --no-sandbox fallback`,
        );
        runResult = await spawnElectronSmoke(
          electronBin,
          ['.', '--no-sandbox', '--smoke-test'],
          smokeDataDir,
        );
      }
    }

    const { exitCode, stdout, stderr } = runResult;

    assert.equal(
      exitCode,
      0,
      `Expected Electron --smoke-test exit code 0, got ${exitCode}.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
    );

    const smokeLine = findSmokeLine(stdout);
    assert.ok(
      smokeLine,
      `Expected SMOKE_OK JSON line in stdout.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
    );

    const jsonStart = smokeLine.indexOf('{');
    assert.notEqual(
      jsonStart,
      -1,
      `SMOKE_OK line did not contain JSON payload: ${smokeLine}`,
    );

    const payload = JSON.parse(smokeLine.slice(jsonStart));

    // Verify BrowserWindow creation
    const windowsCount =
      typeof payload.windowsCreated === 'number'
        ? payload.windowsCreated
        : Array.isArray(payload.windows)
          ? payload.windows.length
          : typeof payload.windowCount === 'number'
            ? payload.windowCount
            : 0;
    assert.ok(
      windowsCount >= 4,
      `Expected at least 4 stealth BrowserWindows created, got payload: ${JSON.stringify(payload)}`,
    );

    // Verify setContentProtection(true)
    const contentProtected =
      payload.contentProtection === true ||
      payload.captureExcluded === true ||
      payload.setContentProtection === true ||
      payload.stealth?.captureExcluded === true;
    assert.equal(
      contentProtected,
      true,
      `Expected setContentProtection(true) confirmation in SMOKE_OK payload: ${JSON.stringify(payload)}`,
    );

    if (process.platform === 'win32' && payload.affinities && typeof payload.affinities === 'object') {
      const affinityValues = Object.values(payload.affinities);
      assert.equal(
        affinityValues.length,
        windowsCount,
        `Expected ${windowsCount} Win32 affinity entries, got ${JSON.stringify(payload.affinities)}`,
      );
      const osBuild = Number((os.release() || '0.0.0').split('.')[2] || 0);
      const expectedAffinity = osBuild >= 19041 ? '0x11' : '0x1';
      for (const [key, val] of Object.entries(payload.affinities)) {
        assert.equal(
          val,
          expectedAffinity,
          `Expected window ${key} display affinity ${expectedAffinity}, got ${val}`,
        );
      }
    }

    if (process.platform === 'win32' && payload.exStyles && typeof payload.exStyles === 'object') {
      const exEntries = Object.entries(payload.exStyles);
      assert.equal(exEntries.length, windowsCount);
      for (const [key, val] of exEntries) {
        const flags = Number.parseInt(String(val), 16);
        assert.equal(
          (flags & 0x80) !== 0,
          true,
          `Expected window ${key} to have WS_EX_TOOLWINDOW (0x80) to stay off taskbar, got ${val}`,
        );
        assert.equal(
          (flags & 0x40000) !== 0,
          false,
          `Expected window ${key} NOT to have WS_EX_APPWINDOW (0x40000), got ${val}`,
        );
        assert.equal(
          (flags & 0x8000000) !== 0,
          false,
          `Expected window ${key} NOT to have WS_EX_NOACTIVATE (0x8000000), got ${val}`,
        );
      }
    }

    assert.equal(
      payload.launchAtLogin,
      false,
      `Expected launchAtLogin default false, got ${payload.launchAtLogin}`,
    );

    // Verify app:bootstrap readiness
    const bootstrapOk =
      payload.bootstrapOk === true ||
      payload.bootstrapReady === true ||
      Boolean(payload.bootstrap && payload.bootstrap.settings) ||
      Boolean(payload.activeChatId && payload.skillsReady);
    assert.equal(
      bootstrapOk,
      true,
      `Expected app:bootstrap readiness confirmation in SMOKE_OK payload: ${JSON.stringify(payload)}`,
    );

    // Verify zero uncaught errors
    const uncaughtCount = Array.isArray(payload.errors)
      ? payload.errors.length
      : typeof payload.uncaughtErrors === 'number'
        ? payload.uncaughtErrors
        : 0;
    assert.equal(
      uncaughtCount,
      0,
      `Expected zero uncaught errors in SMOKE_OK payload: ${JSON.stringify(payload)}`,
    );

    assert.ok(
      !/Uncaught\s+(Exception|Error)/i.test(stderr),
      `Unexpected uncaught error in Electron stderr:\n${stderr}`,
    );

    console.log(
      `[electronSmoke] PASS${usedSandboxFallback ? ' (via --no-sandbox fallback)' : ''}: ${smokeLine}`,
    );
  } finally {
    fs.rmSync(smokeDataDir, { recursive: true, force: true });
  }
}

runSmokeTest().catch((err) => {
  console.error('[electronSmoke] FAIL:', err);
  process.exit(1);
});
