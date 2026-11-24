import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import readline from 'node:readline';
import type { TyperState, TyperStatusPayload } from '@shared/types';
import { logInfo, logWarn } from '../storage/logger';
import { buildTyperWorkerScript } from './psScripts';

export type TyperStep =
  | { kind: 'char'; data: string; sourceText: string }
  | { kind: 'tab'; data: '\t'; sourceText: '\t' }
  | { kind: 'block_open'; data: '(' | '[' | '{'; sourceText: string }
  | {
      kind: 'newline';
      data: string;
      indent: string;
      trimAutoIndent: boolean;
      sourceText: string;
    };

export interface TyperStartOptions {
  wpm?: number;
  trimIndent?: boolean;
  delaySecs?: number;
  tapEnabled?: boolean;
}

export interface TyperTransport {
  ensureReady(): Promise<void>;
  getState(): Promise<{ modifierHeld: boolean; escPressed: boolean; fgHwnd: number }>;
  executeStep(
    step: TyperStep,
    expectedHwnd: number,
  ): Promise<{
    ok: boolean;
    uipiBlocked?: boolean;
    focusLost?: boolean;
    escPressed?: boolean;
    error?: string;
  }>;
  startTap(
    steps: TyperStep[],
    trimAutoIndent: boolean,
    onTapEvent: (evt: {
      state: TyperState;
      typedChars: number;
      totalChars: number;
      usedClipboardFallback?: boolean;
      error?: string;
    }) => void,
  ): Promise<void>;
  stopTap(): Promise<void>;
  dispose(): void;
}

export function closingBracket(open: string): ')' | ']' | '}' | null {
  switch (open) {
    case '(':
      return ')';
    case '[':
      return ']';
    case '{':
      return '}';
    default:
      return null;
  }
}

function pushLineSteps(steps: TyperStep[], content: string): void {
  const chars = Array.from(content);
  let lastNonBlank = -1;
  for (let i = chars.length - 1; i >= 0; i--) {
    if (chars[i] !== ' ' && chars[i] !== '\t') {
      lastNonBlank = i;
      break;
    }
  }

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (i === lastNonBlank && (ch === '(' || ch === '[' || ch === '{')) {
      steps.push({ kind: 'block_open', data: ch, sourceText: ch });
    } else if (ch === '\t') {
      steps.push({ kind: 'tab', data: '\t', sourceText: '\t' });
    } else {
      steps.push({ kind: 'char', data: ch, sourceText: ch });
    }
  }
}

export function buildTyperSteps(text: string, trimIndent = true): TyperStep[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!normalized) {
    return [];
  }

  const lines = normalized.split('\n');
  const steps: TyperStep[] = [];

  if (lines.length > 0) {
    pushLineSteps(steps, lines[0]);
  }

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    let indentEnd = 0;
    while (indentEnd < line.length && (line[indentEnd] === ' ' || line[indentEnd] === '\t')) {
      indentEnd++;
    }
    const indent = line.slice(0, indentEnd);
    const body = line.slice(indentEnd);
    steps.push({
      kind: 'newline',
      data: indent,
      indent,
      trimAutoIndent: Boolean(trimIndent),
      sourceText: '\n' + indent,
    });
    pushLineSteps(steps, body);
  }

  return steps;
}

export function reconstructRemainingText(steps: TyperStep[], fromIndex: number): string {
  if (fromIndex <= 0) {
    return steps.map((s) => s.sourceText).join('');
  }
  if (fromIndex >= steps.length) {
    return '';
  }
  return steps
    .slice(fromIndex)
    .map((s) => s.sourceText)
    .join('');
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultWriteClipboard(text: string): void {
  try {
    let electronMod: typeof import('electron') | null = null;
    if (typeof require === 'function') {
      electronMod = require('electron') as typeof import('electron');
    } else if (typeof import.meta?.url === 'string') {
      electronMod = createRequire(import.meta.url)('electron') as typeof import('electron');
    }
    electronMod?.clipboard?.writeText(text);
  } catch {
    // ignore outside Electron
  }
}

interface WorkerLine {
  id?: string;
  ok?: boolean;
  ready?: boolean;
  event?: string;
  state?: TyperState;
  typedChars?: number;
  totalChars?: number;
  usedClipboardFallback?: boolean;
  uipiBlocked?: boolean;
  focusLost?: boolean;
  escPressed?: boolean;
  modifierHeld?: boolean;
  fgHwnd?: number;
  error?: string;
}

class PowerShellTyperTransport implements TyperTransport {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private pending = new Map<
    string,
    {
      resolve: (val: WorkerLine) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private nextId = 1;
  private readyPromise: Promise<void> | null = null;
  private tapListener:
    | ((evt: {
        state: TyperState;
        typedChars: number;
        totalChars: number;
        usedClipboardFallback?: boolean;
        error?: string;
      }) => void)
    | null = null;

  async ensureReady(): Promise<void> {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) {
      if (this.readyPromise) {
        await this.readyPromise;
      }
      return;
    }

    if (process.platform !== 'win32') {
      throw new Error('Windows typer worker requires win32 platform');
    }

    const script = buildTyperWorkerScript();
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

    let resolveReady: (() => void) | null = null;
    let rejectReady: ((err: Error) => void) | null = null;
    this.readyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });

    const readyTimer = setTimeout(() => {
      if (rejectReady) {
        rejectReady(new Error('Typer worker startup timed out'));
        rejectReady = null;
        resolveReady = null;
      }
    }, 10_000);

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: WorkerLine;
      try {
        parsed = JSON.parse(trimmed) as WorkerLine;
      } catch {
        return;
      }

      if (parsed.ready) {
        clearTimeout(readyTimer);
        if (resolveReady) {
          resolveReady();
          resolveReady = null;
          rejectReady = null;
        }
        return;
      }

      if (parsed.event === 'tap' && this.tapListener) {
        this.tapListener({
          state: parsed.state ?? 'tap',
          typedChars: parsed.typedChars ?? 0,
          totalChars: parsed.totalChars ?? 0,
          usedClipboardFallback: Boolean(parsed.usedClipboardFallback),
          error: parsed.error || undefined,
        });
        return;
      }

      if (parsed.id && this.pending.has(parsed.id)) {
        const entry = this.pending.get(parsed.id)!;
        this.pending.delete(parsed.id);
        clearTimeout(entry.timer);
        entry.resolve(parsed);
      }
    });

    proc.stderr.on('data', (chunk) => {
      const msg = String(chunk).trim();
      if (msg && !msg.includes('Preparing modules for first use')) {
        logWarn('windowsTyper', `PowerShell Typer stderr: ${msg.slice(0, 300)}`);
      }
    });

    const failAll = (reason: string) => {
      clearTimeout(readyTimer);
      if (rejectReady) {
        rejectReady(new Error(reason));
        rejectReady = null;
        resolveReady = null;
      }
      if (this.proc === proc) this.proc = null;
      if (this.rl === rl) this.rl = null;
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        this.pending.delete(id);
      }
    };

    proc.on('error', (err) => failAll(`Typer worker error: ${err.message}`));
    proc.on('exit', (code) => failAll(`Typer worker exited (code=${String(code)})`));

    this.proc = proc;
    this.rl = rl;
    await this.readyPromise;
  }

  private async sendCommand(payload: Record<string, unknown>, timeoutMs = 4000): Promise<WorkerLine> {
    await this.ensureReady();
    const proc = this.proc;
    if (!proc || proc.killed || proc.exitCode !== null) {
      throw new Error('Typer worker not running');
    }

    const id = `typ_${this.nextId++}`;
    return new Promise<WorkerLine>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Typer command ${String(payload.cmd)} timed out`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      proc.stdin.write(JSON.stringify({ id, ...payload }) + '\n', 'utf8', (err) => {
        if (err && this.pending.has(id)) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(err);
        }
      });
    });
  }

  async getState(): Promise<{ modifierHeld: boolean; escPressed: boolean; fgHwnd: number }> {
    const res = await this.sendCommand({ cmd: 'state' });
    return {
      modifierHeld: Boolean(res.modifierHeld),
      escPressed: Boolean(res.escPressed),
      fgHwnd: Number(res.fgHwnd ?? 0),
    };
  }

  async executeStep(
    step: TyperStep,
    expectedHwnd: number,
  ): Promise<{
    ok: boolean;
    uipiBlocked?: boolean;
    focusLost?: boolean;
    escPressed?: boolean;
    error?: string;
  }> {
    const res = await this.sendCommand({
      cmd: 'step',
      kind: step.kind,
      data: step.data,
      trimAutoIndent: step.kind === 'newline' ? step.trimAutoIndent : true,
      expectedHwnd,
    });
    return {
      ok: Boolean(res.ok),
      uipiBlocked: Boolean(res.uipiBlocked),
      focusLost: Boolean(res.focusLost),
      escPressed: Boolean(res.escPressed),
      error: res.error,
    };
  }

  async startTap(
    steps: TyperStep[],
    trimAutoIndent: boolean,
    onTapEvent: (evt: {
      state: TyperState;
      typedChars: number;
      totalChars: number;
      usedClipboardFallback?: boolean;
      error?: string;
    }) => void,
  ): Promise<void> {
    this.tapListener = onTapEvent;
    const wireSteps = steps.map((s) => ({ kind: s.kind, data: s.data }));
    const res = await this.sendCommand(
      { cmd: 'start_tap', steps: wireSteps, trimAutoIndent },
      6000,
    );
    if (!res.ok) {
      throw new Error(res.error || 'Failed starting Tap-to-Type');
    }
  }

  async stopTap(): Promise<void> {
    this.tapListener = null;
    if (!this.proc || this.proc.killed || this.proc.exitCode !== null) {
      return;
    }
    try {
      await this.sendCommand({ cmd: 'stop_tap' }, 1500);
    } catch {
      // If stop_tap fails or times out, terminate worker so WH_KEYBOARD_LL is guaranteed released
      this.dispose();
    }
  }

  dispose(): void {
    this.tapListener = null;
    const proc = this.proc;
    this.proc = null;
    if (this.rl) {
      try {
        this.rl.close();
      } catch {
        // ignore
      }
      this.rl = null;
    }
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Typer worker disposed'));
      this.pending.delete(id);
    }
    if (proc && !proc.killed && proc.exitCode === null) {
      try {
        proc.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n');
        proc.stdin.end();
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
}

export interface TyperControllerDeps {
  onStatus?: (status: TyperStatusPayload) => void;
  writeClipboard?: (text: string) => void;
  transport?: TyperTransport;
}

export class WindowsTyperController {
  private readonly onStatus?: (status: TyperStatusPayload) => void;
  private readonly writeClipboard: (text: string) => void;
  private readonly transport: TyperTransport;

  private generation = 0;
  private paused = false;
  private skipCountdownFlag = false;
  private currentStatus: TyperStatusPayload = {
    state: 'idle',
    typedChars: 0,
    totalChars: 0,
    remainingSecs: null,
  };

  constructor(deps: TyperControllerDeps = {}) {
    this.onStatus = deps.onStatus;
    this.writeClipboard = deps.writeClipboard ?? defaultWriteClipboard;
    this.transport = deps.transport ?? new PowerShellTyperTransport();
  }

  getStatus(): TyperStatusPayload {
    return { ...this.currentStatus };
  }

  private emitStatus(status: TyperStatusPayload): void {
    this.currentStatus = { ...status };
    this.onStatus?.(this.currentStatus);
  }

  private isCancelled(expectedGen: number): boolean {
    return this.generation !== expectedGen;
  }

  async start(text: string, options: TyperStartOptions = {}): Promise<void> {
    if (options.tapEnabled) {
      await this.tap(text, { trimIndent: options.trimIndent });
      return;
    }

    const trimIndent = options.trimIndent ?? true;
    const steps = buildTyperSteps(text, trimIndent);
    if (steps.length === 0) {
      this.emitStatus({
        state: 'idle',
        typedChars: 0,
        totalChars: 0,
        error: 'Code snippet is empty: nothing to auto-type.',
      });
      return;
    }

    const gen = ++this.generation;
    this.paused = false;
    this.skipCountdownFlag = false;
    await this.transport.stopTap().catch(() => undefined);
    if (this.isCancelled(gen)) return;

    const wpm = clamp(Math.round(options.wpm ?? 88), 30, 220);
    const delaySecs = clamp(Math.round(options.delaySecs ?? 3), 0, 15);
    const total = steps.length;

    void this.runAutoTypeLoop(gen, steps, wpm, delaySecs, total);
  }

  private async runAutoTypeLoop(
    gen: number,
    steps: TyperStep[],
    wpm: number,
    delaySecs: number,
    total: number,
  ): Promise<void> {
    try {
      // Pre-warm PowerShell worker during countdown so typing starts with zero cold delay.
      const warmupPromise = this.transport.ensureReady();

      if (delaySecs > 0) {
        let remainingMs = delaySecs * 1000;
        let lastAnnouncedSec = -1;
        while (remainingMs > 0) {
          if (this.isCancelled(gen)) {
            this.emitStatus({
              state: 'cancelled',
              typedChars: 0,
              totalChars: total,
              remainingSecs: null,
            });
            return;
          }
          if (this.skipCountdownFlag) {
            break;
          }
          const sec = Math.ceil(remainingMs / 1000);
          if (sec !== lastAnnouncedSec) {
            lastAnnouncedSec = sec;
            this.emitStatus({
              state: 'countdown',
              typedChars: 0,
              totalChars: total,
              remainingSecs: sec,
            });
          }
          const slice = Math.min(50, remainingMs);
          await sleep(slice);
          remainingMs -= slice;
        }
      }

      if (this.isCancelled(gen)) {
        this.emitStatus({ state: 'cancelled', typedChars: 0, totalChars: total });
        return;
      }

      await warmupPromise;
      if (this.isCancelled(gen)) {
        this.emitStatus({ state: 'cancelled', typedChars: 0, totalChars: total });
        return;
      }

      // Wait for user to release any shortcut modifiers (Ctrl/Alt/Shift/Win) before sending input.
      if (!(await this.waitForModifierRelease(gen))) {
        this.emitStatus({ state: 'cancelled', typedChars: 0, totalChars: total });
        return;
      }

      const initialState = await this.transport.getState();
      if (initialState.escPressed || this.isCancelled(gen)) {
        this.emitStatus({ state: 'cancelled', typedChars: 0, totalChars: total });
        return;
      }
      const targetHwnd = initialState.fgHwnd;
      const baseDelayMs = Math.max(8, Math.floor(60_000 / (wpm * 5)));

      this.emitStatus({
        state: 'typing',
        typedChars: 0,
        totalChars: total,
        remainingSecs: null,
      });

      for (let i = 0; i < total; i++) {
        if (this.isCancelled(gen)) {
          this.emitStatus({ state: 'cancelled', typedChars: i, totalChars: total });
          return;
        }

        if (this.paused) {
          this.emitStatus({ state: 'paused', typedChars: i, totalChars: total });
          while (this.paused) {
            if (this.isCancelled(gen)) {
              this.emitStatus({ state: 'cancelled', typedChars: i, totalChars: total });
              return;
            }
            const st = await this.transport.getState().catch(() => null);
            if (st?.escPressed) {
              this.generation++;
              this.emitStatus({ state: 'cancelled', typedChars: i, totalChars: total });
              return;
            }
            await sleep(40);
          }
          this.emitStatus({ state: 'typing', typedChars: i, totalChars: total });
        }

        if (!(await this.waitForModifierRelease(gen))) {
          this.emitStatus({ state: 'cancelled', typedChars: i, totalChars: total });
          return;
        }

        const step = steps[i];
        const res = await this.transport.executeStep(step, targetHwnd);
        if (this.isCancelled(gen)) {
          this.emitStatus({ state: 'cancelled', typedChars: i, totalChars: total });
          return;
        }

        if (!res.ok) {
          if (res.uipiBlocked) {
            const remaining = reconstructRemainingText(steps, i);
            this.writeClipboard(remaining);
            logWarn(
              'windowsTyper',
              'SendInput blocked by UIPI; remaining code copied to clipboard',
            );
            this.emitStatus({
              state: 'cancelled',
              typedChars: i,
              totalChars: total,
              usedClipboardFallback: true,
              error:
                'Target window blocked simulated typing (Administrator/UIPI). Remaining code copied to clipboard.',
            });
            return;
          }
          this.emitStatus({
            state: 'cancelled',
            typedChars: i,
            totalChars: total,
            error: res.error || 'Auto-typing stopped',
          });
          return;
        }

        this.emitStatus({
          state: 'typing',
          typedChars: i + 1,
          totalChars: total,
        });

        if (i + 1 < total) {
          const jitter = ((i * 17 + step.sourceText.charCodeAt(0)) % 25) - 10;
          const stepDelay =
            step.kind === 'newline'
              ? baseDelayMs * 2
              : Math.max(6, baseDelayMs + jitter);
          if (!(await this.sleepCheckingAbort(gen, stepDelay))) {
            this.emitStatus({ state: 'cancelled', typedChars: i + 1, totalChars: total });
            return;
          }
        }
      }

      logInfo('windowsTyper', `Auto-type finished (${total} steps at ${wpm} WPM)`);
      this.emitStatus({
        state: 'done',
        typedChars: total,
        totalChars: total,
        remainingSecs: null,
      });
    } catch (err) {
      if (this.isCancelled(gen)) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      logWarn('windowsTyper', `Auto-type failed: ${msg}`);
      this.emitStatus({
        state: 'cancelled',
        typedChars: this.currentStatus.typedChars,
        totalChars: total,
        error: msg,
      });
    }
  }

  private async waitForModifierRelease(gen: number): Promise<boolean> {
    for (let attempt = 0; attempt < 1000; attempt++) {
      if (this.isCancelled(gen)) return false;
      const st = await this.transport.getState();
      if (st.escPressed) return false;
      if (!st.modifierHeld) return true;
      await sleep(15);
    }
    return false;
  }

  private async sleepCheckingAbort(gen: number, durationMs: number): Promise<boolean> {
    let remaining = durationMs;
    while (remaining > 0) {
      if (this.isCancelled(gen)) return false;
      const slice = Math.min(25, remaining);
      await sleep(slice);
      remaining -= slice;
    }
    return !this.isCancelled(gen);
  }

  async tap(text: string, options: { trimIndent?: boolean } = {}): Promise<void> {
    const trimIndent = options.trimIndent ?? true;
    const steps = buildTyperSteps(text, trimIndent);
    if (steps.length === 0) {
      this.emitStatus({
        state: 'idle',
        typedChars: 0,
        totalChars: 0,
        error: 'Code snippet is empty: nothing to tap-type.',
      });
      return;
    }

    const gen = ++this.generation;
    this.paused = false;
    this.skipCountdownFlag = false;

    try {
      await this.transport.ensureReady();
      if (this.isCancelled(gen)) return;

      await this.transport.startTap(steps, trimIndent, (evt) => {
        if (this.isCancelled(gen)) return;
        if (evt.usedClipboardFallback) {
          const remaining = reconstructRemainingText(steps, evt.typedChars);
          this.writeClipboard(remaining);
        }
        this.emitStatus({
          state: evt.state,
          typedChars: evt.typedChars,
          totalChars: evt.totalChars,
          usedClipboardFallback: evt.usedClipboardFallback,
          error: evt.error,
        });
      });
    } catch (err) {
      if (this.isCancelled(gen)) return;
      const msg = err instanceof Error ? err.message : String(err);
      logWarn('windowsTyper', `Tap-to-Type failed: ${msg}`);
      this.emitStatus({
        state: 'cancelled',
        typedChars: 0,
        totalChars: steps.length,
        error: msg,
      });
    }
  }

  pause(): void {
    if (this.currentStatus.state === 'typing') {
      this.paused = true;
      this.emitStatus({
        ...this.currentStatus,
        state: 'paused',
      });
    }
  }

  resume(): void {
    if (this.currentStatus.state === 'paused') {
      this.paused = false;
      this.emitStatus({
        ...this.currentStatus,
        state: 'typing',
      });
    }
  }

  skipCountdown(): void {
    if (this.currentStatus.state === 'countdown') {
      this.skipCountdownFlag = true;
    }
  }

  async cancel(): Promise<void> {
    this.generation++;
    this.paused = false;
    this.skipCountdownFlag = false;
    await this.transport.stopTap().catch(() => undefined);
    if (
      this.currentStatus.state !== 'idle' &&
      this.currentStatus.state !== 'done' &&
      this.currentStatus.state !== 'cancelled'
    ) {
      this.emitStatus({
        ...this.currentStatus,
        state: 'cancelled',
        remainingSecs: null,
      });
    }
  }

  dispose(): void {
    this.generation++;
    this.paused = false;
    this.skipCountdownFlag = false;
    this.transport.dispose();
  }
}
