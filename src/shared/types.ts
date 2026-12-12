export type HudWindowLabel = 'pill' | 'answer' | 'snipper' | 'settings';

export type PillHeightMode = 'collapsed' | 'banner' | 'popover';

export type LlmProviderId =
  | 'gemini'
  | 'groq'
  | 'openrouter'
  | 'ollama'
  | 'custom'
  | 'openai'
  | 'anthropic';

export type SttEngineMode =
  | 'gemini_live'
  | 'groq_whisper'
  | 'local_whisper'
  | 'manual';

export type GeminiLiveMode = 'stt_then_router' | 'direct_qa';

export type AudioSourceMode = 'dual' | 'loopback' | 'mic';

export type ImageQuality = 'low' | 'medium' | 'high';

export type SkillId =
  | 'dsa'
  | 'system_design'
  | 'sql'
  | 'webdev'
  | 'mcq'
  | 'exam'
  | 'interview'
  | 'behavioral'
  | 'sales'
  | 'meeting'
  | 'presentation'
  | 'negotiation'
  | 'general'
  | 'custom';

export type SkillGroup = 'technical' | 'live_call' | 'general';

export type AnswerSource =
  | 'snap'
  | 'snip'
  | 'voice'
  | 'followup'
  | 'drop'
  | 'watch';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR';
export type LogFilterLevel = 'ALL' | LogLevel;

export type SettingsTabId =
  | 'models'
  | 'voice'
  | 'skills'
  | 'history'
  | 'stealth'
  | 'logs'
  | 'about';

export interface CodingLanguageMeta {
  id: string;
  label: string;
  shortLabel: string;
  shikiLang: string;
}

export interface SkillMeta {
  id: SkillId;
  name: string;
  shortLabel: string;
  description: string;
  group: SkillGroup;
  icon: string;
  requiresCodeLanguage?: boolean;
}

export interface ProviderPresetMeta {
  id: LlmProviderId;
  name: string;
  defaultModel: string;
  requiresKey: boolean;
  isFreeTier?: boolean;
  defaultBaseUrl?: string;
  hint: string;
}

export interface NormalizedCaptureRect {
  displayId: number;
  nx: number;
  ny: number;
  nw: number;
  nh: number;
}

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProviderRoute {
  provider: LlmProviderId;
  model: string;
  baseUrl?: string;
  enabled: boolean;
}

export interface RouteTestReport {
  reply: string;
  elapsedMs: number;
}

export interface StealthConfig {
  excludeFromCapture: boolean;
  nonActivating: boolean;
  opaqueMode: boolean;
  clickThrough: boolean;
  opacity: number;
}

export interface StealthStatus {
  captureExcluded: boolean;
  nonActivating: boolean;
  opaqueMode: boolean;
  clickThrough: boolean;
  summary: string;
}

export interface HudVisibilitySnapshot {
  hudVisible: boolean;
  answerOpen: boolean;
  settingsOpen: boolean;
  snipperOpen: boolean;
  onboardingOpen: boolean;
  focusUnlocked: boolean;
}

export interface KeybindMap {
  snapScreen: string;
  snipRegion: string;
  toggleVisibility: string;
  toggleClickThrough: string;
  toggleVoice: string;
  openChat: string;
  nextStep: string;
  previousResponse: string;
  nextResponse: string;
  scrollUp: string;
  scrollDown: string;
  moveUp: string;
  moveDown: string;
  moveLeft: string;
  moveRight: string;
  openSettings: string;
  panicWipe: string;
}

export type KeybindActionId = keyof KeybindMap;

export interface KeybindMeta {
  id: KeybindActionId;
  label: string;
  description: string;
  category: 'capture' | 'voice' | 'navigation' | 'window' | 'safety';
  defaultAccelerator: string;
}

export interface AppSettings {
  activeSkill: SkillId;
  codingLanguage: string;
  audioSourceMode: AudioSourceMode;
  sttEngine: SttEngineMode;
  geminiLiveMode: GeminiLiveMode;
  geminiLiveModel: string;
  localWhisperUrl: string;
  whisperLanguage: string;
  vadSilenceMs: number;
  liveCaptions: boolean;
  ocrPreferTextFastPath: boolean;
  liveWatchEnabled: boolean;
  liveWatchIntervalMs: number;
  imageQuality: ImageQuality;
  googleSearchEnabled: boolean;
  disableGroqThinking: boolean;
  stripCommentsFromCode: boolean;
  stripCodeBlocksToSidebar: boolean;
  fontSize: number;
  stealth: StealthConfig;
  routes: ProviderRoute[];
  typerWpm: number;
  typerTrimIndent: boolean;
  typerDelaySecs: number;
  typerTapEnabled: boolean;
  keybinds: KeybindMap;
  onboardingCompleted: boolean;
  launchAtLogin?: boolean;
  settingsVersion?: number;
}

export interface CandidateProfile {
  targetRole: string;
  resumeSummary: string;
  jobDescription: string;
  updatedAt: number;
}

export interface ChatEntryContext {
  skillId?: string;
  codingLanguage?: string;
  targetRole?: string;
  hadImage?: boolean;
  usedOcrFastPath?: boolean;
  fileName?: string;
  customPrompt?: string;
}

export interface AnswerEntry {
  id: string;
  prompt: string;
  question: string;
  modelPrompt?: string;
  source: AnswerSource;
  skillId: string;
  provider?: string;
  model?: string;
  latencyMs?: number;
  ocrElapsedMs?: number;
  content: string;
  answer: string;
  screenText?: string;
  context?: ChatEntryContext;
  streaming: boolean;
  error?: string;
  createdAt: number;
}

export type ChatEntry = AnswerEntry;

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  skillId?: string;
  profileSnapshot?: CandidateProfile;
  entries: AnswerEntry[];
}

export interface ChatStorePayload {
  sessions: ChatSession[];
  activeSessionId: string;
}

export interface ProviderModelUsage {
  requests: number;
  chars: number;
  dailyLimitRequests?: number;
  dailyLimitChars?: number;
}

export interface DailyLimitsEntry {
  date: string;
  gemini: {
    flashCount: number;
    flashLiteCount: number;
    totalRequests: number;
    totalChars: number;
    byModel: Record<string, ProviderModelUsage>;
  };
  groq: {
    totalRequests: number;
    totalChars: number;
    byModel: Record<string, ProviderModelUsage>;
  };
  openrouter: {
    totalRequests: number;
    totalChars: number;
    byModel: Record<string, ProviderModelUsage>;
  };
  other: {
    totalRequests: number;
    totalChars: number;
    byModel: Record<string, ProviderModelUsage>;
  };
}

export interface LogEntry {
  id: number;
  timestampMs: number;
  level: LogLevel;
  source: string;
  message: string;
}

export type TyperState =
  | 'idle'
  | 'countdown'
  | 'typing'
  | 'paused'
  | 'tap'
  | 'done'
  | 'cancelled';

export interface TyperStatusPayload {
  state: TyperState;
  typedChars: number;
  totalChars: number;
  remainingSecs?: number | null;
  usedClipboardFallback?: boolean;
  error?: string;
}

export interface TranscriptLine {
  id: string;
  speaker: 'you' | 'interviewer';
  text: string;
  timestamp: number;
  isFinal: boolean;
}

export interface AnswerInitPayload {
  sessionId?: string;
  requestId: string;
  prompt: string;
  source: AnswerSource;
  skillId: string;
  ocrElapsedMs?: number;
  screenText?: string;
  context?: ChatEntryContext;
}

export interface StreamDelta {
  sessionId?: string;
  requestId: string;
  kind: 'start' | 'chunk' | 'done' | 'error';
  provider?: string;
  model?: string;
  text?: string;
  error?: string;
  latencyMs?: number;
}

export interface SnapAndSolveResult {
  skippedUnchanged: boolean;
  usedOcrFastPath: boolean;
  ocrElapsedMs?: number;
}

export type ShortcutActionName =
  | 'snap'
  | 'snip'
  | 'mic'
  | 'next-step'
  | 'prev-response'
  | 'next-response'
  | 'scroll-up'
  | 'scroll-down'
  | 'focus-followup'
  | 'panic-wipe';

export interface ShortcutActionEvent {
  action: ShortcutActionName;
}

export interface AppBootstrapPayload {
  os: string;
  version: string;
  settings: AppSettings;
  stealth: StealthStatus;
  visibility: HudVisibilitySnapshot;
  apiKeysConfigured: Record<string, boolean>;
  chats: ChatSession[];
  activeChatId: string;
  profile: CandidateProfile;
  limits: DailyLimitsEntry;
}

export interface WindowCluelyApi {
  // App & Settings
  bootstrap: () => Promise<AppBootstrapPayload>;
  updateSettings: (next: Partial<AppSettings>) => Promise<StealthStatus>;
  resetSettings: () => Promise<AppBootstrapPayload>;
  restartOnboarding: () => Promise<void>;
  clearAllData: () => Promise<void>;

  // Secrets & AI
  setApiKey: (payload: { provider: string; apiKey: string }) => Promise<Record<string, boolean>>;
  verifyApiKey: (payload: {
    provider: LlmProviderId;
    apiKey?: string;
    baseUrl?: string;
  }) => Promise<string>;
  listModels: (payload: {
    provider: LlmProviderId;
    apiKey?: string;
    baseUrl?: string;
  }) => Promise<string[]>;
  testRoute: (payload: { route: ProviderRoute; apiKey?: string }) => Promise<RouteTestReport>;
  askPrompt: (payload: {
    requestId: string;
    prompt: string;
    source: AnswerSource;
  }) => Promise<void>;

  // Capture & Drop
  snapAndSolve: (payload: {
    requestId: string;
    rect?: NormalizedCaptureRect;
    customPrompt?: string;
    skipIfUnchanged?: boolean;
  }) => Promise<SnapAndSolveResult>;
  solveDroppedFile: (payload: { requestId: string; filePath: string }) => Promise<void>;
  readDroppedText: (payload: { filePath: string }) => Promise<string>;

  // Chats
  createChat: () => Promise<ChatStorePayload>;
  selectChat: (sessionId: string) => Promise<ChatStorePayload>;
  deleteChat: (sessionId: string) => Promise<ChatStorePayload>;
  clearAllChats: () => Promise<ChatStorePayload>;

  // Profile & Limits
  getProfile: () => Promise<CandidateProfile>;
  saveProfile: (profile: CandidateProfile) => Promise<CandidateProfile>;
  getTodayLimits: () => Promise<DailyLimitsEntry>;

  // Voice
  startVoice: () => Promise<void>;
  stopVoice: () => Promise<void>;
  sendVoiceAudio: (payload: {
    source: 'mic' | 'loopback';
    pcm16Base64: string;
  }) => Promise<void>;
  reportVoiceCaptureError: (payload: { message: string }) => Promise<void>;

  // Auto-Typer
  startTyper: (payload: { text: string }) => Promise<void>;
  tapTyper: (payload: { text: string }) => Promise<void>;
  pauseTyper: () => Promise<void>;
  resumeTyper: () => Promise<void>;
  skipTyperCountdown: () => Promise<void>;
  cancelTyper: () => Promise<void>;

  // Window Management
  setPillPopover: (expanded: boolean) => Promise<void>;
  setPillHeight?: (mode: PillHeightMode) => Promise<void>;
  openAnswer: () => Promise<void>;
  closeAnswer: () => Promise<void>;
  openSnipper: () => Promise<void>;
  closeSnipper: () => Promise<void>;
  toggleSettings: (opts?: { open?: boolean; tab?: SettingsTabId }) => Promise<void>;
  toggleClickThrough: () => Promise<boolean>;
  toggleVisibility: () => Promise<boolean>;
  panicWipe: () => Promise<void>;
  setFocusUnlock: (payload: {
    windowLabel: HudWindowLabel;
    unlocked: boolean;
  }) => Promise<void>;
  beginDrag: (surface: HudWindowLabel) => Promise<void>;
  endDrag: () => Promise<void>;
  quit: () => Promise<void>;

  // Custom Skills
  getCustomSkill?: (skillId: SkillId) => Promise<string | null>;
  saveCustomSkill?: (payload: { skillId: SkillId; markdown: string }) => Promise<void>;
  deleteCustomSkill?: (skillId: SkillId) => Promise<void>;

  // Logs & Clipboard
  getLogs: () => Promise<LogEntry[]>;
  clearLogs: () => Promise<void>;
  writeClipboardText: (text: string) => Promise<void>;

  // Main -> Renderer Event Subscriptions
  onSettingsUpdated: (cb: (settings: AppSettings) => void) => () => void;
  onStealthChanged: (cb: (stealth: StealthStatus) => void) => () => void;
  onVisibilityChanged: (cb: (visibility: HudVisibilitySnapshot) => void) => () => void;
  onKeysUpdated: (cb: (keys: Record<string, boolean>) => void) => () => void;
  onChatsUpdated: (cb: (chats: ChatStorePayload) => void) => () => void;
  onOnboardingReset: (cb: () => void) => () => void;
  onAnswerInit: (cb: (payload: AnswerInitPayload) => void) => () => void;
  onAnswerDelta: (cb: (delta: StreamDelta) => void) => () => void;
  onTranscriptLine: (cb: (line: TranscriptLine) => void) => () => void;
  onListeningChanged: (cb: (listening: boolean) => void) => () => void;
  onAudioError: (cb: (payload: { message: string }) => void) => () => void;
  onTyperState: (cb: (status: TyperStatusPayload) => void) => () => void;
  onShortcutAction: (cb: (event: ShortcutActionEvent) => void) => () => void;
  onSettingsTabRequested: (cb: (tab: SettingsTabId) => void) => () => void;
  onSnipperDisplay?: (cb: (displayId: number) => void) => () => void;
}

declare global {
  interface Window {
    cluely?: WindowCluelyApi;
  }
}
