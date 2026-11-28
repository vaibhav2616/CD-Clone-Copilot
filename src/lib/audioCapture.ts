import type { AudioSourceMode } from '@shared/types';

export const TARGET_SAMPLE_RATE = 16000;
export const CHUNK_SAMPLES_16K = 1600; // 100ms at 16kHz

export interface RendererAudioCaptureCallbacks {
  onAudioChunk: (payload: {
    source: 'mic' | 'loopback';
    pcm16Base64: string;
  }) => void;
  onError?: (message: string) => void;
}

interface CaptureChannelState {
  source: 'mic' | 'loopback';
  stream: MediaStream;
  audioContext: AudioContext;
  sourceNode: MediaStreamAudioSourceNode;
  processorNode: ScriptProcessorNode;
  muteGain: GainNode;
  pendingSamples: number[];
}

/**
 * Resamples mono Float32 audio from `sourceSampleRate` to 16kHz Int16 PCM using linear interpolation.
 */
export function resampleTo16kPcm16(
  input: Float32Array,
  sourceSampleRate: number,
): Int16Array {
  if (input.length === 0 || !Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
    return new Int16Array(0);
  }

  if (sourceSampleRate === TARGET_SAMPLE_RATE) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const clamped = Math.max(-1, Math.min(1, input[i]));
      out[i] = Math.max(-32768, Math.min(32767, Math.round(clamped * 32767)));
    }
    return out;
  }

  const ratio = sourceSampleRate / TARGET_SAMPLE_RATE;
  const outputLength = Math.floor(input.length / ratio);
  if (outputLength <= 0) {
    return new Int16Array(0);
  }

  const out = new Int16Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = input[idx];
    const s1 = idx + 1 < input.length ? input[idx + 1] : s0;
    const interpolated = s0 + frac * (s1 - s0);
    const clamped = Math.max(-1, Math.min(1, interpolated));
    out[i] = Math.max(-32768, Math.min(32767, Math.round(clamped * 32767)));
  }

  return out;
}

/**
 * Encodes an Int16Array (little-endian PCM16) to a Base64 string in the browser renderer.
 */
export function int16ToBase64(pcm16: Int16Array): string {
  if (pcm16.length === 0) {
    return '';
  }
  const bytes = new Uint8Array(
    pcm16.buffer,
    pcm16.byteOffset,
    pcm16.byteLength,
  );
  let binary = '';
  const sliceSize = 0x8000;
  for (let i = 0; i < bytes.length; i += sliceSize) {
    const chunk = bytes.subarray(i, Math.min(i + sliceSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function formatCaptureError(
  source: 'mic' | 'loopback',
  err: unknown,
): string {
  const raw = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : '';

  if (name === 'NotAllowedError' || raw.toLowerCase().includes('permission')) {
    return source === 'loopback'
      ? 'System audio loopback permission was denied.'
      : 'Microphone permission was denied. Check Windows Privacy settings.';
  }
  if (name === 'NotFoundError' || raw.toLowerCase().includes('not found')) {
    return source === 'loopback'
      ? 'No system audio loopback device was found.'
      : 'No microphone input device was found.';
  }
  return source === 'loopback'
    ? `System audio capture failed: ${raw}`
    : `Microphone capture failed: ${raw}`;
}

/**
 * Sole renderer-side WebAudio capture owner (instantiated only by `CommandPill`).
 * Captures system loopback (`getDisplayMedia`, dropping video tracks immediately) and/or mic
 * (`getUserMedia`), downsamples to 16kHz mono PCM16 (~100ms chunks), and cleans up tracks on stop.
 */
export class RendererAudioCapture {
  private channels: CaptureChannelState[] = [];
  private capturing = false;

  public isCapturing(): boolean {
    return this.capturing;
  }

  public async start(
    mode: AudioSourceMode,
    callbacks: RendererAudioCaptureCallbacks,
  ): Promise<void> {
    await this.stop();

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices
    ) {
      const msg = 'MediaDevices API is unavailable in this environment.';
      callbacks.onError?.(msg);
      throw new Error(msg);
    }

    const needLoopback = mode === 'dual' || mode === 'loopback';
    const needMic = mode === 'dual' || mode === 'mic';

    try {
      if (needLoopback) {
        const loopbackStream = await this.acquireLoopbackStream();
        this.attachStream('loopback', loopbackStream, callbacks);
      }
      if (needMic) {
        const micStream = await this.acquireMicStream();
        this.attachStream('mic', micStream, callbacks);
      }
      this.capturing = true;
    } catch (err) {
      await this.stop();
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Failed to initialize audio capture.';
      callbacks.onError?.(message);
      throw err instanceof Error ? err : new Error(message);
    }
  }

  public async stop(): Promise<void> {
    this.capturing = false;
    const active = this.channels;
    this.channels = [];

    for (const ch of active) {
      try {
        ch.processorNode.onaudioprocess = null;
        ch.processorNode.disconnect();
      } catch {
        // ignore
      }
      try {
        ch.sourceNode.disconnect();
      } catch {
        // ignore
      }
      try {
        ch.muteGain.disconnect();
      } catch {
        // ignore
      }
      for (const track of ch.stream.getTracks()) {
        try {
          track.onended = null;
          track.stop();
        } catch {
          // ignore
        }
      }
      try {
        await ch.audioContext.close();
      } catch {
        // ignore
      }
      ch.pendingSamples.length = 0;
    }
  }

  private async acquireLoopbackStream(): Promise<MediaStream> {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });

      // Immediately stop video tracks so zero video capture overhead remains.
      for (const videoTrack of stream.getVideoTracks()) {
        try {
          videoTrack.stop();
          stream.removeTrack(videoTrack);
        } catch {
          // ignore
        }
      }

      if (stream.getAudioTracks().length === 0) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        throw new Error(
          'System audio loopback was unavailable (no audio track returned).',
        );
      }

      return stream;
    } catch (err) {
      throw new Error(formatCaptureError('loopback', err));
    }
  }

  private async acquireMicStream(): Promise<MediaStream> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      if (stream.getAudioTracks().length === 0) {
        throw new Error('No microphone audio track returned.');
      }

      return stream;
    } catch (err) {
      throw new Error(formatCaptureError('mic', err));
    }
  }

  private attachStream(
    source: 'mic' | 'loopback',
    stream: MediaStream,
    callbacks: RendererAudioCaptureCallbacks,
  ): void {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;

    if (!AudioCtx) {
      throw new Error('AudioContext is unavailable in this renderer.');
    }

    const audioContext = new AudioCtx();
    if (audioContext.state === 'suspended') {
      void audioContext.resume().catch(() => {});
    }

    const sourceNode = audioContext.createMediaStreamSource(stream);
    const processorNode = audioContext.createScriptProcessor(4096, 1, 1);
    const muteGain = audioContext.createGain();
    muteGain.gain.value = 0;

    const state: CaptureChannelState = {
      source,
      stream,
      audioContext,
      sourceNode,
      processorNode,
      muteGain,
      pendingSamples: [],
    };

    for (const track of stream.getAudioTracks()) {
      track.onended = () => {
        if (this.capturing) {
          callbacks.onError?.(
            source === 'loopback'
              ? 'System loopback audio stream ended unexpectedly.'
              : 'Microphone audio stream ended unexpectedly.',
          );
        }
      };
    }

    processorNode.onaudioprocess = (event) => {
      if (!this.capturing) {
        return;
      }
      const inputData = event.inputBuffer.getChannelData(0);
      const resampled = resampleTo16kPcm16(inputData, audioContext.sampleRate);
      if (resampled.length === 0) {
        return;
      }

      for (let i = 0; i < resampled.length; i++) {
        state.pendingSamples.push(resampled[i]);
      }

      while (state.pendingSamples.length >= CHUNK_SAMPLES_16K) {
        const chunkArr = state.pendingSamples.splice(0, CHUNK_SAMPLES_16K);
        const chunk = Int16Array.from(chunkArr);
        const pcm16Base64 = int16ToBase64(chunk);
        if (pcm16Base64) {
          callbacks.onAudioChunk({ source, pcm16Base64 });
        }
      }
    };

    sourceNode.connect(processorNode);
    processorNode.connect(muteGain);
    muteGain.connect(audioContext.destination);

    this.channels.push(state);
  }
}
