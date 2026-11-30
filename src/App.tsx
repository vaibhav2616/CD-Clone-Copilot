import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnswerEntry,
  AnswerInitPayload,
  AppBootstrapPayload,
  HudWindowLabel,
  SettingsTabId,
  StreamDelta,
  TranscriptLine,
  TyperStatusPayload,
} from '@shared/types';
import { createFallbackBootstrap, ipcClient } from '@/lib/ipcClient';
import { AnswerDeck } from '@/windows/AnswerDeck';
import { CommandPill } from '@/windows/CommandPill';
import { OnboardingWizard } from '@/windows/OnboardingWizard';
import { SettingsModal } from '@/windows/SettingsModal';
import { SnipperOverlay } from '@/windows/SnipperOverlay';

function parseSurfaceFromLocation(): {
  surface: HudWindowLabel;
  displayId?: number;
} {
  if (typeof window === 'undefined') {
    return { surface: 'pill' };
  }
  const params = new URLSearchParams(window.location.search);
  const rawSurface = params.get('surface');
  const surface: HudWindowLabel =
    rawSurface === 'answer' ||
    rawSurface === 'snipper' ||
    rawSurface === 'settings' ||
    rawSurface === 'pill'
      ? rawSurface
      : 'pill';

  const rawDisplayId = params.get('displayId');
  const parsedDisplayId = rawDisplayId !== null ? Number(rawDisplayId) : NaN;
  return {
    surface,
    displayId: Number.isFinite(parsedDisplayId) ? parsedDisplayId : undefined,
  };
}

function applyAnswerInit(
  prev: AppBootstrapPayload,
  payload: AnswerInitPayload,
): AppBootstrapPayload {
  const targetSessionId = payload.sessionId || prev.activeChatId;
  const sessions = prev.chats.map((session) => {
    if (session.id !== targetSessionId) return session;
    const existingIdx = session.entries.findIndex((e) => e.id === payload.requestId);
    if (existingIdx >= 0) {
      const updatedEntries = [...session.entries];
      const existing = updatedEntries[existingIdx];
      updatedEntries[existingIdx] = {
        ...existing,
        prompt: payload.prompt,
        question: payload.prompt,
        source: payload.source,
        skillId: payload.skillId,
        ocrElapsedMs: payload.ocrElapsedMs ?? existing.ocrElapsedMs,
        screenText: payload.screenText ?? existing.screenText,
        context: payload.context
          ? { ...existing.context, ...payload.context }
          : existing.context,
        streaming: true,
        error: undefined,
      };
      return { ...session, entries: updatedEntries };
    }

    const newEntry: AnswerEntry = {
      id: payload.requestId,
      prompt: payload.prompt,
      question: payload.prompt,
      source: payload.source,
      skillId: payload.skillId,
      ocrElapsedMs: payload.ocrElapsedMs,
      screenText: payload.screenText,
      context: payload.context,
      content: '',
      answer: '',
      streaming: true,
      createdAt: Date.now(),
    };
    return {
      ...session,
      updatedAt: Date.now(),
      entries: [...session.entries, newEntry],
    };
  });

  return { ...prev, chats: sessions };
}

function applyAnswerDelta(
  prev: AppBootstrapPayload,
  delta: StreamDelta,
): AppBootstrapPayload {
  const targetSessionId = delta.sessionId || prev.activeChatId;
  const sessions = prev.chats.map((session) => {
    const hasEntry = session.entries.some((e) => e.id === delta.requestId);
    if (session.id !== targetSessionId && !hasEntry) {
      return session;
    }
    const entries = session.entries.map((entry) => {
      if (entry.id !== delta.requestId) return entry;

      if (delta.kind === 'start') {
        return {
          ...entry,
          provider: delta.provider ?? entry.provider,
          model: delta.model ?? entry.model,
          streaming: true,
          error: undefined,
        };
      }
      if (delta.kind === 'chunk') {
        const nextContent = `${entry.content}${delta.text ?? ''}`;
        return {
          ...entry,
          provider: delta.provider ?? entry.provider,
          model: delta.model ?? entry.model,
          latencyMs: delta.latencyMs ?? entry.latencyMs,
          content: nextContent,
          answer: nextContent,
          streaming: true,
        };
      }
      if (delta.kind === 'done') {
        return {
          ...entry,
          provider: delta.provider ?? entry.provider,
          model: delta.model ?? entry.model,
          latencyMs: delta.latencyMs ?? entry.latencyMs,
          streaming: false,
        };
      }
      // error
      return {
        ...entry,
        provider: delta.provider ?? entry.provider,
        model: delta.model ?? entry.model,
        latencyMs: delta.latencyMs ?? entry.latencyMs,
        error: delta.error ?? 'Inference failed.',
        streaming: false,
      };
    });

    return {
      ...session,
      entries,
    };
  });

  return { ...prev, chats: sessions };
}

export interface AppProps {
  initialSurface?: HudWindowLabel;
  initialDisplayId?: number;
}

export default function App({ initialSurface, initialDisplayId }: AppProps = {}) {
  const parsedLoc = useMemo(() => parseSurfaceFromLocation(), []);
  const surface = initialSurface ?? parsedLoc.surface;
  const displayId = initialDisplayId ?? parsedLoc.displayId;

  const [state, setState] = useState<AppBootstrapPayload>(() =>
    createFallbackBootstrap(),
  );
  const [listening, setListening] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [liveTranscript, setLiveTranscript] = useState<TranscriptLine | null>(null);
  const [typerStatus, setTyperStatus] = useState<TyperStatusPayload>({
    state: 'idle',
    typedChars: 0,
    totalChars: 0,
  });
  const [requestedTab, setRequestedTab] = useState<{
    tab: SettingsTabId;
    tick: number;
  } | null>(null);
  const [onboardingResetTick, setOnboardingResetTick] = useState(0);
  const [shortcutActionTick, setShortcutActionTick] = useState<{
    action: string;
    tick: number;
  } | null>(null);

  const tickCounterRef = useRef(0);

  // Sync HUD opacity & font-size CSS custom properties
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.style.setProperty(
      '--hud-opacity',
      String(Math.max(0.35, Math.min(0.98, state.settings.stealth.opacity))),
    );
    root.style.setProperty('--hud-font-size', `${state.settings.fontSize}px`);
  }, [state.settings.fontSize, state.settings.stealth.opacity]);

  // Bootstrap + Subscribe to IPC events
  useEffect(() => {
    let active = true;

    void ipcClient
      .bootstrap()
      .then((boot) => {
        if (active && boot) {
          setState(boot);
        }
      })
      .catch(() => {
        // Fallback already initialized
      });

    const unsubs = [
      ipcClient.onSettingsUpdated((settings) => {
        setState((prev) => ({ ...prev, settings }));
      }),
      ipcClient.onStealthChanged((stealth) => {
        setState((prev) => ({ ...prev, stealth }));
      }),
      ipcClient.onVisibilityChanged((visibility) => {
        setState((prev) => ({ ...prev, visibility }));
      }),
      ipcClient.onKeysUpdated((apiKeysConfigured) => {
        setState((prev) => ({ ...prev, apiKeysConfigured }));
      }),
      ipcClient.onChatsUpdated((payload) => {
        setState((prev) => ({
          ...prev,
          chats: payload.sessions,
          activeChatId: payload.activeSessionId,
        }));
      }),
      ipcClient.onOnboardingReset(() => {
        setState((prev) => ({
          ...prev,
          settings: { ...prev.settings, onboardingCompleted: false },
        }));
        setOnboardingResetTick((t) => t + 1);
      }),
      ipcClient.onSettingsTabRequested((tab) => {
        tickCounterRef.current += 1;
        setRequestedTab({ tab, tick: tickCounterRef.current });
      }),
      ipcClient.onAnswerInit((payload) => {
        setState((prev) => applyAnswerInit(prev, payload));
      }),
      ipcClient.onAnswerDelta((delta) => {
        setState((prev) => applyAnswerDelta(prev, delta));
      }),
      ipcClient.onTranscriptLine((line) => {
        setLiveTranscript(line);
      }),
      ipcClient.onListeningChanged((isListening) => {
        setListening(isListening);
        if (isListening) {
          setAudioError(null);
        }
      }),
      ipcClient.onAudioError(({ message }) => {
        setAudioError(message);
      }),
      ipcClient.onTyperState((status) => {
        setTyperStatus(status);
      }),
      ipcClient.onShortcutAction(({ action }) => {
        tickCounterRef.current += 1;
        setShortcutActionTick({ action, tick: tickCounterRef.current });
        if (action === 'panic-wipe') {
          setLiveTranscript(null);
          setAudioError(null);
          setListening(false);
        }
      }),
    ];

    return () => {
      active = false;
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  if (surface === 'snipper') {
    return <SnipperOverlay displayId={displayId} />;
  }

  if (surface === 'answer') {
    return (
      <AnswerDeck
        settings={state.settings}
        sessions={state.chats}
        activeChatId={state.activeChatId}
        apiKeysConfigured={state.apiKeysConfigured}
        liveTranscript={liveTranscript}
        listening={listening}
        typerStatus={typerStatus}
        shortcutActionTick={shortcutActionTick}
      />
    );
  }

  if (surface === 'settings') {
    if (!state.settings.onboardingCompleted) {
      return (
        <OnboardingWizard
          settings={state.settings}
          stealth={state.stealth}
          apiKeysConfigured={state.apiKeysConfigured}
          resetTick={onboardingResetTick}
          onComplete={(nextSettings) => {
            setState((prev) => ({ ...prev, settings: nextSettings }));
          }}
        />
      );
    }

    return (
      <SettingsModal
        os={state.os}
        version={state.version}
        settings={state.settings}
        stealth={state.stealth}
        apiKeysConfigured={state.apiKeysConfigured}
        sessions={state.chats}
        activeChatId={state.activeChatId}
        profile={state.profile}
        limits={state.limits}
        requestedTab={requestedTab}
        onSettingsChange={(next) =>
          setState((prev) => ({ ...prev, settings: next }))
        }
        onProfileChange={(profile) =>
          setState((prev) => ({ ...prev, profile }))
        }
        onLimitsChange={(limits) =>
          setState((prev) => ({ ...prev, limits }))
        }
      />
    );
  }

  return (
    <CommandPill
      settings={state.settings}
      stealth={state.stealth}
      listening={listening}
      answerOpen={state.visibility.answerOpen}
      apiKeysConfigured={state.apiKeysConfigured}
      audioError={audioError}
      shortcutActionTick={shortcutActionTick}
      onDismissAudioError={() => setAudioError(null)}
    />
  );
}
