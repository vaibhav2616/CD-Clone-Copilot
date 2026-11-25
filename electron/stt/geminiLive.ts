import WebSocket from 'ws';
import {
  DEFAULT_GEMINI_DIRECT_QA_MODEL,
  DEFAULT_GEMINI_LIVE_MODEL,
} from '@shared/catalog';
import type { GeminiLiveMode } from '@shared/types';
import { logInfo, logWarn } from '../storage/logger';
import { redactSensitiveTokens } from '../storage/secretStore';

export const GEMINI_LIVE_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const SERVER_FINAL_DELAY_MS = 600;
const MIN_TURN_SILENCE_MS = 250;
const CONNECT_TIMEOUT_MS = 10000;
const SETUP_TIMEOUT_MS = 10000;
const SESSION_SOFT_LIMIT_MS = 8 * 60 * 1000 + 30 * 1000; // 8m30s
const SESSION_HARD_LIMIT_MS = 9 * 60 * 1000 + 30 * 1000; // 9m30s (server drops at 10m)
const DRAIN_WAIT_MS = 3000;
const IDLE_DRAIN_WAIT_MS = 600;
const HEALTHY_SESSION_MS = 30000;
const MAX_BACKLOG_CHUNKS = 200; // ~20s at 100ms per chunk
const MAX_STT_RECONNECT_ATTEMPTS = 5;
const MAX_DIRECT_QA_RECONNECT_ATTEMPTS = 3;
const AUDIO_STREAM_END_JSON = '{"realtimeInput":{"audioStreamEnd":true}}';

const LANGUAGE_HINTS_MAP: Readonly<Record<string, readonly string[]>> = {
  en: ['en-US', 'en-GB', 'en-IN'],
  hi: ['hi-IN'],
  ta: ['ta-IN'],
  te: ['te-IN'],
  kn: ['kn-IN'],
  ml: ['ml-IN'],
  mr: ['mr-IN'],
  bn: ['bn-IN'],
  gu: ['gu-IN'],
  pa: ['pa-IN'],
  es: ['es-US', 'es-419'],
  fr: ['fr-FR'],
  de: ['de-DE'],
  it: ['it-IT'],
  pt: ['pt-BR', 'pt-PT'],
  nl: ['nl-NL'],
  pl: ['pl-PL'],
  ru: ['ru-RU'],
  uk: ['uk-UA'],
  tr: ['tr-TR'],
  ja: ['ja-JP'],
  ko: ['ko-KR'],
  zh: ['cmn-Hans-CN'],
  vi: ['vi-VN'],
  th: ['th-TH'],
  id: ['id-ID'],
  ar: ['ar-EG'],
  he: ['he-IL'],
  sv: ['sv-SE'],
  fi: ['fi-FI'],
  da: ['da-DK'],
  no: ['nb-NO'],
  nb: ['nb-NO'],
  cs: ['cs-CZ'],
  el: ['el-GR'],
  hu: ['hu-HU'],
  ro: ['ro-RO'],
};

export function computeTurnSilenceMs(vadSilenceMs: number): number {
  const safe = Number.isFinite(vadSilenceMs) ? vadSilenceMs : 1500;
  return Math.max(MIN_TURN_SILENCE_MS, Math.round(safe) - SERVER_FINAL_DELAY_MS);
}

export function normalizeGeminiModelName(
  model: string | undefined,
  mode: GeminiLiveMode = 'stt_then_router',
): string {
  const fallback =
    mode === 'direct_qa'
      ? DEFAULT_GEMINI_DIRECT_QA_MODEL
      : DEFAULT_GEMINI_LIVE_MODEL;
  const cleaned = (model ?? '').trim().replace(/^models\//i, '').trim();
  const resolved = cleaned || fallback;
  return `models/${resolved}`;
}

export function mapLanguageHints(language?: string): string[] {
  const trimmed = (language ?? '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto') {
    return [];
  }
  if (trimmed.includes('-')) {
    return [trimmed];
  }
  const mapped = LANGUAGE_HINTS_MAP[trimmed.toLowerCase()];
  return mapped ? [...mapped] : [];
}

export interface GeminiLiveSetupOptions {
  mode: GeminiLiveMode;
  model?: string;
  language?: string;
  systemPrompt?: string;
  googleSearchEnabled?: boolean;
  enableSpeakerDiarization?: boolean;
}

export interface GeminiLiveSetupPayload {
  setup: {
    model: string;
    generationConfig: {
      responseModalities: string[];
    };
    inputAudioTranscription: Record<string, unknown>;
    outputAudioTranscription?: Record<string, unknown>;
    contextWindowCompression?: {
      slidingWindow: Record<string, unknown>;
    };
    systemInstruction?: {
      parts: Array<{ text: string }>;
    };
    tools?: Array<{ googleSearch: Record<string, unknown> }>;
  };
}

/**
 * Pure helper constructing the initial Gemini BidiGenerateContent WebSocket `setup` payload.
 */
export function buildGeminiLiveSetupPayload(
  options: GeminiLiveSetupOptions,
): GeminiLiveSetupPayload {
  const languageCodes = mapLanguageHints(options.language);
  const model = normalizeGeminiModelName(options.model, options.mode);

  if (options.mode === 'direct_qa') {
    const inputAudioTranscription: Record<string, unknown> = {};
    if (languageCodes.length > 0) {
      inputAudioTranscription.languageCodes = languageCodes;
    }
    if (options.enableSpeakerDiarization) {
      inputAudioTranscription.enableSpeakerDiarization = true;
      inputAudioTranscription.minSpeakerCount = 2;
      inputAudioTranscription.maxSpeakerCount = 2;
    }

    const setup: GeminiLiveSetupPayload['setup'] = {
      model,
      generationConfig: {
        responseModalities: ['AUDIO'],
      },
      outputAudioTranscription: {},
      inputAudioTranscription,
      contextWindowCompression: { slidingWindow: {} },
    };

    const trimmedPrompt = options.systemPrompt?.trim();
    if (trimmedPrompt) {
      setup.systemInstruction = {
        parts: [{ text: trimmedPrompt }],
      };
    }

    if (options.googleSearchEnabled) {
      setup.tools = [{ googleSearch: {} }];
    }

    return { setup };
  }

  // stt_then_router: dedicated input audio transcription stream
  const inputAudioTranscription: Record<string, unknown> =
    languageCodes.length > 0 ? { languageCodes } : {};

  return {
    setup: {
      model,
      generationConfig: {
        responseModalities: ['TEXT'],
      },
      inputAudioTranscription,
    },
  };
}

export interface GeminiLiveServerUpdate {
  setupComplete: boolean;
  goAway: boolean;
  interimInputText?: string;
  finalInputText?: string;
  outputTextDelta?: string;
  generationComplete: boolean;
  turnComplete: boolean;
  activityStart: boolean;
  activityEnd: boolean;
}

function formatDiarizedResults(
  results: Array<{ transcript?: string; speakerId?: number }>,
): string {
  const lines: string[] = [];
  for (const r of results) {
    const transcript = r.transcript?.trim();
    if (!transcript) continue;
    if (r.speakerId === 1) {
      lines.push(`[Interviewer]: ${transcript}`);
    } else if (r.speakerId) {
      lines.push(`[You]: ${transcript}`);
    } else {
      lines.push(transcript);
    }
  }
  return lines.join(' ').trim();
}

export function parseGeminiLiveServerMessage(
  raw: string | Buffer,
): GeminiLiveServerUpdate | null {
  const text = typeof raw === 'string' ? raw : raw.toString('utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const msg = parsed as Record<string, unknown>;
  const update: GeminiLiveServerUpdate = {
    setupComplete: 'setupComplete' in msg,
    goAway: 'goAway' in msg,
    generationComplete: false,
    turnComplete: false,
    activityStart: false,
    activityEnd: false,
  };

  const serverContent =
    msg.serverContent && typeof msg.serverContent === 'object'
      ? (msg.serverContent as Record<string, unknown>)
      : null;

  if (serverContent) {
    const interimObj =
      serverContent.interimInputTranscription &&
      typeof serverContent.interimInputTranscription === 'object'
        ? (serverContent.interimInputTranscription as Record<string, unknown>)
        : null;
    if (interimObj && typeof interimObj.text === 'string') {
      update.interimInputText = interimObj.text;
    }

    const inputObj =
      serverContent.inputTranscription &&
      typeof serverContent.inputTranscription === 'object'
        ? (serverContent.inputTranscription as Record<string, unknown>)
        : null;
    if (inputObj) {
      if (Array.isArray(inputObj.results)) {
        update.finalInputText = formatDiarizedResults(
          inputObj.results as Array<{ transcript?: string; speakerId?: number }>,
        );
      } else if (typeof inputObj.text === 'string') {
        update.finalInputText = inputObj.text;
      }
    }

    const outputTransObj =
      serverContent.outputTranscription &&
      typeof serverContent.outputTranscription === 'object'
        ? (serverContent.outputTranscription as Record<string, unknown>)
        : null;
    if (outputTransObj && typeof outputTransObj.text === 'string') {
      update.outputTextDelta = outputTransObj.text;
    }

    const modelTurn =
      serverContent.modelTurn && typeof serverContent.modelTurn === 'object'
        ? (serverContent.modelTurn as Record<string, unknown>)
        : null;
    if (modelTurn && Array.isArray(modelTurn.parts)) {
      let combined = '';
      for (const part of modelTurn.parts) {
        if (
          part &&
          typeof part === 'object' &&
          (part as { thought?: unknown }).thought !== true &&
          typeof (part as { text?: unknown }).text === 'string'
        ) {
          combined += (part as { text: string }).text;
        }
      }
      if (combined) {
        update.outputTextDelta = (update.outputTextDelta ?? '') + combined;
      }
    }

    update.generationComplete = Boolean(serverContent.generationComplete);
    update.turnComplete = Boolean(serverContent.turnComplete);
  }

  const voiceActivity =
    msg.voiceActivity && typeof msg.voiceActivity === 'object'
      ? (msg.voiceActivity as Record<string, unknown>)
      : null;
  if (voiceActivity) {
    if (voiceActivity.type === 'ACTIVITY_START') {
      update.activityStart = true;
    } else if (voiceActivity.type === 'ACTIVITY_END') {
      update.activityEnd = true;
    }
  }

  return update;
}

function appendPiece(buffer: string, piece: string): string {
  const trimmed = piece.trim();
  if (!trimmed) {
    return buffer;
  }
  if (!buffer) {
    return trimmed;
  }
  return `${buffer} ${trimmed}`;
}

/**
 * Coalesces interim & final Gemini Live transcription chunks into complete conversational turns
 * after `silenceMs` (`Math.max(250, vadSilenceMs - 600)`) of inactivity.
 */
export class TurnAssembler {
  private committed = '';
  private interim = '';
  private speaking = false;
  private quietSince: number | null = null;
  private silenceMs: number;
  private shown = '';

  constructor(silenceMs = 900) {
    this.silenceMs = Math.max(MIN_TURN_SILENCE_MS, Math.round(silenceMs));
  }

  public static fromVadSilenceMs(vadSilenceMs: number): TurnAssembler {
    return new TurnAssembler(computeTurnSilenceMs(vadSilenceMs));
  }

  public setSilenceMs(silenceMs: number): void {
    this.silenceMs = Math.max(MIN_TURN_SILENCE_MS, Math.round(silenceMs));
  }

  public getSilenceMs(): number {
    return this.silenceMs;
  }

  public onInterim(text: string): string | null {
    const trimmed = text.trim();
    if (!trimmed || trimmed === this.interim) {
      return null;
    }
    // Ignore late copy of the piece just finalized.
    if (
      !this.interim &&
      this.quietSince !== null &&
      this.committed.endsWith(trimmed)
    ) {
      return null;
    }
    this.interim = trimmed;
    this.speaking = true;
    this.quietSince = null;
    return this.changedCaption();
  }

  public onFinal(text: string, nowMs = Date.now()): string | null {
    this.interim = '';
    this.committed = appendPiece(this.committed, text);
    this.speaking = false;
    this.quietSince = nowMs;
    return this.changedCaption();
  }

  public onActivityStart(): void {
    this.speaking = true;
    this.quietSince = null;
  }

  public onActivityEnd(nowMs = Date.now()): void {
    this.speaking = false;
    if (this.quietSince === null) {
      this.quietSince = nowMs;
    }
  }

  public hasOpenPiece(): boolean {
    return this.speaking || this.interim.length > 0;
  }

  public isEmpty(): boolean {
    return this.committed.length === 0 && this.interim.length === 0;
  }

  public getDeadline(): number | null {
    if (this.isEmpty() || this.hasOpenPiece()) {
      return null;
    }
    return this.quietSince === null ? null : this.quietSince + this.silenceMs;
  }

  public poll(nowMs = Date.now()): string | null {
    const deadline = this.getDeadline();
    if (deadline !== null && nowMs >= deadline) {
      return this.flush();
    }
    return null;
  }

  public flush(): string | null {
    this.commitInterim();
    this.speaking = false;
    this.quietSince = null;
    this.shown = '';
    const result = this.committed.trim();
    this.committed = '';
    return result.length > 0 ? result : null;
  }

  public closeOpenPiece(): void {
    this.commitInterim();
    this.speaking = false;
  }

  public onSessionReady(nowMs = Date.now()): void {
    if (!this.isEmpty() && !this.hasOpenPiece() && this.quietSince === null) {
      this.quietSince = nowMs;
    }
  }

  public getCaption(): string {
    return appendPiece(this.committed, this.interim);
  }

  public reset(): void {
    this.committed = '';
    this.interim = '';
    this.speaking = false;
    this.quietSince = null;
    this.shown = '';
  }

  private commitInterim(): void {
    if (!this.interim) {
      return;
    }
    this.committed = appendPiece(this.committed, this.interim);
    this.interim = '';
  }

  private changedCaption(): string | null {
    const caption = this.getCaption();
    if (!caption || caption === this.shown) {
      return null;
    }
    this.shown = caption;
    return caption;
  }
}

export interface GeminiLiveSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeAllListeners?(event?: string): unknown;
}

export type GeminiLiveWebSocketFactory = (
  endpoint: string,
  headers: Record<string, string>,
) => GeminiLiveSocketLike;

export interface GeminiLiveClientOptions {
  apiKey: string;
  mode: GeminiLiveMode;
  model?: string;
  language?: string;
  vadSilenceMs?: number;
  liveCaptions?: boolean;
  systemPrompt?: string;
  googleSearchEnabled?: boolean;
  enableSpeakerDiarization?: boolean;
  endpoint?: string;
  webSocketFactory?: GeminiLiveWebSocketFactory;
  onCaption?: (text: string) => void;
  onFinalTurn?: (text: string) => void;
  onInputTranscript?: (text: string, isFinal?: boolean) => void;
  onOutputDelta?: (text: string) => void;
  onOutputTurnComplete?: (fullText: string) => void;
  onStatus?: (status: string) => void;
  onError?: (message: string) => void;
}

interface DirectQaTurn {
  input: string;
  output: string;
}

function classifyCloseFailure(
  code: number,
  reason: string,
): { fatal: boolean; message: string } {
  const cleanReason = reason.trim();
  const lower = cleanReason.toLowerCase();
  const detail = cleanReason || `close code ${code}`;

  if (code === 1007 || code === 1008) {
    return {
      fatal: true,
      message: `Gemini Live rejected the session (${detail}). Check your Gemini API key and Live model in Settings.`,
    };
  }
  if (
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit')
  ) {
    return {
      fatal: true,
      message: `Gemini Live quota exceeded: ${detail}`,
    };
  }
  if (lower.includes('credits') || lower.includes('billing')) {
    return {
      fatal: true,
      message: `Gemini Live billing/credits error: ${detail}`,
    };
  }
  return {
    fatal: false,
    message: `Gemini Live session closed (${code}): ${detail}`,
  };
}

function isFatalHttpMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('400') ||
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('404') ||
    lower.includes('429')
  );
}

/**
 * Gemini Live WebSocket client supporting both `stt_then_router` (transcription + proactive 10m renewal + drain)
 * and `direct_qa` (audio/text/image streaming + 3x auto-reconnect with conversation restoration).
 */
export class GeminiLiveClient {
  private readonly options: GeminiLiveClientOptions;
  private readonly endpoint: string;
  private readonly assembler: TurnAssembler;
  private readonly backlog: string[] = [];

  private ws: GeminiLiveSocketLike | null = null;
  private ready = false;
  private stopped = false;
  private aborted = false;
  private draining = false;
  private rotating = false;
  private sessionOpenedAt = 0;
  private reconnectAttempts = 0;

  private softRenewTimer: ReturnType<typeof setTimeout> | null = null;
  private hardRenewTimer: ReturnType<typeof setTimeout> | null = null;
  private turnPollTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private drainResolve: (() => void) | null = null;
  private drainTimer: ReturnType<typeof setTimeout> | null = null;
  private drainSawFinal = false;

  // direct_qa conversation state for reconnect restoration
  private currentInputTurn = '';
  private currentOutputTurn = '';
  private directQaHistory: DirectQaTurn[] = [];

  constructor(options: GeminiLiveClientOptions) {
    this.options = options;
    this.endpoint = options.endpoint ?? GEMINI_LIVE_ENDPOINT;
    this.assembler = TurnAssembler.fromVadSilenceMs(options.vadSilenceMs ?? 1500);
  }

  public isConnected(): boolean {
    return this.ws !== null && this.ready && this.ws.readyState === WebSocket.OPEN;
  }

  public async start(): Promise<void> {
    if (!this.options.apiKey.trim()) {
      throw new Error('Gemini API key is required for Gemini Live');
    }
    this.stopped = false;
    this.aborted = false;
    this.draining = false;
    this.rotating = false;
    this.reconnectAttempts = 0;
    await this.openSession(false);
  }

  public sendAudio(pcm16Base64: string): void {
    if (this.stopped || this.aborted || !pcm16Base64) {
      return;
    }

    if (!this.isConnected() || this.rotating || this.draining) {
      this.backlog.push(pcm16Base64);
      if (this.backlog.length > MAX_BACKLOG_CHUNKS) {
        this.backlog.shift();
      }
      return;
    }

    this.sendAudioFrame(pcm16Base64);
  }

  public sendText(text: string): void {
    if (this.stopped || this.aborted || !text.trim() || !this.isConnected()) {
      return;
    }
    const payload = {
      clientContent: {
        turns: [
          {
            role: 'user',
            parts: [{ text: text.trim() }],
          },
        ],
        turnComplete: true,
      },
    };
    this.safeSend(JSON.stringify(payload));
  }

  public sendImage(jpegBase64: string): void {
    if (this.stopped || this.aborted || !jpegBase64 || !this.isConnected()) {
      return;
    }
    const payload = {
      realtimeInput: {
        video: {
          mimeType: 'image/jpeg',
          data: jpegBase64,
        },
      },
    };
    this.safeSend(JSON.stringify(payload));
  }

  /**
   * Sends `audioStreamEnd`, waits up to 3s for final transcript flush, and closes cleanly.
   */
  public async drain(): Promise<void> {
    if (this.stopped || this.aborted) {
      return;
    }
    this.stopped = true;
    this.clearReconnectTimer();
    this.clearRenewalTimers();

    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.ready) {
      this.flushBacklog();
      this.draining = true;
      this.drainSawFinal = false;
      this.safeSend(AUDIO_STREAM_END_JSON);

      const waitMs =
        this.options.mode === 'stt_then_router' && this.assembler.hasOpenPiece()
          ? DRAIN_WAIT_MS
          : IDLE_DRAIN_WAIT_MS;

      await new Promise<void>((resolve) => {
        this.drainResolve = resolve;
        this.drainTimer = setTimeout(() => {
          this.finishDrain();
        }, waitMs);
      });
    }

    if (this.options.mode === 'stt_then_router') {
      const remaining = this.assembler.flush();
      if (remaining) {
        this.options.onFinalTurn?.(remaining);
      }
    }

    this.closeActiveSocket();
  }

  /**
   * Immediately closes the WebSocket and discards pending buffers without draining (Panic Wipe).
   */
  public abort(): void {
    this.aborted = true;
    this.stopped = true;
    this.backlog.length = 0;
    this.assembler.reset();
    this.currentInputTurn = '';
    this.currentOutputTurn = '';
    this.clearAllTimers();
    if (this.drainResolve) {
      const resolve = this.drainResolve;
      this.drainResolve = null;
      resolve();
    }
    this.closeActiveSocket();
  }

  private createSocket(): GeminiLiveSocketLike {
    const headers = {
      'x-goog-api-key': this.options.apiKey.trim(),
    };
    if (this.options.webSocketFactory) {
      return this.options.webSocketFactory(this.endpoint, headers);
    }
    return new WebSocket(this.endpoint, { headers });
  }

  private openSession(isReconnect: boolean): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.stopped || this.aborted) {
        resolve();
        return;
      }

      this.ready = false;
      this.rotating = false;
      let settled = false;

      let socket: GeminiLiveSocketLike;
      try {
        socket = this.createSocket();
      } catch (err) {
        const msg = redactSensitiveTokens(
          err instanceof Error ? err.message : String(err),
        );
        reject(new Error(msg));
        return;
      }

      this.ws = socket;

      const connectTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.closeSocketInstance(socket);
          reject(new Error('Gemini Live WebSocket connection timed out'));
        }
      }, CONNECT_TIMEOUT_MS);

      let setupTimer: ReturnType<typeof setTimeout> | null = null;

      socket.on('open', () => {
        clearTimeout(connectTimer);
        if (this.aborted || this.stopped) {
          this.closeSocketInstance(socket);
          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }

        const setupPayload = buildGeminiLiveSetupPayload({
          mode: this.options.mode,
          model: this.options.model,
          language: this.options.language,
          systemPrompt: this.options.systemPrompt,
          googleSearchEnabled: this.options.googleSearchEnabled,
          enableSpeakerDiarization: this.options.enableSpeakerDiarization,
        });

        try {
          socket.send(JSON.stringify(setupPayload));
        } catch (err) {
          if (!settled) {
            settled = true;
            reject(
              new Error(
                `Failed sending Gemini Live setup: ${
                  err instanceof Error ? err.message : String(err)
                }`,
              ),
            );
          }
          return;
        }

        setupTimer = setTimeout(() => {
          if (!settled && !this.ready) {
            settled = true;
            this.closeSocketInstance(socket);
            reject(new Error('Gemini Live setup timed out after 10s'));
          }
        }, SETUP_TIMEOUT_MS);
      });

      socket.on('message', (data: unknown) => {
        if (this.aborted) {
          return;
        }

        let rawText: string;
        if (typeof data === 'string') {
          rawText = data;
        } else if (Buffer.isBuffer(data)) {
          rawText = data.toString('utf8');
        } else if (data instanceof ArrayBuffer) {
          rawText = Buffer.from(data).toString('utf8');
        } else if (Array.isArray(data)) {
          rawText = Buffer.concat(data as Buffer[]).toString('utf8');
        } else {
          rawText = String(data ?? '');
        }

        const update = parseGeminiLiveServerMessage(rawText);
        if (!update) {
          return;
        }

        if (!this.ready && update.setupComplete) {
          if (setupTimer) {
            clearTimeout(setupTimer);
            setupTimer = null;
          }
          this.ready = true;
          this.sessionOpenedAt = Date.now();
          this.assembler.onSessionReady(this.sessionOpenedAt);
          this.scheduleRenewalTimers();
          this.flushBacklog();

          if (isReconnect && this.options.mode === 'direct_qa') {
            this.restoreDirectQaContext();
          }

          this.options.onStatus?.('Gemini Live connected');
          logInfo('geminiLive', `Session ready (${this.options.mode})`);

          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }

        this.handleServerUpdate(update);
      });

      socket.on('error', (err: unknown) => {
        clearTimeout(connectTimer);
        if (setupTimer) {
          clearTimeout(setupTimer);
          setupTimer = null;
        }
        const message = redactSensitiveTokens(
          err instanceof Error ? err.message : String(err),
        );
        logWarn('geminiLive', `WebSocket error: ${message}`);

        if (!settled) {
          settled = true;
          reject(new Error(message));
        }
      });

      socket.on('close', (codeArg: unknown, reasonArg: unknown) => {
        clearTimeout(connectTimer);
        if (setupTimer) {
          clearTimeout(setupTimer);
          setupTimer = null;
        }

        const code = typeof codeArg === 'number' ? codeArg : 1000;
        const reason = Buffer.isBuffer(reasonArg)
          ? reasonArg.toString('utf8')
          : typeof reasonArg === 'string'
            ? reasonArg
            : '';

        const wasCurrent = this.ws === socket;
        if (wasCurrent) {
          this.ws = null;
          this.ready = false;
          this.clearRenewalTimers();
        }

        if (this.aborted) {
          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }

        if (this.draining || this.stopped) {
          this.finishDrain();
          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }

        if (this.rotating) {
          // Handled by rotateSession()
          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }

        const classified = classifyCloseFailure(code, reason);
        if (!settled) {
          settled = true;
          const err = new Error(classified.message);
          (err as Error & { fatal?: boolean }).fatal = classified.fatal;
          reject(err);
          return;
        }

        if (classified.fatal) {
          this.handleFatalFailure(classified.message);
          return;
        }

        this.scheduleReconnect(classified.message);
      });
    });
  }

  private handleServerUpdate(update: GeminiLiveServerUpdate): void {
    const now = Date.now();

    if (this.options.mode === 'stt_then_router') {
      if (update.activityStart) {
        this.assembler.onActivityStart();
        this.clearTurnPollTimer();
      }

      if (update.interimInputText !== undefined) {
        const caption = this.assembler.onInterim(update.interimInputText);
        if (caption && this.options.liveCaptions !== false) {
          this.options.onCaption?.(caption);
        }
        this.clearTurnPollTimer();
      }

      if (update.finalInputText !== undefined) {
        if (this.draining) {
          this.drainSawFinal = true;
        }
        const caption = this.assembler.onFinal(update.finalInputText, now);
        if (caption && this.options.liveCaptions !== false) {
          this.options.onCaption?.(caption);
        }
      }

      if (update.activityEnd) {
        this.assembler.onActivityEnd(now);
      }

      if (this.draining && this.drainSawFinal && !this.assembler.hasOpenPiece()) {
        this.finishDrain();
        return;
      }

      this.scheduleTurnPoll();

      if (
        update.goAway &&
        !this.draining &&
        !this.rotating &&
        !this.stopped
      ) {
        void this.rotateSession();
      }
      return;
    }

    // direct_qa mode
    if (update.interimInputText && update.interimInputText.trim()) {
      this.options.onInputTranscript?.(update.interimInputText.trim(), false);
    }
    if (update.finalInputText && update.finalInputText.trim()) {
      const piece = update.finalInputText.trim();
      this.currentInputTurn = appendPiece(this.currentInputTurn, piece);
      this.options.onInputTranscript?.(piece, true);
    }
    if (update.outputTextDelta) {
      this.currentOutputTurn += update.outputTextDelta;
      this.options.onOutputDelta?.(update.outputTextDelta);
    }
    if (update.generationComplete || update.turnComplete) {
      const finalOutput = this.currentOutputTurn.trim();
      const finalInput = this.currentInputTurn.trim();
      if (finalOutput) {
        this.options.onOutputTurnComplete?.(finalOutput);
        if (finalInput) {
          this.directQaHistory.push({ input: finalInput, output: finalOutput });
          if (this.directQaHistory.length > 20) {
            this.directQaHistory = this.directQaHistory.slice(-20);
          }
        }
      }
      this.currentInputTurn = '';
      this.currentOutputTurn = '';
    }
    if (update.goAway && !this.draining && !this.rotating && !this.stopped) {
      void this.rotateSession();
    }
  }

  private scheduleTurnPoll(): void {
    this.clearTurnPollTimer();
    const deadline = this.assembler.getDeadline();
    if (deadline === null) {
      return;
    }
    const waitMs = Math.max(0, deadline - Date.now());
    this.turnPollTimer = setTimeout(() => {
      this.turnPollTimer = null;
      const finalized = this.assembler.poll(Date.now());
      if (finalized) {
        this.options.onFinalTurn?.(finalized);
      }
    }, waitMs);
  }

  private scheduleRenewalTimers(): void {
    this.clearRenewalTimers();
    this.softRenewTimer = setTimeout(() => {
      if (this.stopped || this.aborted || this.draining || this.rotating) {
        return;
      }
      if (
        this.options.mode === 'direct_qa' ||
        !this.assembler.hasOpenPiece()
      ) {
        void this.rotateSession();
      }
    }, SESSION_SOFT_LIMIT_MS);

    this.hardRenewTimer = setTimeout(() => {
      if (this.stopped || this.aborted || this.draining || this.rotating) {
        return;
      }
      void this.rotateSession();
    }, SESSION_HARD_LIMIT_MS);
  }

  private async rotateSession(): Promise<void> {
    if (this.rotating || this.stopped || this.aborted || this.draining) {
      return;
    }
    this.rotating = true;
    this.clearRenewalTimers();
    logInfo('geminiLive', 'Proactively rotating Gemini Live session before 10m limit');

    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.ready) {
      this.safeSend(AUDIO_STREAM_END_JSON);
      await new Promise((r) => setTimeout(r, IDLE_DRAIN_WAIT_MS));
    }

    if (this.options.mode === 'stt_then_router') {
      this.assembler.closeOpenPiece();
    }
    this.closeActiveSocket();

    if (this.stopped || this.aborted) {
      this.rotating = false;
      return;
    }

    try {
      await this.openSession(true);
      this.rotating = false;
    } catch (err) {
      this.rotating = false;
      const msg = err instanceof Error ? err.message : String(err);
      if (
        (err as { fatal?: boolean }).fatal ||
        isFatalHttpMessage(msg)
      ) {
        this.handleFatalFailure(msg);
      } else {
        this.scheduleReconnect(msg);
      }
    }
  }

  private scheduleReconnect(reason: string): void {
    if (this.stopped || this.aborted || this.draining) {
      return;
    }

    if (
      this.sessionOpenedAt > 0 &&
      Date.now() - this.sessionOpenedAt >= HEALTHY_SESSION_MS
    ) {
      this.reconnectAttempts = 0;
    }

    if (this.options.mode === 'stt_then_router') {
      this.assembler.closeOpenPiece();
    }

    const maxAttempts =
      this.options.mode === 'direct_qa'
        ? MAX_DIRECT_QA_RECONNECT_ATTEMPTS
        : MAX_STT_RECONNECT_ATTEMPTS;

    this.reconnectAttempts++;
    if (this.reconnectAttempts > maxAttempts) {
      this.handleFatalFailure(
        `Gemini Live stopped after ${maxAttempts} reconnect attempts: ${reason}`,
      );
      return;
    }

    const delayMs =
      this.options.mode === 'direct_qa'
        ? 2000
        : Math.min(8000, 500 * Math.pow(2, this.reconnectAttempts - 1));

    this.options.onStatus?.(
      `Reconnecting Gemini Live (${this.reconnectAttempts}/${maxAttempts})...`,
    );
    logWarn(
      'geminiLive',
      `Scheduling reconnect ${this.reconnectAttempts}/${maxAttempts} in ${delayMs}ms: ${reason}`,
    );

    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped || this.aborted) {
        return;
      }
      void this.openSession(true).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          (err as { fatal?: boolean }).fatal ||
          isFatalHttpMessage(msg)
        ) {
          this.handleFatalFailure(msg);
        } else {
          this.scheduleReconnect(msg);
        }
      });
    }, delayMs);
  }

  private restoreDirectQaContext(): void {
    if (this.directQaHistory.length === 0) {
      return;
    }
    const lines = this.directQaHistory
      .slice(-20)
      .map((t) => `[Interviewer]: ${t.input}\n[Your answer]: ${t.output}`);
    const contextMessage = `Session reconnected. Here's the conversation so far:\n\n${lines.join('\n\n')}\n\nContinue from here.`;
    this.sendText(contextMessage);
  }

  private handleFatalFailure(message: string): void {
    this.stopped = true;
    this.clearAllTimers();
    if (this.options.mode === 'stt_then_router') {
      const remaining = this.assembler.flush();
      if (remaining) {
        this.options.onFinalTurn?.(remaining);
      }
    }
    this.closeActiveSocket();
    this.options.onError?.(redactSensitiveTokens(message));
  }

  private sendAudioFrame(pcm16Base64: string): void {
    this.safeSend(
      JSON.stringify({
        realtimeInput: {
          audio: {
            data: pcm16Base64,
            mimeType: 'audio/pcm;rate=16000',
          },
        },
      }),
    );
  }

  private flushBacklog(): void {
    if (!this.isConnected() || this.backlog.length === 0) {
      return;
    }
    while (this.backlog.length > 0) {
      const chunk = this.backlog.shift();
      if (chunk) {
        this.sendAudioFrame(chunk);
      }
    }
  }

  private safeSend(payload: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      this.ws.send(payload);
    } catch (err) {
      logWarn(
        'geminiLive',
        `Send failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private finishDrain(): void {
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    this.draining = false;
    if (this.drainResolve) {
      const resolve = this.drainResolve;
      this.drainResolve = null;
      resolve();
    }
  }

  private closeActiveSocket(): void {
    const socket = this.ws;
    this.ws = null;
    this.ready = false;
    if (socket) {
      this.closeSocketInstance(socket);
    }
  }

  private closeSocketInstance(socket: GeminiLiveSocketLike): void {
    try {
      socket.removeAllListeners?.();
    } catch {
      // ignore
    }
    try {
      if (
        socket.readyState === WebSocket.OPEN ||
        socket.readyState === WebSocket.CONNECTING
      ) {
        socket.close(1000, 'client closed');
      }
    } catch {
      // ignore
    }
  }

  private clearRenewalTimers(): void {
    if (this.softRenewTimer) {
      clearTimeout(this.softRenewTimer);
      this.softRenewTimer = null;
    }
    if (this.hardRenewTimer) {
      clearTimeout(this.hardRenewTimer);
      this.hardRenewTimer = null;
    }
  }

  private clearTurnPollTimer(): void {
    if (this.turnPollTimer) {
      clearTimeout(this.turnPollTimer);
      this.turnPollTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.clearRenewalTimers();
    this.clearTurnPollTimer();
    this.clearReconnectTimer();
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
  }
}
