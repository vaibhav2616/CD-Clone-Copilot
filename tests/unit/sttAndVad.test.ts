// @vitest-environment node
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildGeminiLiveSetupPayload,
  computeTurnSilenceMs,
  GeminiLiveClient,
  type GeminiLiveSocketLike,
  parseGeminiLiveServerMessage,
  TurnAssembler,
} from '../../electron/stt/geminiLive';
import {
  computeRms,
  isWhisperHallucination,
  TurnDetector,
} from '../../electron/stt/vad';
import {
  encodeWav16kMono,
  transcribeWhisperHttp,
} from '../../electron/stt/whisperHttp';
import { int16ToBase64, resampleTo16kPcm16 } from '@/lib/audioCapture';

function makeTonePcm16(sampleCount: number, amplitude = 8000): Int16Array {
  const out = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = i % 2 === 0 ? amplitude : -amplitude;
  }
  return out;
}

function makeSilencePcm16(sampleCount: number): Int16Array {
  return new Int16Array(sampleCount);
}

class MockLiveSocket extends EventEmitter implements GeminiLiveSocketLike {
  public readyState = 1; // WebSocket.OPEN
  public sentMessages: string[] = [];
  public closed = false;

  send(data: string): void {
    this.sentMessages.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.emit('close', 1000, Buffer.from(''));
  }
}

let mockServer: http.Server | null = null;

afterEach(async () => {
  if (mockServer) {
    await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
    mockServer = null;
  }
});

describe('VAD & TurnDetector', () => {
  it('computes RMS accurately and detects speech start, hangover completion, drain(), and reset()', () => {
    expect(computeRms(new Int16Array(0))).toBe(0);
    expect(computeRms(makeSilencePcm16(800))).toBe(0);

    const loud = makeTonePcm16(800, 16384);
    expect(computeRms(loud)).toBeCloseTo(0.5, 2);

    const floatLoud = new Float32Array([0.5, -0.5, 0.5, -0.5]);
    expect(computeRms(floatLoud)).toBeCloseTo(0.5, 4);

    // 16kHz -> 800 samples = 50ms per sub-frame
    const detector = new TurnDetector({
      sampleRate: 16000,
      preRollMs: 100,
      vadSilenceMs: 400,
      minSpeechMs: 100,
      rmsThreshold: 0.014,
    });

    // Feed pre-roll silence + 200ms speech
    expect(detector.pushPcm16(makeSilencePcm16(1600))).toEqual([]);
    expect(detector.pushPcm16(makeTonePcm16(3200, 6000))).toEqual([]);
    expect(detector.isSpeaking()).toBe(true);

    // 250ms silence (< 400ms hangover) does not finish utterance yet
    expect(detector.pushPcm16(makeSilencePcm16(4000))).toEqual([]);
    expect(detector.isSpeaking()).toBe(true);

    // Another 200ms silence crosses 400ms hangover -> emits utterance including pre-roll
    const completed = detector.pushPcm16(makeSilencePcm16(3200));
    expect(completed).toHaveLength(1);
    expect(completed[0].length).toBeGreaterThanOrEqual(3200);
    expect(detector.isSpeaking()).toBe(false);

    // drain() flushes trailing speech on stop
    detector.pushPcm16(makeTonePcm16(1600, 6000));
    expect(detector.isSpeaking()).toBe(true);
    const drained = detector.drain();
    expect(drained).not.toBeNull();
    expect(drained!.length).toBeGreaterThanOrEqual(1600);
    expect(detector.isSpeaking()).toBe(false);

    // reset() discards active speech without emitting
    detector.pushPcm16(makeTonePcm16(1600, 6000));
    expect(detector.isSpeaking()).toBe(true);
    detector.reset();
    expect(detector.isSpeaking()).toBe(false);
    expect(detector.drain()).toBeNull();

    expect(isWhisperHallucination('Thank you.')).toBe(true);
    expect(isWhisperHallucination('Tell me about your architecture')).toBe(false);
  });
});

describe('encodeWav16kMono & transcribeWhisperHttp', () => {
  it('encodes a valid 44-byte RIFF/WAVE 16kHz mono PCM16 header and payload', () => {
    const samples = new Int16Array([100, -200, 300, -400]);
    const wav = encodeWav16kMono(samples);

    expect(wav.length).toBe(44 + samples.length * 2);
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.readUInt32LE(4)).toBe(36 + samples.length * 2);
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.subarray(12, 16).toString('ascii')).toBe('fmt ');
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(16000); // 16kHz
    expect(wav.readUInt16LE(34)).toBe(16); // 16-bit
    expect(wav.subarray(36, 40).toString('ascii')).toBe('data');
    expect(wav.readUInt32LE(40)).toBe(samples.length * 2);
    expect(wav.readInt16LE(44)).toBe(100);
    expect(wav.readInt16LE(46)).toBe(-200);
  });

  it('sends valid multipart payloads to both /v1/audio/transcriptions and /inference on local HTTP server', async () => {
    const requests: Array<{
      url: string;
      headers: http.IncomingHttpHeaders;
      bodyText: string;
    }> = [];

    mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.from(c)));
      req.on('end', () => {
        const bodyBuf = Buffer.concat(chunks);
        requests.push({
          url: req.url ?? '/',
          headers: req.headers,
          bodyText: bodyBuf.toString('latin1'),
        });

        if (req.url === '/html') {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<html>login</html>');
          return;
        }
        if (req.url === '/hallucination') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ text: 'Thank you for watching.' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            text:
              req.url === '/v1/audio/transcriptions'
                ? 'Groq cloud transcript'
                : 'Local whisper transcript',
          }),
        );
      });
    });

    await new Promise<void>((resolve) => {
      mockServer!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = mockServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;
    const pcm16 = makeTonePcm16(1600, 5000);

    // 1. OpenAI/Groq format: /v1/audio/transcriptions
    const groqText = await transcribeWhisperHttp({
      pcm16,
      url: `${base}/v1/audio/transcriptions`,
      apiKey: 'gsk_whisper_test',
      model: 'whisper-large-v3-turbo',
      language: 'en',
    });
    expect(groqText).toBe('Groq cloud transcript');
    expect(requests[0].headers.authorization).toBe('Bearer gsk_whisper_test');
    expect(requests[0].headers['content-type']).toContain('multipart/form-data');
    expect(requests[0].bodyText).toContain('name="file"');
    expect(requests[0].bodyText).toContain('RIFF');
    expect(requests[0].bodyText).toContain('name="model"');
    expect(requests[0].bodyText).toContain('whisper-large-v3-turbo');
    expect(requests[0].bodyText).toContain('name="response_format"');
    expect(requests[0].bodyText).toContain('name="language"');
    expect(requests[0].bodyText).not.toContain('name="temperature"');

    // 2. whisper.cpp format: /inference
    const localText = await transcribeWhisperHttp({
      pcm16,
      url: `${base}/inference`,
      language: 'en',
    });
    expect(localText).toBe('Local whisper transcript');
    expect(requests[1].headers.authorization).toBeUndefined();
    expect(requests[1].bodyText).toContain('name="file"');
    expect(requests[1].bodyText).toContain('RIFF');
    expect(requests[1].bodyText).toContain('name="response_format"');
    expect(requests[1].bodyText).toContain('name="temperature"');
    expect(requests[1].bodyText).toContain('0.0');
    expect(requests[1].bodyText).toContain('name="language"');
    expect(requests[1].bodyText).not.toContain('name="model"');

    // 3. Hallucination filtering & HTML rejection
    const hallucinated = await transcribeWhisperHttp({
      pcm16,
      url: `${base}/hallucination`,
    });
    expect(hallucinated).toBe('');

    await expect(
      transcribeWhisperHttp({ pcm16, url: `${base}/html` }),
    ).rejects.toThrow(/HTML/i);
  });
});

describe('GeminiLive setup, TurnAssembler & audioCapture resampling', () => {
  it('builds setup payloads for stt_then_router vs direct_qa (with Google Search) and uses x-goog-api-key header', async () => {
    const sttSetup = buildGeminiLiveSetupPayload({
      mode: 'stt_then_router',
      model: 'gemini-3.5-transcribe-live',
      language: 'en',
    });
    expect(sttSetup.setup.model).toBe('models/gemini-3.5-transcribe-live');
    expect(sttSetup.setup.generationConfig.responseModalities).toEqual(['TEXT']);
    expect(sttSetup.setup.inputAudioTranscription).toEqual({
      languageCodes: ['en-US', 'en-GB', 'en-IN'],
    });
    expect(sttSetup.setup.tools).toBeUndefined();

    const directSetup = buildGeminiLiveSetupPayload({
      mode: 'direct_qa',
      model: 'gemini-3.1-flash-live-preview',
      language: 'en',
      systemPrompt: 'Coach concisely.',
      googleSearchEnabled: true,
      enableSpeakerDiarization: true,
    });
    expect(directSetup.setup.model).toBe('models/gemini-3.1-flash-live-preview');
    expect(directSetup.setup.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(directSetup.setup.systemInstruction).toEqual({
      parts: [{ text: 'Coach concisely.' }],
    });
    expect(directSetup.setup.tools).toEqual([{ googleSearch: {} }]);
    expect(directSetup.setup.inputAudioTranscription.enableSpeakerDiarization).toBe(true);

    // Verify GeminiLiveClient passes x-goog-api-key header (never query string) and sends audioStreamEnd on drain()
    let seenEndpoint = '';
    let seenHeaders: Record<string, string> = {};
    let createdSocket: MockLiveSocket | null = null;
    const finalTurns: string[] = [];

    const client = new GeminiLiveClient({
      apiKey: 'AIzaLiveHeaderKey',
      mode: 'stt_then_router',
      vadSilenceMs: 1200,
      onFinalTurn: (t) => finalTurns.push(t),
      webSocketFactory: (endpoint, headers) => {
        seenEndpoint = endpoint;
        seenHeaders = headers;
        createdSocket = new MockLiveSocket();
        queueMicrotask(() => {
          createdSocket!.emit('open');
          queueMicrotask(() => {
            createdSocket!.emit('message', JSON.stringify({ setupComplete: {} }));
          });
        });
        return createdSocket;
      },
    });

    await client.start();
    expect(seenEndpoint).not.toContain('key=');
    expect(seenHeaders['x-goog-api-key']).toBe('AIzaLiveHeaderKey');
    expect(client.isConnected()).toBe(true);

    createdSocket!.emit(
      'message',
      JSON.stringify({
        serverContent: {
          interimInputTranscription: { text: 'Explain quicksort' },
        },
      }),
    );

    const drainPromise = client.drain();
    // Simulate server returning final transcription after audioStreamEnd
    queueMicrotask(() => {
      createdSocket!.emit(
        'message',
        JSON.stringify({
          serverContent: {
            inputTranscription: { text: 'Explain quicksort complexity' },
          },
        }),
      );
    });
    await drainPromise;

    expect(
      createdSocket!.sentMessages.some((m) => m.includes('"audioStreamEnd":true')),
    ).toBe(true);
    expect(finalTurns).toEqual(['Explain quicksort complexity']);
  });

  it('skips thought parts inside Gemini Live modelTurn.parts', () => {
    const parsed = parseGeminiLiveServerMessage(
      JSON.stringify({
        serverContent: {
          modelTurn: {
            parts: [
              { thought: true, text: 'Internal reasoning should never leak.' },
              { text: 'Use a hash map for O(n) lookup.' },
            ],
          },
        },
      }),
    );
    expect(parsed?.outputTextDelta).toBe('Use a hash map for O(n) lookup.');
  });

  it('distinguishes interim vs final input transcripts in direct_qa mode', async () => {
    const seen: Array<{ text: string; isFinal: boolean }> = [];
    let createdSocket: MockLiveSocket | null = null;
    const client = new GeminiLiveClient({
      apiKey: 'AIzaLiveHeaderKey',
      mode: 'direct_qa',
      onInputTranscript: (text, isFinal = true) => seen.push({ text, isFinal }),
      webSocketFactory: () => {
        createdSocket = new MockLiveSocket();
        queueMicrotask(() => {
          createdSocket!.emit('open');
          queueMicrotask(() => {
            createdSocket!.emit('message', JSON.stringify({ setupComplete: {} }));
          });
        });
        return createdSocket;
      },
    });
    await client.start();
    createdSocket!.emit(
      'message',
      JSON.stringify({
        serverContent: { interimInputTranscription: { text: 'What is' } },
      }),
    );
    createdSocket!.emit(
      'message',
      JSON.stringify({
        serverContent: { inputTranscription: { text: 'What is Raft?' } },
      }),
    );
    expect(seen).toEqual([
      { text: 'What is', isFinal: false },
      { text: 'What is Raft?', isFinal: true },
    ]);
    client.abort();
  });

  it('coalesces interim and final chunks in TurnAssembler and flushes after silence deadline', () => {
    expect(computeTurnSilenceMs(1500)).toBe(900);
    expect(computeTurnSilenceMs(400)).toBe(250);

    const assembler = TurnAssembler.fromVadSilenceMs(1500); // 900ms silence window
    expect(assembler.onInterim('Hello')).toBe('Hello');
    expect(assembler.onFinal('Hello world', 1000)).toBe('Hello world');
    expect(assembler.poll(1800)).toBeNull();
    expect(assembler.poll(1900)).toBe('Hello world');
    expect(assembler.isEmpty()).toBe(true);

    assembler.onInterim('Trailing thought');
    expect(assembler.flush()).toBe('Trailing thought');
    expect(assembler.flush()).toBeNull();
  });

  it('resamples 48kHz Float32 audio to 16kHz Int16 PCM and encodes to Base64', () => {
    // 48kHz for 100ms = 4800 samples -> resampled to 16kHz = 1600 samples
    const input48k = new Float32Array(4800).fill(0.5);
    const pcm16 = resampleTo16kPcm16(input48k, 48000);
    expect(pcm16.length).toBe(1600);
    expect(pcm16[0]).toBeGreaterThan(16000);

    const b64 = int16ToBase64(pcm16);
    const decoded = Buffer.from(b64, 'base64');
    expect(decoded.byteLength).toBe(3200);
    expect(decoded.readInt16LE(0)).toBe(pcm16[0]);
  });
});
