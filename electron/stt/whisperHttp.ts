import { redactSensitiveTokens } from '../storage/secretStore';
import { isWhisperHallucination } from './vad';

export const DEFAULT_GROQ_WHISPER_URL =
  'https://api.groq.com/openai/v1/audio/transcriptions';
export const DEFAULT_GROQ_WHISPER_MODEL = 'whisper-large-v3-turbo';

export type WhisperHttpFormat = 'openai' | 'whisper_cpp';

export interface WhisperHttpRequestOptions {
  pcm16: Int16Array;
  url: string;
  apiKey?: string;
  model?: string;
  language?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

/**
 * Encodes 16kHz mono Int16 PCM samples into a standard 44-byte RIFF/WAVE Buffer.
 */
export function encodeWav16kMono(pcm16: Int16Array): Buffer {
  const sampleRate = 16000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataLength = pcm16.length * 2;

  const buffer = Buffer.alloc(44 + dataLength);

  buffer.write('RIFF', 0, 4, 'ascii');
  buffer.writeUInt32LE(36 + dataLength, 4);
  buffer.write('WAVE', 8, 4, 'ascii');
  buffer.write('fmt ', 12, 4, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM fmt chunk size
  buffer.writeUInt16LE(1, 20); // Linear PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 4, 'ascii');
  buffer.writeUInt32LE(dataLength, 40);

  for (let i = 0; i < pcm16.length; i++) {
    buffer.writeInt16LE(pcm16[i], 44 + i * 2);
  }

  return buffer;
}

/**
 * Detects whether the target URL uses OpenAI/Groq multipart format (`/v1/audio/transcriptions`)
 * or local `whisper.cpp` server multipart format (`/inference`).
 */
export function detectWhisperHttpFormat(url: string): WhisperHttpFormat {
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');
    if (
      host.includes('api.groq.com') ||
      host.includes('api.openai.com') ||
      pathname.endsWith('/v1/audio/transcriptions') ||
      pathname.endsWith('/audio/transcriptions')
    ) {
      return 'openai';
    }
    return 'whisper_cpp';
  } catch {
    const lower = trimmed.toLowerCase();
    if (
      lower.includes('api.groq.com') ||
      lower.includes('api.openai.com') ||
      lower.includes('/v1/audio/transcriptions')
    ) {
      return 'openai';
    }
    return 'whisper_cpp';
  }
}

export function buildWhisperMultipartPayload(options: {
  pcm16: Int16Array;
  url: string;
  apiKey?: string;
  model?: string;
  language?: string;
}): {
  format: WhisperHttpFormat;
  formData: FormData;
  headers: Record<string, string>;
} {
  const format = detectWhisperHttpFormat(options.url);
  const wavBuffer = encodeWav16kMono(options.pcm16);
  const wavBlob = new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' });

  const formData = new FormData();
  formData.append('file', wavBlob, 'audio.wav');

  const trimmedLang = options.language?.trim() ?? '';
  const headers: Record<string, string> = {};
  if (options.apiKey?.trim()) {
    headers['Authorization'] = `Bearer ${options.apiKey.trim()}`;
  }

  if (format === 'openai') {
    const modelName = options.model?.trim() || DEFAULT_GROQ_WHISPER_MODEL;
    formData.append('model', modelName);
    formData.append('response_format', 'json');
    if (trimmedLang && trimmedLang.toLowerCase() !== 'auto') {
      formData.append('language', trimmedLang);
    }
  } else {
    formData.append('response_format', 'json');
    formData.append('temperature', '0.0');
    if (trimmedLang) {
      formData.append('language', trimmedLang);
    }
  }

  return { format, formData, headers };
}

function looksLikeHtml(contentType: string | null, bodyText: string): boolean {
  if (contentType && contentType.toLowerCase().includes('text/html')) {
    return true;
  }
  const head = bodyText.trimStart().slice(0, 200).toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

/**
 * Transcribes 16kHz mono PCM16 audio via OpenAI-compatible/Groq Whisper or local whisper.cpp HTTP server.
 */
export async function transcribeWhisperHttp(
  options: WhisperHttpRequestOptions,
): Promise<string> {
  if (options.pcm16.length === 0) {
    return '';
  }

  const targetUrl = options.url.trim();
  if (!targetUrl) {
    throw new Error('Whisper HTTP URL is empty');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(targetUrl);
  } catch {
    throw new Error(`Invalid Whisper HTTP URL: ${targetUrl}`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`Unsupported Whisper HTTP protocol: ${parsedUrl.protocol}`);
  }

  const { formData, headers } = buildWhisperMultipartPayload({
    pcm16: options.pcm16,
    url: targetUrl,
    apiKey: options.apiKey,
    model: options.model,
    language: options.language,
  });

  const fetchFn = options.fetchImpl ?? fetch;
  const response = await fetchFn(targetUrl, {
    method: 'POST',
    headers,
    body: formData,
    signal: options.signal,
  });

  const rawBody = await response.text();
  const contentType = response.headers.get('content-type');

  if (looksLikeHtml(contentType, rawBody)) {
    throw new Error(
      `Whisper endpoint returned HTML instead of JSON (HTTP ${response.status})`,
    );
  }

  if (!response.ok) {
    let detail = rawBody.trim().slice(0, 300);
    try {
      const parsedErr = JSON.parse(rawBody) as {
        error?: string | { message?: string };
        message?: string;
      };
      if (typeof parsedErr.error === 'string' && parsedErr.error.trim()) {
        detail = parsedErr.error.trim();
      } else if (
        parsedErr.error &&
        typeof parsedErr.error === 'object' &&
        typeof parsedErr.error.message === 'string'
      ) {
        detail = parsedErr.error.message.trim();
      } else if (typeof parsedErr.message === 'string' && parsedErr.message.trim()) {
        detail = parsedErr.message.trim();
      }
    } catch {
      // Keep raw text snippet
    }
    throw new Error(
      redactSensitiveTokens(
        `Whisper HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
      ),
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch (err) {
    throw new Error(
      `Whisper endpoint returned invalid JSON: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Whisper endpoint returned an unexpected JSON shape');
  }

  const record = parsed as Record<string, unknown>;
  if (record.error) {
    const errMsg =
      typeof record.error === 'string'
        ? record.error
        : typeof (record.error as { message?: unknown }).message === 'string'
          ? String((record.error as { message?: unknown }).message)
          : JSON.stringify(record.error);
    throw new Error(redactSensitiveTokens(`Whisper error: ${errMsg}`));
  }

  const text = typeof record.text === 'string' ? record.text.trim() : '';
  if (!text || isWhisperHallucination(text)) {
    return '';
  }

  return text;
}
