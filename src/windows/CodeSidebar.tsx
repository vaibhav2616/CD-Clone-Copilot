import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clipboard,
  Code2,
  FastForward,
  Keyboard,
  Pause,
  Play,
  Square,
} from 'lucide-react';
import type { AppSettings, TyperStatusPayload } from '@shared/types';
import { ipcClient } from '@/lib/ipcClient';

export interface CodeSnippetItem {
  key: string;
  index: number;
  language: string;
  code: string;
}

export interface CodeSidebarProps {
  snippets: CodeSnippetItem[];
  selectedIndex: number;
  onSelectIndex: (index: number) => void;
  settings: AppSettings;
  typerStatus: TyperStatusPayload;
}

export function CodeSidebar({
  snippets,
  selectedIndex,
  onSelectIndex,
  settings,
  typerStatus,
}: CodeSidebarProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const activeSnippet = snippets[selectedIndex] ?? snippets[snippets.length - 1] ?? null;

  useEffect(() => {
    if (!copiedKey) return;
    const t = setTimeout(() => setCopiedKey(null), 1300);
    return () => clearTimeout(t);
  }, [copiedKey]);

  if (!activeSnippet) {
    return (
      <aside
        data-testid="code-sidebar"
        className="w-[270px] shrink-0 border-l border-white/10 bg-black/30 flex flex-col items-center justify-center p-4 text-center text-slate-500"
      >
        <Code2 className="w-5 h-5 mb-1.5 text-slate-600" />
        <p className="text-[11px]">No code blocks in this response yet.</p>
      </aside>
    );
  }

  const isCountdown = typerStatus.state === 'countdown';
  const isTyping = typerStatus.state === 'typing';
  const isPaused = typerStatus.state === 'paused';
  const isTap = typerStatus.state === 'tap';
  const isBusy = isCountdown || isTyping || isPaused || isTap;
  const progressPct =
    typerStatus.totalChars > 0
      ? Math.min(100, Math.round((typerStatus.typedChars / typerStatus.totalChars) * 100))
      : 0;

  return (
    <aside
      data-testid="code-sidebar"
      className="w-[275px] shrink-0 border-l border-white/10 bg-black/35 flex flex-col min-h-0 select-none"
    >
      {/* Header & Non-Activating Action Controls */}
      <div className="px-2.5 py-2 border-b border-white/10 flex items-center justify-between gap-1.5 shrink-0">
        <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-300">
          <Code2 className="w-3.5 h-3.5 shrink-0" />
          <span>Code Sidebar</span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="sidebar-copy-btn"
            aria-label="Copy code snippet"
            onClick={() => {
              void ipcClient.writeClipboardText(activeSnippet.code);
              setCopiedKey(activeSnippet.key);
            }}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] bg-white/10 hover:bg-white/20 text-slate-200 cursor-pointer"
            title="Copy snippet to clipboard"
          >
            {copiedKey === activeSnippet.key ? (
              <>
                <Check className="w-3 h-3 text-emerald-300" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Clipboard className="w-3 h-3" />
                <span>Copy</span>
              </>
            )}
          </button>

          <button
            type="button"
            data-testid="sidebar-autotype-btn"
            aria-label="Auto-Type code"
            disabled={isBusy}
            onClick={() => void ipcClient.startTyper({ text: activeSnippet.code })}
            title={
              settings.typerDelaySecs > 0
                ? `Auto-Type after ${settings.typerDelaySecs}s countdown (${settings.typerWpm} WPM)`
                : `Auto-Type into target editor (${settings.typerWpm} WPM)`
            }
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] bg-emerald-500/20 hover:bg-emerald-500/35 disabled:opacity-45 text-emerald-200 cursor-pointer disabled:cursor-not-allowed"
          >
            <Play className="w-2.5 h-2.5" />
            <span>Auto-Type</span>
          </button>

          <button
            type="button"
            data-testid="sidebar-taptype-btn"
            aria-label="Tap-to-Type code"
            disabled={isCountdown || isTyping || isPaused}
            onClick={() => {
              if (isTap) {
                void ipcClient.cancelTyper();
              } else {
                void ipcClient.tapTyper({ text: activeSnippet.code });
              }
            }}
            title="Tap-to-Type: emit 1 character per keystroke (Esc cancels)"
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] border cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
              isTap
                ? 'bg-amber-500/25 border-amber-400/40 text-amber-200'
                : 'bg-white/5 border-white/10 hover:bg-white/15 text-slate-300'
            }`}
          >
            <Keyboard className="w-2.5 h-2.5" />
            <span>Tap</span>
          </button>
        </div>
      </div>

      {/* Live Typer Transport & Progress Bar */}
      {(isBusy || typerStatus.usedClipboardFallback || typerStatus.error) && (
        <div
          data-testid="typer-status-bar"
          className="px-2.5 py-2 border-b border-white/10 bg-white/[0.03] space-y-1.5 shrink-0"
        >
          {isBusy && (
            <div className="flex items-center justify-between gap-1.5">
              <div className="text-[10px] font-mono text-slate-200">
                {isCountdown && (
                  <span className="text-amber-300">
                    Starting in {typerStatus.remainingSecs ?? 0}s...
                  </span>
                )}
                {isTyping && (
                  <span className="text-emerald-300">
                    Typing {typerStatus.typedChars}/{typerStatus.totalChars}
                  </span>
                )}
                {isPaused && (
                  <span className="text-amber-200">
                    Paused ({typerStatus.typedChars}/{typerStatus.totalChars})
                  </span>
                )}
                {isTap && (
                  <span className="text-amber-300">
                    Tap-to-Type {typerStatus.typedChars}/{typerStatus.totalChars}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1">
                {isCountdown && (
                  <button
                    type="button"
                    data-testid="typer-skip-btn"
                    aria-label="Skip countdown"
                    onClick={() => void ipcClient.skipTyperCountdown()}
                    className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 cursor-pointer"
                  >
                    <FastForward className="w-2.5 h-2.5" />
                    <span>Skip</span>
                  </button>
                )}

                {isTyping && (
                  <button
                    type="button"
                    data-testid="typer-pause-btn"
                    aria-label="Pause typing"
                    onClick={() => void ipcClient.pauseTyper()}
                    className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] bg-amber-500/20 hover:bg-amber-500/35 text-amber-200 cursor-pointer"
                  >
                    <Pause className="w-2.5 h-2.5" />
                    <span>Pause</span>
                  </button>
                )}

                {isPaused && (
                  <button
                    type="button"
                    data-testid="typer-resume-btn"
                    aria-label="Resume typing"
                    onClick={() => void ipcClient.resumeTyper()}
                    className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-200 cursor-pointer"
                  >
                    <Play className="w-2.5 h-2.5" />
                    <span>Resume</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="typer-cancel-btn"
                  aria-label="Cancel typing"
                  onClick={() => void ipcClient.cancelTyper()}
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 cursor-pointer"
                >
                  <Square className="w-2.5 h-2.5" />
                  <span>Cancel</span>
                </button>
              </div>
            </div>
          )}

          {isBusy && typerStatus.totalChars > 0 && (
            <div className="h-1 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-emerald-400 transition-all duration-150"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}

          {typerStatus.usedClipboardFallback && (
            <div
              data-testid="typer-uipi-fallback"
              className="flex items-start gap-1.5 rounded bg-amber-500/15 border border-amber-400/30 px-2 py-1 text-[10px] text-amber-200"
            >
              <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5 text-amber-300" />
              <span>UIPI blocked keystrokes — copied code to clipboard (Ctrl+V to paste).</span>
            </div>
          )}

          {typerStatus.error && (
            <div className="text-[10px] text-rose-300 bg-rose-500/10 border border-rose-400/25 rounded px-2 py-1">
              {typerStatus.error}
            </div>
          )}
        </div>
      )}

      {/* Snippet Selector Tabs */}
      {snippets.length > 1 && (
        <div className="px-2 py-1.5 border-b border-white/10 flex items-center gap-1 overflow-x-auto hud-scroll shrink-0">
          {snippets.map((snip) => {
            const active = snip.index === activeSnippet.index;
            return (
              <button
                key={snip.key}
                type="button"
                onClick={() => onSelectIndex(snip.index)}
                className={`rounded px-1.5 py-0.5 text-[10px] font-mono shrink-0 cursor-pointer ${
                  active
                    ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/30'
                    : 'bg-white/5 text-slate-400 hover:text-slate-200'
                }`}
              >
                #{snip.index + 1} · {snip.language}
              </button>
            );
          })}
        </div>
      )}

      {/* Code Viewport */}
      <div className="flex-1 overflow-auto hud-scroll p-2.5 select-text">
        <div className="text-[9px] font-mono uppercase tracking-wider text-slate-400 mb-1.5 flex items-center justify-between">
          <span>{activeSnippet.language}</span>
          <span>
            {settings.stripCommentsFromCode ? 'comment-free ready' : 'raw snippet'}
          </span>
        </div>
        <pre className="text-[11px] leading-relaxed font-mono text-emerald-100 whitespace-pre overflow-x-auto">
          <code>{activeSnippet.code}</code>
        </pre>
      </div>
    </aside>
  );
}
