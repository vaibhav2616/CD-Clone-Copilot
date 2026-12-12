// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UNIFIED_SKILLS } from '@shared/catalog';
import {
  appendEntry,
  buildHistoryMessages,
  buildReplayPromptText,
  clearActiveChatEntries,
  createChat,
  createDefaultChatStore,
  deleteChat,
  loadChats,
  MAX_HISTORY_MESSAGES,
  MAX_REPLAY_PROMPT_CHARS,
  saveChats,
  SCREENSHOT_NOTE,
  selectChat,
} from '../../electron/storage/chatStore';
import {
  clearLimits,
  getTodayLimits,
  recordUsage,
} from '../../electron/storage/limitsStore';
import {
  getSettingsPath,
  setAppDataOverrideForTests,
  writeFileAtomicSync,
} from '../../electron/storage/paths';
import {
  createMemorySecretBackend,
  deleteApiKey,
  getApiKey,
  getConfiguredKeysMap,
  getSecretStorageMode,
  redactSensitiveTokens,
  setApiKey,
  setSecretBackendForTests,
} from '../../electron/storage/secretStore';
import {
  createDefaultSettings,
  loadSettings,
  normalizeLoadedSettings,
  parseSavedSettings,
  resetSettings,
  saveSettings,
} from '../../electron/storage/settingsStore';
import {
  loadProfile,
  profileToPromptContext,
  saveProfile,
} from '../../electron/skills/profileStore';
import {
  builtinSkillPrompt,
  clearAllCustomSkills,
  CODE_OUTPUT_COMMENT_RULE,
  readCustomSkill,
  resolveSystemPrompt,
  saveCustomSkill,
} from '../../electron/skills/promptBuilder';

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-clone-m6-storage-'));
  setAppDataOverrideForTests(tempDir);
  setSecretBackendForTests(createMemorySecretBackend());
});

afterEach(() => {
  setSecretBackendForTests(null);
  setAppDataOverrideForTests(null);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('settingsStore', () => {
  it('recovers valid fields from partial/corrupted JSON and forces clickThrough=false on load', () => {
    const partial = {
      activeSkill: 'interview',
      codingLanguage: 'typescript',
      fontSize: 99, // clamped to 32
      typerWpm: 5, // clamped to 30
      typerDelaySecs: 40, // clamped to 15
      vadSilenceMs: 100, // clamped to 300
      liveWatchIntervalMs: 999999, // clamped to 60000
      stealth: {
        excludeFromCapture: true,
        nonActivating: true,
        opaqueMode: true,
        clickThrough: true, // MUST be cleared on load/normalize
        opacity: 0.1, // clamped to 0.35
      },
      routes: [
        { provider: 'groq', model: 'llama-3.3-70b-versatile', enabled: true },
        { invalid: true },
        { provider: 'unknown_provider', model: 'x', enabled: true },
      ],
      onboardingCompleted: 'yes_corrupt',
    };

    fs.writeFileSync(getSettingsPath(), JSON.stringify(partial), 'utf8');
    const loaded = loadSettings();

    expect(loaded.activeSkill).toBe('interview');
    expect(loaded.codingLanguage).toBe('typescript');
    expect(loaded.fontSize).toBe(32);
    expect(loaded.typerWpm).toBe(30);
    expect(loaded.typerDelaySecs).toBe(15);
    expect(loaded.vadSilenceMs).toBe(300);
    expect(loaded.liveWatchIntervalMs).toBe(60000);
    expect(loaded.stealth.opaqueMode).toBe(true);
    expect(loaded.stealth.clickThrough).toBe(false);
    expect(loaded.stealth.opacity).toBe(0.35);
    expect(loaded.onboardingCompleted).toBe(false);

    // Retired Groq model migrated + missing default routes restored
    const groqRoute = loaded.routes.find((r) => r.provider === 'groq');
    expect(groqRoute?.model).toBe('openai/gpt-oss-120b');
    expect(loaded.routes.some((r) => r.provider === 'gemini')).toBe(true);
    expect(loaded.routes.some((r) => r.provider === 'ollama')).toBe(true);
  });

  it('migrates all retired Groq models via RETIRED_GROQ_MODEL_MAP and clamps upper bounds', () => {
    const base = createDefaultSettings();
    base.stealth.opacity = 1.5;
    base.stealth.clickThrough = true;
    base.fontSize = 4;
    base.typerWpm = 500;
    base.typerDelaySecs = -3;
    base.vadSilenceMs = 20000;
    base.routes = [
      { provider: 'groq', model: 'llama3-8b-8192', enabled: true },
    ];

    const normalized = normalizeLoadedSettings(base);
    expect(normalized.stealth.opacity).toBe(0.98);
    expect(normalized.stealth.clickThrough).toBe(false);
    expect(normalized.fontSize).toBe(12);
    expect(normalized.typerWpm).toBe(220);
    expect(normalized.typerDelaySecs).toBe(0);
    expect(normalized.vadSilenceMs).toBe(5000);
    expect(normalized.routes.find((r) => r.provider === 'groq')?.model).toBe(
      'openai/gpt-oss-20b',
    );
  });

  it('falls back cleanly on malformed JSON and supports resetSettings', () => {
    expect(parseSavedSettings('{broken-json').activeSkill).toBe('dsa');

    const customized = createDefaultSettings();
    customized.activeSkill = 'sales';
    customized.onboardingCompleted = true;
    saveSettings(customized);
    expect(loadSettings().activeSkill).toBe('sales');

    const reset = resetSettings();
    expect(reset.activeSkill).toBe('dsa');
    expect(reset.onboardingCompleted).toBe(false);
    expect(reset.stealth.clickThrough).toBe(false);
    expect(reset.launchAtLogin).toBe(false);
  });

  it('defaults launchAtLogin to false and handles boolean/corrupt saved values', () => {
    expect(createDefaultSettings().launchAtLogin).toBe(false);
    expect(parseSavedSettings(JSON.stringify({ launchAtLogin: 'yes' })).launchAtLogin).toBe(false);
    expect(parseSavedSettings(JSON.stringify({ launchAtLogin: true })).launchAtLogin).toBe(true);
    expect(
      normalizeLoadedSettings({ ...createDefaultSettings(), launchAtLogin: true }).launchAtLogin,
    ).toBe(true);
  });

  it('defaults nonActivating to false and migrates legacy v1 settings.json once to clickable HUD', () => {
    expect(createDefaultSettings().stealth.nonActivating).toBe(false);
    expect(createDefaultSettings().settingsVersion).toBe(2);

    // Legacy v1 settings without settingsVersion migrate nonActivating -> false
    const legacy = parseSavedSettings(
      JSON.stringify({ stealth: { nonActivating: true, clickThrough: false, opacity: 0.35 } }),
    );
    expect(legacy.stealth.nonActivating).toBe(false);
    expect(legacy.settingsVersion).toBe(2);

    // Explicit opt-in on v2 settings is preserved
    const v2OptIn = parseSavedSettings(
      JSON.stringify({ settingsVersion: 2, stealth: { nonActivating: true } }),
    );
    expect(v2OptIn.stealth.nonActivating).toBe(true);
    expect(v2OptIn.settingsVersion).toBe(2);
  });
});

describe('secretStore', () => {
  it('round-trips, lists, and deletes encrypted API keys', () => {
    setApiKey('gemini', '  AIzaSyTestKey123456789  ');
    setApiKey('groq', 'gsk_testGroqSecret999');

    expect(getApiKey('gemini')).toBe('AIzaSyTestKey123456789');
    expect(getApiKey('groq')).toBe('gsk_testGroqSecret999');

    const configured = getConfiguredKeysMap();
    expect(configured.gemini).toBe(true);
    expect(configured.groq).toBe(true);
    expect(configured.openrouter).toBe(false);

    deleteApiKey('gemini');
    expect(getApiKey('gemini')).toBeNull();
    expect(getConfiguredKeysMap().gemini).toBe(false);
  });

  it('redacts sensitive provider tokens and Bearer headers', () => {
    const raw = [
      'gemini=AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456',
      'openai=sk-proj-abcdef1234567890',
      'openrouter=sk-or-v1-9876543210fedcba',
      'groq=gsk_superSecretToken_42',
      'Authorization: Bearer my.jwt.token_value==',
      'query bearer=secret_bearer_token',
      'x-goog-api-key: secret-goog-header-val',
      'x-api-key: secret-anthropic-header-val',
    ].join(' | ');

    const redacted = redactSensitiveTokens(raw);
    expect(redacted).not.toContain('AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456');
    expect(redacted).not.toContain('sk-proj-abcdef1234567890');
    expect(redacted).not.toContain('sk-or-v1-9876543210fedcba');
    expect(redacted).not.toContain('gsk_superSecretToken_42');
    expect(redacted).not.toContain('my.jwt.token_value==');
    expect(redacted).not.toContain('secret_bearer_token');
    expect(redacted).not.toContain('secret-goog-header-val');
    expect(redacted).not.toContain('secret-anthropic-header-val');
    expect(redacted).toContain('Bearer [REDACTED]');
    expect(redacted).toContain('bearer=[REDACTED]');
    expect(redacted).toContain('[REDACTED]');
  });
});

describe('limitsStore', () => {
  it('increments daily RPD and character counters and resets on date rollover', () => {
    clearLimits('2026-12-27');
    recordUsage('gemini', 1200, 'gemini-2.5-flash', '2026-12-27');
    recordUsage('gemini', 300, 'gemini-2.5-flash-lite', '2026-12-27');
    recordUsage('groq', 4500, 'openai/gpt-oss-120b', '2026-12-27');
    recordUsage('openrouter', 800, 'meta-llama/llama-3.3-70b-instruct:free', '2026-12-27');

    const day1 = getTodayLimits('2026-12-27');
    expect(day1.date).toBe('2026-12-27');
    expect(day1.gemini.flashCount).toBe(1);
    expect(day1.gemini.flashLiteCount).toBe(1);
    expect(day1.gemini.totalRequests).toBe(2);
    expect(day1.gemini.totalChars).toBe(1500);
    expect(day1.groq.totalRequests).toBe(1);
    expect(day1.groq.totalChars).toBe(4500);
    expect(day1.openrouter.totalRequests).toBe(1);

    // Date rollover resets counters cleanly
    const day2 = getTodayLimits('2026-12-28');
    expect(day2.date).toBe('2026-12-28');
    expect(day2.gemini.totalRequests).toBe(0);
    expect(day2.groq.totalRequests).toBe(0);
    expect(day2.openrouter.totalRequests).toBe(0);
  });
});

describe('chatStore', () => {
  it('creates, selects, deletes, clears active chat entries, and persists to disk', () => {
    let store = createDefaultChatStore();
    const firstId = store.activeSessionId;
    expect(store.sessions).toHaveLength(1);

    store = createChat(store, { skillId: 'dsa' });
    const secondId = store.activeSessionId;
    expect(store.sessions).toHaveLength(2);
    expect(secondId).not.toBe(firstId);

    store = appendEntry(store, secondId, {
      id: 'req-1',
      prompt: 'Solve Two Sum in O(n)',
      source: 'followup',
      skillId: 'dsa',
      content: 'Use a hash map.',
      streaming: false,
    });
    expect(store.sessions.find((s) => s.id === secondId)?.entries).toHaveLength(1);

    saveChats(store);
    const reloaded = loadChats();
    expect(reloaded.activeSessionId).toBe(secondId);
    expect(reloaded.sessions).toHaveLength(2);

    store = selectChat(reloaded, firstId);
    expect(store.activeSessionId).toBe(firstId);

    store = selectChat(store, secondId);
    store = clearActiveChatEntries(store);
    expect(store.sessions.find((s) => s.id === secondId)?.entries).toHaveLength(0);

    store = deleteChat(store, secondId);
    expect(store.sessions).toHaveLength(1);
    expect(store.activeSessionId).toBe(firstId);

    // Deleting the last chat recreates a fresh default session
    const resetStore = deleteChat(store, firstId);
    expect(resetStore.sessions).toHaveLength(1);
    expect(resetStore.sessions[0].entries).toHaveLength(0);
  });

  it('bounds buildReplayPromptText to 6000 chars with screenshot note and caps history messages', () => {
    const withImage = buildReplayPromptText('What is on my screen?', true);
    expect(withImage).toContain(SCREENSHOT_NOTE);
    expect(withImage).toContain('What is on my screen?');

    const longInput = 'x'.repeat(MAX_REPLAY_PROMPT_CHARS + 250);
    const bounded = buildReplayPromptText(longInput, true);
    expect(bounded.startsWith(SCREENSHOT_NOTE)).toBe(true);
    expect(bounded).toContain('[... 250 more characters are not kept in the chat history]');
    expect(bounded.length).toBeLessThan(MAX_REPLAY_PROMPT_CHARS + 400);

    let store = createDefaultChatStore();
    for (let i = 0; i < 20; i++) {
      store = appendEntry(store, store.activeSessionId, {
        id: `e-${i}`,
        prompt: `Q${i}`,
        source: 'followup',
        skillId: 'general',
        content: `A${i}`,
        streaming: false,
      });
    }
    const history = buildHistoryMessages(store);
    expect(history).toHaveLength(MAX_HISTORY_MESSAGES);
    expect(history[history.length - 1]).toEqual({ role: 'assistant', text: 'A19' });
  });
});

describe('promptBuilder & profileStore', () => {
  it('generates prompts for all 14 unified skills/profiles with language, comments, search, profile, and .md override', () => {
    expect(UNIFIED_SKILLS).toHaveLength(14);

    for (const skill of UNIFIED_SKILLS) {
      const prompt = builtinSkillPrompt(skill.id, 'rust', true);
      expect(prompt.trim().length).toBeGreaterThan(20);
    }

    // Coding language injection + pseudocode variant
    expect(builtinSkillPrompt('dsa', 'rust')).toContain('`rust`');
    expect(builtinSkillPrompt('dsa', 'pseudocode')).toContain('```pseudocode');

    // Google Search grounding guidance added to live call profiles when enabled
    const interviewNoSearch = builtinSkillPrompt('interview', 'cpp', false);
    const interviewWithSearch = builtinSkillPrompt('interview', 'cpp', true);
    expect(interviewNoSearch).not.toContain('SEARCH TOOL USAGE');
    expect(interviewWithSearch).toContain('SEARCH TOOL USAGE');
    expect(builtinSkillPrompt('sales', 'cpp', true)).toContain('SEARCH TOOL USAGE');
    expect(builtinSkillPrompt('exam', 'cpp', true)).toContain('SEARCH TOOL USAGE');

    // Profile persistence & injection
    const savedProfile = saveProfile({
      targetRole: 'Staff Systems Engineer',
      resumeSummary: 'Built distributed storage engines in C++ and Rust.',
      jobDescription: 'Low-latency consensus & RPC systems.',
    });
    expect(loadProfile().targetRole).toBe('Staff Systems Engineer');
    expect(profileToPromptContext(savedProfile)).toContain('Staff Systems Engineer');

    // stripCommentsFromCode rule + CandidateProfile injection
    const resolvedWithCommentsRule = resolveSystemPrompt({
      skillId: 'dsa',
      codingLanguage: 'python',
      profile: savedProfile,
      stripCommentsFromCode: true,
    });
    expect(resolvedWithCommentsRule).toContain('`python`');
    expect(resolvedWithCommentsRule).toContain(CODE_OUTPUT_COMMENT_RULE);
    expect(resolvedWithCommentsRule).toContain('Candidate Context (Local Profile)');
    expect(resolvedWithCommentsRule).toContain('Built distributed storage engines');

    const resolvedWithoutCommentsRule = resolveSystemPrompt({
      skillId: 'dsa',
      codingLanguage: 'python',
      profile: savedProfile,
      stripCommentsFromCode: false,
    });
    expect(resolvedWithoutCommentsRule).not.toContain(CODE_OUTPUT_COMMENT_RULE);

    // Custom <dataDir>/skills/<id>.md override
    saveCustomSkill('interview', 'CUSTOM INTERVIEW PROMPT OVERRIDE');
    const overridden = resolveSystemPrompt({
      skillId: 'interview',
      codingLanguage: 'cpp',
      profile: savedProfile,
      stripCommentsFromCode: true,
    });
    expect(overridden).toContain('CUSTOM INTERVIEW PROMPT OVERRIDE');
    expect(overridden).not.toContain('teleprompter');
    clearAllCustomSkills();
    expect(readCustomSkill('interview')).toBeNull();
  });

  it('writes files atomically without leaving temp artifacts and reports secret storage mode', () => {
    const target = path.join(tempDir, 'atomic.json');
    writeFileAtomicSync(target, JSON.stringify({ ok: true }));
    expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual({ ok: true });
    const leftovers = fs.readdirSync(tempDir).filter((f) => f.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
    expect(getSecretStorageMode()).toBe('memory');
  });
});
