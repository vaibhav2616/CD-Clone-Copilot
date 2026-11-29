import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2, Play, RefreshCw, Search } from 'lucide-react';
import { DEFAULT_GROQ_MODEL } from '@shared/catalog';
import type { LlmProviderId, RouteTestReport } from '@shared/types';

const SUGGESTED_MODELS: Record<LlmProviderId, string[]> = {
  gemini: [
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
    'gemma-4-26b-a4b-it',
  ],
  groq: [
    DEFAULT_GROQ_MODEL,
    'openai/gpt-oss-20b',
    'qwen/qwen3.6-27b',
    'qwen/qwen3-32b',
    'moonshotai/kimi-k2-instruct',
    'meta-llama/llama-4-scout-17b-16e-instruct',
  ],
  openrouter: [
    'meta-llama/llama-3.3-70b-instruct:free',
    'qwen/qwen-2.5-coder-32b-instruct:free',
    'deepseek/deepseek-r1:free',
    'google/gemma-3-27b-it:free',
  ],
  ollama: [
    'qwen2.5-coder:7b',
    'qwen2.5-coder:14b',
    'llama3.2:latest',
    'deepseek-r1:8b',
  ],
  custom: [
    'llama-3.3-70b-instruct',
    'qwen2.5-coder-32b-instruct',
  ],
  openai: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini'],
  anthropic: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-latest'],
};

export interface ModelPickerProps {
  provider: LlmProviderId;
  model: string;
  baseUrl?: string;
  apiKeyDraft?: string;
  onChangeModel: (model: string) => void;
  onListModels?: (
    provider: LlmProviderId,
    apiKey?: string,
    baseUrl?: string,
  ) => Promise<string[]>;
  onTestRoute?: () => Promise<RouteTestReport>;
  disabled?: boolean;
}

export function ModelPicker({
  provider,
  model,
  baseUrl,
  apiKeyDraft,
  onChangeModel,
  onListModels,
  onTestRoute,
  disabled = false,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<
    | { ok: true; reply: string; elapsedMs: number }
    | { ok: false; error: string }
    | null
  >(null);

  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setFetchedModels([]);
    setFetchError(null);
    setTestResult(null);
  }, [provider]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const combinedModels = useMemo(() => {
    const set = new Set<string>([
      ...(model.trim() ? [model.trim()] : []),
      ...fetchedModels,
      ...(SUGGESTED_MODELS[provider] ?? []),
    ]);
    const list = Array.from(set);
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((m) => m.toLowerCase().includes(q));
  }, [model, fetchedModels, provider, search]);

  async function handleFetchModels() {
    if (!onListModels || fetching) return;
    setFetching(true);
    setFetchError(null);
    try {
      const models = await onListModels(
        provider,
        apiKeyDraft?.trim() || undefined,
        baseUrl?.trim() || undefined,
      );
      setFetchedModels(models);
      setOpen(true);
      if (models.length === 0) {
        setFetchError('Provider returned 0 models.');
      }
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetching(false);
    }
  }

  async function handleTestRoute() {
    if (!onTestRoute || testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const report = await onTestRoute();
      setTestResult({
        ok: true,
        reply: report.reply,
        elapsedMs: report.elapsedMs,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div ref={rootRef} className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1 min-w-0">
          <input
            type="text"
            value={model}
            disabled={disabled}
            onChange={(e) => onChangeModel(e.target.value)}
            placeholder="Model ID (e.g. gemini-2.5-flash)"
            aria-label={`${provider} model id`}
            data-testid={`model-input-${provider}`}
            className="w-full rounded-lg border border-white/12 bg-black/35 pl-2.5 pr-7 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-500 outline-none focus:border-emerald-400/50"
          />
          <button
            type="button"
            disabled={disabled}
            onClick={() => setOpen((v) => !v)}
            aria-label={`Browse ${provider} models`}
            data-testid={`model-dropdown-btn-${provider}`}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-white/10 cursor-pointer"
          >
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>

          {open && (
            <div
              role="listbox"
              aria-label={`${provider} model suggestions`}
              className="absolute left-0 right-0 z-50 mt-1 rounded-xl border border-white/15 bg-[#0d1118]/98 backdrop-blur-xl shadow-2xl p-1.5 space-y-1.5"
            >
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter models..."
                  aria-label={`Search ${provider} models`}
                  className="w-full rounded-lg border border-white/10 bg-white/[0.04] pl-7 pr-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-emerald-400/40"
                />
              </div>

              <div className="max-h-44 overflow-y-auto hud-scroll space-y-0.5">
                {combinedModels.length === 0 ? (
                  <div className="px-2 py-2 text-[11px] text-slate-500">
                    No matching models. Type a custom ID above.
                  </div>
                ) : (
                  combinedModels.map((item) => {
                    const active = item === model;
                    return (
                      <button
                        key={item}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onClick={() => {
                          onChangeModel(item);
                          setOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] font-mono cursor-pointer ${
                          active
                            ? 'bg-emerald-500/20 text-emerald-200'
                            : 'text-slate-200 hover:bg-white/10'
                        }`}
                      >
                        <span className="truncate">{item}</span>
                        {active && <Check className="w-3.5 h-3.5 text-emerald-300 shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {onListModels && (
          <button
            type="button"
            disabled={disabled || fetching}
            onClick={handleFetchModels}
            data-testid={`fetch-models-btn-${provider}`}
            className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.05] hover:bg-white/10 px-2.5 py-1.5 text-[11px] text-slate-200 disabled:opacity-50 cursor-pointer shrink-0"
            title="Fetch live models from provider"
          >
            {fetching ? (
              <Loader2 className="w-3 h-3 animate-spin text-emerald-300" />
            ) : (
              <RefreshCw className="w-3 h-3 text-slate-300" />
            )}
            <span>Fetch Models</span>
          </button>
        )}

        {onTestRoute && (
          <button
            type="button"
            disabled={disabled || testing}
            onClick={handleTestRoute}
            data-testid={`test-route-btn-${provider}`}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/30 bg-emerald-500/15 hover:bg-emerald-500/25 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 disabled:opacity-50 cursor-pointer shrink-0"
            title="Send a tiny test prompt to verify this route"
          >
            {testing ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Play className="w-3 h-3" />
            )}
            <span>Test Route</span>
          </button>
        )}
      </div>

      {fetchError && (
        <div className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-400/25 rounded-lg px-2.5 py-1">
          {fetchError}
        </div>
      )}

      {testResult && (
        <div
          data-testid={`test-route-result-${provider}`}
          className={`text-[11px] rounded-lg px-2.5 py-1 border ${
            testResult.ok
              ? 'bg-emerald-500/10 border-emerald-400/25 text-emerald-200'
              : 'bg-rose-500/10 border-rose-400/25 text-rose-200'
          }`}
        >
          {testResult.ok ? (
            <span>
              Reply: <span className="font-mono">{testResult.reply}</span> ·{' '}
              <span className="font-mono text-emerald-300">{testResult.elapsedMs}ms</span>
            </span>
          ) : (
            <span>{testResult.error}</span>
          )}
        </div>
      )}
    </div>
  );
}
