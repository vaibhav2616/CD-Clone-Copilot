import {
  CUSTOM_PLACEHOLDER_BASE_URL,
  DEFAULT_GEMINI_LIVE_MODEL,
  DEFAULT_GROQ_MODEL,
} from '@shared/catalog';
import { DEFAULT_KEYBINDS } from '@shared/shortcuts';
import type {
  AnswerInitPayload,
  AppBootstrapPayload,
  AppSettings,
  CandidateProfile,
  ChatSession,
  ChatStorePayload,
  DailyLimitsEntry,
  HudVisibilitySnapshot,
  HudWindowLabel,
  LlmProviderId,
  LogEntry,
  NormalizedCaptureRect,
  PillHeightMode,
  ProviderRoute,
  RouteTestReport,
  SettingsTabId,
  ShortcutActionEvent,
  SkillId,
  SnapAndSolveResult,
  StealthStatus,
  StreamDelta,
  TranscriptLine,
  TyperStatusPayload,
  WindowCluelyApi,
  AnswerSource,
} from '@shared/types';

function createFallbackSettings(): AppSettings {
  return {
    activeSkill: 'dsa',
    codingLanguage: 'cpp',
    audioSourceMode: 'dual',
    sttEngine: 'gemini_live',
    geminiLiveMode: 'stt_then_router',
    geminiLiveModel: DEFAULT_GEMINI_LIVE_MODEL,
    localWhisperUrl: 'http://127.0.0.1:8080/inference',
    whisperLanguage: 'en',
    vadSilenceMs: 1500,
    liveCaptions: true,
    ocrPreferTextFastPath: true,
    liveWatchEnabled: false,
    liveWatchIntervalMs: 5000,
    imageQuality: 'medium',
    googleSearchEnabled: false,
    disableGroqThinking: true,
    stripCommentsFromCode: true,
    stripCodeBlocksToSidebar: true,
    fontSize: 15,
    stealth: {
      excludeFromCapture: true,
      nonActivating: false,
      opaqueMode: false,
      clickThrough: false,
      opacity: 0.92,
    },
    routes: [
      { provider: 'gemini', model: 'gemini-2.5-flash', enabled: true },
      { provider: 'groq', model: DEFAULT_GROQ_MODEL, enabled: false },
      {
        provider: 'openrouter',
        model: 'meta-llama/llama-3.3-70b-instruct:free',
        enabled: false,
      },
      {
        provider: 'ollama',
        model: 'qwen2.5-coder:7b',
        baseUrl: 'http://127.0.0.1:11434',
        enabled: false,
      },
      {
        provider: 'custom',
        model: 'llama-3.3-70b-instruct',
        baseUrl: CUSTOM_PLACEHOLDER_BASE_URL,
        enabled: false,
      },
      { provider: 'openai', model: 'gpt-4.1-mini', enabled: false },
      { provider: 'anthropic', model: 'claude-sonnet-4-20250514', enabled: false },
    ],
    typerWpm: 88,
    typerTrimIndent: true,
    typerDelaySecs: 3,
    typerTapEnabled: false,
    keybinds: { ...DEFAULT_KEYBINDS },
    onboardingCompleted: false,
    launchAtLogin: false,
    settingsVersion: 2,
  };
}

function createFallbackStealth(): StealthStatus {
  return {
    captureExcluded: true,
    nonActivating: false,
    opaqueMode: false,
    clickThrough: false,
    summary: 'Hidden from screen share · Glass view',
  };
}

function createFallbackVisibility(): HudVisibilitySnapshot {
  return {
    hudVisible: true,
    answerOpen: false,
    settingsOpen: false,
    snipperOpen: false,
    onboardingOpen: false,
    focusUnlocked: false,
  };
}

function createFallbackLimits(): DailyLimitsEntry {
  const today = new Date().toISOString().split('T')[0];
  return {
    date: today,
    gemini: {
      flashCount: 0,
      flashLiteCount: 0,
      totalRequests: 0,
      totalChars: 0,
      byModel: {
        'gemini-2.5-flash': { requests: 0, chars: 0, dailyLimitRequests: 20 },
        'gemini-2.5-flash-lite': { requests: 0, chars: 0, dailyLimitRequests: 20 },
      },
    },
    groq: {
      totalRequests: 0,
      totalChars: 0,
      byModel: {},
    },
    openrouter: {
      totalRequests: 0,
      totalChars: 0,
      byModel: {},
    },
    other: {
      totalRequests: 0,
      totalChars: 0,
      byModel: {},
    },
  };
}

function createFallbackSession(): ChatSession {
  const now = Date.now();
  return {
    id: 'chat-fallback-1',
    title: 'Chat 1',
    createdAt: now,
    updatedAt: now,
    entries: [],
  };
}

export function createFallbackBootstrap(): AppBootstrapPayload {
  const session = createFallbackSession();
  return {
    os: 'windows',
    version: '1.0.2',
    settings: createFallbackSettings(),
    stealth: createFallbackStealth(),
    visibility: createFallbackVisibility(),
    apiKeysConfigured: {},
    chats: [session],
    activeChatId: session.id,
    profile: {
      targetRole: '',
      resumeSummary: '',
      jobDescription: '',
      updatedAt: 0,
    },
    limits: createFallbackLimits(),
  };
}

const noopUnsub = () => () => {};

function bridge(): WindowCluelyApi | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.cluely;
}

export function createRequestId(prefix = 'req'): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function getDroppedFilePath(file: File): string {
  const win = typeof window !== 'undefined' ? (window as unknown as {
    electron?: { webUtils?: { getPathForFile?: (f: File) => string } };
  }) : undefined;
  try {
    const viaWebUtils = win?.electron?.webUtils?.getPathForFile?.(file);
    if (viaWebUtils) return viaWebUtils;
  } catch {
    // ignore
  }
  const legacyPath = (file as File & { path?: string }).path;
  if (typeof legacyPath === 'string' && legacyPath.trim().length > 0) {
    return legacyPath;
  }
  return '';
}

export const ipcClient: WindowCluelyApi = {
  async bootstrap() {
    const api = bridge();
    if (!api?.bootstrap) return createFallbackBootstrap();
    return api.bootstrap();
  },

  async updateSettings(next: Partial<AppSettings>) {
    const api = bridge();
    if (!api?.updateSettings) return createFallbackStealth();
    return api.updateSettings(next);
  },

  async resetSettings() {
    const api = bridge();
    if (!api?.resetSettings) return createFallbackBootstrap();
    return api.resetSettings();
  },

  async restartOnboarding() {
    const api = bridge();
    if (!api?.restartOnboarding) return;
    return api.restartOnboarding();
  },

  async clearAllData() {
    const api = bridge();
    if (!api?.clearAllData) return;
    return api.clearAllData();
  },

  async setApiKey(payload: { provider: string; apiKey: string }) {
    const api = bridge();
    if (!api?.setApiKey) {
      return { [payload.provider]: payload.apiKey.trim().length > 0 };
    }
    return api.setApiKey(payload);
  },

  async verifyApiKey(payload: {
    provider: LlmProviderId;
    apiKey?: string;
    baseUrl?: string;
  }) {
    const api = bridge();
    if (!api?.verifyApiKey) {
      return `${payload.provider} preview mode`;
    }
    return api.verifyApiKey(payload);
  },

  async listModels(payload: {
    provider: LlmProviderId;
    apiKey?: string;
    baseUrl?: string;
  }) {
    const api = bridge();
    if (!api?.listModels) return [];
    return api.listModels(payload);
  },

  async testRoute(payload: {
    route: ProviderRoute;
    apiKey?: string;
  }): Promise<RouteTestReport> {
    const api = bridge();
    if (!api?.testRoute) {
      return { reply: 'OK (preview)', elapsedMs: 12 };
    }
    return api.testRoute(payload);
  },

  async askPrompt(payload: {
    requestId: string;
    prompt: string;
    source: AnswerSource;
  }) {
    const api = bridge();
    if (!api?.askPrompt) return;
    return api.askPrompt(payload);
  },

  async snapAndSolve(payload: {
    requestId: string;
    rect?: NormalizedCaptureRect;
    customPrompt?: string;
    skipIfUnchanged?: boolean;
  }): Promise<SnapAndSolveResult> {
    const api = bridge();
    if (!api?.snapAndSolve) {
      return { skippedUnchanged: false, usedOcrFastPath: false };
    }
    return api.snapAndSolve(payload);
  },

  async solveDroppedFile(payload: { requestId: string; filePath: string }) {
    const api = bridge();
    if (!api?.solveDroppedFile) return;
    return api.solveDroppedFile(payload);
  },

  async readDroppedText(payload: { filePath: string }) {
    const api = bridge();
    if (!api?.readDroppedText) return '';
    return api.readDroppedText(payload);
  },

  async createChat(): Promise<ChatStorePayload> {
    const api = bridge();
    if (!api?.createChat) {
      const s = createFallbackSession();
      return { sessions: [s], activeSessionId: s.id };
    }
    return api.createChat();
  },

  async selectChat(sessionId: string): Promise<ChatStorePayload> {
    const api = bridge();
    if (!api?.selectChat) {
      const s = createFallbackSession();
      return { sessions: [s], activeSessionId: s.id };
    }
    return api.selectChat(sessionId);
  },

  async deleteChat(sessionId: string): Promise<ChatStorePayload> {
    const api = bridge();
    if (!api?.deleteChat) {
      const s = createFallbackSession();
      return { sessions: [s], activeSessionId: s.id };
    }
    return api.deleteChat(sessionId);
  },

  async clearAllChats(): Promise<ChatStorePayload> {
    const api = bridge();
    if (!api?.clearAllChats) {
      const s = createFallbackSession();
      return { sessions: [s], activeSessionId: s.id };
    }
    return api.clearAllChats();
  },

  async getProfile(): Promise<CandidateProfile> {
    const api = bridge();
    if (!api?.getProfile) {
      return { targetRole: '', resumeSummary: '', jobDescription: '', updatedAt: 0 };
    }
    return api.getProfile();
  },

  async saveProfile(profile: CandidateProfile): Promise<CandidateProfile> {
    const api = bridge();
    if (!api?.saveProfile) return profile;
    return api.saveProfile(profile);
  },

  async getTodayLimits(): Promise<DailyLimitsEntry> {
    const api = bridge();
    if (!api?.getTodayLimits) return createFallbackLimits();
    return api.getTodayLimits();
  },

  async startVoice() {
    const api = bridge();
    if (!api?.startVoice) return;
    return api.startVoice();
  },

  async stopVoice() {
    const api = bridge();
    if (!api?.stopVoice) return;
    return api.stopVoice();
  },

  async sendVoiceAudio(payload: { source: 'mic' | 'loopback'; pcm16Base64: string }) {
    const api = bridge();
    if (!api?.sendVoiceAudio) return;
    return api.sendVoiceAudio(payload);
  },

  async reportVoiceCaptureError(payload: { message: string }) {
    const api = bridge();
    if (!api?.reportVoiceCaptureError) return;
    return api.reportVoiceCaptureError(payload);
  },

  async startTyper(payload: { text: string }) {
    const api = bridge();
    if (!api?.startTyper) return;
    return api.startTyper(payload);
  },

  async tapTyper(payload: { text: string }) {
    const api = bridge();
    if (!api?.tapTyper) return;
    return api.tapTyper(payload);
  },

  async pauseTyper() {
    const api = bridge();
    if (!api?.pauseTyper) return;
    return api.pauseTyper();
  },

  async resumeTyper() {
    const api = bridge();
    if (!api?.resumeTyper) return;
    return api.resumeTyper();
  },

  async skipTyperCountdown() {
    const api = bridge();
    if (!api?.skipTyperCountdown) return;
    return api.skipTyperCountdown();
  },

  async cancelTyper() {
    const api = bridge();
    if (!api?.cancelTyper) return;
    return api.cancelTyper();
  },

  async setPillPopover(expanded: boolean) {
    const api = bridge();
    if (!api?.setPillPopover) return;
    return api.setPillPopover(expanded);
  },

  async setPillHeight(mode: PillHeightMode) {
    const api = bridge();
    if (api?.setPillHeight) {
      return api.setPillHeight(mode);
    }
    if (api?.setPillPopover) {
      return api.setPillPopover(mode === 'popover');
    }
  },

  async openAnswer() {
    const api = bridge();
    if (!api?.openAnswer) return;
    return api.openAnswer();
  },

  async closeAnswer() {
    const api = bridge();
    if (!api?.closeAnswer) return;
    return api.closeAnswer();
  },

  async openSnipper() {
    const api = bridge();
    if (!api?.openSnipper) return;
    return api.openSnipper();
  },

  async closeSnipper() {
    const api = bridge();
    if (!api?.closeSnipper) return;
    return api.closeSnipper();
  },

  async toggleSettings(opts?: { open?: boolean; tab?: SettingsTabId }) {
    const api = bridge();
    if (!api?.toggleSettings) return;
    return api.toggleSettings(opts);
  },

  async toggleClickThrough() {
    const api = bridge();
    if (!api?.toggleClickThrough) return false;
    return api.toggleClickThrough();
  },

  async toggleVisibility() {
    const api = bridge();
    if (!api?.toggleVisibility) return true;
    return api.toggleVisibility();
  },

  async panicWipe() {
    const api = bridge();
    if (!api?.panicWipe) return;
    return api.panicWipe();
  },

  async setFocusUnlock(payload: { windowLabel: HudWindowLabel; unlocked: boolean }) {
    const api = bridge();
    if (!api?.setFocusUnlock) return;
    return api.setFocusUnlock(payload);
  },

  async beginDrag(surface: HudWindowLabel) {
    const api = bridge();
    if (!api?.beginDrag) return;
    return api.beginDrag(surface);
  },

  async endDrag() {
    const api = bridge();
    if (!api?.endDrag) return;
    return api.endDrag();
  },

  async quit() {
    const api = bridge();
    if (!api?.quit) return;
    return api.quit();
  },

  async getCustomSkill(skillId: SkillId) {
    const api = bridge();
    if (!api?.getCustomSkill) return null;
    return api.getCustomSkill(skillId);
  },

  async saveCustomSkill(payload: { skillId: SkillId; markdown: string }) {
    const api = bridge();
    if (!api?.saveCustomSkill) return;
    return api.saveCustomSkill(payload);
  },

  async deleteCustomSkill(skillId: SkillId) {
    const api = bridge();
    if (!api?.deleteCustomSkill) return;
    return api.deleteCustomSkill(skillId);
  },

  async getLogs(): Promise<LogEntry[]> {
    const api = bridge();
    if (!api?.getLogs) return [];
    return api.getLogs();
  },

  async clearLogs() {
    const api = bridge();
    if (!api?.clearLogs) return;
    return api.clearLogs();
  },

  async writeClipboardText(text: string) {
    const api = bridge();
    if (api?.writeClipboardText) {
      return api.writeClipboardText(text);
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    }
  },

  onSettingsUpdated(cb: (settings: AppSettings) => void) {
    return bridge()?.onSettingsUpdated?.(cb) ?? noopUnsub();
  },
  onStealthChanged(cb: (stealth: StealthStatus) => void) {
    return bridge()?.onStealthChanged?.(cb) ?? noopUnsub();
  },
  onVisibilityChanged(cb: (visibility: HudVisibilitySnapshot) => void) {
    return bridge()?.onVisibilityChanged?.(cb) ?? noopUnsub();
  },
  onKeysUpdated(cb: (keys: Record<string, boolean>) => void) {
    return bridge()?.onKeysUpdated?.(cb) ?? noopUnsub();
  },
  onChatsUpdated(cb: (chats: ChatStorePayload) => void) {
    return bridge()?.onChatsUpdated?.(cb) ?? noopUnsub();
  },
  onOnboardingReset(cb: () => void) {
    return bridge()?.onOnboardingReset?.(cb) ?? noopUnsub();
  },
  onAnswerInit(cb: (payload: AnswerInitPayload) => void) {
    return bridge()?.onAnswerInit?.(cb) ?? noopUnsub();
  },
  onAnswerDelta(cb: (delta: StreamDelta) => void) {
    return bridge()?.onAnswerDelta?.(cb) ?? noopUnsub();
  },
  onTranscriptLine(cb: (line: TranscriptLine) => void) {
    return bridge()?.onTranscriptLine?.(cb) ?? noopUnsub();
  },
  onListeningChanged(cb: (listening: boolean) => void) {
    return bridge()?.onListeningChanged?.(cb) ?? noopUnsub();
  },
  onAudioError(cb: (payload: { message: string }) => void) {
    return bridge()?.onAudioError?.(cb) ?? noopUnsub();
  },
  onTyperState(cb: (status: TyperStatusPayload) => void) {
    return bridge()?.onTyperState?.(cb) ?? noopUnsub();
  },
  onShortcutAction(cb: (event: ShortcutActionEvent) => void) {
    return bridge()?.onShortcutAction?.(cb) ?? noopUnsub();
  },
  onSettingsTabRequested(cb: (tab: SettingsTabId) => void) {
    return bridge()?.onSettingsTabRequested?.(cb) ?? noopUnsub();
  },
  onSnipperDisplay(cb: (displayId: number) => void) {
    return bridge()?.onSnipperDisplay?.(cb) ?? noopUnsub();
  },
};
