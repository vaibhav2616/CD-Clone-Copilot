import { describe, expect, it } from 'vitest';
import { CUSTOM_PLACEHOLDER_BASE_URL } from '@shared/catalog';
import { DEFAULT_KEYBINDS } from '@shared/shortcuts';
import type { AppSettings } from '@shared/types';
import {
  escapeHtml,
  extractCodeBlocksForSidebar,
  renderAssistantMarkdown,
  sanitizeHref,
} from '@/lib/markdown';
import {
  checkAiReadiness,
  checkVoiceReadiness,
  errorNeedsSettingsAction,
  evaluateReadiness,
} from '@/lib/readiness';

function createBaseSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    activeSkill: 'dsa',
    codingLanguage: 'cpp',
    audioSourceMode: 'dual',
    sttEngine: 'gemini_live',
    geminiLiveMode: 'stt_then_router',
    geminiLiveModel: 'gemini-3.5-transcribe-live',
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
      nonActivating: true,
      opaqueMode: false,
      clickThrough: false,
      opacity: 0.92,
    },
    routes: [
      { provider: 'gemini', model: 'gemini-2.5-flash', enabled: true },
      { provider: 'groq', model: 'openai/gpt-oss-120b', enabled: false },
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
    ],
    typerWpm: 88,
    typerTrimIndent: true,
    typerDelaySecs: 3,
    typerTapEnabled: false,
    keybinds: { ...DEFAULT_KEYBINDS },
    onboardingCompleted: false,
    ...overrides,
  };
}

describe('renderAssistantMarkdown & extractCodeBlocksForSidebar', () => {
  it('renders KaTeX inline and block math while keeping inline code $HOME literal', () => {
    const md = [
      'Inline math $x^2 + y^2 = z^2$ and parens \\(a+b\\).',
      '',
      '$$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$$',
      '',
      'Shell path `$HOME/bin` stays literal.',
    ].join('\n');

    const { html } = renderAssistantMarkdown(md);
    expect(html).toContain('katex');
    expect(html).toContain('katex-display');
    expect(html).toContain('<code>$HOME/bin</code>');
  });

  it('escapes raw HTML / XSS payloads and blocks unsafe link protocols', () => {
    const md = [
      '<script>alert("xss")</script>',
      '<img src=x onerror=alert(1)>',
      '[Evil JS](javascript:alert(1))',
      '[Evil Data](data:text/html,<script>alert(1)</script>)',
      '[Safe Docs](https://example.com/docs)',
      '[Safe Mail](mailto:me@example.com)',
    ].join('\n\n');

    const { html } = renderAssistantMarkdown(md);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).toContain('<span>Evil JS</span>');
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('href="mailto:me@example.com"');

    expect(sanitizeHref('javascript:void(0)')).toBeNull();
    expect(sanitizeHref('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeHref('https://ok.test')).toBe('https://ok.test');
    expect(escapeHtml(`a&b<c>"d"'e'`)).toBe('a&amp;b&lt;c&gt;&quot;d&quot;&#39;e&#39;');
  });

  it('extracts code blocks into sidebar and strips them from prose when stripToSidebar is enabled', () => {
    const md = [
      'Use two pointers.',
      '',
      '```cpp',
      'int add(int a, int b) { return a + b; }',
      '```',
      '',
      'Done.',
    ].join('\n');

    const inlineRes = renderAssistantMarkdown(md, { stripToSidebar: false });
    expect(inlineRes.codeBlocks).toHaveLength(1);
    expect(inlineRes.codeBlocks[0]).toEqual({
      language: 'cpp',
      code: 'int add(int a, int b) { return a + b; }',
      index: 0,
    });
    expect(inlineRes.html).toContain('hud-code-block');

    const sidebarRes = extractCodeBlocksForSidebar(md);
    expect(sidebarRes.codeBlocks).toHaveLength(1);
    expect(sidebarRes.codeBlocks[0].code).toContain('int add');
    expect(sidebarRes.html).not.toContain('hud-code-block');
    expect(sidebarRes.html).toContain('Use two pointers.');
    expect(sidebarRes.html).toContain('Done.');
  });
});

describe('readiness checks', () => {
  it('treats local Ollama without key as ready, and flags missing Gemini/Groq keys or placeholder custom URL', () => {
    const missingGemini = createBaseSettings();
    const res1 = checkAiReadiness(missingGemini, {});
    expect(res1.ready).toBe(false);
    expect(res1.shortReason).toContain('Gemini');
    expect(res1.needsSettings).toBe(true);

    const ollamaEnabled = createBaseSettings({
      routes: [
        {
          provider: 'ollama',
          model: 'qwen2.5-coder:7b',
          baseUrl: 'http://127.0.0.1:11434',
          enabled: true,
        },
      ],
    });
    const resOllama = checkAiReadiness(ollamaEnabled, {});
    expect(resOllama.ready).toBe(true);

    const customPlaceholder = createBaseSettings({
      routes: [
        {
          provider: 'custom',
          model: 'local',
          baseUrl: CUSTOM_PLACEHOLDER_BASE_URL,
          enabled: true,
        },
      ],
    });
    const resPlaceholder = checkAiReadiness(customPlaceholder, {});
    expect(resPlaceholder.ready).toBe(false);
    expect(resPlaceholder.shortReason).toContain('Custom Base URL');

    // Inactive cloud route with stored key acts as silent fallback
    const silentFallback = evaluateReadiness(missingGemini, { groq: true });
    expect(silentFallback.aiReady).toBe(true);
    expect(silentFallback.usableRoutes.map((r) => r.provider)).toEqual(['groq']);
  });

  it('validates voice readiness across gemini_live, groq_whisper, local_whisper, and manual', () => {
    const geminiLive = createBaseSettings({ sttEngine: 'gemini_live' });
    expect(checkVoiceReadiness(geminiLive, {}).ready).toBe(false);
    expect(checkVoiceReadiness(geminiLive, { gemini: true }).ready).toBe(true);

    const groqWhisper = createBaseSettings({ sttEngine: 'groq_whisper' });
    expect(checkVoiceReadiness(groqWhisper, {}).ready).toBe(false);
    expect(checkVoiceReadiness(groqWhisper, { groq: true }).ready).toBe(true);

    const localMissing = createBaseSettings({
      sttEngine: 'local_whisper',
      localWhisperUrl: '   ',
    });
    expect(checkVoiceReadiness(localMissing, {}).ready).toBe(false);

    const localOk = createBaseSettings({
      sttEngine: 'local_whisper',
      localWhisperUrl: 'http://127.0.0.1:8080/inference',
    });
    expect(checkVoiceReadiness(localOk, {}).ready).toBe(true);

    const manual = createBaseSettings({ sttEngine: 'manual' });
    expect(checkVoiceReadiness(manual, {}).ready).toBe(true);

    expect(errorNeedsSettingsAction('Invalid API key (HTTP 401)')).toBe(true);
    expect(errorNeedsSettingsAction('Random transient glitch')).toBe(false);
  });
});
