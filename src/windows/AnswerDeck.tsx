import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Code2,
  CornerDownLeft,
  GripHorizontal,
  Loader2,
  Mic,
  MicOff,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AnswerEntry,
  AppSettings,
  ChatSession,
  SettingsTabId,
  TranscriptLine,
  TyperStatusPayload,
} from '@shared/types';
import { createRequestId, ipcClient } from '@/lib/ipcClient';
import { renderAssistantMarkdown } from '@/lib/markdown';
import { errorNeedsSettingsAction, evaluateReadiness } from '@/lib/readiness';
import { stripReasoningTags } from '@/lib/sanitizer';
import { CodeSidebar, type CodeSnippetItem } from './CodeSidebar';

export interface AnswerDeckProps {
  settings: AppSettings;
  sessions: ChatSession[];
  activeChatId: string;
  apiKeysConfigured: Record<string, boolean>;
  liveTranscript: TranscriptLine | null;
  listening: boolean;
  typerStatus: TyperStatusPayload;
  shortcutActionTick?: { action: string; tick: number } | null;
  onOpenSettings?: (tab?: SettingsTabId) => void;
}

function sourceBadgeLabel(source: AnswerEntry['source']): string {
  switch (source) {
    case 'snip':
      return 'Snip';
    case 'snap':
      return 'Snap';
    case 'voice':
      return 'Voice';
    case 'drop':
      return 'Drop';
    case 'watch':
      return 'Watch';
    default:
      return 'Follow-Up';
  }
}

export function AnswerDeck({
  settings,
  sessions,
  activeChatId,
  apiKeysConfigured,
  liveTranscript,
  listening,
  typerStatus,
  shortcutActionTick = null,
  onOpenSettings,
}: AnswerDeckProps) {
  const [followUp, setFollowUp] = useState('');
  const [showCodeSidebar, setShowCodeSidebar] = useState(
    settings.stripCodeBlocksToSidebar,
  );
  const [activeEntryIndex, setActiveEntryIndex] = useState(0);
  const [selectedSnippetIndex, setSelectedSnippetIndex] = useState(0);

  const followUpInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const entryRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const lastDictatedIdRef = useRef<string>('');
  const lastShortcutTickRef = useRef<number>(0);

  const effectiveSessions = useMemo(
    () =>
      sessions.length > 0
        ? sessions
        : [
            {
              id: activeChatId || 'default-chat',
              title: 'Chat 1',
              createdAt: 0,
              updatedAt: 0,
              entries: [],
            },
          ],
    [activeChatId, sessions],
  );

  const activeSessionIndex = useMemo(() => {
    const idx = effectiveSessions.findIndex((s) => s.id === activeChatId);
    return idx >= 0 ? idx : Math.max(0, effectiveSessions.length - 1);
  }, [activeChatId, effectiveSessions]);

  const activeChat = effectiveSessions[activeSessionIndex] ?? effectiveSessions[0];
  const entries = activeChat?.entries ?? [];

  // Keep activeEntryIndex pinned to latest entry when new entries arrive or chat switches
  const prevChatIdRef = useRef(activeChat?.id);
  const prevEntriesLenRef = useRef(entries.length);

  useEffect(() => {
    if (prevChatIdRef.current !== activeChat?.id) {
      prevChatIdRef.current = activeChat?.id;
      prevEntriesLenRef.current = entries.length;
      setActiveEntryIndex(Math.max(0, entries.length - 1));
      setSelectedSnippetIndex(0);
      return;
    }
    if (entries.length !== prevEntriesLenRef.current) {
      prevEntriesLenRef.current = entries.length;
      setActiveEntryIndex(Math.max(0, entries.length - 1));
    }
  }, [activeChat?.id, entries.length]);

  const clampedEntryIndex =
    entries.length > 0 ? Math.min(activeEntryIndex, entries.length - 1) : 0;

  const readiness = useMemo(
    () => evaluateReadiness(settings, apiKeysConfigured),
    [apiKeysConfigured, settings],
  );

  const renderedEntries = useMemo(
    () =>
      entries.map((entry) => {
        const cleanedText = stripReasoningTags(entry.content);
        const stripBlocks = showCodeSidebar && settings.stripCodeBlocksToSidebar;
        return {
          entry,
          cleanedText,
          rendered: renderAssistantMarkdown(cleanedText, {
            stripCodeBlocksToSidebar: stripBlocks,
          }),
        };
      }),
    [entries, settings.stripCodeBlocksToSidebar, showCodeSidebar],
  );

  // CodeSidebar shows extracted code blocks from the selected (or latest) AnswerEntry
  const selectedRenderedEntry =
    renderedEntries[clampedEntryIndex] ?? renderedEntries[renderedEntries.length - 1] ?? null;

  const activeEntrySnippets: CodeSnippetItem[] = useMemo(() => {
    if (!selectedRenderedEntry) return [];
    return selectedRenderedEntry.rendered.codeBlocks.map((block, idx) => ({
      key: `${selectedRenderedEntry.entry.id}-${idx}`,
      index: idx,
      language: block.language || settings.codingLanguage || 'code',
      code: block.code,
    }));
  }, [selectedRenderedEntry, settings.codingLanguage]);

  useEffect(() => {
    if (activeEntrySnippets.length === 0) {
      setSelectedSnippetIndex(0);
    } else if (selectedSnippetIndex >= activeEntrySnippets.length) {
      setSelectedSnippetIndex(activeEntrySnippets.length - 1);
    }
  }, [activeEntrySnippets.length, selectedSnippetIndex]);

  // Global mouseup ends cursor-poll drag cleanly
  useEffect(() => {
    const handleMouseUp = () => {
      void ipcClient.endDrag();
    };
    window.addEventListener('mouseup', handleMouseUp);
    return () => window.removeEventListener('mouseup', handleMouseUp);
  }, []);

  // Append finalized user speech into follow-up box
  useEffect(() => {
    if (!liveTranscript || !liveTranscript.isFinal || liveTranscript.speaker !== 'you') {
      return;
    }
    if (liveTranscript.id === lastDictatedIdRef.current) return;
    lastDictatedIdRef.current = liveTranscript.id;
    const spoken = liveTranscript.text.trim();
    if (!spoken) return;
    setFollowUp((prev) => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken));
  }, [liveTranscript]);

  // Auto-scroll to bottom when latest entry streams
  const latestEntry = entries[entries.length - 1];
  useEffect(() => {
    if (scrollContainerRef.current && clampedEntryIndex === entries.length - 1) {
      scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
    }
  }, [entries.length, latestEntry?.content?.length, clampedEntryIndex]);

  const scrollToEntry = useCallback((idx: number) => {
    const node = entryRefs.current[idx];
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, []);

  const stepEntry = useCallback(
    (delta: -1 | 1) => {
      if (entries.length === 0) return;
      setActiveEntryIndex((prev) => {
        const next = Math.max(0, Math.min(entries.length - 1, prev + delta));
        scrollToEntry(next);
        return next;
      });
    },
    [entries.length, scrollToEntry],
  );

  // Handle global shortcut actions forwarded to AnswerDeck
  useEffect(() => {
    if (!shortcutActionTick || shortcutActionTick.tick === lastShortcutTickRef.current) {
      return;
    }
    lastShortcutTickRef.current = shortcutActionTick.tick;

    switch (shortcutActionTick.action) {
      case 'prev-response':
        stepEntry(-1);
        break;
      case 'next-response':
        stepEntry(1);
        break;
      case 'scroll-up':
        if (scrollContainerRef.current) {
          scrollContainerRef.current.scrollTop -= 140;
        }
        break;
      case 'scroll-down':
        if (scrollContainerRef.current) {
          scrollContainerRef.current.scrollTop += 140;
        }
        break;
      case 'focus-followup':
        followUpInputRef.current?.focus();
        break;
      case 'panic-wipe':
        setFollowUp('');
        setSelectedSnippetIndex(0);
        break;
    }
  }, [shortcutActionTick, stepEntry]);

  const handleDragMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, [data-no-drag="true"]')) return;
    void ipcClient.beginDrag('answer');
  }, []);

  const handleSubmitFollowUp = useCallback(async () => {
    const prompt = followUp.trim();
    if (!prompt) return;
    setFollowUp('');
    await ipcClient.askPrompt({
      requestId: createRequestId('followup'),
      prompt,
      source: 'followup',
    });
  }, [followUp]);

  const handleFollowUpKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void ipcClient.snapAndSolve({ requestId: createRequestId('next') });
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void handleSubmitFollowUp();
      }
    },
    [handleSubmitFollowUp],
  );

  const handleMarkdownBodyClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      const btn = target?.closest('button[data-action]') as HTMLButtonElement | null;
      if (!btn) return;
      const action = btn.dataset.action;
      const idx = Number(btn.dataset.codeIndex ?? '-1');
      const entryIdxAttr = btn.closest('[data-entry-idx]')?.getAttribute('data-entry-idx');
      const entryIdx = entryIdxAttr ? Number(entryIdxAttr) : clampedEntryIndex;
      const block = renderedEntries[entryIdx]?.rendered.codeBlocks[idx];
      if (!block) return;

      if (action === 'copy-code') {
        void ipcClient.writeClipboardText(block.code);
        btn.textContent = 'Copied';
        setTimeout(() => {
          btn.textContent = 'Copy';
        }, 1200);
      } else if (action === 'type-code') {
        void ipcClient.startTyper({ text: block.code });
      }
    },
    [clampedEntryIndex, renderedEntries],
  );

  const surfaceStyle: React.CSSProperties | undefined = settings.stealth.opaqueMode
    ? undefined
    : {
        background: `rgba(11, 13, 18, ${Math.max(0.35, Math.min(0.98, settings.stealth.opacity)).toFixed(2)})`,
      };

  const openSettingsTab = (tab?: SettingsTabId) => {
    if (onOpenSettings) {
      onOpenSettings(tab);
    } else {
      void ipcClient.toggleSettings({ open: true, tab });
    }
  };

  return (
    <div data-testid="answer-deck" className="w-full h-full p-1.5 flex flex-col">
      <div
        style={surfaceStyle}
        className={`hud-surface w-full h-full rounded-2xl flex flex-col overflow-hidden text-slate-100 ${
          settings.stealth.opaqueMode ? 'opaque-mode' : ''
        }`}
      >
        {/* Top Bar: Drag Handle + Multi-Chat Switcher + Entry Nav + CodeSidebar Toggle + Clear/Close */}
        <header
          onMouseDown={handleDragMouseDown}
          className="px-3 py-2 border-b border-white/10 bg-white/[0.03] flex items-center justify-between gap-2 select-none cursor-grab active:cursor-grabbing shrink-0"
        >
          {/* Left: Chat Session Switcher (< > + New Chat + Delete) */}
          <div className="flex items-center gap-1 min-w-0" data-no-drag="true">
            <GripHorizontal className="w-3.5 h-3.5 text-slate-500 mr-0.5 shrink-0 pointer-events-none" />

            <button
              type="button"
              data-testid="prev-chat-btn"
              aria-label="Previous chat session"
              disabled={activeSessionIndex <= 0}
              onClick={() => {
                const prev = effectiveSessions[activeSessionIndex - 1];
                if (prev) void ipcClient.selectChat(prev.id);
              }}
              className="rounded-lg p-1 text-slate-300 hover:bg-white/10 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
              title="Previous chat session"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>

            <span
              data-testid="active-chat-title"
              className="text-xs font-medium text-slate-100 truncate max-w-[140px]"
              title={activeChat?.title}
            >
              {activeChat?.title ?? 'Chat 1'}
            </span>

            <button
              type="button"
              data-testid="next-chat-btn"
              aria-label="Next chat session"
              disabled={activeSessionIndex >= effectiveSessions.length - 1}
              onClick={() => {
                const next = effectiveSessions[activeSessionIndex + 1];
                if (next) void ipcClient.selectChat(next.id);
              }}
              className="rounded-lg p-1 text-slate-300 hover:bg-white/10 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
              title="Next chat session"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>

            <span className="text-[10px] font-mono text-slate-500">
              {activeSessionIndex + 1}/{effectiveSessions.length}
            </span>

            <button
              type="button"
              data-testid="new-chat-btn"
              aria-label="New chat session"
              onClick={() => void ipcClient.createChat()}
              className="inline-flex items-center gap-0.5 rounded-lg border border-white/10 bg-white/[0.05] hover:bg-white/10 px-2 py-0.5 text-[10px] text-emerald-200 cursor-pointer ml-1"
              title="Create new chat session"
            >
              <Plus className="w-3 h-3" />
              <span>New Chat</span>
            </button>

            <button
              type="button"
              data-testid="delete-chat-btn"
              aria-label="Delete current chat"
              onClick={() => {
                if (activeChat) void ipcClient.deleteChat(activeChat.id);
              }}
              className="rounded-lg p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-200 cursor-pointer"
              title="Delete current chat session"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Right: Entry Prev/Next + CodeSidebar Toggle + Clear + Close */}
          <div className="flex items-center gap-1 shrink-0" data-no-drag="true">
            <div className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-black/25 px-1 py-0.5">
              <button
                type="button"
                data-testid="prev-entry-btn"
                aria-label={`Previous entry (${settings.keybinds.previousResponse})`}
                disabled={entries.length === 0 || clampedEntryIndex <= 0}
                onClick={() => stepEntry(-1)}
                className="rounded px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-white/10 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                title={`Previous entry (${settings.keybinds.previousResponse})`}
              >
                Prev
              </button>
              <span
                data-testid="entry-nav-indicator"
                className="text-[10px] font-mono text-slate-400 px-1"
              >
                {entries.length > 0 ? `${clampedEntryIndex + 1}/${entries.length}` : '0/0'}
              </span>
              <button
                type="button"
                data-testid="next-entry-btn"
                aria-label={`Next entry (${settings.keybinds.nextResponse})`}
                disabled={entries.length === 0 || clampedEntryIndex >= entries.length - 1}
                onClick={() => stepEntry(1)}
                className="rounded px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-white/10 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                title={`Next entry (${settings.keybinds.nextResponse})`}
              >
                Next
              </button>
            </div>

            <button
              type="button"
              data-testid="toggle-code-sidebar-btn"
              aria-label="Toggle Code Sidebar"
              aria-pressed={showCodeSidebar}
              onClick={() => setShowCodeSidebar((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-medium transition-colors cursor-pointer ${
                showCodeSidebar
                  ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30'
                  : 'text-slate-300 hover:bg-white/10'
              }`}
              title="Toggle Code Sidebar"
            >
              {showCodeSidebar ? (
                <PanelRightClose className="w-3.5 h-3.5" />
              ) : (
                <PanelRightOpen className="w-3.5 h-3.5" />
              )}
              <span>Code</span>
            </button>

            <button
              type="button"
              data-testid="clear-chats-btn"
              aria-label="Clear all chats"
              onClick={() => void ipcClient.clearAllChats()}
              className="rounded-lg px-2 py-1 text-[10px] text-slate-400 hover:bg-white/10 hover:text-slate-100 cursor-pointer"
              title="Clear all chat history"
            >
              Clear
            </button>

            <button
              type="button"
              data-testid="close-answer-btn"
              aria-label="Close Answer Deck"
              onClick={() => void ipcClient.closeAnswer()}
              className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
              title="Close Answer Deck"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        {/* Live Captions Strip */}
        {settings.liveCaptions && (listening || liveTranscript) && (
          <div
            data-testid="live-captions-strip"
            className="px-3 py-1.5 border-b border-white/10 bg-cyan-500/[0.06] flex items-center justify-between gap-2 text-[11px] shrink-0"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-mono uppercase tracking-wider ${
                  liveTranscript?.speaker === 'interviewer'
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-400/30'
                    : 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/30'
                }`}
              >
                {liveTranscript?.speaker === 'interviewer' ? 'Interviewer' : 'You'}
              </span>
              <span className="truncate text-slate-200">
                {liveTranscript?.text || 'Listening for speech...'}
              </span>
            </div>

            {liveTranscript?.isFinal && liveTranscript.text.trim() && (
              <button
                type="button"
                onClick={() =>
                  void ipcClient.askPrompt({
                    requestId: createRequestId('voice'),
                    prompt: liveTranscript.text,
                    source: 'voice',
                  })
                }
                className="shrink-0 rounded px-2 py-0.5 text-[10px] font-medium bg-cyan-500/25 hover:bg-cyan-500/40 text-cyan-100 cursor-pointer"
              >
                Answer
              </button>
            )}
          </div>
        )}

        {/* Split Workspace: Answer Thread + CodeSidebar */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div
            ref={scrollContainerRef}
            onClick={handleMarkdownBodyClick}
            className="flex-1 min-w-0 overflow-y-auto hud-scroll px-4 py-3 select-text space-y-4"
          >
            {renderedEntries.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center gap-2.5 text-slate-400 px-4">
                <Sparkles className="w-6 h-6 text-emerald-400/80" />
                <p className="text-xs font-medium text-slate-200">
                  {activeChat?.title ?? 'Chat'} Ready
                </p>
                <p className="text-[11px] max-w-sm text-slate-400 leading-relaxed">
                  Use Snap (<span className="font-mono text-slate-200">{settings.keybinds.snapScreen}</span>),
                  Snip (<span className="font-mono text-slate-200">{settings.keybinds.snipRegion}</span>),
                  Voice (<span className="font-mono text-slate-200">{settings.keybinds.toggleVoice}</span>),
                  or ask a follow-up below.
                </p>
                {!readiness.aiReady && (
                  <button
                    type="button"
                    onClick={() => openSettingsTab('models')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/30 px-3 py-1.5 text-xs font-medium text-emerald-200 cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    <span>Configure Free AI Provider</span>
                  </button>
                )}
              </div>
            ) : (
              renderedEntries.map((item, idx) => {
                const isSelected = idx === clampedEntryIndex;
                const usedOcr =
                  item.entry.context?.usedOcrFastPath ||
                  item.entry.ocrElapsedMs !== undefined;

                return (
                  <div
                    key={item.entry.id}
                    ref={(el) => {
                      entryRefs.current[idx] = el;
                    }}
                    data-entry-idx={idx}
                    onClick={() => setActiveEntryIndex(idx)}
                    className={`space-y-2 rounded-xl p-2.5 transition-colors ${
                      idx > 0 ? 'border-t border-white/10' : ''
                    } ${isSelected ? 'bg-white/[0.03] ring-1 ring-white/10' : ''}`}
                  >
                    {/* Entry Metadata Header */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/10 text-emerald-300">
                        {sourceBadgeLabel(item.entry.source)}
                      </span>
                      {item.entry.provider && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-300">
                          {item.entry.provider}
                          {item.entry.model ? ` · ${item.entry.model}` : ''}
                        </span>
                      )}
                      {item.entry.latencyMs !== undefined && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.06] text-cyan-300">
                          {item.entry.latencyMs}ms
                        </span>
                      )}
                      {usedOcr && (
                        <span
                          data-testid="ocr-fastpath-badge"
                          className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/25 text-emerald-200"
                        >
                          OCR Fast-Path
                          {item.entry.ocrElapsedMs !== undefined
                            ? ` · ${item.entry.ocrElapsedMs}ms`
                            : ''}
                        </span>
                      )}
                    </div>

                    {item.entry.prompt && (
                      <div className="text-[11px] text-slate-400 border-l-2 border-emerald-400/50 pl-2 line-clamp-3">
                        {item.entry.prompt}
                      </div>
                    )}

                    {item.entry.streaming && !item.cleanedText && !item.entry.error ? (
                      <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] px-3 py-2 inline-flex items-center gap-2 text-xs text-emerald-200">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-300" />
                        <span>Generating answer...</span>
                      </div>
                    ) : (
                      <>
                        {item.rendered.html.trim() && (
                          <div
                            className="prose-hud space-y-2"
                            dangerouslySetInnerHTML={{ __html: item.rendered.html }}
                          />
                        )}

                        {showCodeSidebar && item.rendered.codeBlocks.length > 0 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveEntryIndex(idx);
                              setSelectedSnippetIndex(0);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/25 bg-emerald-500/[0.08] hover:bg-emerald-500/15 px-2.5 py-1 text-[11px] text-emerald-200 cursor-pointer"
                          >
                            <Code2 className="w-3.5 h-3.5" />
                            <span>
                              {item.rendered.codeBlocks.length === 1
                                ? `${item.rendered.codeBlocks[0].language} snippet in Code Sidebar →`
                                : `${item.rendered.codeBlocks.length} code snippets in Code Sidebar →`}
                            </span>
                          </button>
                        )}

                        {item.entry.streaming && (
                          <div className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300 font-mono">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 led-pulse" />
                            <span>streaming</span>
                          </div>
                        )}
                      </>
                    )}

                    {item.entry.error && (
                      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200 space-y-2">
                        <div>{item.entry.error}</div>
                        {errorNeedsSettingsAction(item.entry.error) && (
                          <button
                            type="button"
                            data-testid="entry-open-settings-btn"
                            onClick={() => openSettingsTab('models')}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer"
                          >
                            <Settings className="w-3 h-3" />
                            <span>Open Settings</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {showCodeSidebar && (
            <CodeSidebar
              snippets={activeEntrySnippets}
              selectedIndex={selectedSnippetIndex}
              onSelectIndex={setSelectedSnippetIndex}
              settings={settings}
              typerStatus={typerStatus}
            />
          )}
        </div>

        {/* Bottom Follow-Up Bar */}
        <footer className="px-3 py-2 border-t border-white/10 bg-black/30 shrink-0 space-y-1">
          <div className="flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.04] px-2 py-1 focus-within:border-emerald-400/50 transition-colors">
            <button
              type="button"
              aria-label={listening ? 'Stop voice' : 'Start voice'}
              onClick={() => {
                if (listening) {
                  void ipcClient.stopVoice();
                  return;
                }
                if (!readiness.sttReady) {
                  openSettingsTab('voice');
                  return;
                }
                void ipcClient.startVoice().catch((err) => {
                  void ipcClient.reportVoiceCaptureError({
                    message: err instanceof Error ? err.message : String(err),
                  });
                });
              }}
              className={`rounded-lg p-1.5 transition-colors cursor-pointer ${
                listening
                  ? 'bg-cyan-500/25 text-cyan-200 led-pulse'
                  : 'text-slate-400 hover:bg-white/10 hover:text-slate-200'
              }`}
              title={
                !listening && !readiness.sttReady
                  ? readiness.sttReason
                  : `Toggle Voice (${settings.keybinds.toggleVoice})`
              }
            >
              {listening ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
            </button>

            <input
              ref={followUpInputRef}
              type="text"
              data-testid="followup-input"
              aria-label="Ask follow-up question"
              value={followUp}
              onChange={(e) => setFollowUp(e.target.value)}
              onKeyDown={handleFollowUpKeyDown}
              onPointerDown={() =>
                void ipcClient.setFocusUnlock({ windowLabel: 'answer', unlocked: true })
              }
              onFocus={() =>
                void ipcClient.setFocusUnlock({ windowLabel: 'answer', unlocked: true })
              }
              onBlur={() =>
                void ipcClient.setFocusUnlock({ windowLabel: 'answer', unlocked: false })
              }
              placeholder={
                readiness.aiReady
                  ? 'Ask follow-up (Enter sends · Ctrl+Enter next step)...'
                  : 'Configure AI provider in Settings to ask follow-ups...'
              }
              className="flex-1 bg-transparent text-xs text-slate-100 placeholder:text-slate-500 outline-none select-text"
            />

            <button
              type="button"
              data-testid="followup-send-btn"
              aria-label="Send follow-up"
              disabled={!followUp.trim()}
              onClick={() => void handleSubmitFollowUp()}
              className="rounded-lg p-1.5 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/35 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
              title="Send follow-up (Enter)"
            >
              <CornerDownLeft className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center justify-between px-1 text-[10px] text-slate-500">
            <span>
              Skill: <span className="text-slate-300 font-mono">{settings.activeSkill}</span> ·{' '}
              Lang: <span className="text-slate-300 font-mono">{settings.codingLanguage}</span>
            </span>
            <span>
              {settings.keybinds.previousResponse}/{settings.keybinds.nextResponse} navigate ·{' '}
              {settings.keybinds.panicWipe} panic wipe
            </span>
          </div>
        </footer>
      </div>
    </div>
  );
}
