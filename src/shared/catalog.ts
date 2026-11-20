import type {
  CodingLanguageMeta,
  LlmProviderId,
  ProviderPresetMeta,
  SkillId,
  SkillMeta,
} from './types';

export const CUSTOM_PLACEHOLDER_BASE_URL = 'https://api.example.com/v1';

export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';

export const RETIRED_GROQ_MODEL_MAP: Readonly<Record<string, string>> = {
  'llama-3.3-70b-versatile': DEFAULT_GROQ_MODEL,
  'llama3-70b-8192': DEFAULT_GROQ_MODEL,
  'llama3-8b-8192': 'openai/gpt-oss-20b',
};

export const DEFAULT_GEMINI_LIVE_MODEL = 'gemini-3.5-transcribe-live';
export const DEFAULT_GEMINI_DIRECT_QA_MODEL = 'gemini-3.1-flash-live-preview';

export const CODING_LANGUAGES: readonly CodingLanguageMeta[] = [
  { id: 'cpp', label: 'C++', shortLabel: 'C++', shikiLang: 'cpp' },
  { id: 'python', label: 'Python', shortLabel: 'Py', shikiLang: 'python' },
  { id: 'java', label: 'Java', shortLabel: 'Java', shikiLang: 'java' },
  { id: 'javascript', label: 'JavaScript', shortLabel: 'JS', shikiLang: 'javascript' },
  { id: 'typescript', label: 'TypeScript', shortLabel: 'TS', shikiLang: 'typescript' },
  { id: 'c', label: 'C', shortLabel: 'C', shikiLang: 'c' },
  { id: 'go', label: 'Go', shortLabel: 'Go', shikiLang: 'go' },
  { id: 'rust', label: 'Rust', shortLabel: 'Rust', shikiLang: 'rust' },
  { id: 'csharp', label: 'C#', shortLabel: 'C#', shikiLang: 'csharp' },
  { id: 'kotlin', label: 'Kotlin', shortLabel: 'Kt', shikiLang: 'kotlin' },
  { id: 'swift', label: 'Swift', shortLabel: 'Swift', shikiLang: 'swift' },
  { id: 'php', label: 'PHP', shortLabel: 'PHP', shikiLang: 'php' },
  { id: 'ruby', label: 'Ruby', shortLabel: 'Rb', shikiLang: 'ruby' },
  { id: 'bash', label: 'Bash', shortLabel: 'Sh', shikiLang: 'bash' },
  { id: 'pseudocode', label: 'Pseudo Code', shortLabel: 'Pseudo', shikiLang: 'text' },
];

export const UNIFIED_SKILLS: readonly SkillMeta[] = [
  // Technical (from OpenCluely)
  {
    id: 'dsa',
    name: 'DSA & Coding',
    shortLabel: 'DSA',
    description: 'Optimal algorithms, clean code, and Big-O complexity.',
    group: 'technical',
    icon: 'Code2',
    requiresCodeLanguage: true,
  },
  {
    id: 'system_design',
    name: 'System Design',
    shortLabel: 'Sys',
    description: 'Scalable architecture, bottlenecks, storage, and trade-offs.',
    group: 'technical',
    icon: 'Network',
  },
  {
    id: 'sql',
    name: 'SQL & Data',
    shortLabel: 'SQL',
    description: 'Production queries, window functions, and schema indexing.',
    group: 'technical',
    icon: 'Database',
  },
  {
    id: 'webdev',
    name: 'Web Dev & Debug',
    shortLabel: 'Web',
    description: 'Frontend/backend bugs, APIs, React, CSS, and SQL fixes.',
    group: 'technical',
    icon: 'Globe',
    requiresCodeLanguage: true,
  },
  {
    id: 'mcq',
    name: 'Quiz / MCQ',
    shortLabel: 'MCQ',
    description: 'Fastest accurate option selection with brief verification.',
    group: 'technical',
    icon: 'CheckSquare',
    requiresCodeLanguage: false,
  },

  // Live Call & Coaching (unified from Cheating Daddy + OpenCluely)
  {
    id: 'interview',
    name: 'Live Interview',
    shortLabel: 'Intv',
    description: 'Direct, ready-to-speak teleprompter answers tailored to your resume & JD.',
    group: 'live_call',
    icon: 'Briefcase',
    requiresCodeLanguage: false,
  },
  {
    id: 'behavioral',
    name: 'Behavioral (STAR)',
    shortLabel: 'STAR',
    description: 'Concise Situation-Task-Action-Result answers grounded in resume/JD.',
    group: 'live_call',
    icon: 'Sparkles',
    requiresCodeLanguage: false,
  },
  {
    id: 'sales',
    name: 'Sales Call',
    shortLabel: 'Sales',
    description: 'Persuasive objection handling and value-focused prospect replies.',
    group: 'live_call',
    icon: 'Handshake',
    requiresCodeLanguage: false,
  },
  {
    id: 'meeting',
    name: 'Team Meeting',
    shortLabel: 'Meet',
    description: 'Clear, action-oriented updates and next steps for live meetings.',
    group: 'live_call',
    icon: 'Users',
    requiresCodeLanguage: false,
  },
  {
    id: 'presentation',
    name: 'Presentation / Pitch',
    shortLabel: 'Pitch',
    description: 'Confident, metric-backed Q&A responses during pitches and talks.',
    group: 'live_call',
    icon: 'Presentation',
    requiresCodeLanguage: false,
  },
  {
    id: 'negotiation',
    name: 'Negotiation',
    shortLabel: 'Nego',
    description: 'Strategic win-win framing for pricing, terms, and deal discussions.',
    group: 'live_call',
    icon: 'Scale',
    requiresCodeLanguage: false,
  },
  {
    id: 'exam',
    name: 'Exam Assistant',
    shortLabel: 'Exam',
    description: 'Short, verified exam answers with question echo and brief justification.',
    group: 'live_call',
    icon: 'GraduationCap',
    requiresCodeLanguage: false,
  },

  // General & Custom
  {
    id: 'general',
    name: 'General Copilot',
    shortLabel: 'Gen',
    description: 'Direct answers, live dictation help, and open-ended technical Q&A.',
    group: 'general',
    icon: 'MessageSquare',
  },
  {
    id: 'custom',
    name: 'Custom Prompt',
    shortLabel: 'Custom',
    description: 'User-authored system instruction profile (<dataDir>/skills/custom.md).',
    group: 'general',
    icon: 'Sliders',
  },
];

export const PROVIDER_PRESETS: readonly ProviderPresetMeta[] = [
  {
    id: 'gemini',
    name: 'Google Gemini (Free Tier)',
    defaultModel: 'gemini-2.5-flash',
    requiresKey: true,
    isFreeTier: true,
    hint: 'Free Google AI Studio tier (Flash / Flash-Lite / Gemma) + optional Search grounding.',
  },
  {
    id: 'groq',
    name: 'Groq (Free Tier)',
    defaultModel: DEFAULT_GROQ_MODEL,
    requiresKey: true,
    isFreeTier: true,
    hint: 'Ultra-fast free-tier inference (GPT-OSS-120B / Qwen3) & Whisper STT.',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter (:free)',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    requiresKey: true,
    isFreeTier: true,
    hint: 'Zero-cost `:free` community models behind one free BYOK key.',
  },
  {
    id: 'ollama',
    name: 'Ollama (100% Local)',
    defaultModel: 'qwen2.5-coder:7b',
    requiresKey: false,
    isFreeTier: true,
    defaultBaseUrl: 'http://127.0.0.1:11434',
    hint: '100% offline local inference with zero API keys or rate limits.',
  },
  {
    id: 'custom',
    name: 'Local / OpenAI-Compatible',
    defaultModel: 'llama-3.3-70b-instruct',
    requiresKey: false,
    isFreeTier: true,
    defaultBaseUrl: CUSTOM_PLACEHOLDER_BASE_URL,
    hint: 'LM Studio (http://127.0.0.1:1234/v1), llama.cpp, vLLM, or custom OpenAI-compatible URL.',
  },
  {
    id: 'openai',
    name: 'OpenAI (Optional BYOK)',
    defaultModel: 'gpt-4.1-mini',
    requiresKey: true,
    isFreeTier: false,
    hint: 'Optional paid OpenAI BYOK fallback.',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude (Optional BYOK)',
    defaultModel: 'claude-sonnet-4-20250514',
    requiresKey: true,
    isFreeTier: false,
    hint: 'Optional paid Anthropic BYOK fallback.',
  },
];

export function findSkill(skillId: string): SkillMeta {
  return UNIFIED_SKILLS.find((s) => s.id === skillId) ?? UNIFIED_SKILLS[0];
}

export function isSkillId(value: string): value is SkillId {
  return UNIFIED_SKILLS.some((s) => s.id === value);
}

export function findLanguage(languageId: string): CodingLanguageMeta {
  return CODING_LANGUAGES.find((l) => l.id === languageId) ?? CODING_LANGUAGES[0];
}

export function findProviderPreset(providerId: LlmProviderId): ProviderPresetMeta {
  return PROVIDER_PRESETS.find((p) => p.id === providerId) ?? PROVIDER_PRESETS[0];
}
