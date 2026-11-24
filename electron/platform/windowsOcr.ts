import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { logWarn } from '../storage/logger';
import { buildWinRtOcrWorkerScript } from './psScripts';

export const OCR_FAST_PATH_MIN_CHARS = 24;
const DEFAULT_OCR_TIMEOUT_MS = 10_000;

export interface OcrRecognitionResult {
  text: string;
  elapsedMs: number;
  usedFastPath: boolean;
}

interface WorkerResponse {
  id?: string;
  ok?: boolean;
  text?: string;
  elapsedMs?: number;
  error?: string;
  ready?: boolean;
}

interface PendingRequest {
  id: string;
  resolve: (res: WorkerResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export type OcrRunnerOverride = (
  pngBuffer: Buffer,
) => Promise<{ text: string; elapsedMs?: number }>;

let runnerOverrideForTests: OcrRunnerOverride | null = null;

export function setOcrRunnerForTests(runner: OcrRunnerOverride | null): void {
  runnerOverrideForTests = runner;
}

class PersistentWinRtOcrWorker {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private pending: PendingRequest | null = null;
  private queue: Promise<void> = Promise.resolve();
  private nextId = 1;
  private disposed = false;

  private ensureStarted(): ChildProcessWithoutNullStreams {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) {
      return this.proc;
    }

    this.disposed = false;
    const script = buildWinRtOcrWorkerScript();
    const proc = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        'Invoke-Expression $env:CD_PS_SCRIPT',
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: {
          ...process.env,
          CD_PS_SCRIPT: script,
        },
      },
    );

    const rl = readline.createInterface({
      input: proc.stdout,
      crlfDelay: Infinity,
    });

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: WorkerResponse;
      try {
        parsed = JSON.parse(trimmed) as WorkerResponse;
      } catch {
        return;
      }
      if (parsed.ready) {
        return;
      }
      const active = this.pending;
      if (active && (!parsed.id || parsed.id === active.id)) {
        clearTimeout(active.timer);
        this.pending = null;
        active.resolve(parsed);
      }
    });

    proc.stderr.on('data', (chunk) => {
      const msg = String(chunk).trim();
      if (msg && !msg.includes('Preparing modules for first use')) {
        logWarn('windowsOcr', `PowerShell OCR stderr: ${msg.slice(0, 300)}`);
      }
    });

    const handleClose = (reason: string) => {
      if (this.proc === proc) {
        this.proc = null;
      }
      if (this.rl === rl) {
        this.rl = null;
      }
      const active = this.pending;
      if (active) {
        clearTimeout(active.timer);
        this.pending = null;
        active.reject(new Error(reason));
      }
    };

    proc.on('error', (err) => {
      handleClose(`OCR worker error: ${err.message}`);
    });

    proc.on('exit', (code) => {
      if (!this.disposed) {
        handleClose(`OCR worker exited unexpectedly (code=${String(code)})`);
      } else {
        handleClose('OCR worker disposed');
      }
    });

    this.proc = proc;
    this.rl = rl;
    return proc;
  }

  private killWorker(): void {
    const active = this.pending;
    if (active) {
      clearTimeout(active.timer);
      this.pending = null;
      active.reject(new Error('OCR worker reset'));
    }
    if (this.rl) {
      try {
        this.rl.close();
      } catch {
        // ignore
      }
      this.rl = null;
    }
    if (this.proc) {
      const proc = this.proc;
      this.proc = null;
      try {
        proc.stdin.destroy();
      } catch {
        // ignore
      }
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
  }

  async recognize(pngBuffer: Buffer, timeoutMs: number): Promise<WorkerResponse> {
    const runTask = async (): Promise<WorkerResponse> => {
      const id = `ocr_${this.nextId++}`;
      const tempPath = path.join(
        os.tmpdir(),
        `cd_ocr_${process.pid}_${Date.now()}_${id}.png`,
      );
      try {
        await fs.writeFile(tempPath, pngBuffer);
        const proc = this.ensureStarted();

        return await new Promise<WorkerResponse>((resolve, reject) => {
          const timer = setTimeout(() => {
            if (this.pending?.id === id) {
              this.pending = null;
            }
            this.killWorker();
            reject(new Error(`OCR timed out after ${timeoutMs}ms`));
          }, timeoutMs);

          this.pending = { id, resolve, reject, timer };
          const payload = JSON.stringify({ id, pngPath: tempPath }) + '\n';
          proc.stdin.write(payload, 'utf8', (err) => {
            if (err && this.pending?.id === id) {
              clearTimeout(timer);
              this.pending = null;
              reject(err);
            }
          });
        });
      } finally {
        await fs.unlink(tempPath).catch(() => undefined);
      }
    };

    const next = this.queue.then(runTask, runTask);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  dispose(): void {
    this.disposed = true;
    const proc = this.proc;
    if (proc && !proc.killed && proc.exitCode === null) {
      try {
        proc.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n');
        proc.stdin.end();
      } catch {
        // ignore
      }
    }
    this.killWorker();
  }
}

const worker = new PersistentWinRtOcrWorker();

function isTestEnvironment(): boolean {
  return (
    process.env.NODE_ENV === 'test' ||
    Boolean(process.env.VITEST) ||
    Boolean(process.env.VITEST_WORKER_ID)
  );
}

export async function recognizePngBuffer(
  pngBuffer: Buffer,
  options: { timeoutMs?: number } = {},
): Promise<OcrRecognitionResult> {
  const startedAt = Date.now();
  if (!Buffer.isBuffer(pngBuffer) || pngBuffer.length === 0) {
    return { text: '', elapsedMs: 0, usedFastPath: false };
  }

  if (runnerOverrideForTests) {
    try {
      const res = await runnerOverrideForTests(pngBuffer);
      const trimmed = (res.text ?? '').trim();
      const elapsedMs =
        typeof res.elapsedMs === 'number' ? res.elapsedMs : Date.now() - startedAt;
      const usedFastPath = trimmed.length >= OCR_FAST_PATH_MIN_CHARS;
      return {
        text: usedFastPath ? trimmed : '',
        elapsedMs,
        usedFastPath,
      };
    } catch (err) {
      logWarn(
        'windowsOcr',
        `OCR override failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { text: '', elapsedMs: Date.now() - startedAt, usedFastPath: false };
    }
  }

  if (process.platform !== 'win32' || isTestEnvironment()) {
    return { text: '', elapsedMs: Date.now() - startedAt, usedFastPath: false };
  }

  const timeoutMs = Math.max(1000, options.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS);
  try {
    const res = await worker.recognize(pngBuffer, timeoutMs);
    const elapsedMs =
      typeof res.elapsedMs === 'number' ? res.elapsedMs : Date.now() - startedAt;
    if (!res.ok) {
      if (res.error) {
        logWarn('windowsOcr', `WinRT OCR returned error: ${res.error}`);
      }
      return { text: '', elapsedMs, usedFastPath: false };
    }
    const trimmed = (res.text ?? '').trim();
    const usedFastPath = trimmed.length >= OCR_FAST_PATH_MIN_CHARS;
    return {
      text: usedFastPath ? trimmed : '',
      elapsedMs,
      usedFastPath,
    };
  } catch (err) {
    logWarn(
      'windowsOcr',
      `WinRT OCR worker failed, falling back to Vision: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { text: '', elapsedMs: Date.now() - startedAt, usedFastPath: false };
  }
}

export function disposeOcrWorker(): void {
  worker.dispose();
}
