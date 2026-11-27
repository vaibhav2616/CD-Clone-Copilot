import { createRequire } from 'node:module';
import { toElectronAccelerator } from '@shared/shortcuts';
import type { KeybindActionId, KeybindMap } from '@shared/types';
import { logInfo, logWarn } from '../storage/logger';

export interface ShortcutHandlers {
  onSnap?: () => void;
  onSnip?: () => void;
  onToggleVisibility?: () => void;
  onToggleClickThrough?: () => void;
  onToggleVoice?: () => void;
  onOpenChat?: () => void;
  onNextStep?: () => void;
  onPreviousResponse?: () => void;
  onNextResponse?: () => void;
  onScrollUp?: () => void;
  onScrollDown?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onMoveLeft?: () => void;
  onMoveRight?: () => void;
  onOpenSettings?: () => void;
  onPanicWipe?: () => void;
}

export interface GlobalShortcutLike {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
  unregisterAll(): void;
}

export interface ShortcutRegistrationResult {
  registered: Partial<Record<KeybindActionId, string>>;
  failed: Partial<Record<KeybindActionId, string>>;
}

function getElectronGlobalShortcut(): GlobalShortcutLike | null {
  try {
    let mod: typeof import('electron') | null = null;
    if (typeof require === 'function') {
      mod = require('electron') as typeof import('electron');
    } else if (typeof import.meta?.url === 'string') {
      mod = createRequire(import.meta.url)('electron') as typeof import('electron');
    }
    return mod?.globalShortcut ?? null;
  } catch {
    return null;
  }
}

export class ShortcutManager {
  private readonly shortcutApi: GlobalShortcutLike | null;
  private registeredAccelerators = new Set<string>();
  private lastKeybinds: KeybindMap | null = null;
  private lastHandlers: ShortcutHandlers = {};

  constructor(shortcutApi?: GlobalShortcutLike | null) {
    this.shortcutApi = shortcutApi === undefined ? getElectronGlobalShortcut() : shortcutApi;
  }

  private resolveCallback(action: KeybindActionId, handlers: ShortcutHandlers): (() => void) | undefined {
    switch (action) {
      case 'snapScreen':
        return handlers.onSnap;
      case 'snipRegion':
        return handlers.onSnip;
      case 'toggleVisibility':
        return handlers.onToggleVisibility;
      case 'toggleClickThrough':
        return handlers.onToggleClickThrough;
      case 'toggleVoice':
        return handlers.onToggleVoice;
      case 'openChat':
        return handlers.onOpenChat;
      case 'nextStep':
        return handlers.onNextStep;
      case 'previousResponse':
        return handlers.onPreviousResponse;
      case 'nextResponse':
        return handlers.onNextResponse;
      case 'scrollUp':
        return handlers.onScrollUp;
      case 'scrollDown':
        return handlers.onScrollDown;
      case 'moveUp':
        return handlers.onMoveUp;
      case 'moveDown':
        return handlers.onMoveDown;
      case 'moveLeft':
        return handlers.onMoveLeft;
      case 'moveRight':
        return handlers.onMoveRight;
      case 'openSettings':
        return handlers.onOpenSettings;
      case 'panicWipe':
        return handlers.onPanicWipe;
      default:
        return undefined;
    }
  }

  registerAll(
    keybinds: KeybindMap,
    handlers: ShortcutHandlers = this.lastHandlers,
  ): ShortcutRegistrationResult {
    this.unregisterAll();
    this.lastKeybinds = { ...keybinds };
    this.lastHandlers = handlers;

    const result: ShortcutRegistrationResult = {
      registered: {},
      failed: {},
    };

    const api = this.shortcutApi;
    if (!api) {
      logWarn('shortcuts', 'globalShortcut API unavailable; skipping registration');
      return result;
    }

    const actions = Object.keys(keybinds) as KeybindActionId[];
    for (const action of actions) {
      const rawAccel = keybinds[action];
      if (!rawAccel) continue;

      const accelerator = toElectronAccelerator(rawAccel);
      if (!accelerator) {
        logWarn('shortcuts', `Invalid accelerator "${rawAccel}" for ${action}; skipped`);
        result.failed[action] = rawAccel;
        continue;
      }

      if (this.registeredAccelerators.has(accelerator)) {
        logWarn(
          'shortcuts',
          `Shortcut collision for ${action}: "${accelerator}" is already bound to another action`,
        );
        result.failed[action] = accelerator;
        continue;
      }

      const cb = this.resolveCallback(action, handlers);
      const handler = () => {
        try {
          cb?.();
        } catch (err) {
          logWarn(
            'shortcuts',
            `Shortcut handler "${action}" threw: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      };

      try {
        const ok = api.register(accelerator, handler);
        if (ok) {
          this.registeredAccelerators.add(accelerator);
          result.registered[action] = accelerator;
        } else {
          logWarn(
            'shortcuts',
            `Global shortcut collision or OS rejection for ${action} (${accelerator})`,
          );
          result.failed[action] = accelerator;
        }
      } catch (err) {
        logWarn(
          'shortcuts',
          `Failed registering ${action} (${accelerator}): ${err instanceof Error ? err.message : String(err)}`,
        );
        result.failed[action] = accelerator;
      }
    }

    logInfo(
      'shortcuts',
      `Registered ${Object.keys(result.registered).length} global shortcuts (${Object.keys(result.failed).length} skipped/collided)`,
    );
    return result;
  }

  updateKeybinds(nextKeybinds: KeybindMap): ShortcutRegistrationResult {
    return this.registerAll(nextKeybinds, this.lastHandlers);
  }

  getLastKeybinds(): KeybindMap | null {
    return this.lastKeybinds ? { ...this.lastKeybinds } : null;
  }

  unregisterAll(): void {
    const api = this.shortcutApi;
    if (!api) {
      this.registeredAccelerators.clear();
      return;
    }

    for (const accel of this.registeredAccelerators) {
      try {
        api.unregister(accel);
      } catch {
        // ignore
      }
    }
    this.registeredAccelerators.clear();
  }

  dispose(): void {
    this.unregisterAll();
  }
}

export function registerGlobalShortcuts(
  keybinds: KeybindMap,
  handlers: ShortcutHandlers,
  shortcutApi?: GlobalShortcutLike | null,
): { manager: ShortcutManager; result: ShortcutRegistrationResult } {
  const manager = new ShortcutManager(shortcutApi);
  const result = manager.registerAll(keybinds, handlers);
  return { manager, result };
}
