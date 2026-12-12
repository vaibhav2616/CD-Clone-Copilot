import fs from 'node:fs';
import {
  CUSTOM_PLACEHOLDER_BASE_URL,
  DEFAULT_GEMINI_LIVE_MODEL,
  DEFAULT_GROQ_MODEL,
  RETIRED_GROQ_MODEL_MAP,
  CODING_LANGUAGES,
  isSkillId,
} from '@shared/catalog';
import { DEFAULT_KEYBINDS, normalizeKeybindMap } from '@shared/shortcuts';
import type {
  AppSettings,
  AudioSourceMode,
  GeminiLiveMode,
  ImageQuality,
  LlmProviderId,
  ProviderRoute,
  StealthConfig,
  SttEngineMode,
} from '@shared/types';
import { logWarn } from './logger';
import { ensureDataDir, getSettingsPath, writeFileAtomicSync } from './paths';

const VALID_PROVIDERS = new Set<LlmProviderId>([
  'gemini',
  'groq',
  'openrouter',
  'ollama',
  'custom',
  'openai',
  'anthropic',
]);

const VALID_STT_ENGINES = new Set<SttEngineMode>([
  'gemini_live',
  'groq_whisper',
  'local_whisper',
  'manual',
]);

const VALID_GEMINI_LIVE_MODES = new Set<GeminiLiveMode>([
  'stt_then_router',
  'direct_qa',
]);

const VALID_AUDIO_SOURCES = new Set<AudioSourceMode>(['dual', 'loopback', 'mic']);
const VALID_IMAGE_QUALITIES = new Set<ImageQuality>(['low', 'medium', 'high']);

export const CURRENT_SETTINGS_VERSION = 2;

export function createDefaultRoutes(): ProviderRoute[] {
  return [
    {
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      enabled: true,
    },
    {
      provider: 'groq',
      model: DEFAULT_GROQ_MODEL,
      enabled: false,
    },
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
    {
      provider: 'openai',
      model: 'gpt-4.1-mini',
      enabled: false,
    },
    {
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      enabled: false,
    },
  ];
}

export function createDefaultSettings(): AppSettings {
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
    routes: createDefaultRoutes(),
    typerWpm: 88,
    typerTrimIndent: true,
    typerDelaySecs: 3,
    typerTapEnabled: false,
    keybinds: { ...DEFAULT_KEYBINDS },
    onboardingCompleted: false,
    launchAtLogin: false,
    settingsVersion: CURRENT_SETTINGS_VERSION,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseRouteItem(raw: unknown): ProviderRoute | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.provider !== 'string' || !VALID_PROVIDERS.has(obj.provider as LlmProviderId)) {
    return null;
  }
  if (typeof obj.model !== 'string' || obj.model.trim().length === 0) {
    return null;
  }
  if (typeof obj.enabled !== 'boolean') {
    return null;
  }
  if (obj.baseUrl !== undefined && obj.baseUrl !== null && typeof obj.baseUrl !== 'string') {
    return null;
  }
  return {
    provider: obj.provider as LlmProviderId,
    model: obj.model.trim(),
    baseUrl: typeof obj.baseUrl === 'string' ? obj.baseUrl : undefined,
    enabled: obj.enabled,
  };
}

function parseStealthPartial(raw: unknown, defaults: StealthConfig): StealthConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...defaults };
  }
  const obj = raw as Record<string, unknown>;
  return {
    excludeFromCapture:
      typeof obj.excludeFromCapture === 'boolean'
        ? obj.excludeFromCapture
        : defaults.excludeFromCapture,
    nonActivating:
      typeof obj.nonActivating === 'boolean' ? obj.nonActivating : defaults.nonActivating,
    opaqueMode: typeof obj.opaqueMode === 'boolean' ? obj.opaqueMode : defaults.opaqueMode,
    clickThrough:
      typeof obj.clickThrough === 'boolean' ? obj.clickThrough : defaults.clickThrough,
    opacity: isFiniteNumber(obj.opacity) ? obj.opacity : defaults.opacity,
  };
}

export function parseSavedSettings(raw: string): AppSettings {
  const defaults = createDefaultSettings();
  if (!raw || !raw.trim()) {
    return defaults;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    logWarn('settingsStore', 'settings.json is malformed JSON; falling back to defaults');
    return defaults;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    logWarn('settingsStore', 'settings.json is not a JSON object; falling back to defaults');
    return defaults;
  }

  const obj = parsed as Record<string, unknown>;
  const recovered: AppSettings = { ...defaults };

  if (typeof obj.activeSkill === 'string' && isSkillId(obj.activeSkill)) {
    recovered.activeSkill = obj.activeSkill;
  }
  if (
    typeof obj.codingLanguage === 'string' &&
    CODING_LANGUAGES.some((l) => l.id === obj.codingLanguage)
  ) {
    recovered.codingLanguage = obj.codingLanguage;
  }
  if (
    typeof obj.audioSourceMode === 'string' &&
    VALID_AUDIO_SOURCES.has(obj.audioSourceMode as AudioSourceMode)
  ) {
    recovered.audioSourceMode = obj.audioSourceMode as AudioSourceMode;
  }
  if (
    typeof obj.sttEngine === 'string' &&
    VALID_STT_ENGINES.has(obj.sttEngine as SttEngineMode)
  ) {
    recovered.sttEngine = obj.sttEngine as SttEngineMode;
  }
  if (
    typeof obj.geminiLiveMode === 'string' &&
    VALID_GEMINI_LIVE_MODES.has(obj.geminiLiveMode as GeminiLiveMode)
  ) {
    recovered.geminiLiveMode = obj.geminiLiveMode as GeminiLiveMode;
  }
  if (typeof obj.geminiLiveModel === 'string' && obj.geminiLiveModel.trim().length > 0) {
    recovered.geminiLiveModel = obj.geminiLiveModel.trim();
  }
  if (typeof obj.localWhisperUrl === 'string' && obj.localWhisperUrl.trim().length > 0) {
    recovered.localWhisperUrl = obj.localWhisperUrl.trim();
  }
  if (typeof obj.whisperLanguage === 'string' && obj.whisperLanguage.trim().length > 0) {
    recovered.whisperLanguage = obj.whisperLanguage.trim();
  }
  if (isFiniteNumber(obj.vadSilenceMs)) {
    recovered.vadSilenceMs = Math.round(obj.vadSilenceMs);
  }
  if (typeof obj.liveCaptions === 'boolean') {
    recovered.liveCaptions = obj.liveCaptions;
  }
  if (typeof obj.ocrPreferTextFastPath === 'boolean') {
    recovered.ocrPreferTextFastPath = obj.ocrPreferTextFastPath;
  }
  if (typeof obj.liveWatchEnabled === 'boolean') {
    recovered.liveWatchEnabled = obj.liveWatchEnabled;
  }
  if (isFiniteNumber(obj.liveWatchIntervalMs)) {
    recovered.liveWatchIntervalMs = Math.round(obj.liveWatchIntervalMs);
  }
  if (
    typeof obj.imageQuality === 'string' &&
    VALID_IMAGE_QUALITIES.has(obj.imageQuality as ImageQuality)
  ) {
    recovered.imageQuality = obj.imageQuality as ImageQuality;
  }
  if (typeof obj.googleSearchEnabled === 'boolean') {
    recovered.googleSearchEnabled = obj.googleSearchEnabled;
  }
  if (typeof obj.disableGroqThinking === 'boolean') {
    recovered.disableGroqThinking = obj.disableGroqThinking;
  }
  if (typeof obj.stripCommentsFromCode === 'boolean') {
    recovered.stripCommentsFromCode = obj.stripCommentsFromCode;
  }
  if (typeof obj.stripCodeBlocksToSidebar === 'boolean') {
    recovered.stripCodeBlocksToSidebar = obj.stripCodeBlocksToSidebar;
  }
  if (isFiniteNumber(obj.fontSize)) {
    recovered.fontSize = Math.round(obj.fontSize);
  }

  recovered.stealth = parseStealthPartial(obj.stealth, defaults.stealth);

  if (Array.isArray(obj.routes)) {
    const validRoutes: ProviderRoute[] = [];
    for (const item of obj.routes) {
      const parsedRoute = parseRouteItem(item);
      if (parsedRoute) {
        validRoutes.push(parsedRoute);
      } else {
        logWarn('settingsStore', 'Dropped unreadable provider route item from saved settings');
      }
    }
    if (validRoutes.length > 0) {
      recovered.routes = validRoutes;
    }
  }

  if (isFiniteNumber(obj.typerWpm)) {
    recovered.typerWpm = Math.round(obj.typerWpm);
  }
  if (typeof obj.typerTrimIndent === 'boolean') {
    recovered.typerTrimIndent = obj.typerTrimIndent;
  }
  if (isFiniteNumber(obj.typerDelaySecs)) {
    recovered.typerDelaySecs = Math.round(obj.typerDelaySecs);
  }
  if (typeof obj.typerTapEnabled === 'boolean') {
    recovered.typerTapEnabled = obj.typerTapEnabled;
  }

  if (obj.keybinds && typeof obj.keybinds === 'object' && !Array.isArray(obj.keybinds)) {
    recovered.keybinds = normalizeKeybindMap(obj.keybinds as Record<string, unknown>);
  }

  if (typeof obj.onboardingCompleted === 'boolean') {
    recovered.onboardingCompleted = obj.onboardingCompleted;
  }
  if (typeof obj.launchAtLogin === 'boolean') {
    recovered.launchAtLogin = obj.launchAtLogin;
  }

  const savedVersion =
    isFiniteNumber(obj.settingsVersion) ? Math.floor(obj.settingsVersion) : 1;
  if (savedVersion < CURRENT_SETTINGS_VERSION) {
    // Migrate v1 -> v2: disable WS_EX_NOACTIVATE by default so overlay HUD receives mouse clicks reliably.
    recovered.stealth = {
      ...recovered.stealth,
      nonActivating: false,
    };
  }
  recovered.settingsVersion = CURRENT_SETTINGS_VERSION;

  return recovered;
}

export function normalizeLoadedSettings(
  settings: AppSettings,
  options: { preserveClickThrough?: boolean } = {},
): AppSettings {
  const defaults = createDefaultSettings();
  const routes: ProviderRoute[] = [];
  const seenProviders = new Set<LlmProviderId>();

  for (const rawRoute of settings.routes ?? []) {
    const parsed = parseRouteItem(rawRoute);
    if (!parsed) continue;
    if (seenProviders.has(parsed.provider)) continue;
    seenProviders.add(parsed.provider);

    let model = parsed.model;
    if (parsed.provider === 'groq') {
      const replacement = RETIRED_GROQ_MODEL_MAP[model.trim()];
      if (replacement) {
        model = replacement;
      }
    }

    routes.push({
      provider: parsed.provider,
      model,
      baseUrl: parsed.baseUrl,
      enabled: parsed.enabled,
    });
  }

  for (const preset of defaults.routes) {
    if (!seenProviders.has(preset.provider)) {
      routes.push({ ...preset });
    }
  }

  const normalizedStealth: StealthConfig = {
    excludeFromCapture: Boolean(settings.stealth?.excludeFromCapture ?? defaults.stealth.excludeFromCapture),
    nonActivating: Boolean(settings.stealth?.nonActivating ?? defaults.stealth.nonActivating),
    opaqueMode: Boolean(settings.stealth?.opaqueMode ?? defaults.stealth.opaqueMode),
    clickThrough: options.preserveClickThrough
      ? Boolean(settings.stealth?.clickThrough)
      : false,
    opacity: clamp(
      isFiniteNumber(settings.stealth?.opacity)
        ? settings.stealth.opacity
        : defaults.stealth.opacity,
      0.35,
      0.98,
    ),
  };

  return {
    activeSkill: isSkillId(settings.activeSkill) ? settings.activeSkill : defaults.activeSkill,
    codingLanguage: CODING_LANGUAGES.some((l) => l.id === settings.codingLanguage)
      ? settings.codingLanguage
      : defaults.codingLanguage,
    audioSourceMode: VALID_AUDIO_SOURCES.has(settings.audioSourceMode)
      ? settings.audioSourceMode
      : defaults.audioSourceMode,
    sttEngine: VALID_STT_ENGINES.has(settings.sttEngine)
      ? settings.sttEngine
      : defaults.sttEngine,
    geminiLiveMode: VALID_GEMINI_LIVE_MODES.has(settings.geminiLiveMode)
      ? settings.geminiLiveMode
      : defaults.geminiLiveMode,
    geminiLiveModel:
      typeof settings.geminiLiveModel === 'string' && settings.geminiLiveModel.trim().length > 0
        ? settings.geminiLiveModel.trim()
        : defaults.geminiLiveModel,
    localWhisperUrl:
      typeof settings.localWhisperUrl === 'string' && settings.localWhisperUrl.trim().length > 0
        ? settings.localWhisperUrl.trim()
        : defaults.localWhisperUrl,
    whisperLanguage:
      typeof settings.whisperLanguage === 'string' && settings.whisperLanguage.trim().length > 0
        ? settings.whisperLanguage.trim()
        : defaults.whisperLanguage,
    vadSilenceMs: Math.round(
      clamp(
        isFiniteNumber(settings.vadSilenceMs) ? settings.vadSilenceMs : defaults.vadSilenceMs,
        300,
        5000,
      ),
    ),
    liveCaptions:
      typeof settings.liveCaptions === 'boolean' ? settings.liveCaptions : defaults.liveCaptions,
    ocrPreferTextFastPath:
      typeof settings.ocrPreferTextFastPath === 'boolean'
        ? settings.ocrPreferTextFastPath
        : defaults.ocrPreferTextFastPath,
    liveWatchEnabled:
      typeof settings.liveWatchEnabled === 'boolean'
        ? settings.liveWatchEnabled
        : defaults.liveWatchEnabled,
    liveWatchIntervalMs: Math.round(
      clamp(
        isFiniteNumber(settings.liveWatchIntervalMs)
          ? settings.liveWatchIntervalMs
          : defaults.liveWatchIntervalMs,
        1000,
        60000,
      ),
    ),
    imageQuality: VALID_IMAGE_QUALITIES.has(settings.imageQuality)
      ? settings.imageQuality
      : defaults.imageQuality,
    googleSearchEnabled:
      typeof settings.googleSearchEnabled === 'boolean'
        ? settings.googleSearchEnabled
        : defaults.googleSearchEnabled,
    disableGroqThinking:
      typeof settings.disableGroqThinking === 'boolean'
        ? settings.disableGroqThinking
        : defaults.disableGroqThinking,
    stripCommentsFromCode:
      typeof settings.stripCommentsFromCode === 'boolean'
        ? settings.stripCommentsFromCode
        : defaults.stripCommentsFromCode,
    stripCodeBlocksToSidebar:
      typeof settings.stripCodeBlocksToSidebar === 'boolean'
        ? settings.stripCodeBlocksToSidebar
        : defaults.stripCodeBlocksToSidebar,
    fontSize: Math.round(
      clamp(
        isFiniteNumber(settings.fontSize) ? settings.fontSize : defaults.fontSize,
        12,
        32,
      ),
    ),
    stealth: normalizedStealth,
    routes,
    typerWpm: Math.round(
      clamp(
        isFiniteNumber(settings.typerWpm) ? settings.typerWpm : defaults.typerWpm,
        30,
        220,
      ),
    ),
    typerTrimIndent:
      typeof settings.typerTrimIndent === 'boolean'
        ? settings.typerTrimIndent
        : defaults.typerTrimIndent,
    typerDelaySecs: Math.round(
      clamp(
        isFiniteNumber(settings.typerDelaySecs)
          ? settings.typerDelaySecs
          : defaults.typerDelaySecs,
        0,
        15,
      ),
    ),
    typerTapEnabled:
      typeof settings.typerTapEnabled === 'boolean'
        ? settings.typerTapEnabled
        : defaults.typerTapEnabled,
    keybinds: normalizeKeybindMap(settings.keybinds),
    onboardingCompleted: Boolean(settings.onboardingCompleted),
    launchAtLogin: Boolean(settings.launchAtLogin),
    settingsVersion:
      isFiniteNumber(settings.settingsVersion) && settings.settingsVersion >= CURRENT_SETTINGS_VERSION
        ? Math.floor(settings.settingsVersion)
        : CURRENT_SETTINGS_VERSION,
  };
}

export function loadSettings(): AppSettings {
  const filePath = getSettingsPath();
  if (!fs.existsSync(filePath)) {
    return normalizeLoadedSettings(createDefaultSettings());
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return normalizeLoadedSettings(parseSavedSettings(raw));
  } catch (err) {
    logWarn(
      'settingsStore',
      `Failed reading settings.json: ${err instanceof Error ? err.message : String(err)}`,
    );
    return normalizeLoadedSettings(createDefaultSettings());
  }
}

export function saveSettings(
  settings: AppSettings,
  options: { preserveClickThrough?: boolean } = { preserveClickThrough: true },
): AppSettings {
  ensureDataDir();
  const normalized = normalizeLoadedSettings(settings, options);
  const filePath = getSettingsPath();
  writeFileAtomicSync(filePath, JSON.stringify(normalized, null, 2));
  return normalized;
}

export function updateSettings(
  partial: Partial<AppSettings>,
  current?: AppSettings,
): AppSettings {
  const base = current ? normalizeLoadedSettings(current, { preserveClickThrough: true }) : loadSettings();
  const merged: AppSettings = {
    ...base,
    ...partial,
    stealth: {
      ...base.stealth,
      ...(partial.stealth ?? {}),
    },
    keybinds: {
      ...base.keybinds,
      ...(partial.keybinds ?? {}),
    },
    routes: Array.isArray(partial.routes) ? partial.routes : base.routes,
  };
  return saveSettings(merged, { preserveClickThrough: true });
}

export function resetSettings(): AppSettings {
  return saveSettings(createDefaultSettings(), { preserveClickThrough: false });
}

export function listenerSettingsDiffer(a: AppSettings, b: AppSettings): boolean {
  return (
    a.sttEngine !== b.sttEngine ||
    a.geminiLiveMode !== b.geminiLiveMode ||
    a.geminiLiveModel !== b.geminiLiveModel ||
    a.localWhisperUrl !== b.localWhisperUrl ||
    a.whisperLanguage !== b.whisperLanguage ||
    a.audioSourceMode !== b.audioSourceMode ||
    a.vadSilenceMs !== b.vadSilenceMs ||
    a.liveCaptions !== b.liveCaptions ||
    a.googleSearchEnabled !== b.googleSearchEnabled
  );
}
