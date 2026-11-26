import type {
  AppSettings,
  AudioSourceMode,
  StreamDelta,
  TranscriptLine,
} from '@shared/types';
import { logError, logInfo, logWarn } from '../storage/logger';
import { getApiKey, redactSensitiveTokens } from '../storage/secretStore';
import {
  GeminiLiveClient,
  type GeminiLiveClientOptions,
} from './geminiLive';
import { TurnDetector } from './vad';
import {
  DEFAULT_GROQ_WHISPER_MODEL,
  DEFAULT_GROQ_WHISPER_URL,
  transcribeWhisperHttp,
} from './whisperHttp';

export type AudioChannel = 'mic' | 'loopback';
export type TranscriptSpeaker = 'you' | 'interviewer';

export interface SttServiceCallbacks {
  onTranscriptLine?: (line: TranscriptLine) => void;
  onCompletedUtterance?: (payload: {
    speaker: TranscriptSpeaker;
    text: string;
  }) => void;
  onDirectAnswerInit?: (payload: {
    requestId: string;
    prompt: string;
    source: 'voice';
    skillId: string;
  }) => void;
  onDirectAnswerDelta?: (delta: StreamDelta) => void;
  onListeningChanged?: (listening: boolean) => void;
  onError?: (message: string) => void;
}

export interface SttServiceDeps {
  getApiKey?: (provider: string) => string | null;
  transcribeWhisper?: typeof transcribeWhisperHttp;
  createGeminiClient?: (options: GeminiLiveClientOptions) => GeminiLiveClient;
}

function speakerForChannel(channel: AudioChannel): TranscriptSpeaker {
  return channel === 'mic' ? 'you' : 'interviewer';
}

function activeChannelsForMode(mode: AudioSourceMode): AudioChannel[] {
  if (mode === 'mic') return ['mic'];
  if (mode === 'loopback') return ['loopback'];
  return ['mic', 'loopback'];
}

function decodeBase64Pcm16(base64: string): Int16Array {
  const buf = Buffer.from(base64, 'base64');
  const sampleCount = Math.floor(buf.byteLength / 2);
  if (sampleCount <= 0) {
    return new Int16Array(0);
  }
  const out = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = buf.readInt16LE(i * 2);
  }
  return out;
}

/**
 * Dual-channel STT orchestrator coordinating `mic` ('you') and `loopback` ('interviewer')
 * streams across Gemini Live (`stt_then_router` / `direct_qa`), Groq Whisper, and Local Whisper.
 */
export class SttService {
  private readonly callbacks: SttServiceCallbacks;
  private readonly getApiKeyFn: (provider: string) => string | null;
  private readonly transcribeWhisperFn: typeof transcribeWhisperHttp;
  private readonly createGeminiClientFn: (
    options: GeminiLiveClientOptions,
  ) => GeminiLiveClient;

  private listening = false;
  private currentSettings: AppSettings | null = null;
  private activeChannels = new Set<AudioChannel>();

  private detectors = new Map<AudioChannel, TurnDetector>();
  private geminiClients = new Map<AudioChannel, GeminiLiveClient>();
  private directQaClient: GeminiLiveClient | null = null;

  private activeLineIds = new Map<AudioChannel, string>();
  private lineSeq = 1;
  private directTurnSeq = 1;
  private activeDirectRequestId: string | null = null;
  private activeDirectStarted = false;
  private lastDirectTranscript = '';

  private activeHttpControllers = new Set<AbortController>();
  private pendingTranscriptions = new Set<Promise<void>>();

  constructor(
    callbacks: SttServiceCallbacks = {},
    deps: SttServiceDeps = {},
  ) {
    this.callbacks = callbacks;
    this.getApiKeyFn = deps.getApiKey ?? getApiKey;
    this.transcribeWhisperFn = deps.transcribeWhisper ?? transcribeWhisperHttp;
    this.createGeminiClientFn =
      deps.createGeminiClient ?? ((opts) => new GeminiLiveClient(opts));
  }

  public isListening(): boolean {
    return this.listening;
  }

  public isDirectQaActive(): boolean {
    return (
      this.listening &&
      this.currentSettings?.sttEngine === 'gemini_live' &&
      this.currentSettings?.geminiLiveMode === 'direct_qa' &&
      this.directQaClient !== null &&
      this.directQaClient.isConnected()
    );
  }

  public async start(
    settings: AppSettings,
    systemPrompt = '',
  ): Promise<boolean> {
    if (this.listening) {
      await this.stop({ discardPending: false });
    }

    this.currentSettings = settings;
    this.activeChannels = new Set(activeChannelsForMode(settings.audioSourceMode));

    if (settings.sttEngine === 'manual') {
      this.emitError(
        'Voice STT engine is set to Manual. Choose Gemini Live, Groq Whisper, or Local Whisper in Settings -> Audio & Voice.',
      );
      return false;
    }

    if (settings.sttEngine === 'gemini_live') {
      const apiKey = this.getApiKeyFn('gemini');
      if (!apiKey?.trim()) {
        this.emitError(
          'Gemini API key is not configured. Add your free Google AI Studio key in Settings -> Models.',
        );
        return false;
      }

      try {
        if (settings.geminiLiveMode === 'direct_qa') {
          this.lastDirectTranscript = '';
          this.activeDirectRequestId = null;
          this.activeDirectStarted = false;

          const client = this.createGeminiClientFn({
            apiKey,
            mode: 'direct_qa',
            model: settings.geminiLiveModel,
            language: settings.whisperLanguage,
            vadSilenceMs: settings.vadSilenceMs,
            liveCaptions: settings.liveCaptions,
            systemPrompt,
            googleSearchEnabled: settings.googleSearchEnabled,
            enableSpeakerDiarization: settings.audioSourceMode === 'dual',
            onInputTranscript: (text, isFinal = true) => {
              this.lastDirectTranscript = text;
              const lineId = isFinal
                ? this.consumeActiveLineId('loopback')
                : this.ensureActiveLineId('loopback');
              this.callbacks.onTranscriptLine?.({
                id: lineId,
                speaker: 'interviewer',
                text,
                timestamp: Date.now(),
                isFinal,
              });
            },
            onOutputDelta: (text) => {
              if (!text) return;
              if (!this.activeDirectRequestId) {
                const reqId = `gemini-live-${this.directTurnSeq++}`;
                this.activeDirectRequestId = reqId;
                this.activeDirectStarted = true;
                this.callbacks.onDirectAnswerInit?.({
                  requestId: reqId,
                  prompt: this.lastDirectTranscript || 'Live voice prompt',
                  source: 'voice',
                  skillId: settings.activeSkill,
                });
                this.callbacks.onDirectAnswerDelta?.({
                  requestId: reqId,
                  kind: 'start',
                  provider: 'gemini',
                  model: settings.geminiLiveModel,
                });
              }
              this.callbacks.onDirectAnswerDelta?.({
                requestId: this.activeDirectRequestId,
                kind: 'chunk',
                provider: 'gemini',
                model: settings.geminiLiveModel,
                text,
              });
            },
            onOutputTurnComplete: () => {
              if (this.activeDirectRequestId && this.activeDirectStarted) {
                this.callbacks.onDirectAnswerDelta?.({
                  requestId: this.activeDirectRequestId,
                  kind: 'done',
                  provider: 'gemini',
                  model: settings.geminiLiveModel,
                });
              }
              this.activeDirectRequestId = null;
              this.activeDirectStarted = false;
              this.lastDirectTranscript = '';
            },
            onError: (msg) => {
              this.handleCaptureError(msg);
            },
          });

          await client.start();
          this.directQaClient = client;
        } else {
          // stt_then_router: one independent Gemini Live transcription stream per channel
          const channels = Array.from(this.activeChannels);
          const clientsToStart: Array<[AudioChannel, GeminiLiveClient]> = [];

          for (const channel of channels) {
            const speaker = speakerForChannel(channel);
            const client = this.createGeminiClientFn({
              apiKey,
              mode: 'stt_then_router',
              model: settings.geminiLiveModel,
              language: settings.whisperLanguage,
              vadSilenceMs: settings.vadSilenceMs,
              liveCaptions: settings.liveCaptions,
              onCaption: (text) => {
                if (!this.listening) return;
                const lineId = this.ensureActiveLineId(channel);
                this.callbacks.onTranscriptLine?.({
                  id: lineId,
                  speaker,
                  text,
                  timestamp: Date.now(),
                  isFinal: false,
                });
              },
              onFinalTurn: (text) => {
                const trimmed = text.trim();
                if (!trimmed) return;
                const lineId = this.consumeActiveLineId(channel);
                this.callbacks.onTranscriptLine?.({
                  id: lineId,
                  speaker,
                  text: trimmed,
                  timestamp: Date.now(),
                  isFinal: true,
                });
                this.callbacks.onCompletedUtterance?.({
                  speaker,
                  text: trimmed,
                });
              },
              onError: (msg) => {
                this.handleCaptureError(msg);
              },
            });
            clientsToStart.push([channel, client]);
          }

          await Promise.all(clientsToStart.map(([, client]) => client.start()));
          for (const [channel, client] of clientsToStart) {
            this.geminiClients.set(channel, client);
          }
        }
      } catch (err) {
        const msg = redactSensitiveTokens(
          err instanceof Error ? err.message : String(err),
        );
        this.cleanupAllResources(true);
        this.emitError(msg);
        return false;
      }
    } else if (settings.sttEngine === 'groq_whisper') {
      const apiKey = this.getApiKeyFn('groq');
      if (!apiKey?.trim()) {
        this.emitError(
          'Groq API key is not configured. Add your free Groq key in Settings -> Models.',
        );
        return false;
      }
      this.initDetectors(settings.vadSilenceMs);
    } else if (settings.sttEngine === 'local_whisper') {
      if (!settings.localWhisperUrl?.trim()) {
        this.emitError(
          'Local Whisper server URL is empty. Configure it in Settings -> Audio & Voice.',
        );
        return false;
      }
      this.initDetectors(settings.vadSilenceMs);
    }

    this.listening = true;
    this.callbacks.onListeningChanged?.(true);
    logInfo(
      'sttService',
      `Started STT (${settings.sttEngine}, source=${settings.audioSourceMode})`,
    );
    return true;
  }

  public async stop(
    options: { discardPending?: boolean } = {},
  ): Promise<void> {
    const discardPending = Boolean(options.discardPending);
    const wasListening = this.listening;
    this.listening = false;

    if (wasListening) {
      this.callbacks.onListeningChanged?.(false);
    }

    if (discardPending) {
      this.cleanupAllResources(true);
      logInfo('sttService', 'Stopped STT immediately (discarded pending buffers)');
      return;
    }

    // Flush trailing VAD speech on Whisper engines
    const settings = this.currentSettings;
    if (
      settings &&
      (settings.sttEngine === 'groq_whisper' ||
        settings.sttEngine === 'local_whisper')
    ) {
      for (const [channel, detector] of this.detectors.entries()) {
        const trailing = detector.drain();
        if (trailing && trailing.length > 0) {
          this.dispatchWhisperUtterance(channel, trailing, settings);
        }
      }
      if (this.pendingTranscriptions.size > 0) {
        await Promise.allSettled(Array.from(this.pendingTranscriptions));
      }
    }

    // Drain Gemini Live sessions (up to 3s for trailing transcript)
    const drainPromises: Promise<void>[] = [];
    for (const client of this.geminiClients.values()) {
      drainPromises.push(client.drain());
    }
    if (this.directQaClient) {
      drainPromises.push(this.directQaClient.drain());
    }
    if (drainPromises.length > 0) {
      await Promise.allSettled(drainPromises);
    }

    this.cleanupAllResources(false);
    logInfo('sttService', 'Stopped STT cleanly');
  }

  public pushAudio(payload: {
    source: AudioChannel;
    pcm16Base64: string;
  }): void {
    if (!this.listening || !this.currentSettings) {
      return;
    }
    if (!this.activeChannels.has(payload.source)) {
      return;
    }
    if (!payload.pcm16Base64) {
      return;
    }

    const settings = this.currentSettings;

    if (settings.sttEngine === 'gemini_live') {
      if (settings.geminiLiveMode === 'direct_qa') {
        this.directQaClient?.sendAudio(payload.pcm16Base64);
      } else {
        this.geminiClients.get(payload.source)?.sendAudio(payload.pcm16Base64);
      }
      return;
    }

    if (
      settings.sttEngine === 'groq_whisper' ||
      settings.sttEngine === 'local_whisper'
    ) {
      const detector = this.detectors.get(payload.source);
      if (!detector) {
        return;
      }
      const pcm16 = decodeBase64Pcm16(payload.pcm16Base64);
      if (pcm16.length === 0) {
        return;
      }
      const utterances = detector.pushPcm16(pcm16);
      for (const utterance of utterances) {
        this.dispatchWhisperUtterance(payload.source, utterance, settings);
      }
    }
  }

  public sendDirectText(text: string): boolean {
    if (!this.isDirectQaActive() || !this.directQaClient) {
      return false;
    }
    const trimmed = text.trim();
    if (!trimmed) {
      return false;
    }
    this.lastDirectTranscript = trimmed;
    this.directQaClient.sendText(trimmed);
    return true;
  }

  public sendDirectImage(jpegBase64: string): boolean {
    if (!this.isDirectQaActive() || !this.directQaClient || !jpegBase64) {
      return false;
    }
    this.directQaClient.sendImage(jpegBase64);
    return true;
  }

  public handleCaptureError(message: string): void {
    const clean = redactSensitiveTokens(message || 'Audio capture error');
    logError('sttService', clean);
    const wasListening = this.listening;
    this.listening = false;
    this.cleanupAllResources(true);
    if (wasListening) {
      this.callbacks.onListeningChanged?.(false);
    }
    this.callbacks.onError?.(clean);
  }

  private initDetectors(vadSilenceMs: number): void {
    this.detectors.clear();
    for (const channel of this.activeChannels) {
      this.detectors.set(channel, new TurnDetector({ vadSilenceMs }));
    }
  }

  private dispatchWhisperUtterance(
    channel: AudioChannel,
    pcm16: Int16Array,
    settings: AppSettings,
  ): void {
    const controller = new AbortController();
    this.activeHttpControllers.add(controller);

    const url =
      settings.sttEngine === 'groq_whisper'
        ? DEFAULT_GROQ_WHISPER_URL
        : settings.localWhisperUrl;
    const apiKey =
      settings.sttEngine === 'groq_whisper'
        ? (this.getApiKeyFn('groq') ?? undefined)
        : undefined;
    const model =
      settings.sttEngine === 'groq_whisper'
        ? DEFAULT_GROQ_WHISPER_MODEL
        : undefined;

    const task = (async () => {
      try {
        const text = await this.transcribeWhisperFn({
          pcm16,
          url,
          apiKey,
          model,
          language: settings.whisperLanguage,
          signal: controller.signal,
        });

        if (controller.signal.aborted || !text) {
          return;
        }

        const speaker = speakerForChannel(channel);
        const lineId = this.consumeActiveLineId(channel);

        this.callbacks.onTranscriptLine?.({
          id: lineId,
          speaker,
          text,
          timestamp: Date.now(),
          isFinal: true,
        });
        this.callbacks.onCompletedUtterance?.({
          speaker,
          text,
        });
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }
        const msg = redactSensitiveTokens(
          err instanceof Error ? err.message : String(err),
        );
        logWarn('sttService', `Whisper transcription failed (${channel}): ${msg}`);
        this.callbacks.onError?.(msg);
      } finally {
        this.activeHttpControllers.delete(controller);
      }
    })();

    this.pendingTranscriptions.add(task);
    void task.finally(() => {
      this.pendingTranscriptions.delete(task);
    });
  }

  private ensureActiveLineId(channel: AudioChannel): string {
    const existing = this.activeLineIds.get(channel);
    if (existing) {
      return existing;
    }
    const created = `stt-${channel}-${this.lineSeq++}`;
    this.activeLineIds.set(channel, created);
    return created;
  }

  private consumeActiveLineId(channel: AudioChannel): string {
    const existing = this.activeLineIds.get(channel);
    this.activeLineIds.delete(channel);
    return existing ?? `stt-${channel}-${this.lineSeq++}`;
  }

  private emitError(message: string): void {
    const clean = redactSensitiveTokens(message);
    logError('sttService', clean);
    this.callbacks.onListeningChanged?.(false);
    this.callbacks.onError?.(clean);
  }

  private cleanupAllResources(abortActive: boolean): void {
    if (abortActive) {
      for (const controller of this.activeHttpControllers) {
        controller.abort();
      }
      this.activeHttpControllers.clear();

      for (const client of this.geminiClients.values()) {
        client.abort();
      }
      this.directQaClient?.abort();
    }

    for (const detector of this.detectors.values()) {
      detector.reset();
    }

    this.detectors.clear();
    this.geminiClients.clear();
    this.directQaClient = null;
    this.activeLineIds.clear();
    this.activeDirectRequestId = null;
    this.activeDirectStarted = false;
    this.lastDirectTranscript = '';
  }
}
