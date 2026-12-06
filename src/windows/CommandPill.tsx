import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Crop,
  Eye,
  EyeOff,
  Flame,
  GripVertical,
  MessageSquare,
  Mic,
  MicOff,
  MousePointerClick,
  Radio,
  Settings,
  Shield,
  X,
} from 'lucide-react';
import { CODING_LANGUAGES, UNIFIED_SKILLS, findSkill } from '@shared/catalog';
import type {
  AppSettings,
  AudioSourceMode,
  SettingsTabId,
  SkillGroup,
  SkillId,
  StealthStatus,
} from '@shared/types';
import { DropdownMenu, type DropdownOption } from '@/components/DropdownMenu';
import { RendererAudioCapture } from '@/lib/audioCapture';
import { createRequestId, getDroppedFilePath, ipcClient } from '@/lib/ipcClient';
import { errorNeedsSettingsAction, evaluateReadiness } from '@/lib/readiness';

const SKILL_GROUP_LABELS: Record<SkillGroup, string> = {
  technical: 'Technical',
  live_call: 'Live Calls',
  general: 'General',
};

export interface CommandPillProps {
  settings: AppSettings;
  stealth: StealthStatus;
  listening: boolean;
  answerOpen: boolean;
  apiKeysConfigured: Record<string, boolean>;
  audioError?: string | null;
  shortcutActionTick?: { action: string; tick: number } | null;
  onDismissAudioError?: () => void;
  onOpenSettings?: (tab?: SettingsTabId) => void;
}

export function CommandPill({
  settings,
  stealth,
  listening,
  answerOpen,
  apiKeysConfigured,
  audioError = null,
  shortcutActionTick = null,
  onDismissAudioError,
  onOpenSettings,
}: CommandPillProps) {
  const [skillMenuOpen, setSkillMenuOpen] = useState(false);
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const [collapseSignal, setCollapseSignal] = useState(0);
  const [fileDragActive, setFileDragActive] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popoverNotifiedRef = useRef(false);
  const audioCaptureRef = useRef<RendererAudioCapture | null>(null);
  const audioOpChainRef = useRef<Promise<void>>(Promise.resolve());
  const activeModeRef = useRef<AudioSourceMode>(settings.audioSourceMode);
  const lastShortcutTickRef = useRef<number>(0);

  const activeSkillMeta = useMemo(
    () => findSkill(settings.activeSkill),
    [settings.activeSkill],
  );

  const readiness = useMemo(
    () => evaluateReadiness(settings, apiKeysConfigured),
    [settings, apiKeysConfigured],
  );

  const aiBlockedReason = readiness.aiReady ? null : readiness.aiReason;
  const voiceBlockedReason = readiness.sttReady ? null : readiness.sttReason;

  // Reset banner dismissal whenever readiness state changes
  useEffect(() => {
    setBannerDismissed(false);
  }, [aiBlockedReason, voiceBlockedReason]);

  const skillOptions: DropdownOption[] = useMemo(
    () =>
      UNIFIED_SKILLS.map((s) => ({
        id: s.id,
        label: s.name,
        shortLabel: s.shortLabel,
        description: s.description,
        group: SKILL_GROUP_LABELS[s.group],
      })),
    [],
  );

  const languageOptions: DropdownOption[] = useMemo(
    () =>
      CODING_LANGUAGES.map((l) => ({
        id: l.id,
        label: l.label,
        shortLabel: l.shortLabel,
      })),
    [],
  );

  const notifyPopover = useCallback((open: boolean) => {
    if (popoverNotifiedRef.current === open) return;
    popoverNotifiedRef.current = open;
    void ipcClient.setPillPopover(open);
  }, []);

  const cancelLeaveCollapse = useCallback(() => {
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  const collapseAllMenus = useCallback(() => {
    cancelLeaveCollapse();
    if (skillMenuOpen || langMenuOpen) {
      setCollapseSignal((c) => c + 1);
      setSkillMenuOpen(false);
      setLangMenuOpen(false);
      notifyPopover(false);
    }
  }, [cancelLeaveCollapse, langMenuOpen, notifyPopover, skillMenuOpen]);

  const scheduleLeaveCollapse = useCallback(() => {
    if (!skillMenuOpen && !langMenuOpen) return;
    cancelLeaveCollapse();
    leaveTimerRef.current = setTimeout(() => {
      collapseAllMenus();
    }, 140);
  }, [cancelLeaveCollapse, collapseAllMenus, langMenuOpen, skillMenuOpen]);

  useEffect(() => {
    return () => {
      cancelLeaveCollapse();
    };
  }, [cancelLeaveCollapse]);

  // Global mouseup/pointerup/blur ends cursor-poll drag cleanly
  useEffect(() => {
    const handleMouseUp = () => {
      void ipcClient.endDrag();
    };
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('pointerup', handleMouseUp);
    window.addEventListener('blur', handleMouseUp);
    return () => {
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('pointerup', handleMouseUp);
      window.removeEventListener('blur', handleMouseUp);
    };
  }, []);

  // Sole Audio Capture Owner: serialize start/stop transitions to prevent stream leaks on rapid mode switches
  useEffect(() => {
    activeModeRef.current = settings.audioSourceMode;
    let cancelled = false;

    const prevChain = audioOpChainRef.current;
    if (!listening) {
      audioOpChainRef.current = prevChain
        .catch(() => undefined)
        .then(async () => {
          if (audioCaptureRef.current) {
            await audioCaptureRef.current.stop();
          }
        });
      return;
    }

    if (!audioCaptureRef.current) {
      audioCaptureRef.current = new RendererAudioCapture();
    }
    const capture = audioCaptureRef.current;
    const mode = settings.audioSourceMode;

    audioOpChainRef.current = prevChain
      .catch(() => undefined)
      .then(async () => {
        if (cancelled) return;
        try {
          await capture.start(mode, {
            onAudioChunk: (payload) => {
              if (!cancelled) {
                void ipcClient.sendVoiceAudio(payload);
              }
            },
            onError: (message) => {
              if (!cancelled) {
                setFeedback(message);
                void ipcClient.reportVoiceCaptureError({ message });
              }
            },
          });
          if (cancelled) {
            await capture.stop();
          }
        } catch (err) {
          if (!cancelled) {
            const msg = err instanceof Error ? err.message : String(err);
            setFeedback(msg);
            void ipcClient.reportVoiceCaptureError({ message: msg });
          }
        }
      });

    return () => {
      cancelled = true;
      audioOpChainRef.current = audioOpChainRef.current
        .catch(() => undefined)
        .then(async () => {
          await capture.stop();
        });
    };
  }, [listening, settings.audioSourceMode]);

  // Cleanup audio capture on unmount
  useEffect(() => {
    return () => {
      if (audioCaptureRef.current) {
        void audioCaptureRef.current.stop();
        audioCaptureRef.current = null;
      }
    };
  }, []);

  const handleSnap = useCallback(async () => {
    collapseAllMenus();
    if (aiBlockedReason) {
      setFeedback(aiBlockedReason);
      return;
    }
    try {
      await ipcClient.snapAndSolve({ requestId: createRequestId('snap') });
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    }
  }, [aiBlockedReason, collapseAllMenus]);

  const handleSnip = useCallback(async () => {
    collapseAllMenus();
    if (aiBlockedReason) {
      setFeedback(aiBlockedReason);
      return;
    }
    await ipcClient.openSnipper();
  }, [aiBlockedReason, collapseAllMenus]);

  const handleToggleMic = useCallback(async () => {
    collapseAllMenus();
    if (listening) {
      await ipcClient.stopVoice();
      return;
    }
    if (voiceBlockedReason) {
      setFeedback(voiceBlockedReason);
      return;
    }
    try {
      await ipcClient.startVoice();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback(msg);
      await ipcClient.reportVoiceCaptureError({ message: msg });
    }
  }, [collapseAllMenus, listening, voiceBlockedReason]);

  // Handle global shortcut actions forwarded to CommandPill
  useEffect(() => {
    if (!shortcutActionTick || shortcutActionTick.tick === lastShortcutTickRef.current) {
      return;
    }
    lastShortcutTickRef.current = shortcutActionTick.tick;
    switch (shortcutActionTick.action) {
      case 'mic':
        void handleToggleMic();
        break;
      case 'snap':
      case 'next-step':
        void handleSnap();
        break;
      case 'snip':
        void handleSnip();
        break;
      case 'panic-wipe':
        if (audioCaptureRef.current) {
          void audioCaptureRef.current.stop();
        }
        setFeedback(null);
        break;
    }
  }, [handleSnap, handleSnip, handleToggleMic, shortcutActionTick]);

  const handleCycleAudioMode = useCallback(() => {
    collapseAllMenus();
    const order: AudioSourceMode[] = ['dual', 'loopback', 'mic'];
    const next = order[(order.indexOf(settings.audioSourceMode) + 1) % order.length];
    void ipcClient.updateSettings({ audioSourceMode: next });
  }, [collapseAllMenus, settings.audioSourceMode]);

  const handleToggleLiveWatch = useCallback(() => {
    collapseAllMenus();
    if (!settings.liveWatchEnabled && aiBlockedReason) {
      setFeedback(aiBlockedReason);
      return;
    }
    void ipcClient.updateSettings({ liveWatchEnabled: !settings.liveWatchEnabled });
  }, [aiBlockedReason, collapseAllMenus, settings.liveWatchEnabled]);

  const handleToggleAnswer = useCallback(() => {
    collapseAllMenus();
    if (answerOpen) {
      void ipcClient.closeAnswer();
    } else {
      void ipcClient.openAnswer();
    }
  }, [answerOpen, collapseAllMenus]);

  const handleOpenSettings = useCallback(
    (tab?: SettingsTabId) => {
      collapseAllMenus();
      if (onOpenSettings) {
        onOpenSettings(tab);
      } else {
        void ipcClient.toggleSettings({ open: true, tab });
      }
    },
    [collapseAllMenus, onOpenSettings],
  );

  const handleSelectSkill = useCallback((id: string) => {
    void ipcClient.updateSettings({ activeSkill: id as SkillId });
  }, []);

  const handleSelectLanguage = useCallback((id: string) => {
    void ipcClient.updateSettings({ codingLanguage: id });
  }, []);

  const handleDragRegionMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, [role="listbox"], [data-no-drag="true"]')) {
      return;
    }
    void ipcClient.beginDrag('pill');
  }, []);

  const handleDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setFileDragActive(false);

      const file = e.dataTransfer?.files?.[0];
      if (!file) return;

      if (aiBlockedReason) {
        setFeedback(aiBlockedReason);
        return;
      }

      const filePath = getDroppedFilePath(file);
      const requestId = createRequestId('drop');

      try {
        if (filePath) {
          await ipcClient.solveDroppedFile({ requestId, filePath });
        } else {
          const text = await file.text();
          if (text.trim()) {
            await ipcClient.askPrompt({
              requestId,
              prompt: `Solve / analyze dropped file (${file.name}):\n\n${text.slice(0, 12000)}`,
              source: 'drop',
            });
          } else {
            setFeedback('Unable to read dropped file path in this environment.');
          }
        }
      } catch (err) {
        setFeedback(err instanceof Error ? err.message : String(err));
      }
    },
    [aiBlockedReason],
  );

  const surfaceStyle: React.CSSProperties | undefined = settings.stealth.opaqueMode
    ? undefined
    : {
        background: `rgba(11, 13, 18, ${Math.max(0.35, Math.min(0.98, settings.stealth.opacity)).toFixed(2)})`,
      };

  const activeBannerText =
    feedback ??
    audioError ??
    (!bannerDismissed && (aiBlockedReason || voiceBlockedReason)
      ? aiBlockedReason ?? voiceBlockedReason
      : null);

  const desiredPillMode: 'collapsed' | 'banner' | 'popover' =
    skillMenuOpen || langMenuOpen
      ? 'popover'
      : activeBannerText || fileDragActive
        ? 'banner'
        : 'collapsed';

  const lastPillModeRef = useRef<'collapsed' | 'banner' | 'popover' | null>(null);
  useEffect(() => {
    if (lastPillModeRef.current === desiredPillMode) return;
    lastPillModeRef.current = desiredPillMode;
    if (ipcClient.setPillHeight) {
      void ipcClient.setPillHeight(desiredPillMode);
    } else {
      void ipcClient.setPillPopover(desiredPillMode === 'popover');
    }
  }, [desiredPillMode]);

  const bannerTab: SettingsTabId =
    !readiness.aiReady || (activeBannerText && activeBannerText.toLowerCase().includes('models'))
      ? 'models'
      : 'voice';

  return (
    <div
      data-testid="command-pill"
      className="w-full h-full flex flex-col items-stretch p-1"
      onMouseEnter={cancelLeaveCollapse}
      onMouseLeave={scheduleLeaveCollapse}
      onDragOver={(e) => {
        e.preventDefault();
        setFileDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setFileDragActive(false);
        }
      }}
      onDrop={handleDrop}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          collapseAllMenus();
        }
      }}
    >
      <div
        data-testid="pill-drag-bar"
        onMouseDown={handleDragRegionMouseDown}
        style={surfaceStyle}
        className={`hud-surface h-[42px] shrink-0 w-full rounded-xl px-2 flex items-center justify-between gap-1 text-slate-200 select-none cursor-grab active:cursor-grabbing transition-shadow ${
          settings.stealth.opaqueMode ? 'opaque-mode' : ''
        } ${fileDragActive ? 'ring-2 ring-emerald-400/80' : ''}`}
      >
        {/* Drag Grip + Stealth LED */}
        <div
          className="flex items-center gap-1.5 pl-0.5 pr-1 py-1 shrink-0"
          title={stealth.summary}
        >
          <GripVertical className="w-3.5 h-3.5 text-slate-500 pointer-events-none" />
          <span
            data-testid="stealth-led"
            className={`h-2 w-2 rounded-full pointer-events-none transition-colors ${
              settings.stealth.clickThrough
                ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.75)]'
                : stealth.captureExcluded
                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]'
                  : 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.75)]'
            }`}
          />
        </div>

        {/* Capture Actions */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            data-testid="pill-snap-btn"
            aria-label={`Snap screen (${settings.keybinds.snapScreen})`}
            aria-disabled={Boolean(aiBlockedReason)}
            onClick={handleSnap}
            title={aiBlockedReason ?? `Snap screen & solve (${settings.keybinds.snapScreen})`}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors ${
              aiBlockedReason
                ? 'opacity-55 text-rose-300 hover:bg-rose-500/15 cursor-not-allowed'
                : 'hover:bg-white/10 text-slate-100 cursor-pointer'
            }`}
          >
            <Camera
              className={`w-3.5 h-3.5 ${aiBlockedReason ? 'text-rose-400' : 'text-emerald-300'}`}
            />
            <span>Snap</span>
          </button>

          <button
            type="button"
            data-testid="pill-snip-btn"
            aria-label={`Snip region (${settings.keybinds.snipRegion})`}
            aria-disabled={Boolean(aiBlockedReason)}
            onClick={handleSnip}
            title={aiBlockedReason ?? `Snip screen region (${settings.keybinds.snipRegion})`}
            className={`inline-flex items-center justify-center rounded-lg p-1.5 transition-colors ${
              aiBlockedReason
                ? 'opacity-55 text-rose-300 hover:bg-rose-500/15 cursor-not-allowed'
                : 'hover:bg-white/10 text-slate-300 hover:text-white cursor-pointer'
            }`}
          >
            <Crop className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="h-4 w-px bg-white/10 shrink-0" />

        {/* Audio & Live Watch */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            data-testid="pill-mic-btn"
            aria-label={
              listening
                ? `Stop voice listening (${settings.keybinds.toggleVoice})`
                : `Start voice listening (${settings.keybinds.toggleVoice})`
            }
            aria-pressed={listening}
            aria-disabled={Boolean(!listening && voiceBlockedReason)}
            onClick={handleToggleMic}
            title={
              !listening && voiceBlockedReason
                ? voiceBlockedReason
                : `Toggle real-time speech listening (${settings.keybinds.toggleVoice})`
            }
            className={`relative inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors ${
              listening
                ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/35 cursor-pointer'
                : voiceBlockedReason
                  ? 'opacity-55 bg-rose-500/10 text-rose-300 border border-rose-400/25 hover:bg-rose-500/20 cursor-not-allowed'
                  : 'hover:bg-white/10 text-slate-300 cursor-pointer'
            }`}
          >
            {listening ? (
              <>
                <Mic className="w-3.5 h-3.5 text-cyan-300 led-pulse" />
                <span className="text-[10px] font-mono">LIVE</span>
              </>
            ) : (
              <MicOff className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            type="button"
            data-testid="pill-audio-mode-btn"
            aria-label={`Audio source mode: ${settings.audioSourceMode}`}
            onClick={handleCycleAudioMode}
            title="Cycle audio source: Dual / Loopback (System) / Mic"
            className="rounded px-1.5 py-0.5 text-[10px] font-mono uppercase tracking-wider text-slate-400 hover:text-slate-100 hover:bg-white/10 transition-colors cursor-pointer"
          >
            {settings.audioSourceMode === 'dual'
              ? 'DUAL'
              : settings.audioSourceMode === 'loopback'
                ? 'SYS'
                : 'MIC'}
          </button>

          <button
            type="button"
            data-testid="pill-watch-btn"
            aria-label="Toggle Live Watch"
            aria-pressed={settings.liveWatchEnabled}
            onClick={handleToggleLiveWatch}
            title={
              settings.liveWatchEnabled
                ? `Live Watch active (every ${Math.round(settings.liveWatchIntervalMs / 1000)}s)`
                : 'Enable Live Watch auto-solve on screen changes'
            }
            className={`inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[10px] font-mono transition-colors cursor-pointer ${
              settings.liveWatchEnabled
                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/35'
                : 'text-slate-400 hover:text-slate-100 hover:bg-white/10'
            }`}
          >
            <Radio
              className={`w-3.5 h-3.5 ${settings.liveWatchEnabled ? 'text-emerald-300 led-pulse' : ''}`}
            />
            <span className="hidden sm:inline">Watch</span>
          </button>
        </div>

        <div className="h-4 w-px bg-white/10 shrink-0" />

        {/* In-DOM Skill & Coding Language Selectors */}
        <div className="flex items-center gap-0.5 shrink-0" data-no-drag="true">
          <DropdownMenu
            value={settings.activeSkill}
            options={skillOptions}
            collapseSignal={collapseSignal}
            maxHeightClass="max-h-[210px]"
            ariaLabel="Active Skill"
            testId="pill-skill-dropdown"
            onSelect={handleSelectSkill}
            onOpenChange={(open) => {
              cancelLeaveCollapse();
              setSkillMenuOpen(open);
              notifyPopover(open || langMenuOpen);
            }}
          />

          {activeSkillMeta.requiresCodeLanguage !== false && (
            <DropdownMenu
              value={settings.codingLanguage}
              options={languageOptions}
              align="right"
              collapseSignal={collapseSignal}
              maxHeightClass="max-h-[190px]"
              ariaLabel="Coding Language"
              testId="pill-lang-dropdown"
              onSelect={handleSelectLanguage}
              onOpenChange={(open) => {
                cancelLeaveCollapse();
                setLangMenuOpen(open);
                notifyPopover(skillMenuOpen || open);
              }}
            />
          )}
        </div>

        <div className="h-4 w-px bg-white/10 shrink-0" />

        {/* Right Controls */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            data-testid="pill-answer-btn"
            aria-label={`Toggle Answer Deck (${settings.keybinds.openChat})`}
            aria-pressed={answerOpen}
            onClick={handleToggleAnswer}
            title={`Toggle Answer & Chat Deck (${settings.keybinds.openChat})`}
            className={`rounded-lg p-1.5 transition-colors cursor-pointer ${
              answerOpen
                ? 'bg-white/15 text-white'
                : 'text-slate-300 hover:bg-white/10 hover:text-white'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            data-testid="pill-settings-btn"
            aria-label={`Open Settings (${settings.keybinds.openSettings})`}
            onClick={() => handleOpenSettings()}
            title={`Settings & API Keys (${settings.keybinds.openSettings})`}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
          >
            {stealth.captureExcluded ? (
              <Settings className="w-3.5 h-3.5" />
            ) : (
              <Shield className="w-3.5 h-3.5 text-rose-400" />
            )}
          </button>

          <button
            type="button"
            data-testid="pill-clickthrough-btn"
            aria-label={`Toggle Click-Through (${settings.keybinds.toggleClickThrough})`}
            aria-pressed={settings.stealth.clickThrough}
            onClick={() => {
              collapseAllMenus();
              void ipcClient.toggleClickThrough();
            }}
            title={`Click-through overlay (${settings.keybinds.toggleClickThrough})`}
            className={`rounded-lg p-1.5 transition-colors cursor-pointer ${
              settings.stealth.clickThrough
                ? 'bg-amber-500/20 text-amber-300'
                : 'text-slate-300 hover:bg-white/10 hover:text-white'
            }`}
          >
            <MousePointerClick className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            data-testid="pill-hide-btn"
            aria-label={`Hide or Show HUD (${settings.keybinds.toggleVisibility})`}
            onClick={() => {
              collapseAllMenus();
              void ipcClient.toggleVisibility();
            }}
            title={`Hide / Show HUD (${settings.keybinds.toggleVisibility})`}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-slate-100 transition-colors cursor-pointer"
          >
            {stealth.clickThrough ? (
              <Eye className="w-3.5 h-3.5" />
            ) : (
              <EyeOff className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            type="button"
            data-testid="pill-panic-btn"
            aria-label={`Panic Wipe (${settings.keybinds.panicWipe})`}
            onClick={() => {
              collapseAllMenus();
              if (audioCaptureRef.current) {
                void audioCaptureRef.current.stop();
              }
              void ipcClient.panicWipe();
            }}
            title={`Panic Wipe: hide all, stop audio & clear active session (${settings.keybinds.panicWipe})`}
            className="rounded-lg p-1.5 text-rose-400/80 hover:bg-rose-500/20 hover:text-rose-200 transition-colors cursor-pointer"
          >
            <Flame className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Drop hint or readiness/error status banner */}
      {fileDragActive && !activeBannerText && (
        <div
          data-testid="pill-drop-banner"
          className="mx-auto mt-1 rounded-lg border border-emerald-400/40 bg-[#0b0d12]/95 px-3 py-1 text-[10px] font-medium text-emerald-200 shadow-lg"
        >
          Drop image, screenshot, or code file to solve instantly
        </div>
      )}

      {activeBannerText && !skillMenuOpen && !langMenuOpen && (
        <div
          role="alert"
          data-testid="pill-status-banner"
          className="mx-auto mt-1 max-w-[600px] flex items-center gap-1.5 rounded-lg border border-rose-400/35 bg-[#0b0d12]/95 px-2.5 py-1 text-[10px] text-rose-200 shadow-lg"
        >
          <AlertCircle className="w-3 h-3 text-rose-300 shrink-0" />
          <span className="truncate" title={activeBannerText}>
            {activeBannerText}
          </span>
          {(errorNeedsSettingsAction(activeBannerText) ||
            !readiness.aiReady ||
            !readiness.sttReady) && (
            <button
              type="button"
              data-testid="pill-banner-settings-btn"
              onClick={() => {
                setFeedback(null);
                onDismissAudioError?.();
                handleOpenSettings(bannerTab);
              }}
              className="shrink-0 rounded bg-white/15 hover:bg-white/25 px-1.5 py-0.5 text-[9px] font-medium text-white cursor-pointer"
            >
              Open Settings
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss status message"
            onClick={() => {
              setFeedback(null);
              setBannerDismissed(true);
              onDismissAudioError?.();
            }}
            className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}
    </div>
  );
}
