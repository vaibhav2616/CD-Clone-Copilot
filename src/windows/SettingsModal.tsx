import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  Clipboard,
  Cpu,
  History,
  Info,
  KeyRound,
  Keyboard,
  Mic,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  CODING_LANGUAGES,
  CUSTOM_PLACEHOLDER_BASE_URL,
  DEFAULT_GEMINI_DIRECT_QA_MODEL,
  DEFAULT_GEMINI_LIVE_MODEL,
  PROVIDER_PRESETS,
  UNIFIED_SKILLS,
  findProviderPreset,
} from '@shared/catalog';
import {
  DEFAULT_KEYBINDS,
  KEYBIND_METADATA,
  isValidAccelerator,
  normalizeAccelerator,
} from '@shared/shortcuts';
import type {
  AppSettings,
  AudioSourceMode,
  CandidateProfile,
  ChatSession,
  DailyLimitsEntry,
  GeminiLiveMode,
  ImageQuality,
  KeybindActionId,
  LlmProviderId,
  LogEntry,
  LogFilterLevel,
  ProviderRoute,
  SettingsTabId,
  SkillGroup,
  SkillId,
  StealthStatus,
  SttEngineMode,
} from '@shared/types';
import { DropdownMenu } from '@/components/DropdownMenu';
import { ModelPicker } from '@/components/ModelPicker';
import { getDroppedFilePath, ipcClient } from '@/lib/ipcClient';
import { evaluateReadiness } from '@/lib/readiness';
import { HistoryTab } from './HistoryTab';

export interface SettingsModalProps {
  os: string;
  version: string;
  settings: AppSettings;
  stealth: StealthStatus;
  apiKeysConfigured: Record<string, boolean>;
  sessions: ChatSession[];
  activeChatId: string;
  profile: CandidateProfile;
  limits: DailyLimitsEntry;
  requestedTab?: { tab: SettingsTabId; tick: number } | null;
  onSettingsChange?: (next: AppSettings) => void;
  onProfileChange?: (next: CandidateProfile) => void;
  onLimitsChange?: (next: DailyLimitsEntry) => void;
}

const TABS: Array<{ id: SettingsTabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'models', label: 'AI Models', icon: Cpu },
  { id: 'voice', label: 'Audio & Voice', icon: Mic },
  { id: 'skills', label: 'Skills & Context', icon: Sparkles },
  { id: 'history', label: 'History', icon: History },
  { id: 'stealth', label: 'Stealth & Shortcuts', icon: ShieldCheck },
  { id: 'logs', label: 'Logs', icon: Activity },
  { id: 'about', label: 'About', icon: Info },
];

const SKILL_GROUPS: Array<{ id: SkillGroup; title: string }> = [
  { id: 'technical', title: 'Technical' },
  { id: 'live_call', title: 'Live Call & Coaching' },
  { id: 'general', title: 'General & Custom' },
];

function ensureAllProviderRoutes(routes: ProviderRoute[]): ProviderRoute[] {
  const out = routes.map((r) => ({ ...r }));
  for (const preset of PROVIDER_PRESETS) {
    if (!out.some((r) => r.provider === preset.id)) {
      out.push({
        provider: preset.id,
        model: preset.defaultModel,
        baseUrl: preset.defaultBaseUrl,
        enabled: false,
      });
    }
  }
  return out;
}

export function SettingsModal({
  os,
  version,
  settings,
  stealth,
  apiKeysConfigured,
  sessions,
  activeChatId,
  profile,
  limits,
  requestedTab = null,
  onSettingsChange,
  onProfileChange,
  onLimitsChange,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>('models');
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [keyFeedback, setKeyFeedback] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [verifyingProvider, setVerifyingProvider] = useState<string | null>(null);
  const [profileDraft, setProfileDraft] = useState<CandidateProfile>(() => ({ ...profile }));
  const [profileSavedMsg, setProfileSavedMsg] = useState<string | null>(null);
  const [resumeDragOver, setResumeDragOver] = useState(false);
  const [customSkillText, setCustomSkillText] = useState('');
  const [customSkillStatus, setCustomSkillStatus] = useState<string | null>(null);

  const [keybindInputs, setKeybindInputs] = useState<Record<string, string>>(() => ({
    ...settings.keybinds,
  }));
  const [keybindError, setKeybindError] = useState<string | null>(null);
  const [confirmClearAllData, setConfirmClearAllData] = useState(false);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logFilter, setLogFilter] = useState<LogFilterLevel>('ALL');

  const routes = useMemo(() => ensureAllProviderRoutes(settings.routes), [settings.routes]);
  const readiness = useMemo(
    () => evaluateReadiness(settings, apiKeysConfigured),
    [apiKeysConfigured, settings],
  );

  useEffect(() => {
    setProfileDraft({ ...profile });
  }, [profile]);

  useEffect(() => {
    setKeybindInputs({ ...settings.keybinds });
  }, [settings.keybinds]);

  useEffect(() => {
    if (requestedTab?.tab) {
      setActiveTab(requestedTab.tab);
    }
  }, [requestedTab]);

  useEffect(() => {
    const onMouseUp = () => void ipcClient.endDrag();
    window.addEventListener('mouseup', onMouseUp);
    return () => window.removeEventListener('mouseup', onMouseUp);
  }, []);

  const refreshLogs = useCallback(async () => {
    try {
      const items = await ipcClient.getLogs();
      setLogs(items);
    } catch {
      // ignore
    }
  }, []);

  const refreshLimits = useCallback(async () => {
    try {
      const next = await ipcClient.getTodayLimits();
      onLimitsChange?.(next);
    } catch {
      // ignore
    }
  }, [onLimitsChange]);

  useEffect(() => {
    if (activeTab === 'logs') {
      void refreshLogs();
    } else if (activeTab === 'models') {
      void refreshLimits();
    }
  }, [activeTab, refreshLimits, refreshLogs]);

  useEffect(() => {
    if (activeTab !== 'skills') return;
    let active = true;
    setCustomSkillStatus(null);
    void ipcClient
      .getCustomSkill?.(settings.activeSkill)
      .then((content) => {
        if (active) {
          setCustomSkillText(content ?? '');
        }
      })
      .catch(() => {
        if (active) setCustomSkillText('');
      });
    return () => {
      active = false;
    };
  }, [activeTab, settings.activeSkill]);

  const commitSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      const merged: AppSettings = {
        ...settings,
        ...patch,
        stealth: {
          ...settings.stealth,
          ...(patch.stealth ?? {}),
        },
        keybinds: {
          ...settings.keybinds,
          ...(patch.keybinds ?? {}),
        },
        routes: patch.routes ?? settings.routes,
      };
      onSettingsChange?.(merged);
      void ipcClient.updateSettings(patch);
    },
    [onSettingsChange, settings],
  );

  const updateRoute = (provider: LlmProviderId, patch: Partial<ProviderRoute>) => {
    const nextRoutes = routes.map((r) =>
      r.provider === provider ? { ...r, ...patch } : r,
    );
    commitSettings({ routes: nextRoutes });
  };

  const moveRoute = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= routes.length) return;
    const nextRoutes = [...routes];
    const [item] = nextRoutes.splice(index, 1);
    nextRoutes.splice(target, 0, item);
    commitSettings({ routes: nextRoutes });
  };

  const handleSaveApiKey = async (provider: LlmProviderId) => {
    const raw = (keyDrafts[provider] ?? '').trim();
    if (!raw) {
      setKeyFeedback((prev) => ({
        ...prev,
        [provider]: { ok: false, text: 'Enter an API key before saving.' },
      }));
      return;
    }
    try {
      await ipcClient.setApiKey({ provider, apiKey: raw });
      setKeyDrafts((prev) => ({ ...prev, [provider]: '' }));
      setKeyFeedback((prev) => ({
        ...prev,
        [provider]: { ok: true, text: 'Saved securely via Windows DPAPI.' },
      }));
    } catch (err) {
      setKeyFeedback((prev) => ({
        ...prev,
        [provider]: {
          ok: false,
          text: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  };

  const handleVerifyApiKey = async (route: ProviderRoute) => {
    setVerifyingProvider(route.provider);
    try {
      const typed = (keyDrafts[route.provider] ?? '').trim() || undefined;
      const msg = await ipcClient.verifyApiKey({
        provider: route.provider,
        apiKey: typed,
        baseUrl: route.baseUrl,
      });
      if (typed) {
        await ipcClient.setApiKey({ provider: route.provider, apiKey: typed });
        setKeyDrafts((prev) => ({ ...prev, [route.provider]: '' }));
      }
      setKeyFeedback((prev) => ({
        ...prev,
        [route.provider]: { ok: true, text: msg },
      }));
    } catch (err) {
      setKeyFeedback((prev) => ({
        ...prev,
        [route.provider]: {
          ok: false,
          text: err instanceof Error ? err.message : String(err),
        },
      }));
    } finally {
      setVerifyingProvider(null);
    }
  };

  const handleSaveProfile = async () => {
    const next: CandidateProfile = {
      ...profileDraft,
      updatedAt: Date.now(),
    };
    const saved = await ipcClient.saveProfile(next);
    onProfileChange?.(saved);
    setProfileSavedMsg('Candidate profile saved.');
    setTimeout(() => setProfileSavedMsg(null), 2500);
  };

  const handleResumeDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setResumeDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    try {
      const filePath = getDroppedFilePath(file);
      let text = '';
      if (filePath) {
        text = await ipcClient.readDroppedText({ filePath });
      }
      if (!text) {
        text = await file.text();
      }
      if (text.trim()) {
        setProfileDraft((prev) => ({
          ...prev,
          resumeSummary: text.trim().slice(0, 8000),
        }));
        setProfileSavedMsg(`Loaded ${file.name} into Resume Summary (click Save Profile).`);
      }
    } catch (err) {
      setProfileSavedMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCommitKeybind = (id: KeybindActionId) => {
    const raw = keybindInputs[id] ?? '';
    const normalized = normalizeAccelerator(raw);
    if (!normalized || !isValidAccelerator(normalized, true)) {
      setKeybindError(
        `Invalid shortcut "${raw}". Use modifier + key (e.g. Ctrl+Shift+S, Alt+R).`,
      );
      return;
    }
    setKeybindError(null);
    setKeybindInputs((prev) => ({ ...prev, [id]: normalized }));
    commitSettings({
      keybinds: {
        ...settings.keybinds,
        [id]: normalized,
      },
    });
  };

  const filteredLogs = useMemo(() => {
    if (logFilter === 'ALL') return logs;
    return logs.filter((l) => l.level === logFilter);
  }, [logFilter, logs]);

  return (
    <div data-testid="settings-modal" className="w-full h-full p-2">
      <div
        className="hud-surface opaque-mode w-full h-full rounded-2xl overflow-hidden flex flex-col text-slate-100 border border-white/15"
        style={{ background: '#0d1118' }}
      >
        {/* Top Bar */}
        <header
          onMouseDown={(e) => {
            if (e.button === 0 && !(e.target as HTMLElement).closest('button')) {
              void ipcClient.beginDrag('settings');
            }
          }}
          className="px-5 py-3 border-b border-white/10 bg-white/[0.02] flex items-center justify-between gap-3 select-none cursor-grab active:cursor-grabbing shrink-0"
        >
          <div className="flex items-center gap-2.5">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                stealth.captureExcluded ? 'bg-emerald-400' : 'bg-rose-400'
              }`}
              title={stealth.summary}
            />
            <div>
              <h1 className="text-sm font-semibold text-white">
                Copilot Settings &amp; History
              </h1>
              <p className="text-[11px] text-slate-400">
                {readiness.aiReady ? 'AI Ready' : readiness.aiReason}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="settings-quit-btn"
              onClick={() => void ipcClient.quit()}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-[11px] text-rose-200 cursor-pointer"
              title="Quit application completely"
            >
              <Power className="w-3 h-3" />
              <span>Quit</span>
            </button>

            <button
              type="button"
              data-testid="settings-close-btn"
              aria-label="Close Settings"
              onClick={() => void ipcClient.toggleSettings({ open: false })}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Body: Left Tab Rail + Right Content */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <nav
            role="tablist"
            aria-label="Settings sections"
            className="w-48 shrink-0 border-r border-white/10 bg-black/20 p-2.5 space-y-1 overflow-y-auto hud-scroll"
          >
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  className={`w-full flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] border border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </nav>

          <main className="flex-1 min-w-0 min-h-0 overflow-y-auto hud-scroll p-5">
            {actionBanner && (
              <div className="mb-4 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200 flex items-center justify-between">
                <span>{actionBanner}</span>
                <button
                  type="button"
                  onClick={() => setActionBanner(null)}
                  className="text-emerald-300 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* TAB 1: AI MODELS */}
            {activeTab === 'models' && (
              <div data-testid="panel-models" className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-white">
                      Free AI Providers &amp; Failover Priority
                    </h2>
                    <p className="text-xs text-slate-400">
                      Enabled routes run top-to-bottom with pre-token auto-failover. Keys are DPAPI-encrypted.
                    </p>
                  </div>
                </div>

                {/* Gemini & Groq Special Options */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">
                        Google Search Grounding (Gemini)
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Allow Gemini routes to search live web facts.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      data-testid="toggle-google-search"
                      checked={settings.googleSearchEnabled}
                      onChange={(e) =>
                        commitSettings({ googleSearchEnabled: e.target.checked })
                      }
                      className="w-4 h-4 accent-emerald-400 cursor-pointer"
                    />
                  </label>

                  <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">
                        Disable Groq Thinking Overhead
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Suppresses verbose reasoning tokens on Qwen3 / GPT-OSS.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      data-testid="toggle-groq-thinking"
                      checked={settings.disableGroqThinking}
                      onChange={(e) =>
                        commitSettings({ disableGroqThinking: e.target.checked })
                      }
                      className="w-4 h-4 accent-emerald-400 cursor-pointer"
                    />
                  </label>
                </div>

                {/* 7 Provider Route Cards */}
                <div className="space-y-3">
                  {routes.map((route, idx) => {
                    const preset = findProviderPreset(route.provider);
                    const hasKey = Boolean(apiKeysConfigured[route.provider]);
                    const fb = keyFeedback[route.provider];
                    const isPlaceholderCustom =
                      route.provider === 'custom' &&
                      (!route.baseUrl?.trim() ||
                        route.baseUrl.trim() === CUSTOM_PLACEHOLDER_BASE_URL);

                    return (
                      <div
                        key={route.provider}
                        data-testid={`provider-card-${route.provider}`}
                        className={`rounded-xl border p-3.5 space-y-3 transition-colors ${
                          route.enabled
                            ? 'border-emerald-400/35 bg-emerald-500/[0.04]'
                            : 'border-white/10 bg-white/[0.02]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-white">
                                {preset.name}
                              </span>
                              {preset.isFreeTier && (
                                <span className="rounded-full bg-emerald-500/15 border border-emerald-400/30 px-2 py-0.5 text-[9px] font-mono text-emerald-200">
                                  FREE
                                </span>
                              )}
                              {preset.requiresKey && (
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[9px] font-mono ${
                                    hasKey
                                      ? 'bg-emerald-500/20 text-emerald-200'
                                      : 'bg-white/10 text-slate-400'
                                  }`}
                                >
                                  {hasKey ? 'KEY SAVED' : 'NO KEY'}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-400 mt-0.5">{preset.hint}</p>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              aria-label={`Move ${route.provider} up`}
                              disabled={idx === 0}
                              onClick={() => moveRoute(idx, -1)}
                              className="rounded p-1 text-slate-400 hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Move ${route.provider} down`}
                              disabled={idx === routes.length - 1}
                              onClick={() => moveRoute(idx, 1)}
                              className="rounded p-1 text-slate-400 hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>

                            <label className="inline-flex items-center gap-1.5 ml-1 rounded-lg border border-white/10 bg-black/30 px-2 py-1 text-[11px] cursor-pointer">
                              <input
                                type="checkbox"
                                data-testid={`provider-enable-${route.provider}`}
                                checked={route.enabled}
                                onChange={(e) =>
                                  updateRoute(route.provider, { enabled: e.target.checked })
                                }
                                className="w-3.5 h-3.5 accent-emerald-400 cursor-pointer"
                              />
                              <span>Enabled</span>
                            </label>
                          </div>
                        </div>

                        {/* Base URL for Ollama / Custom */}
                        {(route.provider === 'ollama' || route.provider === 'custom') && (
                          <div className="space-y-1">
                            <label className="block text-[10px] font-mono uppercase tracking-wider text-slate-400">
                              Base URL
                            </label>
                            <input
                              type="text"
                              value={route.baseUrl ?? ''}
                              onChange={(e) =>
                                updateRoute(route.provider, { baseUrl: e.target.value })
                              }
                              aria-label={`${route.provider} Base URL`}
                              placeholder={
                                route.provider === 'ollama'
                                  ? 'http://127.0.0.1:11434'
                                  : 'http://127.0.0.1:1234/v1'
                              }
                              className="w-full rounded-lg border border-white/12 bg-black/35 px-2.5 py-1.5 text-xs font-mono text-slate-100 outline-none focus:border-emerald-400/50"
                            />
                            {isPlaceholderCustom && (
                              <div
                                data-testid="custom-placeholder-warning"
                                className="flex items-center gap-1.5 text-[11px] text-amber-300"
                              >
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  Placeholder URL ({CUSTOM_PLACEHOLDER_BASE_URL}) is blocked for safety. Enter your real local/compatible endpoint.
                                </span>
                              </div>
                            )}
                          </div>
                        )}

                        {/* API Key input */}
                        {preset.requiresKey && (
                          <div className="flex items-center gap-1.5">
                            <div className="relative flex-1">
                              <KeyRound className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                              <input
                                type="password"
                                value={keyDrafts[route.provider] ?? ''}
                                onChange={(e) =>
                                  setKeyDrafts((prev) => ({
                                    ...prev,
                                    [route.provider]: e.target.value,
                                  }))
                                }
                                placeholder={
                                  hasKey
                                    ? '•••••••••••••••• (enter new key to replace)'
                                    : `Enter ${route.provider} API key`
                                }
                                aria-label={`${route.provider} API key`}
                                data-testid={`api-key-input-${route.provider}`}
                                className="w-full rounded-lg border border-white/12 bg-black/35 pl-8 pr-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-emerald-400/50"
                              />
                            </div>

                            <button
                              type="button"
                              data-testid={`save-key-btn-${route.provider}`}
                              onClick={() => void handleSaveApiKey(route.provider)}
                              className="rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1.5 text-[11px] font-medium text-white cursor-pointer"
                            >
                              Save Key
                            </button>

                            <button
                              type="button"
                              data-testid={`verify-key-btn-${route.provider}`}
                              disabled={verifyingProvider === route.provider}
                              onClick={() => void handleVerifyApiKey(route)}
                              className="rounded-lg border border-cyan-400/30 bg-cyan-500/15 hover:bg-cyan-500/25 px-2.5 py-1.5 text-[11px] text-cyan-200 cursor-pointer disabled:opacity-50"
                            >
                              {verifyingProvider === route.provider ? 'Verifying...' : 'Verify Key'}
                            </button>
                          </div>
                        )}

                        {fb && (
                          <div
                            className={`text-[11px] rounded-lg px-2.5 py-1 border ${
                              fb.ok
                                ? 'bg-emerald-500/10 border-emerald-400/25 text-emerald-200'
                                : 'bg-rose-500/10 border-rose-400/25 text-rose-200'
                            }`}
                          >
                            {fb.text}
                          </div>
                        )}

                        <ModelPicker
                          provider={route.provider}
                          model={route.model}
                          baseUrl={route.baseUrl}
                          apiKeyDraft={keyDrafts[route.provider]}
                          onChangeModel={(model) => updateRoute(route.provider, { model })}
                          onListModels={(provider, key, baseUrl) =>
                            ipcClient.listModels({ provider, apiKey: key, baseUrl })
                          }
                          onTestRoute={() =>
                            ipcClient.testRoute({
                              route,
                              apiKey: keyDrafts[route.provider]?.trim() || undefined,
                            })
                          }
                        />
                      </div>
                    );
                  })}
                </div>

                {/* Advisory Today's Free-Tier Usage */}
                <div
                  data-testid="advisory-limits-panel"
                  className="rounded-xl border border-white/10 bg-white/[0.03] p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-xs font-semibold text-white">
                        Today&apos;s Free-Tier Usage ({limits.date}) — Advisory Only
                      </h3>
                      <p className="text-[11px] text-slate-400">
                        Tracks local BYOK request/char volume for visibility. Requests are never blocked.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void refreshLimits()}
                      className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1 text-[11px] text-slate-200 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Refresh</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div className="rounded-lg bg-black/30 border border-white/10 p-2">
                      <div className="text-slate-400">Gemini Flash</div>
                      <div className="font-mono text-emerald-300 mt-0.5">
                        {limits.gemini.flashCount} / 20 RPD
                      </div>
                    </div>
                    <div className="rounded-lg bg-black/30 border border-white/10 p-2">
                      <div className="text-slate-400">Gemini Flash-Lite</div>
                      <div className="font-mono text-emerald-300 mt-0.5">
                        {limits.gemini.flashLiteCount} / 20 RPD
                      </div>
                    </div>
                    <div className="rounded-lg bg-black/30 border border-white/10 p-2">
                      <div className="text-slate-400">Groq Free</div>
                      <div className="font-mono text-cyan-300 mt-0.5">
                        {limits.groq.totalRequests} req ·{' '}
                        {Math.round(limits.groq.totalChars / 1000)}k chars
                      </div>
                    </div>
                    <div className="rounded-lg bg-black/30 border border-white/10 p-2">
                      <div className="text-slate-400">OpenRouter / Local</div>
                      <div className="font-mono text-slate-200 mt-0.5">
                        {limits.openrouter.totalRequests + limits.other.totalRequests} req
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: AUDIO & VOICE */}
            {activeTab === 'voice' && (
              <div data-testid="panel-voice" className="space-y-4">
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    Audio Capture &amp; Speech-to-Text
                  </h2>
                  <p className="text-xs text-slate-400">
                    CommandPill captures system WASAPI loopback and/or microphone into 16kHz PCM16.
                  </p>
                </div>

                {/* STT Engine */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-200">
                    Speech-to-Text Engine
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        {
                          id: 'gemini_live',
                          label: 'Gemini Live WebSocket',
                          desc: 'Low-latency real-time streaming STT',
                        },
                        {
                          id: 'groq_whisper',
                          label: 'Groq Whisper Turbo',
                          desc: 'Fast HTTP multipart whisper-large-v3-turbo',
                        },
                        {
                          id: 'local_whisper',
                          label: 'Local Whisper HTTP',
                          desc: 'Offline whisper.cpp (/inference) or OpenAI compat',
                        },
                        {
                          id: 'manual',
                          label: 'Manual (Disabled)',
                          desc: 'Use Snap, Snip & typed prompts only',
                        },
                      ] as Array<{ id: SttEngineMode; label: string; desc: string }>
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`stt-engine-${item.id}`}
                        onClick={() => commitSettings({ sttEngine: item.id })}
                        className={`rounded-xl border p-3 text-left cursor-pointer ${
                          settings.sttEngine === item.id
                            ? 'bg-cyan-500/15 border-cyan-400/40 text-white'
                            : 'bg-white/[0.03] border-white/10 text-slate-300 hover:bg-white/[0.07]'
                        }`}
                      >
                        <div className="text-xs font-semibold">{item.label}</div>
                        <div className="text-[11px] text-slate-400 mt-0.5">{item.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Gemini Live Mode & Model */}
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 space-y-3">
                  <div className="text-xs font-semibold text-white">Gemini Live Options</div>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        {
                          id: 'stt_then_router',
                          label: 'STT -> AI Router (Recommended)',
                          desc: 'Transcribes live speech, then routes through your prioritized models.',
                        },
                        {
                          id: 'direct_qa',
                          label: 'Direct Live Q&A',
                          desc: 'Streams multimodal audio directly to Gemini Live Flash Preview.',
                        },
                      ] as Array<{ id: GeminiLiveMode; label: string; desc: string }>
                    ).map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() =>
                          commitSettings({
                            geminiLiveMode: mode.id,
                            geminiLiveModel:
                              mode.id === 'direct_qa'
                                ? DEFAULT_GEMINI_DIRECT_QA_MODEL
                                : DEFAULT_GEMINI_LIVE_MODEL,
                          })
                        }
                        className={`rounded-lg border p-2.5 text-left cursor-pointer ${
                          settings.geminiLiveMode === mode.id
                            ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-100'
                            : 'bg-black/25 border-white/10 text-slate-300 hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="text-xs font-medium">{mode.label}</div>
                        <div className="text-[10px] text-slate-400 mt-0.5">{mode.desc}</div>
                      </button>
                    ))}
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] text-slate-300">
                      Gemini Live Model
                    </label>
                    <input
                      type="text"
                      value={settings.geminiLiveModel}
                      onChange={(e) => commitSettings({ geminiLiveModel: e.target.value })}
                      className="w-full rounded-lg border border-white/12 bg-black/35 px-2.5 py-1.5 text-xs font-mono text-slate-100 outline-none focus:border-emerald-400/50"
                    />
                  </div>
                </div>

                {/* Audio Source Mode */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-200">
                    Audio Source Mode
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: 'dual', label: 'Dual (Loopback + Mic)' },
                        { id: 'loopback', label: 'System Loopback' },
                        { id: 'mic', label: 'Microphone Only' },
                      ] as Array<{ id: AudioSourceMode; label: string }>
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => commitSettings({ audioSourceMode: m.id })}
                        className={`rounded-lg border px-3 py-2 text-xs font-medium cursor-pointer ${
                          settings.audioSourceMode === m.id
                            ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                            : 'bg-white/[0.03] border-white/10 text-slate-300 hover:bg-white/[0.07]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Local Whisper & VAD */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-slate-300">
                      Local Whisper Endpoint URL
                    </label>
                    <input
                      type="text"
                      value={settings.localWhisperUrl}
                      onChange={(e) => commitSettings({ localWhisperUrl: e.target.value })}
                      className="w-full rounded-lg border border-white/12 bg-black/35 px-2.5 py-1.5 text-xs font-mono text-slate-100 outline-none focus:border-emerald-400/50"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] text-slate-300">
                      Whisper Language (ISO 639-1)
                    </label>
                    <input
                      type="text"
                      value={settings.whisperLanguage}
                      onChange={(e) => commitSettings({ whisperLanguage: e.target.value })}
                      className="w-full rounded-lg border border-white/12 bg-black/35 px-2.5 py-1.5 text-xs font-mono text-slate-100 outline-none focus:border-emerald-400/50"
                    />
                  </div>
                </div>

                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span>VAD End-of-Turn Silence</span>
                    <span className="font-mono text-cyan-300">{settings.vadSilenceMs} ms</span>
                  </div>
                  <input
                    type="range"
                    min={300}
                    max={5000}
                    step={100}
                    value={settings.vadSilenceMs}
                    onChange={(e) =>
                      commitSettings({ vadSilenceMs: Number(e.target.value) })
                    }
                    className="w-full accent-cyan-400 cursor-pointer"
                  />
                </div>

                <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-3 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-white">Live Captions Strip</div>
                    <div className="text-[11px] text-slate-400">
                      Show real-time You / Interviewer captions inside AnswerDeck.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.liveCaptions}
                    onChange={(e) => commitSettings({ liveCaptions: e.target.checked })}
                    className="w-4 h-4 accent-emerald-400 cursor-pointer"
                  />
                </label>
              </div>
            )}

            {/* TAB 3: SKILLS & CONTEXT */}
            {activeTab === 'skills' && (
              <div data-testid="panel-skills" className="space-y-5">
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    Skills, Capture &amp; Candidate Context
                  </h2>
                  <p className="text-xs text-slate-400">
                    Choose one of 14 unified coaching/technical presets and personalize your resume context.
                  </p>
                </div>

                {/* 14 Unified Skills */}
                <div className="space-y-3">
                  {SKILL_GROUPS.map((grp) => (
                    <div key={grp.id} className="space-y-1.5">
                      <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                        {grp.title}
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {UNIFIED_SKILLS.filter((s) => s.group === grp.id).map((skill) => {
                          const active = settings.activeSkill === skill.id;
                          return (
                            <button
                              key={skill.id}
                              type="button"
                              data-testid={`skill-btn-${skill.id}`}
                              onClick={() => commitSettings({ activeSkill: skill.id as SkillId })}
                              className={`rounded-xl border p-2.5 text-left cursor-pointer transition-colors ${
                                active
                                  ? 'bg-emerald-500/15 border-emerald-400/40 text-white'
                                  : 'bg-white/[0.03] border-white/10 text-slate-300 hover:bg-white/[0.07]'
                              }`}
                            >
                              <div className="text-xs font-semibold">{skill.name}</div>
                              <div className="text-[10px] text-slate-400 mt-0.5 line-clamp-2">
                                {skill.description}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Coding Language & Output / Capture Options */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-200">
                      Coding Language (15 Languages)
                    </label>
                    <DropdownMenu
                      value={settings.codingLanguage}
                      compact={false}
                      ariaLabel="Coding Language"
                      buttonClassName="w-full py-1.5"
                      options={CODING_LANGUAGES.map((l) => ({
                        id: l.id,
                        label: l.label,
                      }))}
                      onSelect={(id) => commitSettings({ codingLanguage: id })}
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-200">
                      Vision Screenshot Quality
                    </label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(['low', 'medium', 'high'] as ImageQuality[]).map((q) => (
                        <button
                          key={q}
                          type="button"
                          onClick={() => commitSettings({ imageQuality: q })}
                          className={`rounded-lg border py-1.5 text-xs capitalize cursor-pointer ${
                            settings.imageQuality === q
                              ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                              : 'bg-white/[0.03] border-white/10 text-slate-300'
                          }`}
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-3 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">Comment-Free Code</div>
                      <div className="text-[11px] text-slate-400">
                        Instruct AI to omit code comments.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.stripCommentsFromCode}
                      onChange={(e) =>
                        commitSettings({ stripCommentsFromCode: e.target.checked })
                      }
                      className="w-4 h-4 accent-emerald-400 cursor-pointer"
                    />
                  </label>

                  <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-3 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">
                        Extract Code to Sidebar
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Move fenced code blocks into CodeSidebar.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.stripCodeBlocksToSidebar}
                      onChange={(e) =>
                        commitSettings({ stripCodeBlocksToSidebar: e.target.checked })
                      }
                      className="w-4 h-4 accent-emerald-400 cursor-pointer"
                    />
                  </label>

                  <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-3 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">
                        WinRT OCR Text Fast-Path
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Send extracted text instead of image when &gt;= 24 chars.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.ocrPreferTextFastPath}
                      onChange={(e) =>
                        commitSettings({ ocrPreferTextFastPath: e.target.checked })
                      }
                      className="w-4 h-4 accent-emerald-400 cursor-pointer"
                    />
                  </label>

                  <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-3 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">Live Watch Auto-Solve</div>
                      <div className="text-[11px] text-slate-400">
                        Poll screen changes every {Math.round(settings.liveWatchIntervalMs / 1000)}s.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.liveWatchEnabled}
                      onChange={(e) =>
                        commitSettings({ liveWatchEnabled: e.target.checked })
                      }
                      className="w-4 h-4 accent-emerald-400 cursor-pointer"
                    />
                  </label>
                </div>

                {settings.liveWatchEnabled && (
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span>Live Watch Interval</span>
                      <span className="font-mono text-emerald-300">
                        {settings.liveWatchIntervalMs} ms
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1000}
                      max={60000}
                      step={1000}
                      value={settings.liveWatchIntervalMs}
                      onChange={(e) =>
                        commitSettings({ liveWatchIntervalMs: Number(e.target.value) })
                      }
                      className="w-full accent-emerald-400 cursor-pointer"
                    />
                  </div>
                )}

                {/* Candidate Profile */}
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Custom System Prompt Override ({settings.activeSkill}.md)
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Author custom instructions for the active skill (`{settings.activeSkill}`). Leave blank and reset to use the built-in prompt.
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="reset-custom-skill-btn"
                        onClick={async () => {
                          await ipcClient.deleteCustomSkill?.(settings.activeSkill);
                          setCustomSkillText('');
                          setCustomSkillStatus('Reset to built-in prompt.');
                        }}
                        className="rounded-lg border border-white/15 bg-white/[0.05] hover:bg-white/10 px-2.5 py-1 text-[11px] text-slate-200 cursor-pointer"
                      >
                        Reset
                      </button>
                      <button
                        type="button"
                        data-testid="save-custom-skill-btn"
                        onClick={async () => {
                          await ipcClient.saveCustomSkill?.({
                            skillId: settings.activeSkill,
                            markdown: customSkillText,
                          });
                          setCustomSkillStatus(
                            customSkillText.trim()
                              ? `Saved custom override for ${settings.activeSkill}.`
                              : 'Cleared custom override.',
                          );
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/35 px-2.5 py-1 text-[11px] font-medium text-emerald-200 cursor-pointer"
                      >
                        <Check className="w-3 h-3" />
                        <span>Save Override</span>
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={4}
                    data-testid="custom-skill-textarea"
                    aria-label="Custom skill system prompt markdown"
                    value={customSkillText}
                    onChange={(e) => setCustomSkillText(e.target.value)}
                    placeholder="Write custom Markdown instructions for this skill (overrides the built-in template)..."
                    className="w-full rounded-lg border border-white/10 bg-black/35 p-2.5 text-xs font-mono text-slate-100 outline-none focus:border-emerald-400/50 resize-y"
                  />
                  {customSkillStatus && (
                    <div className="text-[11px] text-emerald-300">{customSkillStatus}</div>
                  )}
                </div>

                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold text-white">
                      Candidate Profile (Injected into Live Call &amp; Interview Prompts)
                    </div>
                    <button
                      type="button"
                      data-testid="save-profile-btn"
                      onClick={() => void handleSaveProfile()}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/35 px-3 py-1 text-xs font-medium text-emerald-200 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Save Profile</span>
                    </button>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] text-slate-300">Target Role</label>
                    <input
                      type="text"
                      value={profileDraft.targetRole}
                      onChange={(e) =>
                        setProfileDraft((p) => ({ ...p, targetRole: e.target.value }))
                      }
                      placeholder="e.g. Senior Full-Stack Engineer / Staff Systems Engineer"
                      className="w-full rounded-lg border border-white/12 bg-black/35 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-emerald-400/50"
                    />
                  </div>

                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setResumeDragOver(true);
                    }}
                    onDragLeave={() => setResumeDragOver(false)}
                    onDrop={handleResumeDrop}
                    className={`rounded-xl border-2 border-dashed p-3 transition-colors ${
                      resumeDragOver
                        ? 'border-emerald-400 bg-emerald-500/10'
                        : 'border-white/15 bg-black/20'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-[11px] text-slate-300">
                        Resume Summary (or drop a .txt / .md resume file here)
                      </label>
                      <Upload className="w-3.5 h-3.5 text-slate-400" />
                    </div>
                    <textarea
                      rows={4}
                      value={profileDraft.resumeSummary}
                      onChange={(e) =>
                        setProfileDraft((p) => ({ ...p, resumeSummary: e.target.value }))
                      }
                      placeholder="Paste key projects, metrics, and experience..."
                      className="w-full rounded-lg border border-white/10 bg-black/35 p-2 text-xs text-slate-100 outline-none focus:border-emerald-400/50 resize-y"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] text-slate-300">Job Description</label>
                    <textarea
                      rows={3}
                      value={profileDraft.jobDescription}
                      onChange={(e) =>
                        setProfileDraft((p) => ({ ...p, jobDescription: e.target.value }))
                      }
                      placeholder="Paste job requirements or company context..."
                      className="w-full rounded-lg border border-white/10 bg-black/35 p-2 text-xs text-slate-100 outline-none focus:border-emerald-400/50 resize-y"
                    />
                  </div>

                  {profileSavedMsg && (
                    <div className="text-xs text-emerald-300">{profileSavedMsg}</div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 4: HISTORY */}
            {activeTab === 'history' && (
              <div data-testid="panel-history" className="h-full">
                <HistoryTab sessions={sessions} activeChatId={activeChatId} />
              </div>
            )}

            {/* TAB 5: STEALTH & SHORTCUTS */}
            {activeTab === 'stealth' && (
              <div data-testid="panel-stealth" className="space-y-5">
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    Stealth Display, Auto-Typer &amp; Shortcuts
                  </h2>
                  <p className="text-xs text-slate-400">
                    Configure screen-capture protection, HUD appearance, typing speed, and global keybinds.
                  </p>
                </div>

                {/* Stealth Toggles & Sliders */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-3 cursor-pointer">
                    <span className="text-xs">Exclude from Capture</span>
                    <input
                      type="checkbox"
                      checked={settings.stealth.excludeFromCapture}
                      onChange={(e) =>
                        commitSettings({
                          stealth: {
                            ...settings.stealth,
                            excludeFromCapture: e.target.checked,
                          },
                        })
                      }
                      className="w-4 h-4 accent-emerald-400 cursor-pointer"
                    />
                  </label>

                  <label
                    className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-3 cursor-pointer"
                    title="Optional WS_EX_NOACTIVATE mode so overlay never takes focus. Leave off if cursor clicks fail to register on your PC."
                  >
                    <span className="text-xs">Non-Activating HUD</span>
                    <input
                      type="checkbox"
                      checked={settings.stealth.nonActivating}
                      onChange={(e) =>
                        commitSettings({
                          stealth: {
                            ...settings.stealth,
                            nonActivating: e.target.checked,
                          },
                        })
                      }
                      className="w-4 h-4 accent-emerald-400 cursor-pointer"
                    />
                  </label>

                  <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-3 cursor-pointer">
                    <span className="text-xs">Opaque Mode</span>
                    <input
                      type="checkbox"
                      checked={settings.stealth.opaqueMode}
                      onChange={(e) =>
                        commitSettings({
                          stealth: {
                            ...settings.stealth,
                            opaqueMode: e.target.checked,
                          },
                        })
                      }
                      className="w-4 h-4 accent-emerald-400 cursor-pointer"
                    />
                  </label>
                </div>

                <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-3 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-white">
                      Launch at Windows Login
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Off by default — only starts at boot if enabled here (applies to packaged app).
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="toggle-launch-at-login"
                    checked={Boolean(settings.launchAtLogin)}
                    onChange={(e) =>
                      commitSettings({ launchAtLogin: e.target.checked })
                    }
                    className="w-4 h-4 accent-emerald-400 cursor-pointer"
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span>HUD Opacity</span>
                      <span className="font-mono text-emerald-300">
                        {Math.round(settings.stealth.opacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.35}
                      max={0.98}
                      step={0.01}
                      value={settings.stealth.opacity}
                      onChange={(e) =>
                        commitSettings({
                          stealth: {
                            ...settings.stealth,
                            opacity: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full accent-emerald-400 cursor-pointer"
                    />
                  </div>

                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span>Answer Font Size</span>
                      <span className="font-mono text-emerald-300">{settings.fontSize}px</span>
                    </div>
                    <input
                      type="range"
                      min={12}
                      max={32}
                      step={1}
                      value={settings.fontSize}
                      onChange={(e) =>
                        commitSettings({ fontSize: Number(e.target.value) })
                      }
                      className="w-full accent-emerald-400 cursor-pointer"
                    />
                  </div>
                </div>

                {/* Auto-Typer Settings */}
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 space-y-3">
                  <div className="text-xs font-semibold text-white">
                    Humanized Auto-Typer &amp; Tap-to-Type
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span>Typing Speed (WPM)</span>
                        <span className="font-mono text-emerald-300">{settings.typerWpm} WPM</span>
                      </div>
                      <input
                        type="range"
                        min={30}
                        max={220}
                        step={2}
                        value={settings.typerWpm}
                        onChange={(e) =>
                          commitSettings({ typerWpm: Number(e.target.value) })
                        }
                        className="w-full accent-emerald-400 cursor-pointer"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span>Countdown Delay</span>
                        <span className="font-mono text-emerald-300">
                          {settings.typerDelaySecs}s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={15}
                        step={1}
                        value={settings.typerDelaySecs}
                        onChange={(e) =>
                          commitSettings({ typerDelaySecs: Number(e.target.value) })
                        }
                        className="w-full accent-emerald-400 cursor-pointer"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="flex items-center justify-between rounded-lg border border-white/10 bg-black/25 px-3 py-2 cursor-pointer">
                      <span className="text-xs">Trim Auto-Indent Spaces</span>
                      <input
                        type="checkbox"
                        checked={settings.typerTrimIndent}
                        onChange={(e) =>
                          commitSettings({ typerTrimIndent: e.target.checked })
                        }
                        className="w-4 h-4 accent-emerald-400 cursor-pointer"
                      />
                    </label>

                    <label className="flex items-center justify-between rounded-lg border border-white/10 bg-black/25 px-3 py-2 cursor-pointer">
                      <span className="text-xs">Enable Tap-to-Type Default</span>
                      <input
                        type="checkbox"
                        checked={settings.typerTapEnabled}
                        onChange={(e) =>
                          commitSettings({ typerTapEnabled: e.target.checked })
                        }
                        className="w-4 h-4 accent-emerald-400 cursor-pointer"
                      />
                    </label>
                  </div>
                </div>

                {/* Global Keybinds */}
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                      <Keyboard className="w-4 h-4 text-emerald-300" />
                      <span>Global Shortcuts</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => commitSettings({ keybinds: { ...DEFAULT_KEYBINDS } })}
                      className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
                    >
                      Reset Shortcuts
                    </button>
                  </div>

                  {keybindError && (
                    <div className="rounded-lg bg-rose-500/15 border border-rose-400/30 px-2.5 py-1.5 text-[11px] text-rose-200">
                      {keybindError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {KEYBIND_METADATA.map((meta) => (
                      <div
                        key={meta.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/25 px-2.5 py-1.5"
                      >
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-slate-200 truncate">
                            {meta.label}
                          </div>
                        </div>
                        <input
                          type="text"
                          value={keybindInputs[meta.id] ?? ''}
                          onChange={(e) =>
                            setKeybindInputs((prev) => ({
                              ...prev,
                              [meta.id]: e.target.value,
                            }))
                          }
                          onBlur={() => handleCommitKeybind(meta.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              handleCommitKeybind(meta.id);
                            }
                          }}
                          aria-label={meta.label}
                          className="w-32 rounded border border-white/12 bg-black/40 px-2 py-0.5 text-[11px] font-mono text-emerald-300 text-right outline-none focus:border-emerald-400/50"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                {/* Reset Defaults / Restart Onboarding / Clear All Data */}
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="reset-defaults-btn"
                      onClick={async () => {
                        const boot = await ipcClient.resetSettings();
                        onSettingsChange?.(boot.settings);
                        setActionBanner('Settings restored to factory defaults (DPAPI keys preserved).');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/15 px-3 py-1.5 text-xs text-slate-200 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reset Defaults</span>
                    </button>

                    <button
                      type="button"
                      data-testid="restart-onboarding-btn"
                      onClick={() => void ipcClient.restartOnboarding()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/30 bg-cyan-500/15 hover:bg-cyan-500/25 px-3 py-1.5 text-xs text-cyan-200 cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Restart Onboarding</span>
                    </button>
                  </div>

                  {!confirmClearAllData ? (
                    <button
                      type="button"
                      data-testid="clear-all-data-btn"
                      onClick={() => setConfirmClearAllData(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/15 hover:bg-rose-500/25 px-3 py-1.5 text-xs text-rose-200 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Clear All Data</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/15 px-2.5 py-1">
                      <span className="text-[11px] text-rose-200">
                        Wipe keys, chats &amp; settings?
                      </span>
                      <button
                        type="button"
                        data-testid="confirm-clear-all-data-btn"
                        onClick={async () => {
                          await ipcClient.clearAllData();
                          setConfirmClearAllData(false);
                          setActionBanner('All local data cleared.');
                        }}
                        className="rounded bg-rose-500/50 hover:bg-rose-500/70 px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearAllData(false)}
                        className="rounded bg-white/10 hover:bg-white/20 px-2 py-0.5 text-[11px] text-slate-200 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 6: LOGS */}
            {activeTab === 'logs' && (
              <div data-testid="panel-logs" className="h-full flex flex-col gap-3 min-h-0">
                <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-1">
                    {(['ALL', 'ERROR', 'WARN', 'INFO'] as LogFilterLevel[]).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        data-testid={`log-filter-${lvl}`}
                        onClick={() => setLogFilter(lvl)}
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-mono border cursor-pointer ${
                          logFilter === lvl
                            ? 'bg-emerald-500/20 border-emerald-400/35 text-emerald-200'
                            : 'bg-white/[0.03] border-white/10 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void refreshLogs()}
                      className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1 text-xs text-slate-200 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Refresh</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const text = filteredLogs
                          .map(
                            (l) =>
                              `[${new Date(l.timestampMs).toISOString()}] [${l.level}] [${l.source}] ${l.message}`,
                          )
                          .join('\n');
                        void ipcClient.writeClipboardText(text);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1 text-xs text-slate-200 cursor-pointer"
                    >
                      <Clipboard className="w-3 h-3" />
                      <span>Copy</span>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await ipcClient.clearLogs();
                        setLogs([]);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/25 px-2.5 py-1 text-xs text-rose-200 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Clear</span>
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto hud-scroll rounded-xl border border-white/10 bg-black/35 p-3 font-mono text-[11px] space-y-1.5 select-text">
                  {filteredLogs.length === 0 ? (
                    <div className="text-slate-500 text-center py-8">
                      No log entries matching {logFilter}.
                    </div>
                  ) : (
                    filteredLogs.map((entry) => (
                      <div key={entry.id} className="flex items-start gap-2 leading-relaxed">
                        <span className="text-slate-500 shrink-0">
                          {new Date(entry.timestampMs).toLocaleTimeString()}
                        </span>
                        <span
                          className={`shrink-0 px-1 rounded text-[10px] ${
                            entry.level === 'ERROR'
                              ? 'bg-rose-500/20 text-rose-300'
                              : entry.level === 'WARN'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {entry.level}
                        </span>
                        <span className="text-cyan-300 shrink-0">[{entry.source}]</span>
                        <span className="text-slate-200 break-all">{entry.message}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* TAB 7: ABOUT */}
            {activeTab === 'about' && (
              <div data-testid="panel-about" className="space-y-4">
                <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/[0.08] p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-base font-semibold text-white">
                      CD Clone Copilot — Unified Windows AI Desktop Copilot
                    </h2>
                    <span className="rounded-full bg-black/40 border border-white/15 px-2.5 py-0.5 text-[11px] font-mono text-emerald-300">
                      v{version} · {os}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    100% Free &amp; Local/BYOK Personal Architecture — zero paid subscriptions, zero mandatory cloud accounts, zero telemetry, and zero phone-home endpoints.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 space-y-1">
                    <div className="font-semibold text-white">Stealth &amp; Local Security</div>
                    <p className="text-slate-400 leading-relaxed">
                      Uses Windows WDA_EXCLUDEFROMCAPTURE, non-activating HUD windows, in-DOM dropdowns, and Windows DPAPI (safeStorage) encryption for local BYOK keys.
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 space-y-1">
                    <div className="font-semibold text-white">Free AI &amp; Local Engines</div>
                    <p className="text-slate-400 leading-relaxed">
                      Supports Gemini Free Tier, Groq Free Tier, OpenRouter :free, offline Ollama, LM Studio / llama.cpp, WinRT OCR fast-path, and local Whisper STT.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
