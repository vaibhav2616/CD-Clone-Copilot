export const DEFAULT_SAMPLE_RATE = 16000;
export const DEFAULT_PRE_ROLL_MS = 300;
export const DEFAULT_VAD_SILENCE_MS = 1500;
export const DEFAULT_MAX_UTTERANCE_MS = 25000;
export const DEFAULT_MIN_SPEECH_MS = 100;
export const DEFAULT_RMS_THRESHOLD = 0.014;

const WHISPER_HALLUCINATION_PHRASES = new Set<string>([
  'thank you.',
  'thank you',
  'thanks for watching.',
  'thanks for watching',
  'thank you for watching.',
  'thank you for watching',
  'please subscribe',
  'please subscribe.',
  'bye.',
  'bye',
  'you',
  '.',
  '...',
  'subtitles by the amara.org community',
  '[blank_audio]',
  '(music)',
  '[music]',
  '[silence]',
]);

export interface TurnDetectorOptions {
  sampleRate?: number;
  preRollMs?: number;
  vadSilenceMs?: number;
  maxUtteranceMs?: number;
  minSpeechMs?: number;
  rmsThreshold?: number;
}

/**
 * Computes root-mean-square energy normalized to [0, 1].
 */
export function computeRms(samples: Int16Array | Float32Array): number {
  if (samples.length === 0) {
    return 0;
  }

  let sumSquares = 0;
  if (samples instanceof Int16Array) {
    for (let i = 0; i < samples.length; i++) {
      const normalized = samples[i] / 32768;
      sumSquares += normalized * normalized;
    }
  } else {
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      sumSquares += sample * sample;
    }
  }

  return Math.sqrt(sumSquares / samples.length);
}

/**
 * Filters empty strings and common Whisper silence hallucination phrases.
 */
export function isWhisperHallucination(transcript: string): boolean {
  const trimmed = transcript.trim();
  if (!trimmed) {
    return true;
  }
  return WHISPER_HALLUCINATION_PHRASES.has(trimmed.toLowerCase());
}

/**
 * Acoustic RMS VAD + pre-roll ring buffer + silence hangover + max-utterance cap
 * with explicit `drain()` for flushing trailing speech on stop.
 */
export class TurnDetector {
  public readonly sampleRate: number;
  private readonly preRollCapacity: number;
  private readonly maxUtteranceSamples: number;
  private readonly minSpeechSamples: number;
  private readonly frameSamples: number;
  private readonly rmsThreshold: number;
  private vadSilenceMs: number;

  private speaking = false;
  private silenceAccumMs = 0;
  private activeSpeechSamples = 0;

  private readonly preRollRing: Int16Array;
  private preRollWriteIdx = 0;
  private preRollCount = 0;

  private activeChunks: Int16Array[] = [];
  private activeSampleCount = 0;

  constructor(options: TurnDetectorOptions = {}) {
    this.sampleRate = Math.max(8000, Math.round(options.sampleRate ?? DEFAULT_SAMPLE_RATE));
    const preRollMs = Math.max(0, options.preRollMs ?? DEFAULT_PRE_ROLL_MS);
    const maxUtteranceMs = Math.max(1000, options.maxUtteranceMs ?? DEFAULT_MAX_UTTERANCE_MS);
    const minSpeechMs = Math.max(0, options.minSpeechMs ?? DEFAULT_MIN_SPEECH_MS);

    this.vadSilenceMs = this.clampSilenceMs(options.vadSilenceMs ?? DEFAULT_VAD_SILENCE_MS);
    this.preRollCapacity = Math.round((this.sampleRate * preRollMs) / 1000);
    this.maxUtteranceSamples = Math.round((this.sampleRate * maxUtteranceMs) / 1000);
    this.minSpeechSamples = Math.round((this.sampleRate * minSpeechMs) / 1000);
    // Evaluate RMS in ~50ms sub-frames so both streaming chunks and larger batches
    // track hangover and max-utterance boundaries accurately.
    this.frameSamples = Math.max(160, Math.round((this.sampleRate * 50) / 1000));
    this.rmsThreshold = options.rmsThreshold ?? DEFAULT_RMS_THRESHOLD;

    this.preRollRing = new Int16Array(Math.max(1, this.preRollCapacity));
  }

  public isSpeaking(): boolean {
    return this.speaking;
  }

  public getVadSilenceMs(): number {
    return this.vadSilenceMs;
  }

  public setVadSilenceMs(ms: number): void {
    this.vadSilenceMs = this.clampSilenceMs(ms);
  }

  /**
   * Pushes 16kHz mono PCM16 samples and returns any completed utterances.
   */
  public pushPcm16(pcm16: Int16Array): Int16Array[] {
    if (pcm16.length === 0) {
      return [];
    }

    const completed: Int16Array[] = [];
    let offset = 0;

    while (offset < pcm16.length) {
      const end = Math.min(offset + this.frameSamples, pcm16.length);
      const frame = pcm16.subarray(offset, end);
      offset = end;

      const rms = computeRms(frame);
      const isVoice = rms >= this.rmsThreshold;
      const frameMs = (frame.length * 1000) / this.sampleRate;

      if (!this.speaking) {
        if (isVoice) {
          this.speaking = true;
          this.silenceAccumMs = 0;
          this.activeSpeechSamples = frame.length;
          this.activeChunks = [];
          this.activeSampleCount = 0;

          const preRoll = this.drainPreRoll();
          if (preRoll.length > 0) {
            this.activeChunks.push(preRoll);
            this.activeSampleCount += preRoll.length;
          }

          this.appendActiveFrame(frame);

          if (this.activeSampleCount >= this.maxUtteranceSamples) {
            const finalized = this.finalizeUtterance(true);
            if (finalized) {
              completed.push(finalized);
            }
          }
        } else {
          this.pushPreRoll(frame);
        }
        continue;
      }

      this.appendActiveFrame(frame);

      if (isVoice) {
        this.silenceAccumMs = 0;
        this.activeSpeechSamples += frame.length;
      } else {
        this.silenceAccumMs += frameMs;
      }

      if (this.activeSampleCount >= this.maxUtteranceSamples) {
        const finalized = this.finalizeUtterance(true);
        if (finalized) {
          completed.push(finalized);
        }
      } else if (this.silenceAccumMs >= this.vadSilenceMs) {
        const finalized = this.finalizeUtterance(false);
        if (finalized) {
          completed.push(finalized);
        }
      }
    }

    return completed;
  }

  /**
   * Flushes any trailing active speech when stopping capture so sentence tails are not dropped.
   */
  public drain(): Int16Array | null {
    if (!this.speaking || this.activeSampleCount === 0) {
      this.reset();
      return null;
    }
    return this.finalizeUtterance(true);
  }

  /**
   * Discards all pending VAD and pre-roll buffers without emitting an utterance (used on Panic Wipe).
   */
  public reset(): void {
    this.speaking = false;
    this.silenceAccumMs = 0;
    this.activeSpeechSamples = 0;
    this.activeChunks = [];
    this.activeSampleCount = 0;
    this.preRollWriteIdx = 0;
    this.preRollCount = 0;
  }

  private clampSilenceMs(ms: number): number {
    if (!Number.isFinite(ms)) {
      return DEFAULT_VAD_SILENCE_MS;
    }
    return Math.max(300, Math.min(10000, Math.round(ms)));
  }

  private pushPreRoll(frame: Int16Array): void {
    if (this.preRollCapacity <= 0) {
      return;
    }
    for (let i = 0; i < frame.length; i++) {
      this.preRollRing[this.preRollWriteIdx] = frame[i];
      this.preRollWriteIdx = (this.preRollWriteIdx + 1) % this.preRollCapacity;
      if (this.preRollCount < this.preRollCapacity) {
        this.preRollCount++;
      }
    }
  }

  private drainPreRoll(): Int16Array {
    if (this.preRollCount === 0 || this.preRollCapacity <= 0) {
      return new Int16Array(0);
    }
    const out = new Int16Array(this.preRollCount);
    const startIdx =
      (this.preRollWriteIdx - this.preRollCount + this.preRollCapacity) %
      this.preRollCapacity;
    for (let i = 0; i < this.preRollCount; i++) {
      out[i] = this.preRollRing[(startIdx + i) % this.preRollCapacity];
    }
    this.preRollWriteIdx = 0;
    this.preRollCount = 0;
    return out;
  }

  private appendActiveFrame(frame: Int16Array): void {
    // Copy view into a standalone chunk so caller-owned buffers can be reused safely.
    this.activeChunks.push(new Int16Array(frame));
    this.activeSampleCount += frame.length;
  }

  private finalizeUtterance(forceKeepShort: boolean): Int16Array | null {
    const chunks = this.activeChunks;
    const totalSamples = this.activeSampleCount;
    const speechSamples = this.activeSpeechSamples;

    this.speaking = false;
    this.silenceAccumMs = 0;
    this.activeSpeechSamples = 0;
    this.activeChunks = [];
    this.activeSampleCount = 0;
    this.preRollWriteIdx = 0;
    this.preRollCount = 0;

    if (totalSamples === 0) {
      return null;
    }
    if (!forceKeepShort && speechSamples < this.minSpeechSamples) {
      return null;
    }

    const merged = new Int16Array(totalSamples);
    let writeOffset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, writeOffset);
      writeOffset += chunk.length;
    }
    return merged;
  }
}
