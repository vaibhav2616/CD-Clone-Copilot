// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_KEYBINDS } from '@shared/shortcuts';
import type { TyperStatusPayload } from '@shared/types';
import {
  classifyDroppedFile,
  MAX_DROPPED_IMAGE_BYTES,
  MAX_DROPPED_TEXT_BYTES,
} from '../../electron/platform/droppedFiles';
import {
  computeCropPixels,
  fitWithin,
  frameFingerprint,
  getQualityPreset,
} from '../../electron/platform/windowsCapture';
import {
  buildTyperSteps,
  reconstructRemainingText,
  type TyperStep,
  type TyperTransport,
  WindowsTyperController,
} from '../../electron/platform/windowsTyper';
import {
  type GlobalShortcutLike,
  ShortcutManager,
} from '../../electron/windows/shortcuts';
import {
  buildStealthStatus,
  computeAnswerBounds,
  computeDragPosition,
  computeMovedBounds,
  computePillTopCenterBounds,
  computeRestoredPillBounds,
  isAllowedNavigationUrl,
  shouldApplyContentProtection,
  shouldWindowBeFocusable,
} from '../../electron/windows/windowCoordinator';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('buildTyperSteps & WindowsTyperController', () => {
  it('builds typer steps with CRLF normalization, block_open detection, trimIndent, and remainder reconstruction', () => {
    const code = 'int solve() {\r\n    return 42;\r\n}';
    const steps = buildTyperSteps(code, true);

    const blockOpen = steps.find((s) => s.kind === 'block_open');
    expect(blockOpen).toBeDefined();
    expect(blockOpen?.data).toBe('{');

    const newline = steps.find((s) => s.kind === 'newline');
    expect(newline).toBeDefined();
    if (newline && newline.kind === 'newline') {
      expect(newline.indent).toBe('    ');
      expect(newline.trimAutoIndent).toBe(true);
    }

    const fullReconstructed = reconstructRemainingText(steps, 0);
    expect(fullReconstructed).toBe('int solve() {\n    return 42;\n}');

    const partial = reconstructRemainingText(steps, 13);
    expect(partial).toBe('\n    return 42;\n}');

    const untrimmed = buildTyperSteps('a\n  b', false);
    const nl = untrimmed.find((s) => s.kind === 'newline');
    expect(nl && nl.kind === 'newline' ? nl.trimAutoIndent : null).toBe(false);
  });

  it('falls back to clipboard on UIPI block, supports skipCountdown(), and cancel()', async () => {
    const statuses: TyperStatusPayload[] = [];
    const clipboardWrites: string[] = [];
    let stepCallCount = 0;

    const mockTransport: TyperTransport = {
      async ensureReady() {},
      async getState() {
        return { modifierHeld: false, escPressed: false, fgHwnd: 12345 };
      },
      async executeStep(_step: TyperStep) {
        stepCallCount++;
        if (stepCallCount === 2) {
          return { ok: false, uipiBlocked: true };
        }
        return { ok: true };
      },
      async startTap() {},
      async stopTap() {},
      dispose() {},
    };

    const controller = new WindowsTyperController({
      onStatus: (s) => statuses.push(s),
      writeClipboard: (txt) => clipboardWrites.push(txt),
      transport: mockTransport,
    });

    // 1. Countdown + skipCountdown + UIPI clipboard fallback on step 2
    await controller.start('abcd', { wpm: 220, delaySecs: 5 });
    await wait(30);
    expect(controller.getStatus().state).toBe('countdown');

    controller.skipCountdown();
    for (let i = 0; i < 40 && controller.getStatus().state !== 'cancelled'; i++) {
      await wait(15);
    }

    expect(controller.getStatus().state).toBe('cancelled');
    expect(controller.getStatus().usedClipboardFallback).toBe(true);
    expect(clipboardWrites).toEqual(['bcd']);
    expect(statuses.some((s) => s.state === 'typing')).toBe(true);

    // 2. Explicit cancel() stops countdown cleanly without typing
    const slowStatuses: TyperStatusPayload[] = [];
    const cancelController = new WindowsTyperController({
      onStatus: (s) => slowStatuses.push(s),
      writeClipboard: () => {},
      transport: {
        ...mockTransport,
        async executeStep() {
          throw new Error('should not execute steps after cancel');
        },
      },
    });

    await cancelController.start('xyz', { delaySecs: 5 });
    await wait(25);
    expect(cancelController.getStatus().state).toBe('countdown');
    await cancelController.cancel();
    expect(cancelController.getStatus().state).toBe('cancelled');
    await wait(40);
    expect(slowStatuses.some((s) => s.state === 'typing')).toBe(false);
    cancelController.dispose();
  });
});

describe('windowsCapture pure DPI-safe crop, fitWithin & SHA-256 fingerprint', () => {
  it('clamps normalized crop rects accurately for fractional DPI displays', () => {
    // e.g. 1920x1080 * 1.25 scaleFactor = 2400x1350 physical pixels
    const crop = computeCropPixels(
      { width: 2400, height: 1350 },
      { nx: 0.25, ny: 0.5, nw: 0.5, nh: 0.25 },
    );
    expect(crop).toEqual({ x: 600, y: 675, width: 1200, height: 338 });

    // Out-of-bounds clamping
    const clamped = computeCropPixels(
      { width: 1000, height: 800 },
      { nx: -0.2, ny: 0.99, nw: 2.0, nh: 0.5 },
    );
    expect(clamped.x).toBe(0);
    expect(clamped.width).toBe(1000);
    expect(clamped.y).toBe(792);
    expect(clamped.height).toBe(8);
  });

  it('scales dimensions within maxDim and computes deterministic SHA-256 fingerprints', () => {
    expect(fitWithin(2560, 1440, 1280)).toEqual({ width: 1280, height: 720 });
    expect(fitWithin(800, 600, 1280)).toEqual({ width: 800, height: 600 });
    expect(getQualityPreset('low')).toEqual({ maxDim: 1024, jpegQuality: 65 });
    expect(getQualityPreset('medium')).toEqual({ maxDim: 1280, jpegQuality: 80 });
    expect(getQualityPreset('high')).toEqual({ maxDim: 1600, jpegQuality: 88 });

    const bufA = Buffer.from('frame-alpha');
    const bufB = Buffer.from('frame-beta');
    expect(frameFingerprint(bufA)).toBe(frameFingerprint(Buffer.from('frame-alpha')));
    expect(frameFingerprint(bufA)).not.toBe(frameFingerprint(bufB));
    expect(frameFingerprint(bufA)).toHaveLength(64);
  });
});

describe('classifyDroppedFile', () => {
  it('accepts supported text/code and image files within size limits and rejects invalid/oversized/unsupported ones', () => {
    const okTs = classifyDroppedFile('C:\\code\\solution.ts', 4096);
    expect(okTs).toMatchObject({ ok: true, kind: 'text', ext: '.ts', fileName: 'solution.ts' });

    const okPng = classifyDroppedFile('C:\\img\\problem.PNG', 1024 * 1024);
    expect(okPng).toMatchObject({
      ok: true,
      kind: 'image',
      ext: '.png',
      mimeType: 'image/png',
    });

    const tooBigText = classifyDroppedFile('big.py', MAX_DROPPED_TEXT_BYTES + 1);
    expect(tooBigText).toMatchObject({ ok: false, code: 'too_large' });

    const tooBigImage = classifyDroppedFile('huge.jpg', MAX_DROPPED_IMAGE_BYTES + 1);
    expect(tooBigImage).toMatchObject({ ok: false, code: 'too_large' });

    const empty = classifyDroppedFile('empty.txt', 0);
    expect(empty).toMatchObject({ ok: false, code: 'empty_or_invalid' });

    const unsupported = classifyDroppedFile('payload.exe', 2048);
    expect(unsupported).toMatchObject({ ok: false, code: 'unsupported_extension' });

    const envFile = classifyDroppedFile('C:\\app\\.env', 128);
    expect(envFile).toMatchObject({ ok: false, code: 'unsupported_extension' });
    const envLocal = classifyDroppedFile('C:\\app\\.env.local', 128);
    expect(envLocal).toMatchObject({ ok: false, code: 'unsupported_extension' });
  });
});

describe('ShortcutManager & WindowCoordinator pure helpers', () => {
  it('detects accelerator collisions, handles OS registration failure, and unregisters cleanly', () => {
    const registered = new Map<string, () => void>();
    const unregisterCalls: string[] = [];

    const mockApi: GlobalShortcutLike = {
      register(accel, cb) {
        if (accel === 'Alt+R') return false; // simulate OS conflict
        registered.set(accel, cb);
        return true;
      },
      unregister(accel) {
        unregisterCalls.push(accel);
        registered.delete(accel);
      },
      unregisterAll() {
        registered.clear();
      },
    };

    const onSnap = vi.fn();
    const manager = new ShortcutManager(mockApi);
    const keybinds = {
      ...DEFAULT_KEYBINDS,
      // Intentional collision: snipRegion uses same accelerator as snapScreen
      snipRegion: DEFAULT_KEYBINDS.snapScreen,
    };

    const res = manager.registerAll(keybinds, { onSnap });
    expect(res.registered.snapScreen).toBe('CommandOrControl+Shift+S');
    expect(res.failed.snipRegion).toBe('CommandOrControl+Shift+S');
    expect(res.failed.toggleVoice).toBe('CommandOrControl+Alt+R'.includes('Alt+R') ? 'Alt+R' : 'Alt+R');

    // Trigger registered handler
    registered.get('CommandOrControl+Shift+S')?.();
    expect(onSnap).toHaveBeenCalledTimes(1);

    manager.unregisterAll();
    expect(unregisterCalls).toContain('CommandOrControl+Shift+S');
    expect(registered.size).toBe(0);
  });

  it('computes centered pill bounds, clamped answer bounds, drag delta, and stealth status', () => {
    const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
    const pill = computePillTopCenterBounds(workArea);
    expect(pill).toEqual({ x: 636, y: 14, width: 648, height: 54 });

    const answerBelow = computeAnswerBounds(pill, workArea);
    expect(answerBelow).toEqual({ x: 580, y: 78, width: 760, height: 480 });

    // When pill is near bottom of workArea, answer flips above pill
    const bottomPill = { x: 636, y: 950, width: 648, height: 54 };
    const answerAbove = computeAnswerBounds(bottomPill, workArea);
    expect(answerAbove.y).toBe(950 - 480 - 10);

    expect(computeDragPosition({ x: 100, y: 50 }, { x: 200, y: 100 }, { x: 245, y: 130 })).toEqual({
      x: 145,
      y: 80,
    });

    const lockedStealth = buildStealthStatus(
      {
        excludeFromCapture: true,
        nonActivating: true,
        opaqueMode: false,
        clickThrough: false,
        opacity: 0.92,
      },
      false,
    );
    expect(lockedStealth.captureExcluded).toBe(true);
    expect(lockedStealth.nonActivating).toBe(true);
    expect(lockedStealth.summary).toContain('Hidden from screen share');

    const unlockedStealth = buildStealthStatus(
      {
        excludeFromCapture: true,
        nonActivating: true,
        opaqueMode: true,
        clickThrough: true,
        opacity: 0.92,
      },
      true,
    );
    expect(unlockedStealth.nonActivating).toBe(false);
    expect(unlockedStealth.clickThrough).toBe(true);
    expect(unlockedStealth.summary).toContain('Solid view');
  });

  it('deduplicates setContentProtection updates per window to prevent DWM churn', () => {
    const tracker = new WeakMap<object, boolean>();
    const winA = {};
    const winB = {};

    expect(shouldApplyContentProtection(tracker, winA, true)).toBe(true);
    tracker.set(winA, true);
    expect(shouldApplyContentProtection(tracker, winA, true)).toBe(false);
    expect(shouldApplyContentProtection(tracker, winA, false)).toBe(true);
    expect(shouldApplyContentProtection(tracker, winA, true, true)).toBe(true);
    expect(shouldApplyContentProtection(tracker, winB, true)).toBe(true);
  });

  it('allows only local app URLs and dev server origin for window navigation', () => {
    expect(isAllowedNavigationUrl('file:///C:/app/dist/index.html?surface=pill')).toBe(true);
    expect(isAllowedNavigationUrl('https://evil.example/phish')).toBe(false);
    expect(isAllowedNavigationUrl('http://127.0.0.1:5173/?surface=pill', 'http://127.0.0.1:5173')).toBe(true);
    expect(isAllowedNavigationUrl('http://127.0.0.1:9999/bad', 'http://127.0.0.1:5173')).toBe(false);
    expect(isAllowedNavigationUrl('javascript:alert(1)')).toBe(false);
  });

  it('recenters pill when restored off-screen or disconnected from active displays', () => {
    const primary = { x: 0, y: 0, width: 1536, height: 816 };
    const onScreen = { x: 444, y: 12, width: 648, height: 54 };
    expect(computeRestoredPillBounds(onScreen, [primary], primary)).toEqual(onScreen);

    // Off-screen (e.g. unplugged second monitor at x=2200)
    const offScreen = { x: 2200, y: 100, width: 648, height: 54 };
    expect(computeRestoredPillBounds(offScreen, [primary], primary)).toEqual({
      x: 444,
      y: 14,
      width: 648,
      height: 54,
    });

    // Partially clipped far off top edge
    const clippedTop = { x: 444, y: -50, width: 648, height: 54 };
    expect(computeRestoredPillBounds(clippedTop, [primary], primary)).toEqual({
      x: 444,
      y: 14,
      width: 648,
      height: 54,
    });
  });

  it('computes focusable state from nonActivating so pill and answer stay clickable by default', () => {
    expect(shouldWindowBeFocusable('pill', false, false)).toBe(true);
    expect(shouldWindowBeFocusable('answer', false, false)).toBe(true);
    expect(shouldWindowBeFocusable('pill', true, false)).toBe(false);
    expect(shouldWindowBeFocusable('answer', true, false)).toBe(false);
    expect(shouldWindowBeFocusable('answer', true, true)).toBe(true);
    expect(shouldWindowBeFocusable('settings', true, false)).toBe(true);
    expect(shouldWindowBeFocusable('snipper', true, false)).toBe(true);
  });

  it('preserves locked width and height during drag moves to prevent fractional-DPI growth', () => {
    const startBounds = { x: 444, y: 14, width: 648, height: 54 };
    const startCursor = { x: 600, y: 30 };
    const moved = computeMovedBounds(startBounds, startCursor, { x: 725, y: 95 });
    expect(moved).toEqual({ x: 569, y: 79, width: 648, height: 54 });
    // Even after many sequential steps using locked startBounds, size never drifts
    for (let i = 1; i <= 50; i++) {
      const next = computeMovedBounds(startBounds, startCursor, { x: 600 + i * 3, y: 30 + i });
      expect(next.width).toBe(648);
      expect(next.height).toBe(54);
    }
  });
});
