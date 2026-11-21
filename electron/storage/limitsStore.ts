import fs from 'node:fs';
import type { DailyLimitsEntry, LlmProviderId, ProviderModelUsage } from '@shared/types';
import { ensureDataDir, getLimitsPath, writeFileAtomicSync } from './paths';

const GROQ_ADVISORY_CHAR_LIMITS: Record<string, number> = {
  'openai/gpt-oss-120b': 600_000,
  'openai/gpt-oss-20b': 600_000,
  'qwen/qwen3-32b': 1_500_000,
  'qwen/qwen3.6-27b': 1_500_000,
  'moonshotai/kimi-k2-instruct': 600_000,
};

const GEMINI_ADVISORY_RPD_LIMITS: Record<string, number> = {
  'gemini-2.5-flash': 20,
  'gemini-2.5-flash-lite': 20,
};

export function getTodayDateString(now: Date = new Date()): string {
  return now.toISOString().split('T')[0];
}

export function createEmptyDailyLimits(date: string): DailyLimitsEntry {
  return {
    date,
    gemini: {
      flashCount: 0,
      flashLiteCount: 0,
      totalRequests: 0,
      totalChars: 0,
      byModel: {
        'gemini-2.5-flash': { requests: 0, chars: 0, dailyLimitRequests: 20 },
        'gemini-2.5-flash-lite': { requests: 0, chars: 0, dailyLimitRequests: 20 },
      },
    },
    groq: {
      totalRequests: 0,
      totalChars: 0,
      byModel: {
        'openai/gpt-oss-120b': { requests: 0, chars: 0, dailyLimitChars: 600_000 },
        'openai/gpt-oss-20b': { requests: 0, chars: 0, dailyLimitChars: 600_000 },
        'qwen/qwen3.6-27b': { requests: 0, chars: 0, dailyLimitChars: 1_500_000 },
      },
    },
    openrouter: {
      totalRequests: 0,
      totalChars: 0,
      byModel: {},
    },
    other: {
      totalRequests: 0,
      totalChars: 0,
      byModel: {},
    },
  };
}

interface LimitsFilePayload {
  version: number;
  today: DailyLimitsEntry;
}

function normalizeDailyLimits(raw: unknown, expectedDate: string): DailyLimitsEntry {
  const fresh = createEmptyDailyLimits(expectedDate);
  if (!raw || typeof raw !== 'object') {
    return fresh;
  }
  const obj = raw as Partial<DailyLimitsEntry>;
  if (obj.date !== expectedDate) {
    // Date rolled over: reset cleanly for the new day
    return fresh;
  }

  const mergeModelMap = (
    target: Record<string, ProviderModelUsage>,
    source: unknown,
  ): Record<string, ProviderModelUsage> => {
    const out: Record<string, ProviderModelUsage> = { ...target };
    if (source && typeof source === 'object' && !Array.isArray(source)) {
      for (const [model, val] of Object.entries(source as Record<string, unknown>)) {
        if (val && typeof val === 'object') {
          const item = val as Partial<ProviderModelUsage>;
          out[model] = {
            requests: typeof item.requests === 'number' && item.requests >= 0 ? item.requests : 0,
            chars: typeof item.chars === 'number' && item.chars >= 0 ? item.chars : 0,
            dailyLimitRequests:
              typeof item.dailyLimitRequests === 'number'
                ? item.dailyLimitRequests
                : out[model]?.dailyLimitRequests,
            dailyLimitChars:
              typeof item.dailyLimitChars === 'number'
                ? item.dailyLimitChars
                : out[model]?.dailyLimitChars,
          };
        }
      }
    }
    return out;
  };

  if (obj.gemini && typeof obj.gemini === 'object') {
    fresh.gemini = {
      flashCount: typeof obj.gemini.flashCount === 'number' ? obj.gemini.flashCount : 0,
      flashLiteCount: typeof obj.gemini.flashLiteCount === 'number' ? obj.gemini.flashLiteCount : 0,
      totalRequests: typeof obj.gemini.totalRequests === 'number' ? obj.gemini.totalRequests : 0,
      totalChars: typeof obj.gemini.totalChars === 'number' ? obj.gemini.totalChars : 0,
      byModel: mergeModelMap(fresh.gemini.byModel, obj.gemini.byModel),
    };
  }
  if (obj.groq && typeof obj.groq === 'object') {
    fresh.groq = {
      totalRequests: typeof obj.groq.totalRequests === 'number' ? obj.groq.totalRequests : 0,
      totalChars: typeof obj.groq.totalChars === 'number' ? obj.groq.totalChars : 0,
      byModel: mergeModelMap(fresh.groq.byModel, obj.groq.byModel),
    };
  }
  if (obj.openrouter && typeof obj.openrouter === 'object') {
    fresh.openrouter = {
      totalRequests:
        typeof obj.openrouter.totalRequests === 'number' ? obj.openrouter.totalRequests : 0,
      totalChars: typeof obj.openrouter.totalChars === 'number' ? obj.openrouter.totalChars : 0,
      byModel: mergeModelMap(fresh.openrouter.byModel, obj.openrouter.byModel),
    };
  }
  if (obj.other && typeof obj.other === 'object') {
    fresh.other = {
      totalRequests: typeof obj.other.totalRequests === 'number' ? obj.other.totalRequests : 0,
      totalChars: typeof obj.other.totalChars === 'number' ? obj.other.totalChars : 0,
      byModel: mergeModelMap(fresh.other.byModel, obj.other.byModel),
    };
  }
  return fresh;
}

function writeLimitsFile(entry: DailyLimitsEntry): void {
  ensureDataDir();
  const payload: LimitsFilePayload = {
    version: 1,
    today: entry,
  };
  writeFileAtomicSync(getLimitsPath(), JSON.stringify(payload, null, 2));
}

export function getTodayLimits(dateOverride?: string): DailyLimitsEntry {
  const today = dateOverride ?? getTodayDateString();
  const filePath = getLimitsPath();
  if (!fs.existsSync(filePath)) {
    const fresh = createEmptyDailyLimits(today);
    writeLimitsFile(fresh);
    return fresh;
  }

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LimitsFilePayload> & Partial<DailyLimitsEntry>;
    const candidate = parsed.today ?? parsed;
    const normalized = normalizeDailyLimits(candidate, today);
    if (!candidate || candidate.date !== today) {
      writeLimitsFile(normalized);
    }
    return normalized;
  } catch {
    const fresh = createEmptyDailyLimits(today);
    writeLimitsFile(fresh);
    return fresh;
  }
}

export function recordUsage(
  provider: LlmProviderId | string,
  chars: number,
  model = 'default',
  dateOverride?: string,
): DailyLimitsEntry {
  const entry = getTodayLimits(dateOverride);
  const safeChars = Math.max(0, Math.round(Number.isFinite(chars) ? chars : 0));
  const modelKey = (model || 'default').trim();
  const normalizedProvider = provider.trim().toLowerCase();

  if (normalizedProvider === 'gemini') {
    entry.gemini.totalRequests += 1;
    entry.gemini.totalChars += safeChars;
    if (modelKey.includes('flash-lite')) {
      entry.gemini.flashLiteCount += 1;
    } else if (modelKey.includes('flash')) {
      entry.gemini.flashCount += 1;
    }
    const existing = entry.gemini.byModel[modelKey] ?? {
      requests: 0,
      chars: 0,
      dailyLimitRequests: GEMINI_ADVISORY_RPD_LIMITS[modelKey],
    };
    entry.gemini.byModel[modelKey] = {
      ...existing,
      requests: existing.requests + 1,
      chars: existing.chars + safeChars,
    };
  } else if (normalizedProvider === 'groq') {
    entry.groq.totalRequests += 1;
    entry.groq.totalChars += safeChars;
    const existing = entry.groq.byModel[modelKey] ?? {
      requests: 0,
      chars: 0,
      dailyLimitChars: GROQ_ADVISORY_CHAR_LIMITS[modelKey],
    };
    entry.groq.byModel[modelKey] = {
      ...existing,
      requests: existing.requests + 1,
      chars: existing.chars + safeChars,
    };
  } else if (normalizedProvider === 'openrouter') {
    entry.openrouter.totalRequests += 1;
    entry.openrouter.totalChars += safeChars;
    const existing = entry.openrouter.byModel[modelKey] ?? { requests: 0, chars: 0 };
    entry.openrouter.byModel[modelKey] = {
      ...existing,
      requests: existing.requests + 1,
      chars: existing.chars + safeChars,
    };
  } else {
    entry.other.totalRequests += 1;
    entry.other.totalChars += safeChars;
    const bucketKey = `${normalizedProvider}:${modelKey}`;
    const existing = entry.other.byModel[bucketKey] ?? { requests: 0, chars: 0 };
    entry.other.byModel[bucketKey] = {
      ...existing,
      requests: existing.requests + 1,
      chars: existing.chars + safeChars,
    };
  }

  writeLimitsFile(entry);
  return entry;
}

export function clearLimits(dateOverride?: string): DailyLimitsEntry {
  const fresh = createEmptyDailyLimits(dateOverride ?? getTodayDateString());
  writeLimitsFile(fresh);
  return fresh;
}
