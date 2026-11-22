import { CUSTOM_PLACEHOLDER_BASE_URL } from '@shared/catalog';
import type { LlmProviderId } from '@shared/types';
import { getApiKey, redactSensitiveTokens } from '../storage/secretStore';
import { customBaseUrl } from './providers';

const GEMINI_MODELS_URL =
  'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000';
const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models';
const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models?limit=1000';
const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export const STATIC_ANTHROPIC_MODELS = [
  'claude-sonnet-4-20250514',
  'claude-opus-4-20250514',
  'claude-3-7-sonnet-20250219',
  'claude-3-5-sonnet-20241022',
  'claude-3-5-haiku-20241022',
] as const;

const NOT_CHAT_MODEL_PARTS = [
  'whisper',
  'tts',
  'embed',
  'moderation',
  'dall-e',
  'transcribe',
  'realtime',
  'guard',
];

export interface ListProviderModelsOptions {
  provider: LlmProviderId;
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface VerifyProviderApiKeyOptions {
  provider: LlmProviderId;
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function isChatModel(id: string): boolean {
  const lower = id.toLowerCase();
  return !NOT_CHAT_MODEL_PARTS.some((part) => lower.includes(part));
}

function normalizeOllamaBase(baseUrl?: string): string {
  const raw = (baseUrl?.trim() || DEFAULT_OLLAMA_BASE_URL).replace(/\/+$/, '');
  return raw.endsWith('/v1') ? raw.slice(0, -3) : raw;
}

/**
 * Returns the model-list endpoint URL for a provider.
 */
export function modelsUrl(provider: LlmProviderId, baseUrl?: string): string {
  switch (provider) {
    case 'gemini':
      return GEMINI_MODELS_URL;
    case 'groq':
      return GROQ_MODELS_URL;
    case 'openrouter':
      return OPENROUTER_MODELS_URL;
    case 'openai':
      return OPENAI_MODELS_URL;
    case 'anthropic':
      return ANTHROPIC_MODELS_URL;
    case 'ollama':
      return `${normalizeOllamaBase(baseUrl)}/api/tags`;
    case 'custom': {
      const validBase = customBaseUrl(baseUrl);
      if (!validBase) {
        throw new Error(
          `Set a real Custom Base URL first (not empty or ${CUSTOM_PLACEHOLDER_BASE_URL}).`
        );
      }
      const trimmed = validBase.replace(/\/+$/, '');
      const withoutChat = trimmed.endsWith('/chat/completions')
        ? trimmed.slice(0, -'/chat/completions'.length)
        : trimmed;
      return `${withoutChat}/models`;
    }
  }
}

/**
 * Parses model IDs from provider JSON payloads (Gemini, Ollama, or OpenAI-compatible).
 */
export function parseModelIds(provider: LlmProviderId, body: string): string[] {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new Error('The server answered, but not with a model list. Check the Base URL.');
  }

  let ids: string[] = [];

  if (provider === 'gemini') {
    const models = (json as { models?: unknown })?.models;
    if (Array.isArray(models)) {
      ids = models
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .filter((m) => {
          const methods = m.supportedGenerationMethods;
          return (
            Array.isArray(methods) &&
            methods.some((item) => item === 'generateContent')
          );
        })
        .map((m) => (typeof m.name === 'string' ? m.name : ''))
        .map((name) => (name.startsWith('models/') ? name.slice('models/'.length) : name));
    }
  } else if (provider === 'ollama') {
    const obj = json as { models?: unknown; data?: unknown };
    if (Array.isArray(obj?.models)) {
      ids = obj.models
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .map((m) =>
          typeof m.name === 'string'
            ? m.name
            : typeof m.model === 'string'
              ? m.model
              : ''
        );
    } else if (Array.isArray(obj?.data)) {
      ids = obj.data
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .map((m) => (typeof m.id === 'string' ? m.id : ''));
    }
  } else {
    let items: unknown[] = [];
    if (Array.isArray(json)) {
      items = json;
    } else if (json && typeof json === 'object') {
      const obj = json as { data?: unknown; models?: unknown };
      if (Array.isArray(obj.data)) {
        items = obj.data;
      } else if (Array.isArray(obj.models)) {
        items = obj.models;
      }
    }

    ids = items
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .map((m) =>
        typeof m.id === 'string'
          ? m.id
          : typeof m.name === 'string'
            ? m.name
            : ''
      )
      .filter((id) => id.trim().length > 0 && isChatModel(id));
  }

  const unique = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
  unique.sort();
  return unique;
}

function isHtmlReply(response: Response, body: string): boolean {
  const ct = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (ct === 'text/html') return true;
  const trimmed = body.trimStart().toLowerCase();
  return trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html');
}

async function fetchModelListBody(
  url: string,
  provider: LlmProviderId,
  apiKey: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<{ status: number; body: string; finalUrl: string }> {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new Error('Model list request timed out'));
        }, timeoutMs)
      : null;

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (apiKey) {
    if (provider === 'gemini') {
      headers['x-goog-api-key'] = apiKey;
    } else if (provider === 'anthropic') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else if (provider !== 'ollama') {
      headers.Authorization = `Bearer ${apiKey}`;
    }
  }

  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
    } catch (err) {
      if (externalSignal?.aborted) {
        const abortErr = new Error('Request aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (timedOut) {
        throw new Error(`Timed out reaching ${url} after ${Math.round(timeoutMs / 1000)}s`);
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(redactSensitiveTokens(`Could not reach ${url}: ${msg}`));
    }

    const body = await response.text().catch(() => '');
    const finalUrl = response.url || url;

    if (!response.ok) {
      const snippet = body.slice(0, 160);
      throw new Error(
        redactSensitiveTokens(`HTTP ${response.status}: ${snippet}`)
      );
    }

    if (isHtmlReply(response, body)) {
      throw new Error(
        `${provider} sent a web page (HTTP ${response.status}) from ${finalUrl}, not a model list. Check the Base URL.`
      );
    }

    return { status: response.status, body, finalUrl };
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Fetches available chat models for a provider using stored or supplied credentials.
 */
export async function listProviderModels(
  options: ListProviderModelsOptions
): Promise<string[]> {
  const {
    provider,
    apiKey: providedKey,
    baseUrl,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    signal,
  } = options;

  const key = (providedKey !== undefined ? providedKey : getApiKey(provider) ?? '').trim();
  const needsKey =
    provider !== 'openrouter' && provider !== 'ollama' && provider !== 'custom';
  if (needsKey && !key) {
    throw new Error('No API key: paste a key or save one first');
  }

  const primaryUrl = modelsUrl(provider, baseUrl);

  if (provider === 'ollama') {
    try {
      const res = await fetchModelListBody(primaryUrl, provider, key, timeoutMs, signal);
      const parsed = parseModelIds(provider, res.body);
      if (parsed.length > 0) {
        return parsed;
      }
    } catch (primaryErr) {
      const v1Url = `${normalizeOllamaBase(baseUrl)}/v1/models`;
      try {
        const res = await fetchModelListBody(v1Url, provider, key, timeoutMs, signal);
        return parseModelIds(provider, res.body);
      } catch {
        throw primaryErr;
      }
    }

    const v1Url = `${normalizeOllamaBase(baseUrl)}/v1/models`;
    try {
      const res = await fetchModelListBody(v1Url, provider, key, timeoutMs, signal);
      return parseModelIds(provider, res.body);
    } catch {
      return [];
    }
  }

  if (provider === 'anthropic') {
    try {
      const res = await fetchModelListBody(primaryUrl, provider, key, timeoutMs, signal);
      const parsed = parseModelIds(provider, res.body);
      return parsed.length > 0 ? parsed : [...STATIC_ANTHROPIC_MODELS];
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('HTTP 404')) {
        return [...STATIC_ANTHROPIC_MODELS];
      }
      throw err;
    }
  }

  const res = await fetchModelListBody(primaryUrl, provider, key, timeoutMs, signal);
  return parseModelIds(provider, res.body);
}

/**
 * Validates a provider API key or local endpoint reachability and returns `"Verified (N models)"`.
 */
export async function verifyProviderApiKey(
  options: VerifyProviderApiKeyOptions
): Promise<string> {
  const {
    provider,
    apiKey: providedKey,
    baseUrl,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    signal,
  } = options;

  const key = (providedKey !== undefined ? providedKey : getApiKey(provider) ?? '').trim();
  if (!key && provider !== 'ollama' && provider !== 'custom') {
    throw new Error('No API key stored for this provider');
  }

  const models = await listProviderModels({
    provider,
    apiKey: key,
    baseUrl,
    timeoutMs,
    signal,
  });

  return `Verified (${models.length} models)`;
}
