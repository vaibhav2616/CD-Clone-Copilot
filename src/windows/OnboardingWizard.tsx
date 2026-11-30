import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  GripHorizontal,
  KeyRound,
  Loader2,
  Mic,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  CODING_LANGUAGES,
  CUSTOM_PLACEHOLDER_BASE_URL,
  PROVIDER_PRESETS,
  UNIFIED_SKILLS,
  findProviderPreset,
  findSkill,
} from '@shared/catalog';
import type {
  AppSettings,
  AudioSourceMode,
  LlmProviderId,
  SkillId,
  StealthStatus,
  SttEngineMode,
} from '@shared/types';
import { DropdownMenu } from '@/components/DropdownMenu';
import { ipcClient } from '@/lib/ipcClient';

export interface OnboardingWizardProps {
  settings: AppSettings;
  stealth: StealthStatus;
  apiKeysConfigured: Record<string, boolean>;
  resetTick?: number;
  onComplete: (nextSettings: AppSettings) => void;
}

const FREE_PROVIDERS: LlmProviderId[] = [
  'gemini',
  'groq',
  'openrouter',
  'ollama',
  'custom',
];

const QUICK_PROVIDERS: Array<{
  id: LlmProviderId;
  title: string;
  subtitle: string;
  badge?: string;
  howToGet?: string;
}> = [
  {
    id: 'gemini',
    title: 'Google Gemini',
    subtitle: 'Free key from Google AI Studio (best all-around + voice)',
    badge: 'Recommended',
    howToGet: 'Visit Google AI Studio (aistudio.google.com/apikey) to create a free key.',
  },
  {
    id: 'groq',
    title: 'Groq Cloud',
    subtitle: 'Very fast free text answers and speech transcription',
    howToGet: 'Visit console.groq.com/keys to generate a free key.',
  },
  {
    id: 'ollama',
    title: 'Offline (Ollama)',
    subtitle: 'Runs on your own PC — no API key or internet needed',
    howToGet: 'Install Ollama locally and run: ollama pull qwen2.5-coder:7b',
  },
];

export function OnboardingWizard({
  settings,
  stealth,
  apiKeysConfigured,
  resetTick = 0,
  onComplete,
}: OnboardingWizardProps) {
  const [setupMode, setSetupMode] = useState<'quick' | 'advanced'>('quick');
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [draft, setDraft] = useState<AppSettings>(() => structuredClone(settings));
  const [draftDirty, setDraftDirty] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState<LlmProviderId>(() => {
    const enabled = settings.routes.find((r) => r.enabled);
    return enabled?.provider ?? 'gemini';
  });
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [testing, setTesting] = useState(false);
  const [completing, setCompleting] = useState(false);
  const handledResetRef = useRef(0);

  useEffect(() => {
    if (!draftDirty) {
      setDraft(structuredClone(settings));
    }
  }, [draftDirty, settings]);

  useEffect(() => {
    if (resetTick > handledResetRef.current) {
      handledResetRef.current = resetTick;
      setSetupMode('quick');
      setStep(1);
      setDraft(structuredClone(settings));
      setDraftDirty(false);
      setApiKeyInput('');
      setShowKey(false);
      setStatusMessage(null);
    }
  }, [resetTick, settings]);

  useEffect(() => {
    const onMouseUp = () => void ipcClient.endDrag();
    window.addEventListener('mouseup', onMouseUp);
    return () => window.removeEventListener('mouseup', onMouseUp);
  }, []);

  const selectedRoute = useMemo(() => {
    return (
      draft.routes.find((r) => r.provider === selectedProvider) ?? {
        provider: selectedProvider,
        model: findProviderPreset(selectedProvider).defaultModel,
        baseUrl: findProviderPreset(selectedProvider).defaultBaseUrl,
        enabled: true,
      }
    );
  }, [draft.routes, selectedProvider]);

  const presetMeta = findProviderPreset(selectedProvider);
  const activeSkillMeta = findSkill(draft.activeSkill);
  const quickMeta = QUICK_PROVIDERS.find((p) => p.id === selectedProvider);

  const selectPrimaryProvider = (provider: LlmProviderId) => {
    setSelectedProvider(provider);
    // Clear any unsaved key draft so it can never accidentally save to the wrong provider.
    setApiKeyInput('');
    setShowKey(false);
    setStatusMessage(null);
    setDraftDirty(true);
    setDraft((prev) => {
      const nextRoutes = prev.routes.map((r) => ({
        ...r,
        enabled: r.provider === provider,
      }));
      return { ...prev, routes: nextRoutes };
    });
  };

  const updateSelectedRoute = (patch: { model?: string; baseUrl?: string }) => {
    setDraftDirty(true);
    setDraft((prev) => ({
      ...prev,
      routes: prev.routes.map((r) =>
        r.provider === selectedProvider ? { ...r, ...patch, enabled: true } : r,
      ),
    }));
  };

  const persistPendingKeyIfAny = async (): Promise<boolean> => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed || !presetMeta.requiresKey) {
      return true;
    }
    try {
      await ipcClient.setApiKey({ provider: selectedProvider, apiKey: trimmed });
      setApiKeyInput('');
      return true;
    } catch (err) {
      setStatusMessage({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  };

  const handleSaveKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setStatusMessage({ ok: false, text: 'Enter an API key before saving.' });
      return;
    }
    try {
      await ipcClient.setApiKey({ provider: selectedProvider, apiKey: trimmed });
      setApiKeyInput('');
      setStatusMessage({
        ok: true,
        text: `Saved ${presetMeta.name} key locally on this PC (Windows DPAPI encrypted).`,
      });
    } catch (err) {
      setStatusMessage({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleVerifyOrTest = async () => {
    if (testing) return;
    setTesting(true);
    setStatusMessage(null);
    try {
      const typedKey = apiKeyInput.trim() || undefined;
      if (typedKey && presetMeta.requiresKey) {
        await ipcClient.setApiKey({ provider: selectedProvider, apiKey: typedKey });
        setApiKeyInput('');
      }
      if (presetMeta.requiresKey) {
        const msg = await ipcClient.verifyApiKey({
          provider: selectedProvider,
          apiKey: typedKey,
          baseUrl: selectedRoute.baseUrl,
        });
        setStatusMessage({ ok: true, text: msg });
      } else {
        const report = await ipcClient.testRoute({
          route: { ...selectedRoute, enabled: true },
          apiKey: typedKey,
        });
        setStatusMessage({
          ok: true,
          text: `Route OK: "${report.reply}" (${report.elapsedMs}ms)`,
        });
      }
    } catch (err) {
      setStatusMessage({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleComplete = async () => {
    if (completing) return;
    setCompleting(true);
    setStatusMessage(null);
    try {
      const keySaved = await persistPendingKeyIfAny();
      if (!keySaved) {
        return;
      }
      const nextSttEngine: SttEngineMode =
        setupMode === 'quick'
          ? selectedProvider === 'gemini'
            ? 'gemini_live'
            : selectedProvider === 'groq'
              ? 'groq_whisper'
              : 'manual'
          : draft.sttEngine;
      const next: AppSettings = {
        ...draft,
        sttEngine: nextSttEngine,
        onboardingCompleted: true,
      };
      await ipcClient.updateSettings(next);
      onComplete(next);
      await ipcClient.toggleSettings({ open: false });
    } catch (err) {
      setStatusMessage({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCompleting(false);
    }
  };

  const handleNextStep = async () => {
    if (step === 2 && apiKeyInput.trim() && presetMeta.requiresKey) {
      const keySaved = await persistPendingKeyIfAny();
      if (!keySaved) return;
    }
    setStep((s) => (s < 3 ? ((s + 1) as 1 | 2 | 3) : s));
  };

  return (
    <div data-testid="onboarding-wizard" className="w-full h-full p-2">
      <div
        className="hud-surface opaque-mode relative w-full h-full rounded-2xl overflow-hidden flex flex-col justify-between text-slate-100 border border-white/15"
        style={{ background: '#0d1118' }}
      >
        {/* Header & Mode Switch */}
        <div
          onMouseDown={(e) => {
            if (e.button === 0 && !(e.target as HTMLElement).closest('button')) {
              void ipcClient.beginDrag('settings');
            }
          }}
          className="px-6 pt-4 pb-3 border-b border-white/10 flex items-center justify-between gap-2 select-none cursor-grab active:cursor-grabbing shrink-0"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <GripHorizontal className="w-4 h-4 text-slate-500 shrink-0" />
            <div className="h-7 w-7 rounded-lg bg-emerald-500/20 border border-emerald-400/35 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-emerald-300" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm font-semibold text-white truncate">
                {setupMode === 'quick' ? 'Quick Setup' : 'Advanced Setup'}
              </h1>
              <p className="text-[11px] text-slate-400 truncate">
                Free &amp; Local/BYOK · Keys stay encrypted on this PC only
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="onboarding-mode-quick-btn"
              onClick={() => {
                setSetupMode('quick');
                setStatusMessage(null);
              }}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium border cursor-pointer transition-colors ${
                setupMode === 'quick'
                  ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                  : 'bg-white/[0.03] border-white/10 text-slate-400 hover:text-slate-200'
              }`}
            >
              <Zap className="w-3 h-3" />
              <span>Quick</span>
            </button>
            <button
              type="button"
              data-testid="onboarding-mode-advanced-btn"
              onClick={() => {
                setSetupMode('advanced');
                setStatusMessage(null);
              }}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium border cursor-pointer transition-colors ${
                setupMode === 'advanced'
                  ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                  : 'bg-white/[0.03] border-white/10 text-slate-400 hover:text-slate-200'
              }`}
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span>Advanced</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto hud-scroll px-6 py-5">
          {setupMode === 'quick' ? (
            <div data-testid="onboarding-quick-mode" className="space-y-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-white">
                  Get started in 30 seconds
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Pick a free AI option below. Your API key is stored <strong>only on your own computer</strong> (encrypted with Windows DPAPI) — never uploaded to any external database.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {QUICK_PROVIDERS.map((item) => {
                  const active = selectedProvider === item.id;
                  const meta = findProviderPreset(item.id);
                  const configured = !meta.requiresKey || Boolean(apiKeysConfigured[item.id]);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`onboarding-provider-${item.id}`}
                      onClick={() => selectPrimaryProvider(item.id)}
                      className={`rounded-xl border p-3 text-left transition-colors cursor-pointer space-y-1 ${
                        active
                          ? 'bg-emerald-500/15 border-emerald-400/50 text-white'
                          : 'bg-white/[0.03] border-white/10 text-slate-300 hover:bg-white/[0.07]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold">{item.title}</span>
                        {configured && (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        )}
                      </div>
                      {item.badge && (
                        <span className="inline-block rounded-full bg-emerald-500/20 border border-emerald-400/30 px-2 py-0.5 text-[9px] font-mono text-emerald-200">
                          {item.badge}
                        </span>
                      )}
                      <p className="text-[11px] text-slate-400 leading-snug">{item.subtitle}</p>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
                {quickMeta?.howToGet && (
                  <p className="text-[11px] text-slate-300">{quickMeta.howToGet}</p>
                )}

                {presetMeta.requiresKey ? (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-slate-200">
                      Paste your {presetMeta.name.split(' (')[0]} API Key
                    </label>
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <KeyRound className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type={showKey ? 'text' : 'password'}
                          value={apiKeyInput}
                          onChange={(e) => setApiKeyInput(e.target.value)}
                          placeholder={
                            apiKeysConfigured[selectedProvider]
                              ? 'Key already saved locally — paste to replace'
                              : 'Paste your free API key here...'
                          }
                          aria-label="Provider API Key"
                          data-testid="onboarding-api-key-input"
                          className="w-full rounded-lg border border-white/15 bg-black/40 pl-8 pr-9 py-2 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-emerald-400/60"
                        />
                        <button
                          type="button"
                          aria-label={showKey ? 'Hide API key' : 'Show API key'}
                          onClick={() => setShowKey((v) => !v)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                        >
                          {showKey ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      <button
                        type="button"
                        data-testid="onboarding-test-btn"
                        disabled={testing}
                        onClick={handleVerifyOrTest}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/35 bg-cyan-500/15 hover:bg-cyan-500/25 px-3 py-2 text-xs font-medium text-cyan-200 cursor-pointer disabled:opacity-50"
                      >
                        {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>Test</span>
                      </button>
                    </div>
                    <p className="text-[10px] text-slate-400">
                      You don&apos;t need to click a separate save button — clicking <strong>Save &amp; Start</strong> saves your key automatically.
                    </p>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-300">
                    <span>
                      Uses local Ollama at{' '}
                      <code className="font-mono text-emerald-300">
                        {selectedRoute.baseUrl || 'http://127.0.0.1:11434'}
                      </code>{' '}
                      with model <code className="font-mono text-slate-100">{selectedRoute.model}</code>.
                    </span>
                    <button
                      type="button"
                      data-testid="onboarding-test-btn"
                      disabled={testing}
                      onClick={handleVerifyOrTest}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/35 bg-cyan-500/15 hover:bg-cyan-500/25 px-3 py-1.5 text-xs font-medium text-cyan-200 cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Test</span>
                    </button>
                  </div>
                )}

                {statusMessage && (
                  <div
                    data-testid="onboarding-test-status"
                    className={`rounded-lg px-3 py-2 text-xs border ${
                      statusMessage.ok
                        ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-200'
                        : 'bg-rose-500/10 border-rose-400/30 text-rose-200'
                    }`}
                  >
                    {statusMessage.text}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2 text-[11px] text-slate-300">
                <div className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2">
                  <div className="font-semibold text-white">Snap Screen</div>
                  <div className="font-mono text-emerald-300 mt-0.5">{draft.keybinds.snapScreen}</div>
                </div>
                <div className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2">
                  <div className="font-semibold text-white">Toggle Voice</div>
                  <div className="font-mono text-emerald-300 mt-0.5">{draft.keybinds.toggleVoice}</div>
                </div>
                <div className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2">
                  <div className="font-semibold text-white">Open Settings</div>
                  <div className="font-mono text-emerald-300 mt-0.5">{draft.keybinds.openSettings}</div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Advanced Stepper */}
              <div className="flex items-center gap-2">
                {(
                  [
                    { id: 1, label: '1. Display' },
                    { id: 2, label: '2. AI Models' },
                    { id: 3, label: '3. Voice & Skill' },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setStep(s.id)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium border cursor-pointer transition-colors ${
                      step === s.id
                        ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                        : step > s.id
                          ? 'bg-white/10 border-white/15 text-slate-200'
                          : 'bg-white/[0.03] border-white/10 text-slate-500'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              {step === 1 && (
                <div data-testid="onboarding-step-1" className="space-y-4">
                  <div className="flex items-start gap-3 rounded-xl border border-emerald-400/25 bg-emerald-500/[0.08] p-4">
                    <Shield className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="text-sm font-semibold text-white">
                        Standard Windows Overlay Protection Active
                      </div>
                      <p className="text-xs text-slate-300 leading-relaxed">
                        {stealth.summary}. Stays off the taskbar and remains visible in Task Manager. API keys are saved strictly on your PC with Windows DPAPI encryption.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    {[
                      { label: 'Snap Screen', key: draft.keybinds.snapScreen },
                      { label: 'Snip Region', key: draft.keybinds.snipRegion },
                      { label: 'Toggle Voice', key: draft.keybinds.toggleVoice },
                      { label: 'Open AnswerDeck', key: draft.keybinds.openChat },
                      { label: 'Hide / Show HUD', key: draft.keybinds.toggleVisibility },
                      { label: 'Panic Wipe', key: draft.keybinds.panicWipe },
                    ].map((item) => (
                      <div
                        key={item.label}
                        className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2"
                      >
                        <span className="text-slate-300">{item.label}</span>
                        <kbd className="rounded bg-black/50 border border-white/15 px-2 py-0.5 text-[11px] font-mono text-emerald-300">
                          {item.key}
                        </kbd>
                      </div>
                    ))}
                  </div>

                  <label className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-3 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium text-white">Opaque Solid Surface Mode</div>
                      <div className="text-[11px] text-slate-400">
                        Disable translucency if you prefer high-contrast solid panels.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.stealth.opaqueMode}
                      onChange={(e) => {
                        setDraftDirty(true);
                        setDraft((prev) => ({
                          ...prev,
                          stealth: { ...prev.stealth, opaqueMode: e.target.checked },
                        }));
                      }}
                      className="w-4 h-4 accent-emerald-400 cursor-pointer"
                    />
                  </label>
                </div>
              )}

              {step === 2 && (
                <div data-testid="onboarding-step-2" className="space-y-4">
                  <div className="flex items-center gap-2 text-xs text-slate-300">
                    <Cpu className="w-4 h-4 text-emerald-300" />
                    <span>
                      Choose a <strong>100% Free-Tier Cloud</strong> or <strong>Offline Local</strong> provider:
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {FREE_PROVIDERS.map((pid) => {
                      const meta = PROVIDER_PRESETS.find((p) => p.id === pid)!;
                      const active = selectedProvider === pid;
                      const configured =
                        !meta.requiresKey || Boolean(apiKeysConfigured[pid]);
                      return (
                        <button
                          key={pid}
                          type="button"
                          data-testid={`onboarding-provider-${pid}`}
                          onClick={() => selectPrimaryProvider(pid)}
                          className={`rounded-xl border p-2.5 text-left transition-colors cursor-pointer ${
                            active
                              ? 'bg-emerald-500/15 border-emerald-400/45 text-white'
                              : 'bg-white/[0.03] border-white/10 text-slate-300 hover:bg-white/[0.07]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-semibold truncate">{meta.name.split(' (')[0]}</span>
                            {configured && (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400 mt-0.5 line-clamp-2">
                            {meta.requiresKey ? 'Free BYOK Key' : 'No API Key Needed'}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
                    <div className="text-xs text-slate-300">{presetMeta.hint}</div>

                    {presetMeta.requiresKey ? (
                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-medium text-slate-300">
                          API Key ({apiKeysConfigured[selectedProvider] ? 'Configured' : 'Not set'})
                        </label>
                        <div className="flex items-center gap-2">
                          <div className="relative flex-1">
                            <KeyRound className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                            <input
                              type={showKey ? 'text' : 'password'}
                              value={apiKeyInput}
                              onChange={(e) => setApiKeyInput(e.target.value)}
                              placeholder={
                                apiKeysConfigured[selectedProvider]
                                  ? '•••••••••••••••• (stored securely)'
                                  : `Paste your free ${presetMeta.name.split(' ')[0]} API key`
                              }
                              aria-label="Provider API Key"
                              data-testid="onboarding-api-key-input"
                              className="w-full rounded-lg border border-white/12 bg-black/40 pl-8 pr-9 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-emerald-400/50"
                            />
                            <button
                              type="button"
                              aria-label={showKey ? 'Hide API key' : 'Show API key'}
                              onClick={() => setShowKey((v) => !v)}
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                            >
                              {showKey ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                          <button
                            type="button"
                            data-testid="onboarding-save-key-btn"
                            onClick={handleSaveKey}
                            className="rounded-lg bg-white/10 hover:bg-white/20 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
                          >
                            Save Key
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-medium text-slate-300">
                          Endpoint Base URL
                        </label>
                        <input
                          type="text"
                          value={selectedRoute.baseUrl ?? ''}
                          onChange={(e) => updateSelectedRoute({ baseUrl: e.target.value })}
                          placeholder={
                            selectedProvider === 'ollama'
                              ? 'http://127.0.0.1:11434'
                              : 'http://127.0.0.1:1234/v1'
                          }
                          aria-label="Local Endpoint Base URL"
                          className="w-full rounded-lg border border-white/12 bg-black/40 px-3 py-1.5 text-xs font-mono text-slate-100 outline-none focus:border-emerald-400/50"
                        />
                        {selectedProvider === 'custom' &&
                          selectedRoute.baseUrl === CUSTOM_PLACEHOLDER_BASE_URL && (
                            <div className="text-[11px] text-amber-300">
                              Replace the placeholder URL with your real local/custom endpoint (e.g. LM Studio http://127.0.0.1:1234/v1).
                            </div>
                          )}
                      </div>
                    )}

                    <div className="flex items-end gap-2">
                      <div className="flex-1 space-y-1">
                        <label className="block text-[11px] font-medium text-slate-300">
                          Model ID
                        </label>
                        <input
                          type="text"
                          value={selectedRoute.model}
                          onChange={(e) => updateSelectedRoute({ model: e.target.value })}
                          aria-label="Onboarding Model ID"
                          className="w-full rounded-lg border border-white/12 bg-black/40 px-3 py-1.5 text-xs font-mono text-slate-100 outline-none focus:border-emerald-400/50"
                        />
                      </div>
                      <button
                        type="button"
                        data-testid="onboarding-test-btn"
                        disabled={testing}
                        onClick={handleVerifyOrTest}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/35 bg-emerald-500/20 hover:bg-emerald-500/30 px-3 py-1.5 text-xs font-medium text-emerald-200 cursor-pointer disabled:opacity-50"
                      >
                        {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>{presetMeta.requiresKey ? 'Test Key' : 'Test Route'}</span>
                      </button>
                    </div>

                    {statusMessage && (
                      <div
                        data-testid="onboarding-test-status"
                        className={`rounded-lg px-3 py-2 text-xs border ${
                          statusMessage.ok
                            ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-200'
                            : 'bg-rose-500/10 border-rose-400/30 text-rose-200'
                        }`}
                      >
                        {statusMessage.text}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {step === 3 && (
                <div data-testid="onboarding-step-3" className="space-y-4">
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                      <Mic className="w-4 h-4 text-cyan-300" />
                      <span>Voice &amp; Transcription Engine</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {(
                        [
                          {
                            id: 'gemini_live',
                            title: 'Gemini Live',
                            desc: 'Free real-time WebSocket STT (requires Gemini key)',
                          },
                          {
                            id: 'groq_whisper',
                            title: 'Groq Whisper',
                            desc: 'Fast cloud Whisper v3 Turbo (requires Groq key)',
                          },
                          {
                            id: 'local_whisper',
                            title: 'Local Whisper',
                            desc: '100% offline whisper.cpp / OpenAI STT server',
                          },
                          {
                            id: 'manual',
                            title: 'Manual / Text Only',
                            desc: 'Screen Snap, Snip & typed follow-ups without voice',
                          },
                        ] as Array<{ id: SttEngineMode; title: string; desc: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setDraftDirty(true);
                            setDraft((prev) => ({ ...prev, sttEngine: opt.id }));
                          }}
                          className={`rounded-xl border p-2.5 text-left cursor-pointer ${
                            draft.sttEngine === opt.id
                              ? 'bg-cyan-500/15 border-cyan-400/40 text-white'
                              : 'bg-white/[0.03] border-white/10 text-slate-300 hover:bg-white/[0.07]'
                          }`}
                        >
                          <div className="text-xs font-semibold">{opt.title}</div>
                          <div className="text-[10px] text-slate-400 mt-0.5">{opt.desc}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-medium text-slate-200">Audio Source Channels</div>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'dual', label: 'Dual (System + Mic)' },
                          { id: 'loopback', label: 'System Loopback' },
                          { id: 'mic', label: 'Microphone Only' },
                        ] as Array<{ id: AudioSourceMode; label: string }>
                      ).map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => {
                            setDraftDirty(true);
                            setDraft((prev) => ({ ...prev, audioSourceMode: mode.id }));
                          }}
                          className={`rounded-lg border px-2.5 py-2 text-xs font-medium cursor-pointer ${
                            draft.audioSourceMode === mode.id
                              ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                              : 'bg-white/[0.03] border-white/10 text-slate-300 hover:bg-white/[0.07]'
                          }`}
                        >
                          {mode.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-slate-300">
                        Default Skill / Profile
                      </label>
                      <DropdownMenu
                        value={draft.activeSkill}
                        compact={false}
                        ariaLabel="Onboarding Default Skill"
                        buttonClassName="w-full py-1.5"
                        options={UNIFIED_SKILLS.map((s) => ({
                          id: s.id,
                          label: s.name,
                          description: s.description,
                        }))}
                        onSelect={(id) => {
                          setDraftDirty(true);
                          setDraft((prev) => ({ ...prev, activeSkill: id as SkillId }));
                        }}
                      />
                    </div>

                    {activeSkillMeta.requiresCodeLanguage !== false && (
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-300">
                          Preferred Language
                        </label>
                        <DropdownMenu
                          value={draft.codingLanguage}
                          compact={false}
                          align="right"
                          ariaLabel="Onboarding Coding Language"
                          buttonClassName="w-full py-1.5"
                          options={CODING_LANGUAGES.map((l) => ({
                            id: l.id,
                            label: l.label,
                          }))}
                          onSelect={(id) => {
                            setDraftDirty(true);
                            setDraft((prev) => ({ ...prev, codingLanguage: id }));
                          }}
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Navigation */}
        <div className="px-6 py-3.5 border-t border-white/10 bg-black/30 flex items-center justify-between shrink-0">
          {setupMode === 'quick' ? (
            <>
              <button
                type="button"
                onClick={() => setSetupMode('advanced')}
                className="text-[11px] text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                Need more options? Open Advanced Setup
              </button>
              <button
                type="button"
                data-testid="onboarding-quick-finish-btn"
                disabled={completing}
                onClick={() => void handleComplete()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 px-4 py-1.5 text-xs font-semibold text-slate-950 cursor-pointer disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Save &amp; Start</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={step === 1}
                onClick={() => setStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3) : s))}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] hover:bg-white/10 px-3 py-1.5 text-xs text-slate-200 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>

              <div className="flex items-center gap-2">
                {step < 3 ? (
                  <button
                    type="button"
                    data-testid="onboarding-next-btn"
                    onClick={() => void handleNextStep()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/25 hover:bg-emerald-500/35 border border-emerald-400/40 px-4 py-1.5 text-xs font-semibold text-emerald-100 cursor-pointer"
                  >
                    <span>Continue</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="onboarding-complete-btn"
                    disabled={completing}
                    onClick={() => void handleComplete()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 px-4 py-1.5 text-xs font-semibold text-slate-950 cursor-pointer disabled:opacity-50"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Complete Setup</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
