import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AnswerInitPayload,
  AppSettings,
  CandidateProfile,
  ChatStorePayload,
  HudVisibilitySnapshot,
  HudWindowLabel,
  LlmProviderId,
  LogEntry,
  NormalizedCaptureRect,
  PillHeightMode,
  ProviderRoute,
  SettingsTabId,
  ShortcutActionEvent,
  SkillId,
  StealthStatus,
  StreamDelta,
  TranscriptLine,
  TyperStatusPayload,
  WindowCluelyApi,
  AnswerSource,
} from '@shared/types';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => {
    cb(payload);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: WindowCluelyApi = {
  // App & Settings
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  updateSettings: (next: Partial<AppSettings>) =>
    ipcRenderer.invoke('settings:update', next),
  resetSettings: () => ipcRenderer.invoke('settings:reset'),
  restartOnboarding: () => ipcRenderer.invoke('settings:restart-onboarding'),
  clearAllData: () => ipcRenderer.invoke('settings:clear-all-data'),

  // Secrets & AI
  setApiKey: (payload: { provider: string; apiKey: string }) =>
    ipcRenderer.invoke('secrets:set-key', payload),
  verifyApiKey: (payload: {
    provider: LlmProviderId;
    apiKey?: string;
    baseUrl?: string;
  }) => ipcRenderer.invoke('ai:verify-key', payload),
  listModels: (payload: {
    provider: LlmProviderId;
    apiKey?: string;
    baseUrl?: string;
  }) => ipcRenderer.invoke('ai:list-models', payload),
  testRoute: (payload: { route: ProviderRoute; apiKey?: string }) =>
    ipcRenderer.invoke('ai:test-route', payload),
  askPrompt: (payload: {
    requestId: string;
    prompt: string;
    source: AnswerSource;
  }) => ipcRenderer.invoke('ai:ask-prompt', payload),

  // Capture & Drop
  snapAndSolve: (payload: {
    requestId: string;
    rect?: NormalizedCaptureRect;
    customPrompt?: string;
    skipIfUnchanged?: boolean;
  }) => ipcRenderer.invoke('capture:snap-and-solve', payload),
  solveDroppedFile: (payload: { requestId: string; filePath: string }) =>
    ipcRenderer.invoke('capture:solve-dropped-file', payload),
  readDroppedText: (payload: { filePath: string }) =>
    ipcRenderer.invoke('capture:read-dropped-text', payload),

  // Chats
  createChat: () => ipcRenderer.invoke('chats:create'),
  selectChat: (sessionId: string) => ipcRenderer.invoke('chats:select', sessionId),
  deleteChat: (sessionId: string) => ipcRenderer.invoke('chats:delete', sessionId),
  clearAllChats: () => ipcRenderer.invoke('chats:clear-all'),

  // Profile & Limits
  getProfile: () => ipcRenderer.invoke('profile:get'),
  saveProfile: (profile: CandidateProfile) =>
    ipcRenderer.invoke('profile:save', profile),
  getTodayLimits: () => ipcRenderer.invoke('limits:get-today'),

  // Voice
  startVoice: () => ipcRenderer.invoke('voice:start'),
  stopVoice: () => ipcRenderer.invoke('voice:stop'),
  sendVoiceAudio: (payload: {
    source: 'mic' | 'loopback';
    pcm16Base64: string;
  }) => ipcRenderer.invoke('voice:send-audio', payload),
  reportVoiceCaptureError: (payload: { message: string }) =>
    ipcRenderer.invoke('voice:capture-error', payload),

  // Auto-Typer
  startTyper: (payload: { text: string }) =>
    ipcRenderer.invoke('typer:start', payload),
  tapTyper: (payload: { text: string }) =>
    ipcRenderer.invoke('typer:tap', payload),
  pauseTyper: () => ipcRenderer.invoke('typer:pause'),
  resumeTyper: () => ipcRenderer.invoke('typer:resume'),
  skipTyperCountdown: () => ipcRenderer.invoke('typer:skip-countdown'),
  cancelTyper: () => ipcRenderer.invoke('typer:cancel'),

  // Window Management
  setPillPopover: (expanded: boolean) =>
    ipcRenderer.invoke('window:set-pill-popover', expanded),
  setPillHeight: (mode: PillHeightMode) =>
    ipcRenderer.invoke('window:set-pill-height', mode),
  openAnswer: () => ipcRenderer.invoke('window:open-answer'),
  closeAnswer: () => ipcRenderer.invoke('window:close-answer'),
  openSnipper: () => ipcRenderer.invoke('window:open-snipper'),
  closeSnipper: () => ipcRenderer.invoke('window:close-snipper'),
  toggleSettings: (opts?: { open?: boolean; tab?: SettingsTabId }) =>
    ipcRenderer.invoke('window:toggle-settings', opts),
  toggleClickThrough: () => ipcRenderer.invoke('window:toggle-click-through'),
  toggleVisibility: () => ipcRenderer.invoke('window:toggle-visibility'),
  panicWipe: () => ipcRenderer.invoke('window:panic-wipe'),
  setFocusUnlock: (payload: {
    windowLabel: HudWindowLabel;
    unlocked: boolean;
  }) => ipcRenderer.invoke('window:set-focus-unlock', payload),
  beginDrag: (surface: HudWindowLabel) =>
    ipcRenderer.invoke('window:begin-drag', surface),
  endDrag: () => ipcRenderer.invoke('window:end-drag'),
  quit: () => ipcRenderer.invoke('window:quit'),

  // Custom Skills
  getCustomSkill: (skillId: SkillId) =>
    ipcRenderer.invoke('skills:get-custom', skillId),
  saveCustomSkill: (payload: { skillId: SkillId; markdown: string }) =>
    ipcRenderer.invoke('skills:save-custom', payload),
  deleteCustomSkill: (skillId: SkillId) =>
    ipcRenderer.invoke('skills:delete-custom', skillId),

  // Logs & Clipboard
  getLogs: () => ipcRenderer.invoke('logs:get') as Promise<LogEntry[]>,
  clearLogs: () => ipcRenderer.invoke('logs:clear'),
  writeClipboardText: (text: string) =>
    ipcRenderer.invoke('clipboard:write-text', text),

  // Main -> Renderer Event Subscriptions
  onSettingsUpdated: (cb: (settings: AppSettings) => void) =>
    subscribe<AppSettings>('hud:settings-updated', cb),
  onStealthChanged: (cb: (stealth: StealthStatus) => void) =>
    subscribe<StealthStatus>('hud:stealth-changed', cb),
  onVisibilityChanged: (cb: (visibility: HudVisibilitySnapshot) => void) =>
    subscribe<HudVisibilitySnapshot>('hud:visibility-changed', cb),
  onKeysUpdated: (cb: (keys: Record<string, boolean>) => void) =>
    subscribe<Record<string, boolean>>('hud:keys-updated', cb),
  onChatsUpdated: (cb: (chats: ChatStorePayload) => void) =>
    subscribe<ChatStorePayload>('hud:chats-updated', cb),
  onOnboardingReset: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('hud:onboarding-reset', listener);
    return () => {
      ipcRenderer.removeListener('hud:onboarding-reset', listener);
    };
  },
  onAnswerInit: (cb: (payload: AnswerInitPayload) => void) =>
    subscribe<AnswerInitPayload>('hud:answer-init', cb),
  onAnswerDelta: (cb: (delta: StreamDelta) => void) =>
    subscribe<StreamDelta>('hud:answer-delta', cb),
  onTranscriptLine: (cb: (line: TranscriptLine) => void) =>
    subscribe<TranscriptLine>('hud:transcript-line', cb),
  onListeningChanged: (cb: (listening: boolean) => void) =>
    subscribe<boolean>('hud:listening-changed', cb),
  onAudioError: (cb: (payload: { message: string }) => void) =>
    subscribe<{ message: string }>('hud:audio-error', cb),
  onTyperState: (cb: (status: TyperStatusPayload) => void) =>
    subscribe<TyperStatusPayload>('hud:typer-state', cb),
  onShortcutAction: (cb: (event: ShortcutActionEvent) => void) =>
    subscribe<ShortcutActionEvent>('hud:shortcut-action', cb),
  onSettingsTabRequested: (cb: (tab: SettingsTabId) => void) =>
    subscribe<SettingsTabId>('hud:settings-tab-requested', cb),
  onSnipperDisplay: (cb: (displayId: number) => void) =>
    subscribe<number>('hud:snipper-display', cb),
};

contextBridge.exposeInMainWorld('cluely', api);
contextBridge.exposeInMainWorld('electron', {
  webUtils: {
    getPathForFile: (file: File): string => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return '';
      }
    },
  },
});
