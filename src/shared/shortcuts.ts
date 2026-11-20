import type { KeybindActionId, KeybindMap, KeybindMeta } from './types';

export const DEFAULT_KEYBINDS: KeybindMap = {
  snapScreen: 'Ctrl+Shift+S',
  snipRegion: 'Ctrl+Shift+A',
  toggleVisibility: 'Ctrl+\\',
  toggleClickThrough: 'Alt+A',
  toggleVoice: 'Alt+R',
  openChat: 'Ctrl+Shift+C',
  nextStep: 'Ctrl+Enter',
  previousResponse: 'Ctrl+[',
  nextResponse: 'Ctrl+]',
  scrollUp: 'Ctrl+Shift+Up',
  scrollDown: 'Ctrl+Shift+Down',
  moveUp: 'Ctrl+Up',
  moveDown: 'Ctrl+Down',
  moveLeft: 'Ctrl+Left',
  moveRight: 'Ctrl+Right',
  openSettings: 'Ctrl+,',
  panicWipe: 'Ctrl+Alt+Q',
};

export const KEYBIND_METADATA: readonly KeybindMeta[] = [
  {
    id: 'snapScreen',
    label: 'Snap Full Screen',
    description: 'Capture active monitor and solve with OCR fast-path or vision',
    category: 'capture',
    defaultAccelerator: DEFAULT_KEYBINDS.snapScreen,
  },
  {
    id: 'snipRegion',
    label: 'Snip Screen Region',
    description: 'Open region snipper overlay on active monitor',
    category: 'capture',
    defaultAccelerator: DEFAULT_KEYBINDS.snipRegion,
  },
  {
    id: 'nextStep',
    label: 'Next Step / Quick Snap',
    description: 'Trigger quick contextual screen capture & solve',
    category: 'capture',
    defaultAccelerator: DEFAULT_KEYBINDS.nextStep,
  },
  {
    id: 'toggleVoice',
    label: 'Toggle Voice Listening',
    description: 'Start or stop dual/mic/loopback live transcription',
    category: 'voice',
    defaultAccelerator: DEFAULT_KEYBINDS.toggleVoice,
  },
  {
    id: 'openChat',
    label: 'Open Answer & Chat Deck',
    description: 'Show AnswerDeck and focus follow-up input',
    category: 'navigation',
    defaultAccelerator: DEFAULT_KEYBINDS.openChat,
  },
  {
    id: 'previousResponse',
    label: 'Previous Response',
    description: 'Step backward through entries in active chat session',
    category: 'navigation',
    defaultAccelerator: DEFAULT_KEYBINDS.previousResponse,
  },
  {
    id: 'nextResponse',
    label: 'Next Response',
    description: 'Step forward through entries in active chat session',
    category: 'navigation',
    defaultAccelerator: DEFAULT_KEYBINDS.nextResponse,
  },
  {
    id: 'scrollUp',
    label: 'Scroll Answer Up',
    description: 'Scroll AnswerDeck content upward without stealing focus',
    category: 'navigation',
    defaultAccelerator: DEFAULT_KEYBINDS.scrollUp,
  },
  {
    id: 'scrollDown',
    label: 'Scroll Answer Down',
    description: 'Scroll AnswerDeck content downward without stealing focus',
    category: 'navigation',
    defaultAccelerator: DEFAULT_KEYBINDS.scrollDown,
  },
  {
    id: 'toggleVisibility',
    label: 'Hide / Show HUD',
    description: 'Toggle stealth visibility of HUD windows',
    category: 'window',
    defaultAccelerator: DEFAULT_KEYBINDS.toggleVisibility,
  },
  {
    id: 'toggleClickThrough',
    label: 'Toggle Click-Through',
    description: 'Forward mouse clicks through overlay windows to underlying apps',
    category: 'window',
    defaultAccelerator: DEFAULT_KEYBINDS.toggleClickThrough,
  },
  {
    id: 'moveUp',
    label: 'Move HUD Up',
    description: 'Nudge HUD windows upward on screen',
    category: 'window',
    defaultAccelerator: DEFAULT_KEYBINDS.moveUp,
  },
  {
    id: 'moveDown',
    label: 'Move HUD Down',
    description: 'Nudge HUD windows downward on screen',
    category: 'window',
    defaultAccelerator: DEFAULT_KEYBINDS.moveDown,
  },
  {
    id: 'moveLeft',
    label: 'Move HUD Left',
    description: 'Nudge HUD windows left on screen',
    category: 'window',
    defaultAccelerator: DEFAULT_KEYBINDS.moveLeft,
  },
  {
    id: 'moveRight',
    label: 'Move HUD Right',
    description: 'Nudge HUD windows right on screen',
    category: 'window',
    defaultAccelerator: DEFAULT_KEYBINDS.moveRight,
  },
  {
    id: 'openSettings',
    label: 'Open / Close Settings',
    description: 'Toggle Settings & History modal',
    category: 'window',
    defaultAccelerator: DEFAULT_KEYBINDS.openSettings,
  },
  {
    id: 'panicWipe',
    label: 'Panic Wipe',
    description: 'Hide all windows, stop audio/typer, and clear active session',
    category: 'safety',
    defaultAccelerator: DEFAULT_KEYBINDS.panicWipe,
  },
];

const MODIFIER_ALIASES: Record<string, string> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  commandorcontrol: 'CommandOrControl',
  cmdorctrl: 'CommandOrControl',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  super: 'Super',
  meta: 'Super',
  cmd: 'Command',
  command: 'Command',
};

const SPECIAL_KEY_ALIASES: Record<string, string> = {
  up: 'Up',
  arrowup: 'Up',
  down: 'Down',
  arrowdown: 'Down',
  left: 'Left',
  arrowleft: 'Left',
  right: 'Right',
  arrowright: 'Right',
  enter: 'Enter',
  return: 'Enter',
  esc: 'Escape',
  escape: 'Escape',
  space: 'Space',
  ' ': 'Space',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  '\\': '\\',
  '[': '[',
  ']': ']',
  ',': ',',
  '.': '.',
  '/': '/',
  ';': ';',
  "'": "'",
  '-': '-',
  '=': '=',
  '`': '`',
};

const MODIFIER_ORDER = ['CommandOrControl', 'Ctrl', 'Alt', 'Shift', 'Super', 'Command'];

export function normalizeAccelerator(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const parts = trimmed
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) return null;

  const modifiers = new Set<string>();
  let mainKey: string | null = null;

  for (const part of parts) {
    const lower = part.toLowerCase();
    const mod = MODIFIER_ALIASES[lower];
    if (mod) {
      modifiers.add(mod);
      continue;
    }

    if (mainKey !== null) {
      // Multiple non-modifier keys in one accelerator are invalid
      return null;
    }

    if (SPECIAL_KEY_ALIASES[lower]) {
      mainKey = SPECIAL_KEY_ALIASES[lower];
    } else if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(part)) {
      mainKey = part.toUpperCase();
    } else if (/^[a-z0-9]$/i.test(part)) {
      mainKey = part.toUpperCase();
    } else {
      return null;
    }
  }

  if (!mainKey) return null;

  const orderedMods = MODIFIER_ORDER.filter((m) => modifiers.has(m));
  return [...orderedMods, mainKey].join('+');
}

export function isValidAccelerator(raw: string, requireModifier = true): boolean {
  const normalized = normalizeAccelerator(raw);
  if (!normalized) return false;
  if (!requireModifier) return true;
  const parts = normalized.split('+');
  return parts.length >= 2;
}

export function toElectronAccelerator(raw: string): string | null {
  const normalized = normalizeAccelerator(raw);
  if (!normalized) return null;
  return normalized.replace(/\bCtrl\b/g, 'CommandOrControl');
}

export function normalizeKeybindMap(partial?: Partial<Record<KeybindActionId, unknown>>): KeybindMap {
  const next: KeybindMap = { ...DEFAULT_KEYBINDS };
  if (!partial || typeof partial !== 'object') {
    return next;
  }
  (Object.keys(DEFAULT_KEYBINDS) as KeybindActionId[]).forEach((key) => {
    const candidate = partial[key];
    if (typeof candidate === 'string') {
      const normalized = normalizeAccelerator(candidate);
      if (normalized && isValidAccelerator(normalized, true)) {
        next[key] = normalized;
      }
    }
  });
  return next;
}
