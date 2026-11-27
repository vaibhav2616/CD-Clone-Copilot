import type { AppSettings } from '@shared/types';
import { logInfo, logWarn } from '../storage/logger';

export interface LiveWatchOptions {
  onTick: (requestId: string) => Promise<void>;
}

const MIN_WATCH_INTERVAL_MS = 1000;
const MAX_WATCH_INTERVAL_MS = 60_000;

export class LiveWatchController {
  private readonly onTick: (requestId: string) => Promise<void>;
  private timer: ReturnType<typeof setInterval> | null = null;
  private intervalMs = 0;
  private active = false;
  private inFlight = false;
  private seq = 0;

  constructor(options: LiveWatchOptions) {
    this.onTick = options.onTick;
  }

  public isActive(): boolean {
    return this.active;
  }

  public isInFlight(): boolean {
    return this.inFlight;
  }

  public sync(settings: Pick<AppSettings, 'liveWatchEnabled' | 'liveWatchIntervalMs'>): void {
    if (!settings.liveWatchEnabled) {
      this.stop();
      return;
    }

    const raw = Number.isFinite(settings.liveWatchIntervalMs)
      ? settings.liveWatchIntervalMs
      : 5000;
    const clampedMs = Math.min(
      MAX_WATCH_INTERVAL_MS,
      Math.max(MIN_WATCH_INTERVAL_MS, Math.round(raw)),
    );

    if (this.active && this.timer !== null && this.intervalMs === clampedMs) {
      return;
    }

    this.stop();
    this.active = true;
    this.intervalMs = clampedMs;
    this.timer = setInterval(() => {
      void this.runTick();
    }, clampedMs);
    logInfo('liveWatch', `Started Live Watch (${clampedMs}ms interval)`);
  }

  public stop(): void {
    const wasActive = this.active || this.timer !== null;
    this.active = false;
    this.intervalMs = 0;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (wasActive) {
      logInfo('liveWatch', 'Stopped Live Watch');
    }
  }

  private async runTick(): Promise<void> {
    if (!this.active || this.inFlight) {
      return;
    }
    this.inFlight = true;
    const requestId = `watch-${Date.now()}-${++this.seq}`;
    try {
      await this.onTick(requestId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logWarn('liveWatch', `Live Watch tick failed: ${msg}`);
    } finally {
      this.inFlight = false;
    }
  }
}
