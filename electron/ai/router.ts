import { findProviderPreset } from '@shared/catalog';
import type {
  AppSettings,
  LlmProviderId,
  ProviderRoute,
  RouteTestReport,
  StreamDelta,
} from '@shared/types';
import { recordUsage } from '../storage/limitsStore';
import { logWarn } from '../storage/logger';
import { getApiKey, getConfiguredKeysMap, redactSensitiveTokens } from '../storage/secretStore';
import {
  type InferenceRequest,
  customBaseUrl,
  endpointForProvider,
  streamProviderResponse,
} from './providers';
import { StreamingTagFilter } from './sanitizer';

export interface SelectRoutesOptions {
  needsVision?: boolean;
}

export interface StreamWithFailoverOptions {
  settings: AppSettings;
  requestId: string;
  request: InferenceRequest;
  configuredKeys?: Record<string, boolean>;
  resolveApiKey?: (provider: LlmProviderId) => string | null;
  needsVision?: boolean;
  onDelta?: (delta: StreamDelta) => void;
  onToken?: (chunk: string, route: ProviderRoute) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  recordLimits?: boolean;
}

export interface CompleteOnceResult {
  reply: string;
  provider: LlmProviderId;
  model: string;
  elapsedMs: number;
}

export interface TestRouteOptions {
  route: ProviderRoute;
  apiKey?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const TEST_SYSTEM_PROMPT = 'This is a connection test.';
const TEST_PROMPT = 'Reply with only the word OK.';
const DEFAULT_TEST_TIMEOUT_MS = 45_000;
const MAX_TEST_REPLY_CHARS = 120;

function isRouteUsable(
  route: ProviderRoute,
  hasKey: (provider: LlmProviderId) => boolean
): boolean {
  if (route.provider === 'ollama') {
    return true;
  }
  if (route.provider === 'custom') {
    return customBaseUrl(route.baseUrl) !== null;
  }
  return hasKey(route.provider);
}

function isKnownTextOnlyModel(provider: LlmProviderId, model: string): boolean {
  const lower = model.trim().toLowerCase();
  if (provider === 'groq') {
    if (lower.includes('vision') || lower.includes('llama-4')) {
      return false;
    }
    return (
      lower.startsWith('openai/gpt-oss-') ||
      lower.includes('qwen3') ||
      lower.includes('deepseek') ||
      lower.includes('kimi') ||
      lower.includes('llama-3.1') ||
      lower.includes('llama-3.3') ||
      lower.includes('mixtral') ||
      lower.includes('gemma2')
    );
  }
  return false;
}

/**
 * Picks candidate routes in priority order.
 * Only enabled usable routes run while at least one enabled route is usable.
 * If no enabled route is usable, falls back silently to inactive cloud routes that have a stored key
 * (never pulling in inactive Ollama or placeholder Custom routes).
 */
export function selectCandidateRoutes(
  settingsOrRoutes: Pick<AppSettings, 'routes'> | readonly ProviderRoute[],
  configuredKeys: Record<string, boolean> | ((provider: LlmProviderId) => boolean),
  options: SelectRoutesOptions = {}
): ProviderRoute[] {
  const routes = Array.isArray(settingsOrRoutes)
    ? settingsOrRoutes
    : (settingsOrRoutes as Pick<AppSettings, 'routes'>).routes;

  const hasKey =
    typeof configuredKeys === 'function'
      ? configuredKeys
      : (provider: LlmProviderId) => Boolean(configuredKeys[provider]);

  const active = routes.filter((r) => r.enabled && isRouteUsable(r, hasKey));

  let selected: ProviderRoute[];
  if (active.length > 0) {
    selected = active.map((r) => ({ ...r }));
  } else {
    const backup: ProviderRoute[] = [];
    const seen = new Set<LlmProviderId>();
    for (const route of routes) {
      if (
        !route.enabled &&
        route.provider !== 'ollama' &&
        route.provider !== 'custom' &&
        hasKey(route.provider) &&
        !seen.has(route.provider)
      ) {
        seen.add(route.provider);
        backup.push({ ...route });
      }
    }
    selected = backup;
  }

  if (options.needsVision && selected.length > 1) {
    const visionPreferred = selected.filter(
      (r) => !isKnownTextOnlyModel(r.provider, r.model)
    );
    const textOnly = selected.filter((r) =>
      isKnownTextOnlyModel(r.provider, r.model)
    );
    if (visionPreferred.length > 0) {
      selected = [...visionPreferred, ...textOnly];
    }
  }

  return selected;
}

/**
 * Returns an actionable readiness error when no usable provider route is configured.
 */
export function aiRoutesReadinessError(
  routes: readonly ProviderRoute[],
  configuredKeys: Record<string, boolean> | ((provider: LlmProviderId) => boolean) = getConfiguredKeysMap()
): string | null {
  if (routes.length === 0) {
    return 'No AI provider enabled. Enable a model in Settings -> AI Models.';
  }

  const hasKey =
    typeof configuredKeys === 'function'
      ? configuredKeys
      : (provider: LlmProviderId) => Boolean(configuredKeys[provider]);

  const hasAnyUsable = routes.some((route) => {
    if (route.provider === 'ollama' || route.provider === 'custom') {
      return route.enabled && isRouteUsable(route, hasKey);
    }
    return hasKey(route.provider);
  });

  if (hasAnyUsable) {
    return null;
  }

  const primaryRoute = routes.find((r) => r.enabled) ?? routes[0];
  const label = findProviderPreset(primaryRoute.provider).name.split(' ')[0];
  if (primaryRoute.provider === 'custom') {
    return 'Custom Base URL not set. Open Settings -> AI Models to set your endpoint or enable Ollama.';
  }
  return `AI API key not set (${label}). Open Settings -> AI Models to add a key or enable Ollama.`;
}

function isAbortError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError'
  );
}

function calculateRequestChars(request: InferenceRequest, outputChars: number): number {
  const historyChars = request.history.reduce((sum, msg) => sum + msg.text.length, 0);
  return request.systemPrompt.length + historyChars + request.userPrompt.length + outputChars;
}

/**
 * Streams AI inference sequentially across candidate routes with pre-token failover only.
 */
export async function streamWithFailover(
  options: StreamWithFailoverOptions
): Promise<CompleteOnceResult> {
  const {
    settings,
    requestId,
    request,
    configuredKeys = getConfiguredKeysMap(),
    resolveApiKey = (provider) => getApiKey(provider),
    needsVision = Boolean(request.imageJpeg),
    onDelta,
    onToken,
    signal,
    timeoutMs,
    recordLimits = true,
  } = options;

  const candidates = selectCandidateRoutes(settings, configuredKeys, { needsVision });
  if (candidates.length === 0) {
    const errMsg =
      aiRoutesReadinessError(settings.routes, configuredKeys) ??
      'No AI providers configured';
    onDelta?.({
      requestId,
      kind: 'error',
      error: errMsg,
    });
    throw new Error(errMsg);
  }

  const errors: string[] = [];

  for (const route of candidates) {
    if (signal?.aborted) {
      const abortErr = new Error('Request aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const key = resolveApiKey(route.provider);
    if (!key && route.provider !== 'ollama' && route.provider !== 'custom') {
      errors.push(`${route.provider}: no API key stored`);
      continue;
    }

    const startedAt = Date.now();
    const filter = new StreamingTagFilter();
    let emittedAny = false;
    let firstTokenMs: number | undefined;
    let accumulatedReply = '';

    onDelta?.({
      requestId,
      kind: 'start',
      provider: route.provider,
      model: route.model,
    });

    const emitVisible = (text: string) => {
      if (!text) return;
      if (!emittedAny) {
        emittedAny = true;
        firstTokenMs = Date.now() - startedAt;
      }
      accumulatedReply += text;
      onToken?.(text, route);
      onDelta?.({
        requestId,
        kind: 'chunk',
        provider: route.provider,
        model: route.model,
        text,
        latencyMs: firstTokenMs,
      });
    };

    try {
      await streamProviderResponse({
        provider: route.provider,
        model: route.model,
        baseUrl: route.baseUrl,
        apiKey: key,
        request: {
          ...request,
          googleSearchEnabled:
            request.googleSearchEnabled ?? settings.googleSearchEnabled,
          disableGroqThinking:
            request.disableGroqThinking ?? settings.disableGroqThinking,
        },
        onRawChunk: (raw) => {
          const clean = filter.push(raw);
          if (clean) {
            emitVisible(clean);
          }
        },
        signal,
        timeoutMs,
      });

      const tail = filter.flush();
      if (tail) {
        emitVisible(tail);
      }

      const elapsedMs = Date.now() - startedAt;
      if (recordLimits) {
        try {
          const totalChars = calculateRequestChars(request, accumulatedReply.length);
          recordUsage(route.provider, totalChars, route.model);
        } catch {
          // Advisory usage tracking must never fail an inference response.
        }
      }

      onDelta?.({
        requestId,
        kind: 'done',
        provider: route.provider,
        model: route.model,
        latencyMs: firstTokenMs ?? elapsedMs,
      });

      return {
        reply: accumulatedReply,
        provider: route.provider,
        model: route.model,
        elapsedMs,
      };
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        const abortErr = new Error('Request aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      const rawMessage = err instanceof Error ? err.message : String(err);
      const safeErr = redactSensitiveTokens(rawMessage);

      if (emittedAny) {
        onDelta?.({
          requestId,
          kind: 'error',
          provider: route.provider,
          model: route.model,
          error: safeErr,
          latencyMs: firstTokenMs,
        });
        throw new Error(safeErr);
      }

      logWarn(
        'router',
        `Pre-token failover from ${route.provider} (${route.model}): ${safeErr}`
      );
      errors.push(`${route.provider}: ${safeErr}`);
    }
  }

  const combined = redactSensitiveTokens(`All AI routes failed: ${errors.join(' | ')}`);
  onDelta?.({
    requestId,
    kind: 'error',
    error: combined,
  });
  throw new Error(combined);
}

/**
 * Non-streaming helper that completes a single prompt using failover routing.
 */
export async function completeOnce(
  options: Omit<StreamWithFailoverOptions, 'requestId'> & { requestId?: string }
): Promise<CompleteOnceResult> {
  return streamWithFailover({
    ...options,
    requestId: options.requestId ?? `once_${Date.now()}`,
  });
}

function summarizeTestReply(reply: string, elapsedMs: number): RouteTestReport {
  const collapsed = reply.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    throw new Error(
      'The server answered, but sent no text. Check the model id and the Base URL.'
    );
  }
  const truncated =
    collapsed.length > MAX_TEST_REPLY_CHARS
      ? `${collapsed.slice(0, MAX_TEST_REPLY_CHARS)}...`
      : collapsed;
  return {
    reply: truncated,
    elapsedMs,
  };
}

/**
 * Sends a short live test prompt against a single route and returns `{ reply, elapsedMs }`.
 */
export async function testRoute(options: TestRouteOptions): Promise<RouteTestReport> {
  const {
    route,
    apiKey: providedKey,
    signal,
    timeoutMs = DEFAULT_TEST_TIMEOUT_MS,
  } = options;

  const endpoint =
    route.provider === 'custom' && !customBaseUrl(route.baseUrl)
      ? null
      : endpointForProvider(route.provider, route.baseUrl, route.model);

  const key = (providedKey !== undefined ? providedKey : getApiKey(route.provider) ?? '').trim();
  const filter = new StreamingTagFilter();
  let reply = '';
  const startedAt = Date.now();

  try {
    await streamProviderResponse({
      provider: route.provider,
      model: route.model,
      baseUrl: route.baseUrl,
      apiKey: key || null,
      request: {
        systemPrompt: TEST_SYSTEM_PROMPT,
        history: [],
        userPrompt: TEST_PROMPT,
      },
      onRawChunk: (raw) => {
        reply += filter.push(raw);
      },
      signal,
      timeoutMs,
    });
    reply += filter.flush();
    return summarizeTestReply(reply, Date.now() - startedAt);
  } catch (err) {
    if (isAbortError(err)) {
      throw err;
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safe = redactSensitiveTokens(rawMsg.trim());
    throw new Error(endpoint ? `${safe} (address: ${endpoint})` : safe);
  }
}
