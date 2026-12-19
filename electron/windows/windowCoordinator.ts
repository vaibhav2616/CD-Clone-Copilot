import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  AppSettings,
  HudVisibilitySnapshot,
  HudWindowLabel,
  PillHeightMode,
  SettingsTabId,
  StealthConfig,
  StealthStatus,
} from '@shared/types';
import { logInfo, logWarn } from '../storage/logger';

export const PILL_WIDTH = 648;
export const PILL_HEIGHT_COLLAPSED = 54;
export const PILL_HEIGHT_BANNER = 94;
export const PILL_HEIGHT_POPOVER = 278;
export const PILL_TOP_MARGIN = 14;
export const ANSWER_DEFAULT_WIDTH = 760;
export const ANSWER_DEFAULT_HEIGHT = 480;
export const ANSWER_GAP_PX = 10;
export const SETTINGS_DEFAULT_WIDTH = 900;
export const SETTINGS_DEFAULT_HEIGHT = 640;
const DRAG_POLL_INTERVAL_MS = 12;
const MAX_DRAG_TICKS = 5000;

export interface RectBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function getElectron(): typeof import('electron') {
  if (typeof require === 'function') {
    return require('electron') as typeof import('electron');
  }
  const req = createRequire(pathToFileURL(path.join(process.cwd(), 'package.json')).href);
  return req('electron') as typeof import('electron');
}

export function computePillTopCenterBounds(
  workArea: RectBounds,
  height = PILL_HEIGHT_COLLAPSED,
): RectBounds {
  const x = Math.round(workArea.x + Math.max(0, (workArea.width - PILL_WIDTH) / 2));
  const y = Math.round(workArea.y + PILL_TOP_MARGIN);
  return { x, y, width: PILL_WIDTH, height };
}

export function computeAnswerBounds(
  pillBounds: RectBounds,
  workArea: RectBounds,
  currentSize?: { width: number; height: number },
): RectBounds {
  const width =
    currentSize && currentSize.width >= 520 ? currentSize.width : ANSWER_DEFAULT_WIDTH;
  const height =
    currentSize && currentSize.height >= 280 ? currentSize.height : ANSWER_DEFAULT_HEIGHT;

  let x = Math.round(pillBounds.x - (width - pillBounds.width) / 2);
  let y = Math.round(pillBounds.y + pillBounds.height + ANSWER_GAP_PX);

  const minX = workArea.x;
  const minY = workArea.y;
  const maxX = workArea.x + Math.max(0, workArea.width - width);
  const maxY = workArea.y + Math.max(0, workArea.height - height);

  x = Math.min(Math.max(x, minX), maxX);
  if (y > maxY) {
    const aboveY = pillBounds.y - height - ANSWER_GAP_PX;
    y = aboveY >= minY ? aboveY : maxY;
  }
  y = Math.min(Math.max(y, minY), maxY);

  return { x, y, width, height };
}

export function computeDragPosition(
  startWindowPos: { x: number; y: number },
  startCursor: { x: number; y: number },
  currentCursor: { x: number; y: number },
): { x: number; y: number } {
  return {
    x: Math.round(startWindowPos.x + (currentCursor.x - startCursor.x)),
    y: Math.round(startWindowPos.y + (currentCursor.y - startCursor.y)),
  };
}

export function computeMovedBounds(
  lockedStartBounds: RectBounds,
  startCursor: { x: number; y: number },
  currentCursor: { x: number; y: number },
): RectBounds {
  const pos = computeDragPosition(lockedStartBounds, startCursor, currentCursor);
  return {
    x: pos.x,
    y: pos.y,
    width: lockedStartBounds.width,
    height: lockedStartBounds.height,
  };
}

export function buildStealthStatus(
  stealth: StealthConfig,
  focusUnlocked: boolean,
): StealthStatus {
  const summary = stealth.excludeFromCapture
    ? stealth.opaqueMode
      ? 'Hidden from screen share · Solid view'
      : 'Hidden from screen share · Glass view'
    : 'Visible in screen share (hiding disabled)';

  return {
    captureExcluded: Boolean(stealth.excludeFromCapture),
    nonActivating: Boolean(stealth.nonActivating) && !focusUnlocked,
    opaqueMode: Boolean(stealth.opaqueMode),
    clickThrough: Boolean(stealth.clickThrough),
    summary,
  };
}

export function computeRestoredPillBounds(
  currentBounds: RectBounds,
  workAreas: readonly RectBounds[],
  fallbackWorkArea: RectBounds,
): RectBounds {
  const safeW = currentBounds.width > 0 ? currentBounds.width : PILL_WIDTH;
  const safeH = currentBounds.height > 0 ? currentBounds.height : PILL_HEIGHT_COLLAPSED;

  const isOnAnyDisplay = workAreas.some((wa) => {
    const overlapX =
      Math.min(currentBounds.x + safeW, wa.x + wa.width) - Math.max(currentBounds.x, wa.x);
    const overlapY =
      Math.min(currentBounds.y + safeH, wa.y + wa.height) - Math.max(currentBounds.y, wa.y);
    const topEdgeVisible = currentBounds.y >= wa.y && currentBounds.y <= wa.y + wa.height - 24;
    return overlapX >= Math.min(safeW, 120) && overlapY >= Math.min(safeH, 32) && topEdgeVisible;
  });

  if (isOnAnyDisplay) {
    return { ...currentBounds, width: safeW, height: safeH };
  }

  return computePillTopCenterBounds(fallbackWorkArea, safeH);
}

export function isAllowedNavigationUrl(
  targetUrl: string,
  devServerUrl?: string,
): boolean {
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === 'file:') {
      return true;
    }
    const devBase = (devServerUrl ?? process.env.VITE_DEV_SERVER_URL ?? '').trim();
    if (devBase) {
      const devOrigin = new URL(devBase).origin;
      if (parsed.origin === devOrigin) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function shouldWindowBeFocusable(
  surface: HudWindowLabel,
  nonActivating: boolean,
  focusUnlocked: boolean,
): boolean {
  if (surface === 'settings' || surface === 'snipper') {
    return true;
  }
  if (!nonActivating) {
    return true;
  }
  return surface === 'answer' && focusUnlocked;
}

export function shouldApplyContentProtection(
  tracker: WeakMap<object, boolean>,
  win: object,
  desired: boolean,
  force = false,
): boolean {
  if (force) return true;
  return tracker.get(win) !== desired;
}

export class WindowCoordinator {
  private windows: Partial<Record<HudWindowLabel, Electron.BrowserWindow>> = {};
  private appliedContentProtection = new WeakMap<object, boolean>();
  private stealthConfig: StealthConfig;
  private hudVisible = true;
  private answerOpen = false;
  private settingsOpen = false;
  private snipperOpen = false;
  private onboardingOpen = false;
  private focusUnlocked = false;
  private pillPopoverOpen = false;
  private pillBannerOpen = false;
  private settingsCentered = false;
  private isQuitting = false;

  private dragTimer: ReturnType<typeof setInterval> | null = null;
  private dragSurface: HudWindowLabel | null = null;

  constructor(initialStealth?: StealthConfig) {
    this.stealthConfig = initialStealth
      ? { ...initialStealth }
      : {
          excludeFromCapture: true,
          nonActivating: false,
          opaqueMode: false,
          clickThrough: false,
          opacity: 0.92,
        };
  }

  private getPreloadPath(): string {
    return path.join(__dirname, 'preload.cjs');
  }

  private loadSurface(win: Electron.BrowserWindow, surface: HudWindowLabel): void {
    const devUrl = process.env.VITE_DEV_SERVER_URL?.trim();
    if (devUrl) {
      const separator = devUrl.includes('?') ? '&' : '?';
      void win.loadURL(`${devUrl}${separator}surface=${surface}`);
      return;
    }
    const indexPath = path.join(__dirname, '../dist/index.html');
    void win.loadFile(indexPath, { search: `surface=${surface}` });
  }

  private applyCommonStealthProps(
    win: Electron.BrowserWindow,
    surface: HudWindowLabel,
    options?: { forceContentProtection?: boolean },
  ): void {
    try {
      win.setAlwaysOnTop(true, 'screen-saver', 1);
    } catch {
      win.setAlwaysOnTop(true);
    }
    try {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch {
      // ignore on platforms without support
    }
    try {
      win.setSkipTaskbar(true);
    } catch {
      // ignore
    }
    const desiredProtection = Boolean(this.stealthConfig.excludeFromCapture);
    if (
      shouldApplyContentProtection(
        this.appliedContentProtection,
        win,
        desiredProtection,
        options?.forceContentProtection,
      )
    ) {
      try {
        win.setContentProtection(desiredProtection);
        this.appliedContentProtection.set(win, desiredProtection);
      } catch (err) {
        logWarn(
          'windowCoordinator',
          `setContentProtection failed for ${surface}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (surface === 'pill' || surface === 'answer') {
      try {
        win.setFocusable(
          shouldWindowBeFocusable(
            surface,
            Boolean(this.stealthConfig.nonActivating),
            this.focusUnlocked,
          ),
        );
      } catch {
        // ignore
      }
      try {
        if (this.stealthConfig.clickThrough) {
          win.setIgnoreMouseEvents(true, { forward: true });
        } else {
          win.setIgnoreMouseEvents(false);
        }
      } catch {
        // ignore
      }
    } else {
      try {
        win.setIgnoreMouseEvents(false);
      } catch {
        // ignore
      }
    }
  }

  createAllWindows(settings: AppSettings): StealthStatus {
    const { BrowserWindow, screen } = getElectron();
    this.stealthConfig = { ...settings.stealth };
    const preload = this.getPreloadPath();

    const cursorPoint = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPoint) ?? screen.getPrimaryDisplay();
    const pillBounds = computePillTopCenterBounds(display.workArea, PILL_HEIGHT_COLLAPSED);

    const winToolbarOpt = process.platform === 'win32' ? { type: 'toolbar' as const } : {};

    // 1. Pill window (clickable by default; WS_EX_TOOLWINDOW keeps it off taskbar/Alt+Tab)
    const pill = new BrowserWindow({
      ...winToolbarOpt,
      width: pillBounds.width,
      height: pillBounds.height,
      x: pillBounds.x,
      y: pillBounds.y,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      focusable: shouldWindowBeFocusable(
        'pill',
        Boolean(this.stealthConfig.nonActivating),
        this.focusUnlocked,
      ),
      acceptFirstMouse: true,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload,
        backgroundThrottling: false,
        enableBlinkFeatures: 'GetDisplayMedia',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    this.windows.pill = pill;
    this.applyCommonStealthProps(pill, 'pill');
    this.loadSurface(pill, 'pill');
    pill.on('close', (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        pill.hide();
      }
    });

    // 2. Answer window (clickable by default; WS_EX_TOOLWINDOW keeps it off taskbar/Alt+Tab)
    const answerBounds = computeAnswerBounds(pillBounds, display.workArea);
    const answer = new BrowserWindow({
      ...winToolbarOpt,
      width: answerBounds.width,
      height: answerBounds.height,
      minWidth: 520,
      minHeight: 280,
      x: answerBounds.x,
      y: answerBounds.y,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: true,
      focusable: shouldWindowBeFocusable(
        'answer',
        Boolean(this.stealthConfig.nonActivating),
        this.focusUnlocked,
      ),
      acceptFirstMouse: true,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    this.windows.answer = answer;
    this.applyCommonStealthProps(answer, 'answer');
    this.loadSurface(answer, 'answer');
    answer.on('close', (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        this.closeAnswer();
      }
    });

    // 3. Snipper window (focusable overlay over cursor display for Esc cancellation)
    const snipper = new BrowserWindow({
      ...winToolbarOpt,
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      focusable: true,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    this.windows.snipper = snipper;
    this.applyCommonStealthProps(snipper, 'snipper');
    this.loadSurface(snipper, 'snipper');
    snipper.on('close', (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        this.closeSnipper();
      }
    });

    // 4. Settings & Onboarding window (focusable, centered on active display)
    const settingsWin = new BrowserWindow({
      ...winToolbarOpt,
      width: SETTINGS_DEFAULT_WIDTH,
      height: SETTINGS_DEFAULT_HEIGHT,
      minWidth: 720,
      minHeight: 500,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: true,
      focusable: true,
      skipTaskbar: true,
      alwaysOnTop: true,
      center: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    this.windows.settings = settingsWin;
    this.applyCommonStealthProps(settingsWin, 'settings');
    this.loadSurface(settingsWin, 'settings');
    settingsWin.on('close', (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        this.closeSettings();
      }
    });

    // Show pill without stealing focus
    this.hudVisible = true;
    pill.showInactive();
    this.applyCommonStealthProps(pill, 'pill');

    // Keep skipTaskbar enforced on every OS show transition and harden webContents security.
    for (const label of ['pill', 'answer', 'snipper', 'settings'] as HudWindowLabel[]) {
      const win = this.windows[label];
      if (!win) continue;
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event, targetUrl) => {
        if (!isAllowedNavigationUrl(targetUrl)) {
          event.preventDefault();
          logWarn('security', `Blocked navigation outside app in ${label}: ${targetUrl}`);
        }
      });
      win.webContents.on('render-process-gone', (_event, details) => {
        logWarn(
          'windowCoordinator',
          `Renderer gone for ${label} (reason=${details.reason}, exitCode=${details.exitCode})`,
        );
        if (!this.isQuitting && !win.isDestroyed()) {
          this.loadSurface(win, label);
        }
      });
      win.on('show', () => {
        try {
          win.setSkipTaskbar(true);
        } catch {
          // ignore
        }
        try {
          win.setAlwaysOnTop(true, 'screen-saver', 1);
        } catch {
          // ignore
        }
        try {
          win.setFocusable(
            shouldWindowBeFocusable(
              label,
              Boolean(this.stealthConfig.nonActivating),
              this.focusUnlocked,
            ),
          );
        } catch {
          // ignore
        }
        try {
          if ((label === 'pill' || label === 'answer') && this.stealthConfig.clickThrough) {
            win.setIgnoreMouseEvents(true, { forward: true });
          } else {
            win.setIgnoreMouseEvents(false);
          }
        } catch {
          // ignore
        }
      });
    }

    // Show onboarding inside settings window on first run
    if (!settings.onboardingCompleted) {
      this.onboardingOpen = true;
      this.settingsOpen = true;
      this.focusUnlocked = true;
      settingsWin.center();
      this.settingsCentered = true;
      settingsWin.show();
      settingsWin.focus();
    }

    logInfo('windowCoordinator', 'Created 4 stealth HUD windows');
    return this.getStealthStatus();
  }

  getWindow(label: HudWindowLabel): Electron.BrowserWindow | undefined {
    const win = this.windows[label];
    if (!win || win.isDestroyed()) return undefined;
    return win;
  }

  getAllWindows(): Electron.BrowserWindow[] {
    const list: Electron.BrowserWindow[] = [];
    for (const label of ['pill', 'answer', 'snipper', 'settings'] as HudWindowLabel[]) {
      const w = this.getWindow(label);
      if (w) list.push(w);
    }
    return list;
  }

  broadcast(channel: string, payload?: unknown): void {
    for (const win of this.getAllWindows()) {
      try {
        if (!win.webContents.isDestroyed()) {
          win.webContents.send(channel, payload);
        }
      } catch {
        // ignore closed webContents
      }
    }
  }

  sendTo(label: HudWindowLabel, channel: string, payload?: unknown): void {
    const win = this.getWindow(label);
    if (!win) return;
    try {
      if (!win.webContents.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    } catch {
      // ignore
    }
  }

  getVisibilitySnapshot(): HudVisibilitySnapshot {
    return {
      hudVisible: this.hudVisible,
      answerOpen: this.answerOpen,
      settingsOpen: this.settingsOpen,
      snipperOpen: this.snipperOpen,
      onboardingOpen: this.onboardingOpen,
      focusUnlocked: this.focusUnlocked,
    };
  }

  getStealthStatus(): StealthStatus {
    return buildStealthStatus(this.stealthConfig, this.focusUnlocked);
  }

  private emitVisibility(): void {
    this.broadcast('hud:visibility-changed', this.getVisibilitySnapshot());
  }

  applyStealthConfig(next: StealthConfig): StealthStatus {
    this.stealthConfig = { ...next };
    for (const label of ['pill', 'answer', 'snipper', 'settings'] as HudWindowLabel[]) {
      const win = this.getWindow(label);
      if (win) {
        this.applyCommonStealthProps(win, label);
      }
    }
    const status = this.getStealthStatus();
    this.broadcast('hud:stealth-changed', status);
    return status;
  }

  setFocusUnlock(label: HudWindowLabel, unlocked: boolean): void {
    const win = this.getWindow(label);
    if (!win) return;

    if (label === 'answer') {
      this.focusUnlocked = Boolean(unlocked);
      const wantFocusable = shouldWindowBeFocusable(
        'answer',
        Boolean(this.stealthConfig.nonActivating),
        this.focusUnlocked,
      );
      win.setFocusable(wantFocusable);
      if (unlocked) {
        win.focus();
      }
      this.emitVisibility();
      this.broadcast('hud:stealth-changed', this.getStealthStatus());
      return;
    }

    if (label === 'settings' || label === 'snipper') {
      win.setFocusable(true);
      if (unlocked) {
        win.focus();
      }
    }
  }

  private getPillTargetHeight(): number {
    return this.pillPopoverOpen
      ? PILL_HEIGHT_POPOVER
      : this.pillBannerOpen
        ? PILL_HEIGHT_BANNER
        : PILL_HEIGHT_COLLAPSED;
  }

  private applyPillBounds(): void {
    const pill = this.getWindow('pill');
    if (!pill) return;
    const [x, y] = pill.getPosition();
    pill.setBounds({ x, y, width: PILL_WIDTH, height: this.getPillTargetHeight() }, false);
  }

  setPillPopover(expanded: boolean): void {
    this.pillPopoverOpen = Boolean(expanded);
    this.applyPillBounds();
  }

  setPillHeightMode(mode: PillHeightMode): void {
    if (mode === 'popover') {
      this.pillPopoverOpen = true;
    } else if (mode === 'banner') {
      this.pillPopoverOpen = false;
      this.pillBannerOpen = true;
    } else {
      this.pillPopoverOpen = false;
      this.pillBannerOpen = false;
    }
    this.applyPillBounds();
  }

  openAnswer(): void {
    this.endDrag();
    const pill = this.getWindow('pill');
    const answer = this.getWindow('answer');
    if (!answer) return;

    const { screen } = getElectron();
    const pillBounds = pill
      ? pill.getBounds()
      : computePillTopCenterBounds(screen.getPrimaryDisplay().workArea);

    const display = screen.getDisplayMatching(pillBounds) ?? screen.getPrimaryDisplay();
    const currentSize = answer.getBounds();
    const targetBounds = computeAnswerBounds(pillBounds, display.workArea, {
      width: currentSize.width,
      height: currentSize.height,
    });

    answer.setBounds(targetBounds);

    if (pill && (!this.hudVisible || !pill.isVisible())) {
      this.applyCommonStealthProps(pill, 'pill');
      pill.showInactive();
    }

    const answerFocusable = shouldWindowBeFocusable(
      'answer',
      Boolean(this.stealthConfig.nonActivating),
      this.focusUnlocked,
    );
    answer.setFocusable(answerFocusable);
    this.applyCommonStealthProps(answer, 'answer');
    if (this.focusUnlocked) {
      answer.show();
      answer.focus();
    } else {
      answer.showInactive();
    }

    this.hudVisible = true;
    this.answerOpen = true;
    this.emitVisibility();
  }

  openAnswerIfVisible(): void {
    if (this.hudVisible) {
      this.openAnswer();
      return;
    }
    this.answerOpen = true;
    this.emitVisibility();
  }

  closeAnswer(): void {
    const answer = this.getWindow('answer');
    if (answer) {
      answer.setFocusable(
        shouldWindowBeFocusable('answer', Boolean(this.stealthConfig.nonActivating), false),
      );
      answer.hide();
    }
    this.answerOpen = false;
    this.focusUnlocked = this.settingsOpen || this.onboardingOpen || this.snipperOpen;
    this.emitVisibility();
  }

  openSnipper(): void {
    const snipper = this.getWindow('snipper');
    if (!snipper) return;
    const { screen } = getElectron();
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    snipper.setBounds(cursorDisplay.bounds);
    snipper.setIgnoreMouseEvents(false);
    snipper.setFocusable(true);
    this.applyCommonStealthProps(snipper, 'snipper');
    snipper.show();
    snipper.focus();

    this.snipperOpen = true;
    this.focusUnlocked = true;
    this.sendTo('snipper', 'hud:snipper-display', cursorDisplay.id);
    this.emitVisibility();
    this.broadcast('hud:stealth-changed', this.getStealthStatus());
  }

  closeSnipper(): void {
    const snipper = this.getWindow('snipper');
    if (snipper) {
      snipper.hide();
    }
    this.snipperOpen = false;
    this.focusUnlocked = this.settingsOpen || this.onboardingOpen;
    this.emitVisibility();
    this.broadcast('hud:stealth-changed', this.getStealthStatus());
  }

  openSettings(tab?: SettingsTabId, opts?: { onboarding?: boolean }): void {
    this.endDrag();
    const settingsWin = this.getWindow('settings');
    if (!settingsWin) return;

    if (!this.settingsCentered || opts?.onboarding) {
      const { screen } = getElectron();
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const wa = display.workArea;
      const [w, h] = settingsWin.getSize();
      const x = Math.round(wa.x + Math.max(0, (wa.width - w) / 2));
      const y = Math.round(wa.y + Math.max(0, (wa.height - h) / 2));
      settingsWin.setBounds({ x, y, width: w, height: h }, false);
      this.settingsCentered = true;
    }

    settingsWin.setIgnoreMouseEvents(false);
    settingsWin.setFocusable(true);
    this.applyCommonStealthProps(settingsWin, 'settings');
    settingsWin.show();
    settingsWin.focus();

    this.hudVisible = true;
    this.settingsOpen = true;
    if (opts?.onboarding !== undefined) {
      this.onboardingOpen = opts.onboarding;
    }
    this.focusUnlocked = true;

    if (tab) {
      this.sendTo('settings', 'hud:settings-tab-requested', tab);
    }
    this.emitVisibility();
    this.broadcast('hud:stealth-changed', this.getStealthStatus());
  }

  closeSettings(): void {
    const settingsWin = this.getWindow('settings');
    if (settingsWin) {
      settingsWin.hide();
    }
    this.settingsOpen = false;
    this.onboardingOpen = false;
    this.focusUnlocked = this.snipperOpen;
    this.emitVisibility();
    this.broadcast('hud:stealth-changed', this.getStealthStatus());
  }

  toggleSettings(opts?: { open?: boolean; tab?: SettingsTabId }): void {
    const wantOpen = opts?.open;
    if (wantOpen === true) {
      this.openSettings(opts?.tab);
      return;
    }
    if (wantOpen === false) {
      this.closeSettings();
      return;
    }
    if (this.settingsOpen) {
      if (opts?.tab) {
        this.openSettings(opts.tab);
      } else {
        this.closeSettings();
      }
    } else {
      this.openSettings(opts?.tab);
    }
  }

  toggleVisibility(): boolean {
    this.endDrag();
    const nextVisible = !this.hudVisible;
    this.hudVisible = nextVisible;

    if (!nextVisible) {
      this.pillPopoverOpen = false;
      this.pillBannerOpen = false;
      this.snipperOpen = false;
      this.focusUnlocked = false;
      this.applyPillBounds();
      const answer = this.getWindow('answer');
      if (answer) {
        answer.setFocusable(
          shouldWindowBeFocusable('answer', Boolean(this.stealthConfig.nonActivating), false),
        );
      }
      for (const win of this.getAllWindows()) {
        win.hide();
      }
    } else {
      const pill = this.getWindow('pill');
      if (pill) {
        this.applyCommonStealthProps(pill, 'pill');
        pill.showInactive();
      }
      if (this.answerOpen) {
        this.openAnswer();
      }
      if (this.settingsOpen) {
        this.openSettings();
      }
    }

    this.emitVisibility();
    return nextVisible;
  }

  toggleClickThrough(): boolean {
    const next = !this.stealthConfig.clickThrough;
    this.applyStealthConfig({
      ...this.stealthConfig,
      clickThrough: next,
    });
    return next;
  }

  beginDrag(surface: HudWindowLabel): void {
    this.endDrag();
    const win = this.getWindow(surface);
    if (!win) return;

    const { screen } = getElectron();
    const startCursor = screen.getCursorScreenPoint();
    const rawBounds = win.getBounds();
    // Lock dimensions at drag start so fractional-DPI (e.g. 125%) moves never grow the window.
    const lockedStartBounds: RectBounds = {
      x: rawBounds.x,
      y: rawBounds.y,
      width: surface === 'pill' ? PILL_WIDTH : rawBounds.width,
      height: surface === 'pill' ? this.getPillTargetHeight() : rawBounds.height,
    };
    let lastPos = { x: lockedStartBounds.x, y: lockedStartBounds.y };
    let ticks = 0;

    this.dragSurface = surface;
    this.dragTimer = setInterval(() => {
      ticks++;
      if (ticks > MAX_DRAG_TICKS || win.isDestroyed() || !win.isVisible()) {
        this.endDrag();
        return;
      }
      const curr = screen.getCursorScreenPoint();
      const nextBounds = computeMovedBounds(lockedStartBounds, startCursor, curr);
      if (nextBounds.x !== lastPos.x || nextBounds.y !== lastPos.y) {
        lastPos = { x: nextBounds.x, y: nextBounds.y };
        try {
          win.setBounds(nextBounds, false);
        } catch {
          this.endDrag();
        }
      }
    }, DRAG_POLL_INTERVAL_MS);
  }

  endDrag(): void {
    if (this.dragTimer !== null) {
      clearInterval(this.dragTimer);
      this.dragTimer = null;
    }
    this.dragSurface = null;
  }

  getActiveDragSurface(): HudWindowLabel | null {
    return this.dragSurface;
  }

  moveHud(dx: number, dy: number): void {
    if (!this.hudVisible) return;
    const pill = this.getWindow('pill');
    if (pill && pill.isVisible()) {
      const pb = pill.getBounds();
      pill.setBounds(
        {
          x: Math.round(pb.x + dx),
          y: Math.round(pb.y + dy),
          width: PILL_WIDTH,
          height: this.getPillTargetHeight(),
        },
        false,
      );
    }
    const answer = this.getWindow('answer');
    if (answer && answer.isVisible()) {
      const ab = answer.getBounds();
      answer.setBounds(
        {
          x: Math.round(ab.x + dx),
          y: Math.round(ab.y + dy),
          width: ab.width,
          height: ab.height,
        },
        false,
      );
    }
  }

  restoreOnSecondInstance(onboardingCompleted: boolean): void {
    this.endDrag();
    if (this.snipperOpen) {
      this.closeSnipper();
    } else {
      const snipper = this.getWindow('snipper');
      if (snipper && snipper.isVisible()) {
        snipper.hide();
      }
    }

    // Always restore full mouse interactivity when relaunched via shortcut.
    this.stealthConfig = {
      ...this.stealthConfig,
      clickThrough: false,
    };

    this.hudVisible = true;
    const pill = this.getWindow('pill');
    if (pill) {
      try {
        const { screen } = getElectron();
        const displays = screen.getAllDisplays();
        const workAreas = displays.map((d) => d.workArea);
        const primary = screen.getPrimaryDisplay().workArea;
        const current = pill.getBounds();
        const next = computeRestoredPillBounds(current, workAreas, primary);
        if (next.x !== current.x || next.y !== current.y) {
          pill.setBounds(next);
        }
      } catch {
        // ignore if screen API unavailable
      }
      this.applyCommonStealthProps(pill, 'pill');
      pill.setIgnoreMouseEvents(false);
      pill.showInactive();
      try {
        pill.moveTop();
      } catch {
        // ignore
      }
    }

    if (this.answerOpen) {
      this.openAnswer();
    }
    if (!onboardingCompleted) {
      this.openSettings(undefined, { onboarding: true });
    } else if (this.settingsOpen) {
      this.openSettings();
    }

    this.broadcast('hud:stealth-changed', this.getStealthStatus());
    this.emitVisibility();
  }

  hideAllForPanic(): void {
    this.endDrag();
    this.hudVisible = false;
    this.answerOpen = false;
    this.settingsOpen = false;
    this.snipperOpen = false;
    this.onboardingOpen = false;
    this.focusUnlocked = false;
    this.pillPopoverOpen = false;
    this.pillBannerOpen = false;

    this.applyPillBounds();
    const answer = this.getWindow('answer');
    if (answer) {
      answer.setFocusable(
        shouldWindowBeFocusable('answer', Boolean(this.stealthConfig.nonActivating), false),
      );
    }

    for (const win of this.getAllWindows()) {
      try {
        win.hide();
      } catch {
        // ignore
      }
    }

    this.emitVisibility();
  }

  dispose(): void {
    this.isQuitting = true;
    this.endDrag();
    for (const win of this.getAllWindows()) {
      try {
        win.destroy();
      } catch {
        // ignore
      }
    }
    this.windows = {};
  }
}
