import { CUSTOM_PLACEHOLDER_BASE_URL, findProviderPreset } from '@shared/catalog';
import type { AppSettings, LlmProviderId, ProviderRoute } from '@shared/types';

export interface ReadinessEvaluation {
  aiReady: boolean;
  aiReason: string;
  sttReady: boolean;
  sttReason: string;
  usableRoutes: ProviderRoute[];
}

export interface FeatureReadiness {
  ready: boolean;
  shortReason: string;
  message: string;
  needsSettings: boolean;
}

const READY_STATUS: FeatureReadiness = {
  ready: true,
  shortReason: '',
  message: '',
  needsSettings: false,
};

function isCustomRouteConfigured(route: ProviderRoute): boolean {
  const base = route.baseUrl?.trim() ?? '';
  return base.length > 0 && base !== CUSTOM_PLACEHOLDER_BASE_URL;
}

function isRouteUsable(
  route: ProviderRoute,
  apiKeysConfigured: Record<string, boolean>
): boolean {
  if (route.provider === 'ollama') {
    return true;
  }
  if (route.provider === 'custom') {
    return isCustomRouteConfigured(route);
  }
  return Boolean(apiKeysConfigured[route.provider]);
}

function providerDisplayLabel(provider: LlmProviderId): string {
  const preset = findProviderPreset(provider);
  switch (provider) {
    case 'gemini':
      return 'Gemini';
    case 'groq':
      return 'Groq';
    case 'openrouter':
      return 'OpenRouter';
    case 'ollama':
      return 'Ollama';
    case 'custom':
      return 'Custom';
    case 'openai':
      return 'OpenAI';
    case 'anthropic':
      return 'Anthropic';
    default:
      return preset.name;
  }
}

/**
 * Pure readiness evaluator for onboarding, Settings banners, and CommandPill indicators.
 */
export function evaluateReadiness(
  settings: AppSettings,
  apiKeysConfigured: Record<string, boolean>
): ReadinessEvaluation {
  const routes = settings.routes ?? [];
  const enabledUsable = routes.filter(
    (r) => r.enabled && isRouteUsable(r, apiKeysConfigured)
  );

  let usableRoutes: ProviderRoute[] = enabledUsable;
  if (usableRoutes.length === 0) {
    // Silent fallback: inactive cloud routes with a stored key can still answer.
    const seen = new Set<LlmProviderId>();
    usableRoutes = routes.filter((r) => {
      if (
        r.enabled ||
        r.provider === 'ollama' ||
        r.provider === 'custom' ||
        !apiKeysConfigured[r.provider] ||
        seen.has(r.provider)
      ) {
        return false;
      }
      seen.add(r.provider);
      return true;
    });
  }

  let aiReady = usableRoutes.length > 0;
  let aiReason = '';

  if (!aiReady) {
    if (routes.length === 0) {
      aiReason = 'No AI provider enabled. Set one in Settings -> Models.';
    } else {
      const enabled = routes.filter((r) => r.enabled);
      const candidates = enabled.length > 0 ? enabled : routes;
      const primary = candidates[0];
      if (primary.provider === 'custom' && !isCustomRouteConfigured(primary)) {
        aiReason =
          'Custom Base URL not set (placeholder URL cannot be used). Set your endpoint in Settings -> Models or enable Ollama.';
      } else {
        const label = providerDisplayLabel(primary.provider);
        aiReason = `AI API key not set (${label}). Open Settings -> Models to add a key or enable Ollama.`;
      }
    }
    aiReady = false;
  }

  let sttReady = true;
  let sttReason = '';

  switch (settings.sttEngine) {
    case 'gemini_live':
      if (!apiKeysConfigured.gemini) {
        sttReady = false;
        sttReason =
          'Gemini API key not set for Gemini Live voice. Add it in Settings -> Models or switch to Local Whisper.';
      }
      break;
    case 'groq_whisper':
      if (!apiKeysConfigured.groq) {
        sttReady = false;
        sttReason =
          'Groq API key not set for Groq Whisper. Add it in Settings -> Models or switch to Local Whisper.';
      }
      break;
    case 'local_whisper':
      if (!settings.localWhisperUrl?.trim()) {
        sttReady = false;
        sttReason =
          'Local Whisper URL not set. Configure whisper-server in Settings -> Audio & Voice.';
      }
      break;
    case 'manual':
      sttReady = true;
      sttReason = '';
      break;
  }

  return {
    aiReady,
    aiReason,
    sttReady,
    sttReason,
    usableRoutes,
  };
}

/**
 * Checks whether AI inference is ready to run.
 */
export function checkAiReadiness(
  settings: AppSettings,
  apiKeysConfigured: Record<string, boolean>
): FeatureReadiness {
  const result = evaluateReadiness(settings, apiKeysConfigured);
  if (result.aiReady) {
    return READY_STATUS;
  }
  const routes = settings.routes ?? [];
  const enabled = routes.filter((r) => r.enabled);
  const primary = (enabled.length > 0 ? enabled : routes)[0];
  let shortReason = 'No AI provider enabled';
  if (primary) {
    shortReason =
      primary.provider === 'custom'
        ? 'Custom Base URL not set'
        : `${providerDisplayLabel(primary.provider)} API key not set`;
  }
  return {
    ready: false,
    shortReason,
    message: result.aiReason,
    needsSettings: true,
  };
}

/**
 * Checks whether the active speech-to-text engine has its credentials or endpoint configured.
 */
export function checkVoiceReadiness(
  settings: AppSettings,
  apiKeysConfigured: Record<string, boolean>
): FeatureReadiness {
  const result = evaluateReadiness(settings, apiKeysConfigured);
  if (result.sttReady) {
    return READY_STATUS;
  }
  let shortReason = 'Voice not configured';
  if (settings.sttEngine === 'gemini_live') {
    shortReason = 'Gemini API key not set';
  } else if (settings.sttEngine === 'groq_whisper') {
    shortReason = 'Groq API key not set';
  } else if (settings.sttEngine === 'local_whisper') {
    shortReason = 'Local Whisper URL not set';
  }
  return {
    ready: false,
    shortReason,
    message: result.sttReason,
    needsSettings: true,
  };
}

/**
 * Returns true when an error message refers to missing Settings credentials or configuration.
 */
export function errorNeedsSettingsAction(err: string): boolean {
  const lower = err.toLowerCase();
  return (
    lower.includes('settings') ||
    lower.includes('api key') ||
    lower.includes('base url') ||
    lower.includes('not set') ||
    lower.includes('all ai routes failed') ||
    lower.includes('401') ||
    lower.includes('403')
  );
}
