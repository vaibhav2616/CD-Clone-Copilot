import { CUSTOM_PLACEHOLDER_BASE_URL } from '@shared/catalog';
import type { LlmProviderId } from '@shared/types';
import { logError } from '../storage/logger';
import { redactSensitiveTokens } from '../storage/secretStore';

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system' | string;
  text: string;
}

export interface InferenceRequest {
  systemPrompt: string;
  history: ChatMessage[];
  userPrompt: string;
  imageJpeg?: Buffer | Uint8Array | string | null;
  googleSearchEnabled?: boolean;
  disableGroqThinking?: boolean;
  temperature?: number;
  maxTokens?: number;
}

export interface StreamProviderOptions {
  provider: LlmProviderId;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  request: InferenceRequest;
  onRawChunk: (chunk: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
const DEFAULT_STREAM_TIMEOUT_MS = 120_000;

/**
 * Returns the Custom route Base URL only when the user configured a real non-placeholder HTTP(S) endpoint.
 */
export function customBaseUrl(baseUrl?: string | null): string | null {
  if (!baseUrl) return null;
  const trimmed = baseUrl.trim();
  if (!trimmed || trimmed === CUSTOM_PLACEHOLDER_BASE_URL) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * Builds the chat/streaming completion endpoint URL for a provider.
 */
export function endpointForProvider(
  provider: LlmProviderId,
  customBase: string | null | undefined,
  model: string
): string {
  switch (provider) {
    case 'gemini':
      return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model.trim()
      )}:streamGenerateContent?alt=sse`;
    case 'groq':
      return 'https://api.groq.com/openai/v1/chat/completions';
    case 'openrouter':
      return 'https://openrouter.ai/api/v1/chat/completions';
    case 'openai':
      return 'https://api.openai.com/v1/chat/completions';
    case 'anthropic':
      return 'https://api.anthropic.com/v1/messages';
    case 'ollama': {
      const base = (customBase?.trim() || DEFAULT_OLLAMA_BASE_URL).replace(/\/+$/, '');
      if (base.endsWith('/chat/completions')) {
        return base;
      }
      if (base.endsWith('/v1')) {
        return `${base}/chat/completions`;
      }
      return `${base}/v1/chat/completions`;
    }
    case 'custom': {
      const base = (customBaseUrl(customBase) ?? '').replace(/\/+$/, '');
      if (!base) return '';
      if (base.endsWith('/chat/completions')) {
        return base;
      }
      return `${base}/chat/completions`;
    }
  }
}

/**
 * Returns Groq reasoning suppression parameters for reasoning-capable models.
 */
export function getGroqReasoningOptions(
  model: string,
  disableThinking = true
): Record<string, unknown> {
  const lower = model.trim().toLowerCase();
  if (lower.includes('qwen3') || lower.includes('qwen/qwen3')) {
    const opts: Record<string, unknown> = {
      reasoning_format: 'hidden',
    };
    if (disableThinking) {
      opts.reasoning_effort = 'none';
    }
    return opts;
  }

  if (lower.startsWith('openai/gpt-oss-')) {
    return disableThinking ? { include_reasoning: false } : {};
  }

  if (lower.includes('deepseek-r1')) {
    return disableThinking ? { reasoning_format: 'hidden' } : {};
  }

  return {};
}

function encodeImageBase64(image: Buffer | Uint8Array | string): string {
  if (typeof image === 'string') {
    const commaIdx = image.indexOf(',');
    if (image.startsWith('data:') && commaIdx !== -1) {
      return image.slice(commaIdx + 1);
    }
    return image;
  }
  return Buffer.from(image).toString('base64');
}

export function extractOpenAiSseDelta(rawJson: string): string | null {
  try {
    const parsed = JSON.parse(rawJson) as {
      choices?: Array<{ delta?: { content?: unknown } }>;
    };
    const content = parsed?.choices?.[0]?.delta?.content;
    if (typeof content === 'string' && content.length > 0) {
      return content;
    }
    return null;
  } catch {
    return null;
  }
}

export function extractGeminiSseDelta(rawJson: string): string | null {
  try {
    const parsed = JSON.parse(rawJson) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: unknown; thought?: unknown }>;
        };
      }>;
    };
    const parts = parsed?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return null;
    let out = '';
    for (const part of parts) {
      if (part?.thought === true) {
        continue;
      }
      if (typeof part?.text === 'string') {
        out += part.text;
      }
    }
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

export function extractAnthropicSseDelta(eventType: string, rawJson: string): string | null {
  if (eventType && eventType !== 'content_block_delta') {
    return null;
  }
  try {
    const parsed = JSON.parse(rawJson) as {
      type?: unknown;
      delta?: { type?: unknown; text?: unknown };
    };
    if (parsed?.type && parsed.type !== 'content_block_delta') {
      return null;
    }
    if (parsed?.delta?.type !== 'text_delta') {
      return null;
    }
    const text = parsed.delta.text;
    return typeof text === 'string' && text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

/**
 * Extracts mid-stream SSE error frames or Gemini prompt blocks on HTTP 200 responses.
 */
export function extractSseError(eventType: string, rawJson: string): string | null {
  let parsed: Record<string, unknown> | null = null;
  try {
    const value: unknown = JSON.parse(rawJson);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      parsed = value as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  const promptFeedback = parsed?.promptFeedback as Record<string, unknown> | undefined;
  if (typeof promptFeedback?.blockReason === 'string' && promptFeedback.blockReason.length > 0) {
    return `prompt blocked by the provider (${promptFeedback.blockReason})`;
  }

  const rawError = parsed?.error;
  const hasErrorObj = rawError !== undefined && rawError !== null;
  if (!hasErrorObj && eventType !== 'error') {
    return null;
  }

  let message: string | null = null;
  let kind: string | null = null;

  if (typeof rawError === 'string' && rawError.length > 0) {
    message = rawError;
  } else if (rawError && typeof rawError === 'object' && !Array.isArray(rawError)) {
    const errObj = rawError as Record<string, unknown>;
    if (typeof errObj.message === 'string' && errObj.message.length > 0) {
      message = errObj.message;
    }
    for (const key of ['type', 'status', 'code'] as const) {
      const val = errObj[key];
      if (typeof val === 'string' && val.length > 0) {
        kind = val;
        break;
      }
      if (typeof val === 'number') {
        kind = String(val);
        break;
      }
    }
  }

  if (!message) {
    message = rawJson.slice(0, 180);
  }

  return kind ? `${kind}: ${message}` : message;
}

function answerFromJson(raw: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (Array.isArray(parsed)) {
    const combined = parsed
      .map((item) => answerFromJson(JSON.stringify(item)) ?? '')
      .join('');
    return combined.length > 0 ? combined : null;
  }

  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const choices = obj.choices as Array<{ message?: { content?: unknown } }> | undefined;
    const openaiText = choices?.[0]?.message?.content;
    if (typeof openaiText === 'string' && openaiText.length > 0) {
      return openaiText;
    }

    const content = obj.content as Array<{ type?: unknown; text?: unknown }> | undefined;
    if (Array.isArray(content)) {
      const text = content
        .filter((part) => part?.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text as string)
        .join('');
      if (text.length > 0) return text;
    }

    const geminiText = extractGeminiSseDelta(raw);
    if (geminiText) return geminiText;
  }

  return null;
}

function parseSseTextEvents(body: string): Array<{ event: string; data: string }> {
  const events: Array<{ event: string; data: string }> = [];
  let currentEvent = '';
  let dataLines: string[] = [];

  const lines = body.split(/\r?\n/);
  lines.push('');
  for (const line of lines) {
    if (line.trim() === '') {
      if (dataLines.length > 0) {
        events.push({ event: currentEvent, data: dataLines.join('\n') });
        dataLines = [];
      }
      currentEvent = '';
    } else if (line.startsWith(':')) {
      continue;
    } else if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''));
    }
  }
  return events;
}

function replyContentType(headers: Headers): string {
  const ct = headers.get('content-type') ?? '';
  return ct.split(';')[0].trim().toLowerCase();
}

function failureReason(status: number, body: string): string {
  if (body.toLowerCase().includes('unauthorized client')) {
    return 'The server does not accept requests from this app (unauthorized client)';
  }
  if (status === 401 || status === 403) {
    return 'Invalid or rejected API key: check your key in Settings -> AI Models';
  }
  if (status === 402) {
    return 'No credits left on this provider account: add credits there or use another route';
  }
  if (status === 429) {
    return 'Rate limit or quota reached: wait briefly or switch model/provider';
  }
  return 'Request failed';
}

function routeHint(provider: LlmProviderId): string {
  if (provider === 'custom') {
    return 'Check the Base URL and the model in Settings -> AI Models. Most servers need /v1 at the end of the Base URL, such as https://example.com/v1.';
  }
  if (provider === 'ollama') {
    return 'Check the Ollama address and the model in Settings -> AI Models.';
  }
  return 'Check the model in Settings -> AI Models.';
}

function webPageError(provider: LlmProviderId, url: string, status: number): string {
  const hint =
    provider === 'custom' || provider === 'ollama'
      ? routeHint(provider)
      : 'A proxy or a network sign-in page may answer in place of the provider.';
  return `${provider} sent a web page (HTTP ${status}) from ${url}, not an AI reply. ${hint}`;
}

function handleStreamEvent(
  provider: LlmProviderId,
  event: string,
  data: string,
  onRawChunk: (chunk: string) => void
): boolean {
  const trimmed = data.trim();
  if (!trimmed || trimmed === '[DONE]') {
    return false;
  }

  const sseErr = extractSseError(event, trimmed);
  if (sseErr) {
    throw new Error(`${provider} stream error: ${sseErr}`);
  }

  let delta: string | null = null;
  if (provider === 'gemini') {
    delta = extractGeminiSseDelta(trimmed);
  } else if (provider === 'anthropic') {
    delta = extractAnthropicSseDelta(event, trimmed);
  } else {
    delta = extractOpenAiSseDelta(trimmed);
  }

  if (delta) {
    onRawChunk(delta);
    return true;
  }
  return false;
}

function createCombinedSignal(
  externalSignal?: AbortSignal,
  timeoutMs = DEFAULT_STREAM_TIMEOUT_MS
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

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
          controller.abort(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return name === 'AbortError';
}

function throwRedactedError(provider: LlmProviderId, message: string): never {
  const safe = redactSensitiveTokens(message);
  logError(`provider:${provider}`, safe);
  throw new Error(safe);
}

/**
 * Streams a chat completion over SSE from one of the 7 supported providers.
 */
export async function streamProviderResponse(options: StreamProviderOptions): Promise<void> {
  const {
    provider,
    model,
    baseUrl,
    apiKey,
    request,
    onRawChunk,
    signal: externalSignal,
    timeoutMs = DEFAULT_STREAM_TIMEOUT_MS,
  } = options;

  if (externalSignal?.aborted) {
    const abortErr = new Error('Request aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  if (provider === 'custom' && !customBaseUrl(baseUrl)) {
    throwRedactedError(
      provider,
      'Custom route has no Base URL. Set your endpoint in Settings -> AI Models.'
    );
  }

  const url = endpointForProvider(provider, baseUrl, model);
  if (!url) {
    throwRedactedError(provider, `Missing endpoint URL for provider ${provider}.`);
  }

  const cleanKey = apiKey?.trim() ?? '';
  let headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
  };
  let bodyPayload: Record<string, unknown>;

  if (provider === 'gemini') {
    if (!cleanKey) {
      throwRedactedError(provider, 'Missing Gemini API key');
    }
    headers['x-goog-api-key'] = cleanKey;

    const contents: Array<Record<string, unknown>> = [];
    for (const msg of request.history) {
      contents.push({
        role: msg.role === 'assistant' || msg.role === 'model' ? 'model' : 'user',
        parts: [{ text: msg.text }],
      });
    }

    const userParts: Array<Record<string, unknown>> = [{ text: request.userPrompt }];
    if (request.imageJpeg) {
      userParts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: encodeImageBase64(request.imageJpeg),
        },
      });
    }
    contents.push({ role: 'user', parts: userParts });

    bodyPayload = {
      systemInstruction: { parts: [{ text: request.systemPrompt }] },
      contents,
      generationConfig: {
        temperature: request.temperature ?? 0.25,
      },
    };

    if (request.googleSearchEnabled) {
      bodyPayload.tools = [{ googleSearch: {} }];
    }
  } else if (provider === 'anthropic') {
    if (!cleanKey) {
      throwRedactedError(provider, 'Missing Anthropic API key');
    }
    headers['x-api-key'] = cleanKey;
    headers['anthropic-version'] = '2023-06-01';

    const messages: Array<Record<string, unknown>> = [];
    for (const msg of request.history) {
      messages.push({
        role: msg.role === 'assistant' ? 'assistant' : 'user',
        content: msg.text,
      });
    }

    const userContent = request.imageJpeg
      ? [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/jpeg',
              data: encodeImageBase64(request.imageJpeg),
            },
          },
          { type: 'text', text: request.userPrompt },
        ]
      : request.userPrompt;
    messages.push({ role: 'user', content: userContent });

    bodyPayload = {
      model,
      max_tokens: request.maxTokens ?? 4096,
      stream: true,
      system: request.systemPrompt,
      messages,
    };
  } else {
    if (cleanKey) {
      headers.Authorization = `Bearer ${cleanKey}`;
    } else if (provider !== 'ollama' && provider !== 'custom') {
      throwRedactedError(provider, `Missing API key for ${provider}`);
    }

    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://localhost';
      headers['X-Title'] = 'Unified Desktop Copilot';
    }

    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: request.systemPrompt },
    ];
    for (const msg of request.history) {
      messages.push({
        role: msg.role === 'model' ? 'assistant' : msg.role,
        content: msg.text,
      });
    }

    const userContent = request.imageJpeg
      ? [
          { type: 'text', text: request.userPrompt },
          {
            type: 'image_url',
            image_url: {
              url: `data:image/jpeg;base64,${encodeImageBase64(request.imageJpeg)}`,
            },
          },
        ]
      : request.userPrompt;
    messages.push({ role: 'user', content: userContent });

    bodyPayload = {
      model,
      stream: true,
      temperature: request.temperature ?? 0.25,
      messages,
    };

    if (request.maxTokens !== undefined) {
      bodyPayload.max_tokens = request.maxTokens;
    }

    if (provider === 'groq') {
      Object.assign(
        bodyPayload,
        getGroqReasoningOptions(model, request.disableGroqThinking ?? true)
      );
    }
  }

  const { signal, cleanup, didTimeout } = createCombinedSignal(externalSignal, timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
        signal,
      });
    } catch (err) {
      if (externalSignal?.aborted) {
        const abortErr = new Error('Request aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (didTimeout()) {
        throwRedactedError(
          provider,
          `${provider} request timed out after ${Math.round(timeoutMs / 1000)}s`
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      throwRedactedError(provider, `${provider} connection error: ${msg}`);
    }

    const status = response.status;
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const snippet = body.slice(0, 180);
      const reason = failureReason(status, body);
      throwRedactedError(provider, `${reason} (HTTP ${status} from ${provider}): ${snippet}`);
    }

    const finalUrl = response.url || url;
    const contentType = replyContentType(response.headers);
    if (contentType === 'text/html') {
      throwRedactedError(provider, webPageError(provider, finalUrl, status));
    }

    let gotText = false;

    if (contentType === 'application/json') {
      const body = await response.text().catch((err) => {
        throwRedactedError(
          provider,
          `${provider} reply could not be read: ${err instanceof Error ? err.message : String(err)}`
        );
      });

      let isJsonObject = false;
      try {
        JSON.parse(body);
        isJsonObject = true;
      } catch {
        isJsonObject = false;
      }

      if (isJsonObject) {
        const jsonErr = extractSseError('', body);
        if (jsonErr) {
          throwRedactedError(provider, `${provider} error: ${jsonErr}`);
        }
        const text = answerFromJson(body);
        if (text) {
          onRawChunk(text);
          return;
        }
      } else {
        for (const evt of parseSseTextEvents(body)) {
          if (handleStreamEvent(provider, evt.event, evt.data, onRawChunk)) {
            gotText = true;
          }
        }
      }
    } else {
      const bodyStream = response.body;
      if (!bodyStream) {
        throwRedactedError(provider, `${provider} returned an empty response body.`);
      }

      const reader = bodyStream.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = '';
      let dataLines: string[] = [];

      const flushEvent = () => {
        if (dataLines.length > 0) {
          const data = dataLines.join('\n');
          dataLines = [];
          const evtName = currentEvent;
          currentEvent = '';
          if (handleStreamEvent(provider, evtName, data, onRawChunk)) {
            gotText = true;
          }
        } else {
          currentEvent = '';
        }
      };

      const processLine = (rawLine: string) => {
        const line = rawLine.replace(/\r$/, '');
        if (line.trim() === '') {
          flushEvent();
        } else if (line.startsWith(':')) {
          return;
        } else if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
        }
      };

      try {
        while (true) {
          if (signal.aborted) {
            await reader.cancel().catch(() => {});
            if (externalSignal?.aborted) {
              const abortErr = new Error('Request aborted');
              abortErr.name = 'AbortError';
              throw abortErr;
            }
            throw new Error(`${provider} stream timed out`);
          }

          const { done, value } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          let nlIdx: number;
          while ((nlIdx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, nlIdx);
            buffer = buffer.slice(nlIdx + 1);
            processLine(line);
          }
        }

        if (buffer.length > 0) {
          processLine(buffer);
        }
        flushEvent();
      } catch (err) {
        await reader.cancel().catch(() => {});
        if (isAbortError(err) || externalSignal?.aborted) {
          const abortErr = new Error('Request aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const msg = err instanceof Error ? err.message : String(err);
        throwRedactedError(provider, msg);
      }
    }

    if (!gotText) {
      const kind = contentType || 'no content type';
      throwRedactedError(
        provider,
        `${provider} sent no answer text (HTTP ${status}, ${kind}) from ${finalUrl}. ${routeHint(
          provider
        )}`
      );
    }
  } finally {
    cleanup();
  }
}
