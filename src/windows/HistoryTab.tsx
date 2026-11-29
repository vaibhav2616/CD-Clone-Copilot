import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  ExternalLink,
  FileText,
  Monitor,
  Search,
  Sliders,
  Trash2,
} from 'lucide-react';
import type { ChatSession } from '@shared/types';
import { ipcClient } from '@/lib/ipcClient';
import { stripReasoningTags } from '@/lib/sanitizer';

export type HistoryViewTab = 'conversation' | 'screen' | 'context';

export interface HistoryTabProps {
  sessions: ChatSession[];
  activeChatId: string;
}

function formatTimestamp(ms: number): string {
  if (!ms) return 'Unknown time';
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
}

export function HistoryTab({ sessions, activeChatId }: HistoryTabProps) {
  const [query, setQuery] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<HistoryViewTab>('conversation');
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const sortedSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!q) return sorted;
    return sorted.filter((session) => {
      if (session.title.toLowerCase().includes(q)) return true;
      if (session.skillId?.toLowerCase().includes(q)) return true;
      return session.entries.some(
        (e) =>
          e.prompt.toLowerCase().includes(q) ||
          e.content.toLowerCase().includes(q) ||
          (e.screenText?.toLowerCase().includes(q) ?? false),
      );
    });
  }, [query, sessions]);

  const selectedSession = useMemo(
    () =>
      selectedSessionId
        ? sessions.find((s) => s.id === selectedSessionId) ?? null
        : null,
    [selectedSessionId, sessions],
  );

  if (selectedSession) {
    const screenEntries = selectedSession.entries.filter(
      (e) => Boolean(e.screenText?.trim()) || Boolean(e.context?.hadImage) || e.source === 'snap' || e.source === 'snip' || e.source === 'watch',
    );

    return (
      <div data-testid="history-session-detail" className="h-full flex flex-col gap-3 min-h-0">
        {/* Session Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              data-testid="history-back-btn"
              onClick={() => setSelectedSessionId(null)}
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.05] hover:bg-white/10 px-2.5 py-1 text-xs text-slate-200 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>All Sessions</span>
            </button>

            <div className="min-w-0">
              <div className="text-sm font-semibold text-white truncate">
                {selectedSession.title}
              </div>
              <div className="text-[11px] text-slate-400">
                {selectedSession.entries.length} entries · Updated{' '}
                {formatTimestamp(selectedSession.updatedAt)}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="history-open-in-deck-btn"
              onClick={async () => {
                await ipcClient.selectChat(selectedSession.id);
                await ipcClient.openAnswer();
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/30 px-2.5 py-1 text-xs font-medium text-emerald-200 cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
              <span>Open in AnswerDeck</span>
            </button>

            <button
              type="button"
              data-testid="history-delete-session-btn"
              onClick={async () => {
                await ipcClient.deleteChat(selectedSession.id);
                setSelectedSessionId(null);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-xs text-rose-200 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Delete</span>
            </button>
          </div>
        </div>

        {/* Cheating-Daddy-Style Sub-Tabs: Conversation / Screen / Context */}
        <div role="tablist" aria-label="Session history detail views" className="flex items-center gap-1.5 shrink-0">
          {(
            [
              { id: 'conversation', label: 'Conversation', icon: FileText },
              { id: 'screen', label: 'Screen', icon: Monitor },
              { id: 'context', label: 'Context', icon: Sliders },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = detailTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`history-subtab-${tab.id}`}
                onClick={() => setDetailTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors cursor-pointer ${
                  active
                    ? 'bg-emerald-500/20 border-emerald-400/35 text-emerald-200'
                    : 'bg-white/[0.03] border-white/10 text-slate-400 hover:text-slate-200 hover:bg-white/[0.07]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Detail Content */}
        <div className="flex-1 min-h-0 overflow-y-auto hud-scroll space-y-3 pr-1">
          {detailTab === 'conversation' && (
            selectedSession.entries.length === 0 ? (
              <div className="rounded-xl border border-white/10 bg-white/[0.02] p-6 text-center text-xs text-slate-400">
                No conversation turns recorded in this session yet.
              </div>
            ) : (
              selectedSession.entries.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono uppercase px-1.5 py-0.5 rounded bg-white/10 text-emerald-300 text-[10px]">
                        {entry.source}
                      </span>
                      {entry.provider && (
                        <span className="font-mono text-slate-300">
                          {entry.provider}
                          {entry.model ? ` · ${entry.model}` : ''}
                        </span>
                      )}
                      {entry.latencyMs !== undefined && (
                        <span className="font-mono text-cyan-300">{entry.latencyMs}ms</span>
                      )}
                    </div>
                    <span>{formatTimestamp(entry.createdAt)}</span>
                  </div>

                  {entry.prompt && (
                    <div className="rounded-lg bg-emerald-500/10 border border-emerald-400/20 px-3 py-2 text-xs text-emerald-100 whitespace-pre-wrap select-text">
                      {entry.prompt}
                    </div>
                  )}

                  {entry.content && (
                    <div className="rounded-lg bg-black/35 border border-white/10 px-3 py-2 text-xs text-slate-200 whitespace-pre-wrap select-text leading-relaxed">
                      {stripReasoningTags(entry.content)}
                    </div>
                  )}

                  {entry.error && (
                    <div className="rounded-lg bg-rose-500/10 border border-rose-400/25 px-3 py-2 text-xs text-rose-200">
                      Error: {entry.error}
                    </div>
                  )}
                </div>
              ))
            )
          )}

          {detailTab === 'screen' && (
            screenEntries.length === 0 ? (
              <div className="rounded-xl border border-white/10 bg-white/[0.02] p-6 text-center text-xs text-slate-400">
                No screen captures or OCR snapshots in this session.
              </div>
            ) : (
              screenEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-2"
                >
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <div className="flex items-center gap-2">
                      <span className="font-mono uppercase px-1.5 py-0.5 rounded bg-white/10 text-cyan-300 text-[10px]">
                        {entry.source}
                      </span>
                      {entry.context?.usedOcrFastPath && (
                        <span className="text-emerald-300 font-mono text-[10px]">
                          WinRT OCR Fast-Path
                          {entry.ocrElapsedMs !== undefined ? ` (${entry.ocrElapsedMs}ms)` : ''}
                        </span>
                      )}
                      {entry.context?.hadImage && !entry.context?.usedOcrFastPath && (
                        <span className="text-amber-300 font-mono text-[10px]">
                          Vision JPEG Capture
                        </span>
                      )}
                    </div>
                    <span>{formatTimestamp(entry.createdAt)}</span>
                  </div>

                  {entry.screenText ? (
                    <pre className="rounded-lg bg-black/40 border border-white/10 p-2.5 text-[11px] font-mono text-slate-200 whitespace-pre-wrap overflow-x-auto select-text">
                      {entry.screenText}
                    </pre>
                  ) : (
                    <div className="text-xs text-slate-400 italic">
                      Screenshot was sent directly to vision model (raw image bytes are not persisted on disk for privacy).
                    </div>
                  )}
                </div>
              ))
            )
          )}

          {detailTab === 'context' && (
            <div className="space-y-3">
              {selectedSession.profileSnapshot && (
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-1.5">
                  <div className="text-xs font-semibold text-slate-200">
                    Session Candidate Profile Snapshot
                  </div>
                  <div className="text-xs text-slate-300">
                    <span className="text-slate-400">Target Role:</span>{' '}
                    {selectedSession.profileSnapshot.targetRole || 'Not specified'}
                  </div>
                  {selectedSession.profileSnapshot.resumeSummary && (
                    <div className="text-[11px] text-slate-400 whitespace-pre-wrap">
                      <span className="text-slate-300 font-medium">Resume Summary:</span>{' '}
                      {selectedSession.profileSnapshot.resumeSummary}
                    </div>
                  )}
                  {selectedSession.profileSnapshot.jobDescription && (
                    <div className="text-[11px] text-slate-400 whitespace-pre-wrap">
                      <span className="text-slate-300 font-medium">Job Description:</span>{' '}
                      {selectedSession.profileSnapshot.jobDescription}
                    </div>
                  )}
                </div>
              )}

              {selectedSession.entries.map((entry, idx) => (
                <div
                  key={entry.id}
                  className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between text-slate-300 font-medium">
                    <span>Turn #{idx + 1} Metadata</span>
                    <span className="text-[11px] text-slate-400">
                      {formatTimestamp(entry.createdAt)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-300 pt-1">
                    <div>
                      <span className="text-slate-500">Skill:</span>{' '}
                      <span className="font-mono">{entry.context?.skillId ?? entry.skillId}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Language:</span>{' '}
                      <span className="font-mono">
                        {entry.context?.codingLanguage ?? 'default'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Provider / Model:</span>{' '}
                      <span className="font-mono">
                        {entry.provider ?? 'n/a'} / {entry.model ?? 'n/a'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Source:</span>{' '}
                      <span className="font-mono">{entry.source}</span>
                    </div>
                    {entry.context?.fileName && (
                      <div className="col-span-2">
                        <span className="text-slate-500">Dropped File:</span>{' '}
                        <span className="font-mono">{entry.context.fileName}</span>
                      </div>
                    )}
                    {entry.context?.targetRole && (
                      <div className="col-span-2">
                        <span className="text-slate-500">Target Role:</span>{' '}
                        {entry.context.targetRole}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div data-testid="history-tab" className="h-full flex flex-col gap-3 min-h-0">
      {/* Search + Clear All */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search sessions, prompts, answers, OCR..."
            aria-label="Search session history"
            data-testid="history-search-input"
            className="w-full rounded-lg border border-white/12 bg-black/35 pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-emerald-400/50"
          />
        </div>

        <div className="flex items-center gap-1.5">
          {!confirmClearAll ? (
            <button
              type="button"
              data-testid="history-clear-all-btn"
              onClick={() => setConfirmClearAll(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1.5 text-xs text-rose-200 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear All History</span>
            </button>
          ) : (
            <div className="flex items-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/15 px-2 py-1">
              <span className="text-[11px] text-rose-200">Delete all chats?</span>
              <button
                type="button"
                data-testid="history-confirm-clear-btn"
                onClick={async () => {
                  await ipcClient.clearAllChats();
                  setConfirmClearAll(false);
                }}
                className="rounded bg-rose-500/40 hover:bg-rose-500/60 px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearAll(false)}
                className="rounded bg-white/10 hover:bg-white/20 px-2 py-0.5 text-[11px] text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Sessions List */}
      <div className="flex-1 min-h-0 overflow-y-auto hud-scroll rounded-xl border border-white/10 bg-black/25 divide-y divide-white/10">
        {sortedSessions.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            {query.trim()
              ? 'No sessions match your search query.'
              : 'No saved sessions yet.'}
          </div>
        ) : (
          sortedSessions.map((session) => {
            const isCurrent = session.id === activeChatId;
            return (
              <div
                key={session.id}
                data-testid={`history-session-row-${session.id}`}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-white/[0.04] transition-colors"
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSessionId(session.id);
                    setDetailTab('conversation');
                  }}
                  className="flex-1 min-w-0 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-slate-100 truncate">
                      {session.title}
                    </span>
                    {isCurrent && (
                      <span className="rounded bg-emerald-500/20 border border-emerald-400/30 px-1.5 py-0.5 text-[9px] font-mono text-emerald-200">
                        ACTIVE
                      </span>
                    )}
                    {session.skillId && (
                      <span className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-mono text-slate-300">
                        {session.skillId}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-0.5">
                    <Clock className="w-3 h-3 shrink-0" />
                    <span>{formatTimestamp(session.updatedAt)}</span>
                  </div>
                </button>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="rounded-md bg-white/[0.06] border border-white/10 px-2 py-0.5 text-[10px] font-mono text-slate-300">
                    {session.entries.length} turns
                  </span>
                  <button
                    type="button"
                    aria-label={`Delete ${session.title}`}
                    onClick={() => void ipcClient.deleteChat(session.id)}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/20 hover:text-rose-200 cursor-pointer"
                    title="Delete session"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
