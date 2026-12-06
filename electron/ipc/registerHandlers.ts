import os from 'node:os';
import { app, clipboard, ipcMain, nativeImage } from 'electron';
import type {
  AnswerInitPayload,
  AnswerSource,
  AppBootstrapPayload,
  AppSettings,
  CandidateProfile,
  ChatEntryContext,
  ChatStorePayload,
  HudWindowLabel,
  LlmProviderId,
  NormalizedCaptureRect,
  PillHeightMode,
  ProviderRoute,
  SettingsTabId,
  ShortcutActionName,
  SkillId,
  SnapAndSolveResult,
  StealthStatus,
  StreamDelta,
} from '@shared/types';
import { listProviderModels, verifyProviderApiKey } from '../ai/modelList';
import { streamWithFailover, testRoute } from '../ai/router';
import { prepareDroppedFile } from '../platform/droppedFiles';
import {
  captureDisplayOrRect,
  fitWithin,
  getQualityPreset,
} from '../platform/windowsCapture';
import { disposeOcrWorker, recognizePngBuffer } from '../platform/windowsOcr';
import { WindowsTyperController } from '../platform/windowsTyper';
import { clearProfile, loadProfile, saveProfile } from '../skills/profileStore';
import {
  buildUserPrompt,
  clearAllCustomSkills,
  deleteCustomSkill,
  readCustomSkill,
  resolveSystemPrompt,
  saveCustomSkill,
} from '../skills/promptBuilder';
import {
  appendEntry,
  buildHistoryMessages,
  buildReplayPromptText,
  clearActiveChatEntries,
  clearAllChats,
  createChat,
  deleteChat,
  finalizeEntry,
  loadChats,
  saveChats,
  selectChat,
  updateEntryContent,
} from '../storage/chatStore';
import { clearLimits, getTodayLimits } from '../storage/limitsStore';
import { clearLogs, getLogs, logError, logInfo, logWarn } from '../storage/logger';
import {
  clearAllKeys,
  getConfiguredKeysMap,
  getSecretStorageMode,
  redactSensitiveTokens,
  setApiKey,
} from '../storage/secretStore';
import {
  listenerSettingsDiffer,
  loadSettings,
  resetSettings,
  updateSettings,
} from '../storage/settingsStore';
import { SttService } from '../stt/sttService';
import { ShortcutManager } from '../windows/shortcuts';
import type { WindowCoordinator } from '../windows/windowCoordinator';
import { LiveWatchController } from './liveWatch';

const IPC_CHANNELS = [
  'app:bootstrap',
  'settings:update',
  'settings:reset',
  'settings:restart-onboarding',
  'settings:clear-all-data',
  'secrets:set-key',
  'ai:verify-key',
  'ai:list-models',
  'ai:test-route',
  'ai:ask-prompt',
  'capture:snap-and-solve',
  'capture:solve-dropped-file',
  'capture:read-dropped-text',
  'chats:create',
  'chats:select',
  'chats:delete',
  'chats:clear-all',
  'profile:get',
  'profile:save',
  'limits:get-today',
  'voice:start',
  'voice:stop',
  'voice:send-audio',
  'voice:capture-error',
  'typer:start',
  'typer:tap',
  'typer:pause',
  'typer:resume',
  'typer:skip-countdown',
  'typer:cancel',
  'window:set-pill-popover',
  'window:set-pill-height',
  'window:open-answer',
  'window:close-answer',
  'window:open-snipper',
  'window:close-snipper',
  'window:toggle-settings',
  'window:toggle-click-through',
  'window:toggle-visibility',
  'window:panic-wipe',
  'window:set-focus-unlock',
  'window:begin-drag',
  'window:end-drag',
  'window:quit',
  'skills:get-custom',
  'skills:save-custom',
  'skills:delete-custom',
  'logs:get',
  'logs:clear',
  'clipboard:write-text',
] as const;

const HUD_MOVE_STEP_PX = 40;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface RegisteredIpcRuntime {
  getSettings: () => AppSettings;
  buildBootstrapPayload: () => AppBootstrapPayload;
  clearClickThrough: () => void;
  handlePanicWipe: () => Promise<void>;
  dispose: () => Promise<void>;
}

export function syncLoginItemSetting(enabled: boolean): void {
  try {
    if (!app || !app.isPackaged) {
      return;
    }
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
  } catch (err) {
    logWarn(
      'loginItem',
      `Failed to update login item setting: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function registerIpcHandlers(
  windowCoordinator: WindowCoordinator,
  options: { skipGlobalShortcuts?: boolean } = {},
): RegisteredIpcRuntime {
  // Remove any stale handlers if re-registered in tests
  for (const channel of IPC_CHANNELS) {
    ipcMain.removeHandler(channel);
  }

  let settings: AppSettings = loadSettings();
  let chats: ChatStorePayload = loadChats();
  let profile: CandidateProfile = loadProfile();
  let activeAbortController: AbortController | null = null;
  let activeRequestId: string | null = null;
  let activeSessionId: string | null = null;
  let lastCaptureFingerprint: string | null = null;
  let directTurnSessionMap = new Map<string, string>();
  let voiceUtteranceSeq = 1;
  let disposed = false;

  const buildCurrentSystemPrompt = (): string =>
    resolveSystemPrompt({
      skillId: settings.activeSkill,
      codingLanguage: settings.codingLanguage,
      profile,
      stripCommentsFromCode: settings.stripCommentsFromCode,
      googleSearchEnabled: settings.googleSearchEnabled,
    });

  const broadcastChats = (): void => {
    windowCoordinator.broadcast('hud:chats-updated', chats);
  };

  const buildBootstrapPayload = (): AppBootstrapPayload => {
    let version = '1.0.0';
    try {
      version = app.getVersion() || '1.0.0';
    } catch {
      // ignore outside ready Electron app
    }
    return {
      os: process.platform || os.platform(),
      version,
      settings,
      stealth: windowCoordinator.getStealthStatus(),
      visibility: windowCoordinator.getVisibilitySnapshot(),
      apiKeysConfigured: getConfiguredKeysMap(),
      chats: chats.sessions,
      activeChatId: chats.activeSessionId,
      profile,
      limits: getTodayLimits(),
    };
  };

  const abortActiveAiRequest = (): void => {
    const controller = activeAbortController;
    const reqId = activeRequestId;
    const sessId = activeSessionId;
    activeAbortController = null;
    activeRequestId = null;
    activeSessionId = null;
    if (controller) {
      controller.abort();
    }
    if (reqId && sessId) {
      chats = finalizeEntry(chats, sessId, reqId, { error: 'Cancelled' });
    }
  };

  const streamPromptToChat = async (params: {
    requestId: string;
    displayPrompt: string;
    modelPrompt: string;
    source: AnswerSource;
    imageJpeg?: Buffer | null;
    ocrElapsedMs?: number;
    screenText?: string;
    context?: ChatEntryContext;
    openAnswerWindow?: boolean;
  }): Promise<void> => {
    if (disposed) return;

    abortActiveAiRequest();

    const controller = new AbortController();
    const targetSessionId = chats.activeSessionId;
    activeAbortController = controller;
    activeRequestId = params.requestId;
    activeSessionId = targetSessionId;

    const history = buildHistoryMessages(chats, targetSessionId);
    const effectiveModelPrompt = params.modelPrompt.trim() || params.displayPrompt.trim();
    const replayPrompt = buildReplayPromptText(
      effectiveModelPrompt,
      Boolean(params.imageJpeg),
    );

    chats = appendEntry(chats, targetSessionId, {
      id: params.requestId,
      prompt: params.displayPrompt,
      question: params.displayPrompt,
      modelPrompt: replayPrompt,
      source: params.source,
      skillId: settings.activeSkill,
      ocrElapsedMs: params.ocrElapsedMs,
      screenText: params.screenText,
      context: params.context,
      streaming: true,
    });
    chats = saveChats(chats);

    const initPayload: AnswerInitPayload = {
      sessionId: targetSessionId,
      requestId: params.requestId,
      prompt: params.displayPrompt,
      source: params.source,
      skillId: settings.activeSkill,
      ocrElapsedMs: params.ocrElapsedMs,
      screenText: params.screenText,
      context: params.context,
    };
    windowCoordinator.broadcast('hud:answer-init', initPayload);
    broadcastChats();

    if (params.openAnswerWindow !== false) {
      windowCoordinator.openAnswerIfVisible();
    }

    let terminalEmitted = false;
    try {
      await streamWithFailover({
        settings,
        requestId: params.requestId,
        request: {
          systemPrompt: buildCurrentSystemPrompt(),
          history,
          userPrompt: effectiveModelPrompt,
          imageJpeg: params.imageJpeg ?? null,
          googleSearchEnabled: settings.googleSearchEnabled,
          disableGroqThinking: settings.disableGroqThinking,
        },
        needsVision: Boolean(params.imageJpeg),
        signal: controller.signal,
        onDelta: (delta) => {
          if (controller.signal.aborted || disposed) {
            return;
          }
          const outgoing: StreamDelta = { ...delta, sessionId: targetSessionId };
          windowCoordinator.broadcast('hud:answer-delta', outgoing);

          if (delta.kind === 'start') {
            chats = updateEntryContent(chats, targetSessionId, params.requestId, {
              provider: delta.provider,
              model: delta.model,
              streaming: true,
            });
          } else if (delta.kind === 'chunk') {
            chats = updateEntryContent(chats, targetSessionId, params.requestId, {
              delta: delta.text ?? '',
              provider: delta.provider,
              model: delta.model,
              latencyMs: delta.latencyMs,
              streaming: true,
            });
          } else if (delta.kind === 'done') {
            terminalEmitted = true;
            chats = finalizeEntry(chats, targetSessionId, params.requestId, {
              provider: delta.provider,
              model: delta.model,
              latencyMs: delta.latencyMs,
            });
            chats = saveChats(chats);
            broadcastChats();
          } else if (delta.kind === 'error') {
            terminalEmitted = true;
            chats = finalizeEntry(chats, targetSessionId, params.requestId, {
              provider: delta.provider,
              model: delta.model,
              latencyMs: delta.latencyMs,
              error: delta.error,
            });
            chats = saveChats(chats);
            broadcastChats();
          }
        },
      });
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        if (!disposed && !terminalEmitted) {
          chats = finalizeEntry(chats, targetSessionId, params.requestId, {
            error: 'Cancelled',
          });
          chats = saveChats(chats);
          broadcastChats();
        }
        return;
      }

      const safeErr = redactSensitiveTokens(
        err instanceof Error ? err.message : String(err),
      );
      logError('ai', `Inference failed (${params.source}): ${safeErr}`);
      if (!terminalEmitted) {
        chats = finalizeEntry(chats, targetSessionId, params.requestId, {
          error: safeErr,
        });
        chats = saveChats(chats);
        broadcastChats();
      }
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
        activeRequestId = null;
        activeSessionId = null;
      }
    }
  };

  const handleSnapAndSolve = async (payload: {
    requestId: string;
    rect?: NormalizedCaptureRect;
    customPrompt?: string;
    skipIfUnchanged?: boolean;
  }): Promise<SnapAndSolveResult> => {
    const source: AnswerSource = payload.rect
      ? 'snip'
      : payload.skipIfUnchanged
        ? 'watch'
        : 'snap';

    if (windowCoordinator.getVisibilitySnapshot().snipperOpen) {
      windowCoordinator.closeSnipper();
      await sleep(75);
    }

    const capture = await captureDisplayOrRect({
      rect: payload.rect,
      quality: settings.imageQuality,
    });

    if (
      payload.skipIfUnchanged &&
      lastCaptureFingerprint !== null &&
      lastCaptureFingerprint === capture.fingerprint
    ) {
      return {
        skippedUnchanged: true,
        usedOcrFastPath: false,
      };
    }

    lastCaptureFingerprint = capture.fingerprint;

    let usedOcrFastPath = false;
    let ocrElapsedMs: number | undefined;
    let ocrText = '';

    if (settings.ocrPreferTextFastPath) {
      const ocr = await recognizePngBuffer(capture.pngBuffer);
      ocrElapsedMs = ocr.elapsedMs;
      if (ocr.usedFastPath && ocr.text.trim().length > 0) {
        usedOcrFastPath = true;
        ocrText = ocr.text.trim();
      }
    }

    const custom = payload.customPrompt?.trim() || undefined;
    const modelPrompt = buildUserPrompt({
      source,
      ocrText: usedOcrFastPath ? ocrText : undefined,
      customPrompt: custom,
    });

    if (sttService.isDirectQaActive()) {
      if (usedOcrFastPath) {
        sttService.sendDirectText(modelPrompt);
      } else {
        if (custom) {
          sttService.sendDirectText(custom);
        }
        sttService.sendDirectImage(capture.jpegBase64);
      }
      return {
        skippedUnchanged: false,
        usedOcrFastPath,
        ocrElapsedMs,
      };
    }

    const displayPrompt =
      custom ||
      (usedOcrFastPath
        ? ocrText
        : payload.rect
          ? 'Snipped screen region'
          : 'Full screen capture');

    const context: ChatEntryContext = {
      skillId: settings.activeSkill,
      codingLanguage: settings.codingLanguage,
      targetRole: profile.targetRole || undefined,
      hadImage: !usedOcrFastPath,
      usedOcrFastPath,
      customPrompt: custom,
    };

    await streamPromptToChat({
      requestId: payload.requestId,
      displayPrompt,
      modelPrompt,
      source,
      imageJpeg: usedOcrFastPath ? null : capture.jpegBuffer,
      ocrElapsedMs,
      screenText: usedOcrFastPath ? ocrText : undefined,
      context,
      openAnswerWindow: true,
    });

    return {
      skippedUnchanged: false,
      usedOcrFastPath,
      ocrElapsedMs,
    };
  };

  const liveWatch = new LiveWatchController({
    onTick: async (requestId) => {
      await handleSnapAndSolve({
        requestId,
        skipIfUnchanged: true,
      });
    },
  });

  const typer = new WindowsTyperController({
    onStatus: (status) => {
      windowCoordinator.broadcast('hud:typer-state', status);
    },
    writeClipboard: (text) => {
      try {
        clipboard.writeText(text);
      } catch {
        // ignore outside ready Electron environment
      }
    },
  });

  const sttService = new SttService({
    onTranscriptLine: (line) => {
      windowCoordinator.broadcast('hud:transcript-line', line);
    },
    onCompletedUtterance: ({ speaker, text }) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      // Interviewer (loopback) utterances automatically trigger an answer via the router.
      // User (mic) utterances populate the AnswerDeck follow-up input for review/dictation.
      if (speaker === 'interviewer') {
        const reqId = `voice-${Date.now()}-${voiceUtteranceSeq++}`;
        const modelPrompt = buildUserPrompt({
          source: 'voice',
          prompt: trimmed,
        });
        void streamPromptToChat({
          requestId: reqId,
          displayPrompt: trimmed,
          modelPrompt,
          source: 'voice',
          context: {
            skillId: settings.activeSkill,
            codingLanguage: settings.codingLanguage,
            targetRole: profile.targetRole || undefined,
          },
          openAnswerWindow: true,
        });
      }
    },
    onDirectAnswerInit: (payload) => {
      const targetSessionId = chats.activeSessionId;
      directTurnSessionMap.set(payload.requestId, targetSessionId);
      chats = appendEntry(chats, targetSessionId, {
        id: payload.requestId,
        prompt: payload.prompt,
        question: payload.prompt,
        modelPrompt: buildReplayPromptText(payload.prompt, false),
        source: payload.source,
        skillId: payload.skillId,
        context: {
          skillId: settings.activeSkill,
          codingLanguage: settings.codingLanguage,
          targetRole: profile.targetRole || undefined,
        },
        streaming: true,
      });
      chats = saveChats(chats);
      windowCoordinator.broadcast('hud:answer-init', {
        ...payload,
        sessionId: targetSessionId,
      });
      broadcastChats();
      windowCoordinator.openAnswerIfVisible();
    },
    onDirectAnswerDelta: (delta) => {
      const targetSessionId =
        directTurnSessionMap.get(delta.requestId) ?? chats.activeSessionId;
      const outgoing: StreamDelta = { ...delta, sessionId: targetSessionId };
      windowCoordinator.broadcast('hud:answer-delta', outgoing);

      if (delta.kind === 'start') {
        chats = updateEntryContent(chats, targetSessionId, delta.requestId, {
          provider: delta.provider,
          model: delta.model,
          streaming: true,
        });
      } else if (delta.kind === 'chunk') {
        chats = updateEntryContent(chats, targetSessionId, delta.requestId, {
          delta: delta.text ?? '',
          provider: delta.provider,
          model: delta.model,
          latencyMs: delta.latencyMs,
          streaming: true,
        });
      } else if (delta.kind === 'done' || delta.kind === 'error') {
        directTurnSessionMap.delete(delta.requestId);
        chats = finalizeEntry(chats, targetSessionId, delta.requestId, {
          provider: delta.provider,
          model: delta.model,
          latencyMs: delta.latencyMs,
          error: delta.kind === 'error' ? delta.error : undefined,
        });
        chats = saveChats(chats);
        broadcastChats();
      }
    },
    onListeningChanged: (listening) => {
      windowCoordinator.broadcast('hud:listening-changed', listening);
    },
    onError: (message) => {
      windowCoordinator.broadcast('hud:audio-error', { message });
    },
  });

  const dispatchPillAction = (
    action: Extract<ShortcutActionName, 'snap' | 'snip' | 'mic' | 'next-step'>,
    fallback: () => void,
  ): void => {
    const pill = windowCoordinator.getWindow('pill');
    if (pill && !pill.webContents.isDestroyed() && !pill.webContents.isLoading()) {
      windowCoordinator.sendTo('pill', 'hud:shortcut-action', { action });
      return;
    }
    fallback();
  };

  const toggleClickThroughAndPersist = (): boolean => {
    const nextClickThrough = windowCoordinator.toggleClickThrough();
    settings = updateSettings(
      {
        stealth: {
          ...settings.stealth,
          clickThrough: nextClickThrough,
        },
      },
      settings,
    );
    windowCoordinator.broadcast('hud:settings-updated', settings);
    return nextClickThrough;
  };

  const handlePanicWipe = async (): Promise<void> => {
    logWarn('safety', 'Panic Wipe triggered: hiding HUD, stopping audio/typer, clearing active session');
    windowCoordinator.hideAllForPanic();
    abortActiveAiRequest();
    liveWatch.stop();
    lastCaptureFingerprint = null;
    directTurnSessionMap.clear();
    await sttService.stop({ discardPending: true }).catch(() => undefined);
    await typer.cancel().catch(() => undefined);
    chats = clearActiveChatEntries(chats);
    chats = saveChats(chats);
    broadcastChats();
    windowCoordinator.broadcast('hud:shortcut-action', { action: 'panic-wipe' });
  };

  const shortcutManager = new ShortcutManager(
    options.skipGlobalShortcuts ? null : undefined,
  );

  if (!options.skipGlobalShortcuts) {
    shortcutManager.registerAll(settings.keybinds, {
      onSnap: () => {
        dispatchPillAction('snap', () => {
          void handleSnapAndSolve({
            requestId: `snap-${Date.now()}`,
          });
        });
      },
      onSnip: () => {
        dispatchPillAction('snip', () => {
          windowCoordinator.openSnipper();
        });
      },
      onToggleVisibility: () => {
        windowCoordinator.toggleVisibility();
      },
      onToggleClickThrough: () => {
        toggleClickThroughAndPersist();
      },
      onToggleVoice: () => {
        dispatchPillAction('mic', () => {
          if (sttService.isListening()) {
            void sttService.stop({ discardPending: false });
          } else {
            void sttService.start(settings, buildCurrentSystemPrompt());
          }
        });
      },
      onOpenChat: () => {
        windowCoordinator.openAnswer();
        windowCoordinator.setFocusUnlock('answer', true);
        windowCoordinator.sendTo('answer', 'hud:shortcut-action', {
          action: 'focus-followup',
        });
      },
      onNextStep: () => {
        dispatchPillAction('next-step', () => {
          void handleSnapAndSolve({
            requestId: `next-${Date.now()}`,
          });
        });
      },
      onPreviousResponse: () => {
        windowCoordinator.sendTo('answer', 'hud:shortcut-action', {
          action: 'prev-response',
        });
      },
      onNextResponse: () => {
        windowCoordinator.sendTo('answer', 'hud:shortcut-action', {
          action: 'next-response',
        });
      },
      onScrollUp: () => {
        windowCoordinator.sendTo('answer', 'hud:shortcut-action', {
          action: 'scroll-up',
        });
      },
      onScrollDown: () => {
        windowCoordinator.sendTo('answer', 'hud:shortcut-action', {
          action: 'scroll-down',
        });
      },
      onMoveUp: () => windowCoordinator.moveHud(0, -HUD_MOVE_STEP_PX),
      onMoveDown: () => windowCoordinator.moveHud(0, HUD_MOVE_STEP_PX),
      onMoveLeft: () => windowCoordinator.moveHud(-HUD_MOVE_STEP_PX, 0),
      onMoveRight: () => windowCoordinator.moveHud(HUD_MOVE_STEP_PX, 0),
      onOpenSettings: () => windowCoordinator.toggleSettings(),
      onPanicWipe: () => {
        void handlePanicWipe();
      },
    });
  }

  liveWatch.sync(settings);
  syncLoginItemSetting(Boolean(settings.launchAtLogin));

  // -------------------------------------------------------------------------
  // IPC Invoke Handlers
  // -------------------------------------------------------------------------

  ipcMain.handle('app:bootstrap', () => buildBootstrapPayload());

  ipcMain.handle(
    'settings:update',
    async (_event, next: Partial<AppSettings>): Promise<StealthStatus> => {
      const prev = settings;
      settings = updateSettings(next ?? {}, settings);
      const stealthStatus = windowCoordinator.applyStealthConfig(settings.stealth);

      if (next?.keybinds && !options.skipGlobalShortcuts) {
        shortcutManager.updateKeybinds(settings.keybinds);
      }
      if (next?.launchAtLogin !== undefined) {
        syncLoginItemSetting(Boolean(settings.launchAtLogin));
      }

      liveWatch.sync(settings);
      windowCoordinator.broadcast('hud:settings-updated', settings);

      if (sttService.isListening() && listenerSettingsDiffer(prev, settings)) {
        await sttService.stop({ discardPending: false });
        await sttService.start(settings, buildCurrentSystemPrompt());
      }

      return stealthStatus;
    },
  );

  ipcMain.handle('settings:reset', async (): Promise<AppBootstrapPayload> => {
    settings = resetSettings();
    syncLoginItemSetting(false);
    windowCoordinator.applyStealthConfig(settings.stealth);
    if (!options.skipGlobalShortcuts) {
      shortcutManager.updateKeybinds(settings.keybinds);
    }
    liveWatch.sync(settings);
    if (sttService.isListening()) {
      await sttService.stop({ discardPending: false });
    }
    windowCoordinator.broadcast('hud:settings-updated', settings);
    return buildBootstrapPayload();
  });

  ipcMain.handle('settings:restart-onboarding', async (): Promise<void> => {
    settings = updateSettings({ onboardingCompleted: false }, settings);
    windowCoordinator.broadcast('hud:settings-updated', settings);
    windowCoordinator.broadcast('hud:onboarding-reset');
    windowCoordinator.openSettings(undefined, { onboarding: true });
  });

  ipcMain.handle('settings:clear-all-data', async (): Promise<void> => {
    abortActiveAiRequest();
    liveWatch.stop();
    lastCaptureFingerprint = null;
    directTurnSessionMap.clear();
    await sttService.stop({ discardPending: true }).catch(() => undefined);
    await typer.cancel().catch(() => undefined);

    clearAllKeys();
    clearAllCustomSkills();
    chats = clearAllChats();
    profile = clearProfile();
    clearLimits();
    clearLogs();
    settings = resetSettings();
    syncLoginItemSetting(false);

    windowCoordinator.applyStealthConfig(settings.stealth);
    if (!options.skipGlobalShortcuts) {
      shortcutManager.updateKeybinds(settings.keybinds);
    }

    windowCoordinator.broadcast('hud:keys-updated', getConfiguredKeysMap());
    broadcastChats();
    windowCoordinator.broadcast('hud:settings-updated', settings);
    windowCoordinator.broadcast('hud:onboarding-reset');
  });

  ipcMain.handle(
    'secrets:set-key',
    (_event, payload: { provider: string; apiKey: string }) => {
      if (getSecretStorageMode() === 'memory' && (payload.apiKey ?? '').trim()) {
        logWarn(
          'secretStore',
          'OS encryption (DPAPI safeStorage) is unavailable; API key kept in memory for this session only.',
        );
      }
      setApiKey(payload.provider, payload.apiKey ?? '');
      const map = getConfiguredKeysMap();
      windowCoordinator.broadcast('hud:keys-updated', map);
      return map;
    },
  );

  ipcMain.handle(
    'ai:verify-key',
    async (
      _event,
      payload: { provider: LlmProviderId; apiKey?: string; baseUrl?: string },
    ) => {
      return verifyProviderApiKey({
        provider: payload.provider,
        apiKey: payload.apiKey,
        baseUrl: payload.baseUrl,
      });
    },
  );

  ipcMain.handle(
    'ai:list-models',
    async (
      _event,
      payload: { provider: LlmProviderId; apiKey?: string; baseUrl?: string },
    ) => {
      return listProviderModels({
        provider: payload.provider,
        apiKey: payload.apiKey,
        baseUrl: payload.baseUrl,
      });
    },
  );

  ipcMain.handle(
    'ai:test-route',
    async (_event, payload: { route: ProviderRoute; apiKey?: string }) => {
      return testRoute({
        route: payload.route,
        apiKey: payload.apiKey,
      });
    },
  );

  ipcMain.handle(
    'ai:ask-prompt',
    async (
      _event,
      payload: { requestId: string; prompt: string; source: AnswerSource },
    ): Promise<void> => {
      const trimmed = (payload.prompt ?? '').trim();
      if (!trimmed) return;

      if (sttService.isDirectQaActive() && sttService.sendDirectText(trimmed)) {
        return;
      }

      await streamPromptToChat({
        requestId: payload.requestId || `ask-${Date.now()}`,
        displayPrompt: trimmed,
        modelPrompt: trimmed,
        source: payload.source || 'followup',
        context: {
          skillId: settings.activeSkill,
          codingLanguage: settings.codingLanguage,
          targetRole: profile.targetRole || undefined,
        },
        openAnswerWindow: true,
      });
    },
  );

  ipcMain.handle(
    'capture:snap-and-solve',
    async (
      _event,
      payload: {
        requestId: string;
        rect?: NormalizedCaptureRect;
        customPrompt?: string;
        skipIfUnchanged?: boolean;
      },
    ): Promise<SnapAndSolveResult> => {
      return handleSnapAndSolve(payload);
    },
  );

  ipcMain.handle(
    'capture:solve-dropped-file',
    async (
      _event,
      payload: { requestId: string; filePath: string },
    ): Promise<void> => {
      const prepared = await prepareDroppedFile(payload.filePath);

      if (prepared.kind === 'text') {
        const modelPrompt = buildUserPrompt({
          source: 'drop',
          fileName: prepared.fileName,
          fileText: prepared.text,
        });

        if (sttService.isDirectQaActive() && sttService.sendDirectText(modelPrompt)) {
          return;
        }

        await streamPromptToChat({
          requestId: payload.requestId || `drop-${Date.now()}`,
          displayPrompt: `Analyze dropped file: ${prepared.fileName}`,
          modelPrompt,
          source: 'drop',
          context: {
            skillId: settings.activeSkill,
            codingLanguage: settings.codingLanguage,
            targetRole: profile.targetRole || undefined,
            fileName: prepared.fileName,
          },
          openAnswerWindow: true,
        });
        return;
      }

      // Dropped image file
      const img = nativeImage.createFromBuffer(prepared.buffer);
      if (img.isEmpty()) {
        throw new Error(`Could not decode dropped image "${prepared.fileName}".`);
      }

      const size = img.getSize();
      const preset = getQualityPreset(settings.imageQuality);
      const targetDim = fitWithin(size.width, size.height, preset.maxDim);
      const resized =
        targetDim.width !== size.width || targetDim.height !== size.height
          ? img.resize({
              width: targetDim.width,
              height: targetDim.height,
              quality: 'good',
            })
          : img;
      const jpegBuffer = resized.toJPEG(preset.jpegQuality);

      let usedOcrFastPath = false;
      let ocrElapsedMs: number | undefined;
      let ocrText = '';

      if (settings.ocrPreferTextFastPath) {
        const ocr = await recognizePngBuffer(img.toPNG());
        ocrElapsedMs = ocr.elapsedMs;
        if (ocr.usedFastPath && ocr.text.trim().length > 0) {
          usedOcrFastPath = true;
          ocrText = ocr.text.trim();
        }
      }

      const modelPrompt = usedOcrFastPath
        ? buildUserPrompt({
            source: 'drop',
            fileName: prepared.fileName,
            ocrText,
            customPrompt: `Analyze this dropped image (${prepared.fileName}) extracted text:\n\n${ocrText}`,
          })
        : buildUserPrompt({
            source: 'drop',
            fileName: prepared.fileName,
          });

      if (sttService.isDirectQaActive()) {
        if (usedOcrFastPath) {
          sttService.sendDirectText(modelPrompt);
        } else {
          sttService.sendDirectImage(jpegBuffer.toString('base64'));
        }
        return;
      }

      await streamPromptToChat({
        requestId: payload.requestId || `drop-${Date.now()}`,
        displayPrompt: usedOcrFastPath
          ? `Dropped image (${prepared.fileName}): ${ocrText}`
          : `Analyze dropped image: ${prepared.fileName}`,
        modelPrompt,
        source: 'drop',
        imageJpeg: usedOcrFastPath ? null : jpegBuffer,
        ocrElapsedMs,
        screenText: usedOcrFastPath ? ocrText : undefined,
        context: {
          skillId: settings.activeSkill,
          codingLanguage: settings.codingLanguage,
          targetRole: profile.targetRole || undefined,
          hadImage: !usedOcrFastPath,
          usedOcrFastPath,
          fileName: prepared.fileName,
        },
        openAnswerWindow: true,
      });
    },
  );

  ipcMain.handle(
    'capture:read-dropped-text',
    async (_event, payload: { filePath: string }): Promise<string> => {
      const prepared = await prepareDroppedFile(payload.filePath);
      if (prepared.kind !== 'text') {
        throw new Error(`"${prepared.fileName}" is an image, not a text/markdown file.`);
      }
      return prepared.text;
    },
  );

  ipcMain.handle('chats:create', (): ChatStorePayload => {
    chats = createChat(chats, {
      skillId: settings.activeSkill,
      profileSnapshot: profile,
    });
    chats = saveChats(chats);
    broadcastChats();
    return chats;
  });

  ipcMain.handle('chats:select', (_event, sessionId: string): ChatStorePayload => {
    chats = selectChat(chats, sessionId);
    chats = saveChats(chats);
    broadcastChats();
    return chats;
  });

  ipcMain.handle('chats:delete', (_event, sessionId: string): ChatStorePayload => {
    chats = deleteChat(chats, sessionId);
    chats = saveChats(chats);
    broadcastChats();
    return chats;
  });

  ipcMain.handle('chats:clear-all', (): ChatStorePayload => {
    chats = clearAllChats();
    broadcastChats();
    return chats;
  });

  ipcMain.handle('profile:get', (): CandidateProfile => profile);

  ipcMain.handle(
    'profile:save',
    (_event, nextProfile: CandidateProfile): CandidateProfile => {
      profile = saveProfile(nextProfile);
      return profile;
    },
  );

  ipcMain.handle('limits:get-today', () => getTodayLimits());

  ipcMain.handle('voice:start', async (): Promise<void> => {
    await sttService.start(settings, buildCurrentSystemPrompt());
  });

  ipcMain.handle('voice:stop', async (): Promise<void> => {
    await sttService.stop({ discardPending: false });
  });

  ipcMain.handle(
    'voice:send-audio',
    (_event, payload: { source: 'mic' | 'loopback'; pcm16Base64: string }): void => {
      sttService.pushAudio(payload);
    },
  );

  ipcMain.handle(
    'voice:capture-error',
    (_event, payload: { message: string }): void => {
      sttService.handleCaptureError(payload?.message || 'Audio capture error');
    },
  );

  ipcMain.handle('typer:start', async (_event, payload: { text: string }) => {
    await typer.start(payload?.text ?? '', {
      wpm: settings.typerWpm,
      trimIndent: settings.typerTrimIndent,
      delaySecs: settings.typerDelaySecs,
      tapEnabled: settings.typerTapEnabled,
    });
  });

  ipcMain.handle('typer:tap', async (_event, payload: { text: string }) => {
    await typer.tap(payload?.text ?? '', {
      trimIndent: settings.typerTrimIndent,
    });
  });

  ipcMain.handle('typer:pause', () => {
    typer.pause();
  });

  ipcMain.handle('typer:resume', () => {
    typer.resume();
  });

  ipcMain.handle('typer:skip-countdown', () => {
    typer.skipCountdown();
  });

  ipcMain.handle('typer:cancel', async () => {
    await typer.cancel();
  });

  ipcMain.handle('window:set-pill-popover', (_event, expanded: boolean) => {
    windowCoordinator.setPillPopover(Boolean(expanded));
  });

  ipcMain.handle('window:set-pill-height', (_event, mode: PillHeightMode) => {
    const valid: PillHeightMode =
      mode === 'popover' || mode === 'banner' ? mode : 'collapsed';
    windowCoordinator.setPillHeightMode(valid);
  });

  ipcMain.handle('window:open-answer', () => {
    windowCoordinator.openAnswer();
  });

  ipcMain.handle('window:close-answer', () => {
    windowCoordinator.closeAnswer();
  });

  ipcMain.handle('window:open-snipper', () => {
    windowCoordinator.openSnipper();
  });

  ipcMain.handle('window:close-snipper', () => {
    windowCoordinator.closeSnipper();
  });

  ipcMain.handle(
    'window:toggle-settings',
    (_event, opts?: { open?: boolean; tab?: SettingsTabId }) => {
      windowCoordinator.toggleSettings(opts);
    },
  );

  ipcMain.handle('window:toggle-click-through', (): boolean => {
    return toggleClickThroughAndPersist();
  });

  ipcMain.handle('window:toggle-visibility', (): boolean => {
    return windowCoordinator.toggleVisibility();
  });

  ipcMain.handle('window:panic-wipe', async (): Promise<void> => {
    await handlePanicWipe();
  });

  ipcMain.handle(
    'window:set-focus-unlock',
    (_event, payload: { windowLabel: HudWindowLabel; unlocked: boolean }) => {
      windowCoordinator.setFocusUnlock(payload.windowLabel, Boolean(payload.unlocked));
    },
  );

  ipcMain.handle('window:begin-drag', (_event, surface: HudWindowLabel) => {
    windowCoordinator.beginDrag(surface);
  });

  ipcMain.handle('window:end-drag', () => {
    windowCoordinator.endDrag();
  });

  ipcMain.handle('window:quit', async () => {
    liveWatch.stop();
    await sttService.stop({ discardPending: true }).catch(() => undefined);
    await typer.cancel().catch(() => undefined);
    app.quit();
  });

  ipcMain.handle('skills:get-custom', (_event, skillId: SkillId) =>
    readCustomSkill(String(skillId ?? 'custom')),
  );

  ipcMain.handle(
    'skills:save-custom',
    (_event, payload: { skillId: SkillId; markdown: string }) => {
      const skillId = String(payload?.skillId ?? 'custom');
      const markdown = String(payload?.markdown ?? '');
      if (!markdown.trim()) {
        deleteCustomSkill(skillId);
        return;
      }
      saveCustomSkill(skillId, markdown);
    },
  );

  ipcMain.handle('skills:delete-custom', (_event, skillId: SkillId) => {
    deleteCustomSkill(String(skillId ?? 'custom'));
  });

  ipcMain.handle('logs:get', () => getLogs('ALL'));

  ipcMain.handle('logs:clear', () => {
    clearLogs();
  });

  ipcMain.handle('clipboard:write-text', (_event, text: string) => {
    clipboard.writeText(String(text ?? ''));
  });

  logInfo('ipc', 'Registered all IPC handlers');

  const clearClickThrough = (): void => {
    if (!settings.stealth.clickThrough) {
      return;
    }
    settings = updateSettings(
      {
        stealth: {
          ...settings.stealth,
          clickThrough: false,
        },
      },
      settings,
    );
    windowCoordinator.broadcast('hud:settings-updated', settings);
  };

  return {
    getSettings: () => settings,
    buildBootstrapPayload,
    clearClickThrough,
    handlePanicWipe,
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      abortActiveAiRequest();
      shortcutManager.dispose();
      liveWatch.stop();
      await sttService.stop({ discardPending: true }).catch(() => undefined);
      await typer.cancel().catch(() => undefined);
      typer.dispose();
      disposeOcrWorker();
      for (const channel of IPC_CHANNELS) {
        ipcMain.removeHandler(channel);
      }
    },
  };
}
