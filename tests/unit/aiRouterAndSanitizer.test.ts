// @vitest-environment node
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CUSTOM_PLACEHOLDER_BASE_URL } from '@shared/catalog';
import type { AppSettings, StreamDelta } from '@shared/types';
import {
  listProviderModels,
  verifyProviderApiKey,
} from '../../electron/ai/modelList';
import { customBaseUrl } from '../../electron/ai/providers';
import { streamWithFailover, testRoute } from '../../electron/ai/router';
import {
  StreamingTagFilter,
  stripReasoningTags,
} from '../../electron/ai/sanitizer';
import { getTodayLimits, recordUsage } from '../../electron/storage/limitsStore';
import { setAppDataOverrideForTests } from '../../electron/storage/paths';
import {
  createMemorySecretBackend,
  setSecretBackendForTests,
} from '../../electron/storage/secretStore';
import { createDefaultSettings } from '../../electron/storage/settingsStore';

interface CapturedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

type RouteHandler = (
  req: CapturedRequest,
  res: http.ServerResponse,
) => void | Promise<void>;

let tempDir: string;
let server: http.Server | null = null;
let serverBaseUrl = '';
let capturedRequests: CapturedRequest[] = [];
let activeHandler: RouteHandler | null = null;
const originalFetch = globalThis.fetch;

async function startMockServer(): Promise<string> {
  capturedRequests = [];
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const captured: CapturedRequest = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      capturedRequests.push(captured);
      if (activeHandler) {
        void Promise.resolve(activeHandler(captured, res)).catch((err) => {
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'text/plain' });
          }
          res.end(String(err));
        });
      } else {
        res.writeHead(404);
        res.end('no handler');
      }
    });
  });

  await new Promise<void>((resolve) => {
    server!.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return `http://127.0.0.1:${port}`;
}

function redirectExternalProvidersToLocalMock(localBase: string): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);
    if (
      parsed.hostname === 'generativelanguage.googleapis.com' ||
      parsed.hostname === 'api.groq.com' ||
      parsed.hostname === 'openrouter.ai' ||
      parsed.hostname === 'api.openai.com' ||
      parsed.hostname === 'api.anthropic.com'
    ) {
      const target = `${localBase}${parsed.pathname}${parsed.search}`;
      return originalFetch(target, init);
    }
    return originalFetch(input, init);
  }) as typeof fetch;
}

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-clone-m6-ai-'));
  setAppDataOverrideForTests(tempDir);
  setSecretBackendForTests(createMemorySecretBackend());
  serverBaseUrl = await startMockServer();
  redirectExternalProvidersToLocalMock(serverBaseUrl);
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  activeHandler = null;
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
  setSecretBackendForTests(null);
  setAppDataOverrideForTests(null);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    ...createDefaultSettings(),
    ...overrides,
  };
}

describe('StreamingTagFilter & stripReasoningTags', () => {
  it('suppresses split reasoning tag boundaries across chunks and preserves visible text', () => {
    const filter = new StreamingTagFilter();
    const chunks = [
      'Before <thi',
      'nk>hidden ',
      'chain of thought</th',
      'ink> visible',
      ' <THOUGHT>also hidden</thought> end',
    ];
    let output = chunks.map((c) => filter.push(c)).join('');
    output += filter.flush();
    expect(output).toBe('Before  visible  end');
  });

  it('strips complete, orphan, and trailing unclosed reasoning tags', () => {
    expect(stripReasoningTags('<thinking>secret</thinking>Answer')).toBe('Answer');
    expect(stripReasoningTags('Hello <reasoning>unfinished thought')).toBe('Hello ');
    expect(stripReasoningTags('</think>Clean start')).toBe('Clean start');
  });
});

describe('AI router, providers, modelList & verification over local mock HTTP SSE', () => {
  it('streams Gemini SSE with x-goog-api-key header and Google Search grounding tool', async () => {
    activeHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        'data: {"candidates":[{"content":{"parts":[{"text":"<think>scratch</think>Hello "}]}}]}\n\n',
      );
      res.write(
        'data: {"candidates":[{"content":{"parts":[{"text":"Gemini!"}]}}]}\n\n',
      );
      res.end();
    };

    const settings = makeSettings({
      googleSearchEnabled: true,
      routes: [{ provider: 'gemini', model: 'gemini-2.5-flash', enabled: true }],
    });

    const result = await streamWithFailover({
      settings,
      requestId: 'req-gemini',
      configuredKeys: { gemini: true },
      resolveApiKey: () => 'AIzaMockGeminiKey',
      request: {
        systemPrompt: 'Be concise.',
        history: [],
        userPrompt: 'Say hello',
      },
    });

    expect(result.reply).toBe('Hello Gemini!');
    expect(result.provider).toBe('gemini');
    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0].headers['x-goog-api-key']).toBe('AIzaMockGeminiKey');
    const sentBody = JSON.parse(capturedRequests[0].body);
    expect(sentBody.tools).toEqual([{ googleSearch: {} }]);
  });

  it('streams Groq (with disableGroqThinking), Ollama (no key), OpenRouter, and Custom OpenAI-compat SSE', async () => {
    activeHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"Part 1 "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"Part 2"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    };

    // 1. Groq with disableGroqThinking
    const groqRes = await streamWithFailover({
      settings: makeSettings({
        disableGroqThinking: true,
        routes: [{ provider: 'groq', model: 'qwen/qwen3.6-27b', enabled: true }],
      }),
      requestId: 'req-groq',
      configuredKeys: { groq: true },
      resolveApiKey: () => 'gsk_mock',
      request: { systemPrompt: 'sys', history: [], userPrompt: 'hi' },
    });
    expect(groqRes.reply).toBe('Part 1 Part 2');
    const groqBody = JSON.parse(capturedRequests[0].body);
    expect(groqBody.reasoning_format).toBe('hidden');
    expect(groqBody.reasoning_effort).toBe('none');
    expect(capturedRequests[0].headers.authorization).toBe('Bearer gsk_mock');

    // 2. Ollama without API key
    const ollamaRes = await streamWithFailover({
      settings: makeSettings({
        routes: [
          {
            provider: 'ollama',
            model: 'qwen2.5-coder:7b',
            baseUrl: serverBaseUrl,
            enabled: true,
          },
        ],
      }),
      requestId: 'req-ollama',
      configuredKeys: {},
      resolveApiKey: () => null,
      request: { systemPrompt: 'sys', history: [], userPrompt: 'hi' },
    });
    expect(ollamaRes.reply).toBe('Part 1 Part 2');
    expect(capturedRequests[1].url).toBe('/v1/chat/completions');
    expect(capturedRequests[1].headers.authorization).toBeUndefined();

    // 3. OpenRouter
    const orRes = await streamWithFailover({
      settings: makeSettings({
        routes: [
          {
            provider: 'openrouter',
            model: 'meta-llama/llama-3.3-70b-instruct:free',
            enabled: true,
          },
        ],
      }),
      requestId: 'req-or',
      configuredKeys: { openrouter: true },
      resolveApiKey: () => 'sk-or-mock',
      request: { systemPrompt: 'sys', history: [], userPrompt: 'hi' },
    });
    expect(orRes.reply).toBe('Part 1 Part 2');
    expect(capturedRequests[2].headers.authorization).toBe('Bearer sk-or-mock');

    // 4. Custom endpoint
    const customRes = await streamWithFailover({
      settings: makeSettings({
        routes: [
          {
            provider: 'custom',
            model: 'local-model',
            baseUrl: `${serverBaseUrl}/v1`,
            enabled: true,
          },
        ],
      }),
      requestId: 'req-custom',
      configuredKeys: {},
      resolveApiKey: () => null,
      request: { systemPrompt: 'sys', history: [], userPrompt: 'hi' },
    });
    expect(customRes.reply).toBe('Part 1 Part 2');
    expect(capturedRequests[3].url).toBe('/v1/chat/completions');
  });

  it('streams Anthropic SSE with x-api-key and anthropic-version headers', async () => {
    activeHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude OK"}}\n\n',
      );
      res.end();
    };

    const res = await streamWithFailover({
      settings: makeSettings({
        routes: [
          {
            provider: 'anthropic',
            model: 'claude-sonnet-4-20250514',
            enabled: true,
          },
        ],
      }),
      requestId: 'req-claude',
      configuredKeys: { anthropic: true },
      resolveApiKey: () => 'sk-ant-mock',
      request: { systemPrompt: 'sys', history: [], userPrompt: 'hi' },
    });

    expect(res.reply).toBe('Claude OK');
    expect(capturedRequests[0].headers['x-api-key']).toBe('sk-ant-mock');
    expect(capturedRequests[0].headers['anthropic-version']).toBe('2023-06-01');
  });

  it('blocks CUSTOM_PLACEHOLDER_BASE_URL before any HTTP request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(
      testRoute({
        route: {
          provider: 'custom',
          model: 'llama-3.3-70b-instruct',
          baseUrl: CUSTOM_PLACEHOLDER_BASE_URL,
          enabled: true,
        },
      }),
    ).rejects.toThrow(/Base URL/i);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(capturedRequests).toHaveLength(0);
    fetchSpy.mockRestore();
  });

  it('rejects HTTP 200 text/html responses', async () => {
    activeHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body>Captive Portal</body></html>');
    };

    await expect(
      testRoute({
        route: {
          provider: 'ollama',
          model: 'qwen2.5-coder:7b',
          baseUrl: serverBaseUrl,
          enabled: true,
        },
      }),
    ).rejects.toThrow(/web page \(HTTP 200\)/i);
  });

  it('propagates mid-stream SSE {"error": ...} and Gemini promptFeedback.blockReason', async () => {
    activeHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"error":{"type":"rate_limit_error","message":"Slow down"}}\n\n');
      res.end();
    };

    await expect(
      streamWithFailover({
        settings: makeSettings({
          routes: [{ provider: 'groq', model: 'openai/gpt-oss-120b', enabled: true }],
        }),
        requestId: 'req-sse-err',
        configuredKeys: { groq: true },
        resolveApiKey: () => 'gsk_mock',
        request: { systemPrompt: 's', history: [], userPrompt: 'u' },
      }),
    ).rejects.toThrow(/rate_limit_error: Slow down/);

    activeHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"promptFeedback":{"blockReason":"SAFETY"}}\n\n');
      res.end();
    };

    await expect(
      streamWithFailover({
        settings: makeSettings({
          routes: [{ provider: 'gemini', model: 'gemini-2.5-flash', enabled: true }],
        }),
        requestId: 'req-gemini-block',
        configuredKeys: { gemini: true },
        resolveApiKey: () => 'AIzaMock',
        request: { systemPrompt: 's', history: [], userPrompt: 'u' },
      }),
    ).rejects.toThrow(/prompt blocked by the provider \(SAFETY\)/);
  });

  it('fails over transparently on pre-token errors, but never fails over post-token', async () => {
    // Pre-token failover: Route 1 (gemini) returns HTTP 429 before emitting any visible token -> Route 2 (groq) succeeds
    let callCount = 0;
    activeHandler = (req, res) => {
      callCount++;
      if (req.url.includes('streamGenerateContent')) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end('{"error":"quota"}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"Fallback OK"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    };

    const settings = makeSettings({
      routes: [
        { provider: 'gemini', model: 'gemini-2.5-flash', enabled: true },
        { provider: 'groq', model: 'openai/gpt-oss-120b', enabled: true },
      ],
    });

    const deltasPre: StreamDelta[] = [];
    const preRes = await streamWithFailover({
      settings,
      requestId: 'req-pre-failover',
      configuredKeys: { gemini: true, groq: true },
      resolveApiKey: (p) => (p === 'gemini' ? 'AIzaMock' : 'gsk_mock'),
      request: { systemPrompt: 's', history: [], userPrompt: 'u' },
      onDelta: (d) => deltasPre.push(d),
    });

    expect(callCount).toBe(2);
    expect(preRes.provider).toBe('groq');
    expect(preRes.reply).toBe('Fallback OK');
    expect(deltasPre.some((d) => d.kind === 'done' && d.provider === 'groq')).toBe(true);

    // Post-token non-failover: Route 1 emits a visible token then fails mid-stream -> must NOT call Route 2
    callCount = 0;
    activeHandler = (_req, res) => {
      callCount++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        'data: {"candidates":[{"content":{"parts":[{"text":"Partial token"}]}}]}\n\n',
      );
      res.write('data: {"error":{"message":"upstream dropped"}}\n\n');
      res.end();
    };

    const deltasPost: StreamDelta[] = [];
    await expect(
      streamWithFailover({
        settings,
        requestId: 'req-post-fail',
        configuredKeys: { gemini: true, groq: true },
        resolveApiKey: (p) => (p === 'gemini' ? 'AIzaMock' : 'gsk_mock'),
        request: { systemPrompt: 's', history: [], userPrompt: 'u' },
        onDelta: (d) => deltasPost.push(d),
      }),
    ).rejects.toThrow(/upstream dropped/);

    expect(callCount).toBe(1);
    expect(deltasPost.some((d) => d.kind === 'chunk' && d.text === 'Partial token')).toBe(true);
    expect(deltasPost.some((d) => d.kind === 'error')).toBe(true);
  });

  it('lists models, verifies API keys, and records advisory limits without blocking BYOK calls', async () => {
    activeHandler = (req, res) => {
      if (req.method === 'GET' && req.url.startsWith('/v1beta/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [
              {
                name: 'models/gemini-2.5-flash',
                supportedGenerationMethods: ['generateContent'],
              },
              {
                name: 'models/embedding-001',
                supportedGenerationMethods: ['embedContent'],
              },
            ],
          }),
        );
        return;
      }
      if (req.url.startsWith('/api/tags')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:7b' }] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        'data: {"candidates":[{"content":{"parts":[{"text":"OK"}]}}]}\n\n',
      );
      res.end();
    };

    const geminiModels = await listProviderModels({
      provider: 'gemini',
      apiKey: 'AIzaMockKey',
    });
    expect(geminiModels).toEqual(['gemini-2.5-flash']);

    const verified = await verifyProviderApiKey({
      provider: 'ollama',
      baseUrl: serverBaseUrl,
    });
    expect(verified).toBe('Verified (1 models)');

    const routeReport = await testRoute({
      route: { provider: 'gemini', model: 'gemini-2.5-flash', enabled: true },
      apiKey: 'AIzaMockKey',
    });
    expect(routeReport.reply).toBe('OK');

    // Pre-populate > 20 RPD to prove limitsStore is advisory only and never blocks BYOK calls
    for (let i = 0; i < 25; i++) {
      recordUsage('gemini', 100, 'gemini-2.5-flash');
    }

    const res = await streamWithFailover({
      settings: makeSettings({
        routes: [{ provider: 'gemini', model: 'gemini-2.5-flash', enabled: true }],
      }),
      requestId: 'req-advisory-limits',
      configuredKeys: { gemini: true },
      resolveApiKey: () => 'AIzaMockKey',
      request: { systemPrompt: 'sys', history: [], userPrompt: 'prompt' },
      recordLimits: true,
    });

    expect(res.reply).toBe('OK');
    const limits = getTodayLimits();
    expect(limits.gemini.flashCount).toBe(26);
    expect(limits.gemini.totalRequests).toBe(26);
  });

  it('rejects non-http(s) and malformed URLs in customBaseUrl', () => {
    expect(customBaseUrl('file:///etc/passwd')).toBeNull();
    expect(customBaseUrl('javascript:alert(1)')).toBeNull();
    expect(customBaseUrl('ftp://127.0.0.1/v1')).toBeNull();
    expect(customBaseUrl('not-a-url')).toBeNull();
    expect(customBaseUrl(CUSTOM_PLACEHOLDER_BASE_URL)).toBeNull();
    expect(customBaseUrl('http://127.0.0.1:1234/v1')).toBe('http://127.0.0.1:1234/v1');
    expect(customBaseUrl('https://my-proxy.local/v1')).toBe('https://my-proxy.local/v1');
  });
});
