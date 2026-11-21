import fs from 'node:fs';
import type {
  AnswerEntry,
  AnswerSource,
  CandidateProfile,
  ChatEntryContext,
  ChatSession,
  ChatStorePayload,
} from '@shared/types';
import { ensureDataDir, getChatsPath, writeFileAtomicSync } from './paths';

export const MAX_HISTORY_MESSAGES = 30;
export const MAX_TITLE_CHARS = 42;
export const MAX_REPLAY_PROMPT_CHARS = 6000;
export const SCREENSHOT_NOTE =
  '[A screenshot was attached to this message. It is not kept in the chat history.]';

export interface ReplayMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface AppendEntryInput {
  id: string;
  prompt: string;
  question?: string;
  modelPrompt?: string;
  source: AnswerSource;
  skillId: string;
  provider?: string;
  model?: string;
  latencyMs?: number;
  ocrElapsedMs?: number;
  content?: string;
  answer?: string;
  screenText?: string;
  context?: ChatEntryContext;
  streaming?: boolean;
  error?: string;
  createdAt?: number;
}

function createBlankSession(index: number, ts = Date.now()): ChatSession {
  return {
    id: `chat-${ts}-${index}`,
    title: `Chat ${index}`,
    createdAt: ts,
    updatedAt: ts,
    entries: [],
  };
}

function nextChatNumber(sessions: ChatSession[]): number {
  let maxNum = 0;
  for (const s of sessions) {
    if (s.title.startsWith('Chat ')) {
      const parsed = Number.parseInt(s.title.slice(5), 10);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }
  return Math.max(maxNum, sessions.length) + 1;
}

function deriveTitle(prompt: string, fallback: string): string {
  const clean = prompt.trim().replace(/\s+/g, ' ');
  const lower = clean.toLowerCase();
  if (
    !clean ||
    lower.startsWith('capturing ') ||
    lower.startsWith('reading dropped file')
  ) {
    return fallback;
  }
  const chars = Array.from(clean);
  if (chars.length <= MAX_TITLE_CHARS) {
    return clean;
  }
  return `${chars.slice(0, MAX_TITLE_CHARS - 1).join('')}…`;
}

function normalizeSource(raw: unknown): AnswerSource {
  switch (raw) {
    case 'snap':
    case 'screen':
      return 'snap';
    case 'snip':
      return 'snip';
    case 'voice':
      return 'voice';
    case 'followup':
    case 'chat':
      return 'followup';
    case 'drop':
      return 'drop';
    case 'watch':
      return 'watch';
    default:
      return 'followup';
  }
}

function normalizeEntry(raw: Partial<AnswerEntry>, resetStreaming: boolean): AnswerEntry {
  const prompt = typeof raw.prompt === 'string' ? raw.prompt : typeof raw.question === 'string' ? raw.question : '';
  const question = typeof raw.question === 'string' && raw.question.length > 0 ? raw.question : prompt;
  const content = typeof raw.content === 'string' ? raw.content : typeof raw.answer === 'string' ? raw.answer : '';
  const answer = typeof raw.answer === 'string' && raw.answer.length > 0 ? raw.answer : content;

  return {
    id: typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : `entry-${Date.now()}`,
    prompt,
    question,
    modelPrompt: typeof raw.modelPrompt === 'string' && raw.modelPrompt.length > 0 ? raw.modelPrompt : undefined,
    source: normalizeSource(raw.source),
    skillId: typeof raw.skillId === 'string' && raw.skillId.length > 0 ? raw.skillId : 'dsa',
    provider: typeof raw.provider === 'string' ? raw.provider : undefined,
    model: typeof raw.model === 'string' ? raw.model : undefined,
    latencyMs: typeof raw.latencyMs === 'number' ? raw.latencyMs : undefined,
    ocrElapsedMs: typeof raw.ocrElapsedMs === 'number' ? raw.ocrElapsedMs : undefined,
    content,
    answer,
    screenText: typeof raw.screenText === 'string' ? raw.screenText : undefined,
    context: raw.context && typeof raw.context === 'object' ? { ...raw.context } : undefined,
    streaming: resetStreaming ? false : Boolean(raw.streaming),
    error: typeof raw.error === 'string' ? raw.error : undefined,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
  };
}

export function createDefaultChatStore(): ChatStorePayload {
  const initial = createBlankSession(1);
  return {
    sessions: [initial],
    activeSessionId: initial.id,
  };
}

export function ensureValidChatStore(store: ChatStorePayload): ChatStorePayload {
  const sessions = Array.isArray(store.sessions)
    ? store.sessions.filter((s) => s && typeof s.id === 'string')
    : [];

  if (sessions.length === 0) {
    return createDefaultChatStore();
  }

  const activeExists = sessions.some((s) => s.id === store.activeSessionId);
  const activeSessionId = activeExists
    ? store.activeSessionId
    : sessions[sessions.length - 1].id;

  return {
    sessions,
    activeSessionId,
  };
}

export function loadChats(): ChatStorePayload {
  const filePath = getChatsPath();
  if (!fs.existsSync(filePath)) {
    return createDefaultChatStore();
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ChatStorePayload>;
    const sessions: ChatSession[] = Array.isArray(parsed.sessions)
      ? parsed.sessions
          .filter((s) => s && typeof s.id === 'string')
          .map((s) => ({
            id: s.id,
            title: typeof s.title === 'string' && s.title.trim() ? s.title : 'Chat',
            createdAt: typeof s.createdAt === 'number' ? s.createdAt : Date.now(),
            updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : Date.now(),
            skillId: typeof s.skillId === 'string' ? s.skillId : undefined,
            profileSnapshot: s.profileSnapshot,
            entries: Array.isArray(s.entries)
              ? s.entries.map((e) => normalizeEntry(e, true))
              : [],
          }))
      : [];

    return ensureValidChatStore({
      sessions,
      activeSessionId:
        typeof parsed.activeSessionId === 'string' ? parsed.activeSessionId : '',
    });
  } catch {
    return createDefaultChatStore();
  }
}

export function saveChats(store: ChatStorePayload): ChatStorePayload {
  ensureDataDir();
  const valid = ensureValidChatStore(store);
  writeFileAtomicSync(getChatsPath(), JSON.stringify(valid, null, 2));
  return valid;
}

export function createChat(
  store: ChatStorePayload,
  opts?: { skillId?: string; profileSnapshot?: CandidateProfile },
): ChatStorePayload {
  const valid = ensureValidChatStore(store);
  const ts = Date.now();
  const num = nextChatNumber(valid.sessions);
  const fresh: ChatSession = {
    ...createBlankSession(num, ts),
    skillId: opts?.skillId,
    profileSnapshot: opts?.profileSnapshot,
  };
  return {
    sessions: [...valid.sessions, fresh],
    activeSessionId: fresh.id,
  };
}

export function selectChat(store: ChatStorePayload, sessionId: string): ChatStorePayload {
  const valid = ensureValidChatStore(store);
  const exists = valid.sessions.some((s) => s.id === sessionId);
  if (!exists) {
    throw new Error(`Chat session "${sessionId}" not found`);
  }
  return {
    ...valid,
    activeSessionId: sessionId,
  };
}

export function deleteChat(store: ChatStorePayload, sessionId: string): ChatStorePayload {
  const valid = ensureValidChatStore(store);
  const idx = valid.sessions.findIndex((s) => s.id === sessionId);
  if (idx === -1) {
    throw new Error(`Chat session "${sessionId}" not found`);
  }
  const remaining = valid.sessions.filter((s) => s.id !== sessionId);
  if (remaining.length === 0) {
    return createDefaultChatStore();
  }
  let nextActiveId = valid.activeSessionId;
  if (valid.activeSessionId === sessionId) {
    const nextIdx = Math.min(idx, remaining.length - 1);
    nextActiveId = remaining[nextIdx].id;
  }
  return {
    sessions: remaining,
    activeSessionId: nextActiveId,
  };
}

export function clearAllChats(): ChatStorePayload {
  const fresh = createDefaultChatStore();
  return saveChats(fresh);
}

export function clearActiveChatEntries(store: ChatStorePayload): ChatStorePayload {
  const valid = ensureValidChatStore(store);
  const now = Date.now();
  const sessions = valid.sessions.map((s) => {
    if (s.id !== valid.activeSessionId) return s;
    return {
      ...s,
      updatedAt: now,
      entries: [],
    };
  });
  return {
    ...valid,
    sessions,
  };
}

export function appendEntry(
  store: ChatStorePayload,
  sessionId: string,
  input: AppendEntryInput,
): ChatStorePayload {
  const valid = ensureValidChatStore(store);
  const targetId = valid.sessions.some((s) => s.id === sessionId)
    ? sessionId
    : valid.activeSessionId;

  const now = Date.now();
  const sessions = valid.sessions.map((session) => {
    if (session.id !== targetId) return session;

    const promptTrimmed = input.prompt.trim();
    const lower = promptTrimmed.toLowerCase();
    const isPlaceholder =
      lower.startsWith('capturing ') || lower.startsWith('reading dropped file');
    const hasDefaultTitle = session.title.startsWith('Chat ') || session.title === 'Chat';
    const nextTitle =
      promptTrimmed.length > 0 &&
      !isPlaceholder &&
      (session.entries.length === 0 || hasDefaultTitle)
        ? deriveTitle(input.prompt, session.title)
        : session.title;

    const existingIdx = session.entries.findIndex((e) => e.id === input.id);
    if (existingIdx >= 0) {
      const prev = session.entries[existingIdx];
      const nextContent = input.content ?? prev.content;
      const updatedEntry: AnswerEntry = {
        ...prev,
        prompt: input.prompt,
        question: input.question ?? input.prompt,
        modelPrompt: input.modelPrompt ?? prev.modelPrompt,
        source: normalizeSource(input.source),
        skillId: input.skillId || prev.skillId,
        ocrElapsedMs: input.ocrElapsedMs ?? prev.ocrElapsedMs,
        screenText: input.screenText ?? prev.screenText,
        context: input.context ? { ...prev.context, ...input.context } : prev.context,
        content: nextContent,
        answer: input.answer ?? nextContent,
        streaming: input.streaming ?? true,
        error: input.error,
      };
      const entries = [...session.entries];
      entries[existingIdx] = updatedEntry;
      return {
        ...session,
        title: nextTitle,
        updatedAt: now,
        entries,
      };
    }

    const initialContent = input.content ?? '';
    const newEntry: AnswerEntry = {
      id: input.id,
      prompt: input.prompt,
      question: input.question ?? input.prompt,
      modelPrompt: input.modelPrompt,
      source: normalizeSource(input.source),
      skillId: input.skillId,
      provider: input.provider,
      model: input.model,
      latencyMs: input.latencyMs,
      ocrElapsedMs: input.ocrElapsedMs,
      content: initialContent,
      answer: input.answer ?? initialContent,
      screenText: input.screenText,
      context: input.context,
      streaming: input.streaming ?? true,
      error: input.error,
      createdAt: input.createdAt ?? now,
    };

    return {
      ...session,
      title: nextTitle,
      updatedAt: now,
      entries: [...session.entries, newEntry],
    };
  });

  return {
    ...valid,
    sessions,
  };
}

export function updateEntryContent(
  store: ChatStorePayload,
  sessionId: string,
  entryId: string,
  patch: {
    content?: string;
    delta?: string;
    provider?: string;
    model?: string;
    latencyMs?: number;
    error?: string;
    streaming?: boolean;
    screenText?: string;
    context?: ChatEntryContext;
  },
): ChatStorePayload {
  const valid = ensureValidChatStore(store);
  const now = Date.now();
  const sessions = valid.sessions.map((session) => {
    if (session.id !== sessionId) return session;
    const idx = session.entries.findIndex((e) => e.id === entryId);
    if (idx === -1) return session;

    const prev = session.entries[idx];
    let nextContent = prev.content;
    if (typeof patch.content === 'string') {
      nextContent = patch.content;
    } else if (typeof patch.delta === 'string') {
      nextContent = `${prev.content}${patch.delta}`;
    }

    const updated: AnswerEntry = {
      ...prev,
      content: nextContent,
      answer: nextContent,
      provider: patch.provider ?? prev.provider,
      model: patch.model ?? prev.model,
      latencyMs: patch.latencyMs ?? prev.latencyMs,
      error: patch.error !== undefined ? patch.error : prev.error,
      streaming: patch.streaming !== undefined ? patch.streaming : prev.streaming,
      screenText: patch.screenText !== undefined ? patch.screenText : prev.screenText,
      context: patch.context ? { ...prev.context, ...patch.context } : prev.context,
    };

    const entries = [...session.entries];
    entries[idx] = updated;
    return {
      ...session,
      updatedAt: now,
      entries,
    };
  });

  return {
    ...valid,
    sessions,
  };
}

export function finalizeEntry(
  store: ChatStorePayload,
  sessionId: string,
  requestId: string,
  result: {
    provider?: string;
    model?: string;
    latencyMs?: number;
    content?: string;
    error?: string;
  },
): ChatStorePayload {
  return updateEntryContent(store, sessionId, requestId, {
    provider: result.provider,
    model: result.model,
    latencyMs: result.latencyMs,
    content: result.content,
    error: result.error,
    streaming: false,
  });
}

export function buildReplayPromptText(prompt: string, hadImage: boolean): string {
  const trimmed = prompt.trim();
  const prefix = hadImage
    ? trimmed.length > 0
      ? `${SCREENSHOT_NOTE}\n\n`
      : SCREENSHOT_NOTE
    : '';

  const chars = Array.from(trimmed);
  if (chars.length > MAX_REPLAY_PROMPT_CHARS) {
    const kept = chars.slice(0, MAX_REPLAY_PROMPT_CHARS).join('');
    const omitted = chars.length - MAX_REPLAY_PROMPT_CHARS;
    return `${prefix}${kept}\n[... ${omitted} more characters are not kept in the chat history]`;
  }
  return `${prefix}${trimmed}`;
}

export function buildHistoryMessages(
  store: ChatStorePayload,
  sessionId?: string,
): ReplayMessage[] {
  const targetId = sessionId ?? store.activeSessionId;
  const session = store.sessions.find((s) => s.id === targetId);
  if (!session) return [];

  const messages: ReplayMessage[] = [];
  for (const entry of session.entries) {
    const userText = (entry.modelPrompt ?? '').trim() || entry.prompt.trim();
    const assistantText = entry.content.trim();
    if (entry.error || !userText || !assistantText) {
      continue;
    }
    messages.push({ role: 'user', text: userText });
    messages.push({ role: 'assistant', text: entry.content });
  }

  if (messages.length > MAX_HISTORY_MESSAGES) {
    return messages.slice(messages.length - MAX_HISTORY_MESSAGES);
  }
  return messages;
}
