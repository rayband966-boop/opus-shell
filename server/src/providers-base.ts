import type {
  KeyProviderId,
  ModelInfo,
  ProviderId,
  ProviderInfo,
  ProviderStatus,
  PublicApiKeyState,
  PublicSettings,
  StoredSettings,
} from './types';

export const PROVIDER_IDS: ProviderId[] = ['ollama', 'openrouter', 'groq', 'gemini', 'custom'];
export const KEY_PROVIDER_IDS: KeyProviderId[] = ['openrouter', 'groq', 'gemini', 'custom'];

export const ENV_KEYS: Record<KeyProviderId, string> = {
  openrouter: 'OPENROUTER_API_KEY',
  groq: 'GROQ_API_KEY',
  gemini: 'GEMINI_API_KEY',
  custom: 'CUSTOM_API_KEY',
};

export const DEFAULT_SETTINGS: StoredSettings = {
  provider: 'ollama',
  fallbackProvider: 'auto',
  model: '',
  ollamaUrl: 'http://localhost:11434',
  customBaseUrl: '',
  apiKeys: { openrouter: '', groq: '', gemini: '', custom: '' },
  systemPrompt: '',
  temperature: 0.7,
  reasoning: 'off',
  theme: 'dark',
  memoryEnabled: true,
  pcAccessMode: 'off',
  pcWorkspace: '',
};

export class ProviderError extends Error {
  code: string;
  status?: number;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.status = status;
  }
}

export interface ProviderMeta {
  name: string;
  kind: 'local' | 'free-key' | 'custom';
  free: boolean;
  needsKey: boolean;
  defaultBaseUrl: string;
  docsUrl?: string;
  description: string;
  downHint: string;
}

export const META: Record<ProviderId, ProviderMeta> = {
  ollama: {
    name: 'Ollama (local)',
    kind: 'local',
    free: true,
    needsKey: false,
    defaultBaseUrl: 'http://localhost:11434',
    docsUrl: 'https://ollama.com/download',
    description: 'Run open models on your own machine. No key and no cloud needed.',
    downHint: 'Start Ollama on your machine, then retry.',
  },
  openrouter: {
    name: 'OpenRouter (free models)',
    kind: 'free-key',
    free: true,
    needsKey: true,
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    docsUrl: 'https://openrouter.ai/keys',
    description: 'Only models with zero price are listed. Needs a free OpenRouter key.',
    downHint: 'Check the key and your internet connection.',
  },
  groq: {
    name: 'Groq (free tier)',
    kind: 'free-key',
    free: true,
    needsKey: true,
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    docsUrl: 'https://console.groq.com/keys',
    description: 'Fast hosted open models with a free tier. Needs a free Groq key.',
    downHint: 'Check the key and your internet connection.',
  },
  gemini: {
    name: 'Google Gemini (free tier)',
    kind: 'free-key',
    free: true,
    needsKey: true,
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    docsUrl: 'https://aistudio.google.com/apikey',
    description: 'Gemini models through the OpenAI-compatible endpoint. Needs a free Google AI Studio key.',
    downHint: 'Check the key and your internet connection.',
  },
  custom: {
    name: 'Custom (OpenAI-compatible)',
    kind: 'custom',
    free: true,
    needsKey: false,
    defaultBaseUrl: '',
    docsUrl: undefined,
    description: 'Any OpenAI-compatible server: llama.cpp, LM Studio, vLLM, or a remote endpoint. The key is optional.',
    downHint: 'Make sure the server is running and the base URL ends with /v1.',
  },
};

export function providerMeta(id: ProviderId): ProviderMeta {
  return META[id];
}

export function effectiveBaseUrl(id: ProviderId, settings: StoredSettings): string {
  switch (id) {
    case 'ollama':
      return trimSlash(settings.ollamaUrl || process.env.OLLAMA_URL || META.ollama.defaultBaseUrl);
    case 'openrouter':
      return META.openrouter.defaultBaseUrl;
    case 'groq':
      return META.groq.defaultBaseUrl;
    case 'gemini':
      return META.gemini.defaultBaseUrl;
    case 'custom':
      return trimSlash(settings.customBaseUrl || process.env.CUSTOM_BASE_URL || '');
  }
}

export function effectiveApiKey(id: ProviderId, settings: StoredSettings): string {
  if (id === 'ollama') return '';
  const stored = settings.apiKeys[id]?.trim();
  if (stored) return stored;
  return (process.env[ENV_KEYS[id]] || '').trim();
}

/** Free providers that can answer for each other when one is down or rate-limits. */
export const FREE_FAILOVER_IDS: ProviderId[] = ['openrouter', 'groq', 'gemini'];

/**
 * Providers to try, in order, when `primary` is down or returns HTTP 429.
 * 'auto' uses every other free provider that has a key. A picked provider goes first,
 * then the other connected free providers, so one rate limit does not stop the chat.
 */
export function fallbackCandidates(settings: StoredSettings, primary: ProviderId): ProviderId[] {
  const free = FREE_FAILOVER_IDS.filter((id) => id !== primary && Boolean(effectiveApiKey(id, settings)));
  const picked = settings.fallbackProvider;
  if (picked === 'auto') return free;
  if (!picked || picked === primary) return [];
  return [picked, ...free.filter((id) => id !== picked)];
}

function trimSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function toPublicSettings(settings: StoredSettings): PublicSettings {
  const apiKeys = {} as Record<KeyProviderId, PublicApiKeyState>;
  for (const id of KEY_PROVIDER_IDS) {
    const stored = (settings.apiKeys[id] || '').trim();
    const env = (process.env[ENV_KEYS[id]] || '').trim();
    const key = stored || env;
    apiKeys[id] = {
      set: Boolean(key),
      source: stored ? 'settings' : env ? 'env' : null,
      hint: key ? '••••' + key.slice(-4) : null,
    };
  }
  return { ...settings, apiKeys, pcAccess: settings.pcAccessMode !== 'off' };
}

export function providerInfos(settings: StoredSettings): ProviderInfo[] {
  return PROVIDER_IDS.map((id) => {
    const meta = META[id];
    const baseUrl = effectiveBaseUrl(id, settings);
    const hasKey = Boolean(effectiveApiKey(id, settings));
    const configured = id === 'ollama' ? Boolean(baseUrl) : meta.needsKey ? hasKey && Boolean(baseUrl) : Boolean(baseUrl);
    return {
      id,
      name: meta.name,
      kind: meta.kind,
      description: meta.description,
      needsKey: meta.needsKey,
      free: meta.free,
      defaultBaseUrl: meta.defaultBaseUrl,
      docsUrl: meta.docsUrl,
      baseUrl,
      hasKey,
      configured,
    };
  });
}

const MODEL_LIST_TIMEOUT_MS = 4500;

function combineSignals(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return external ? AbortSignal.any([timeout, external]) : timeout;
}

export function networkError(id: ProviderId, baseUrl: string, err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  const meta = META[id];
  const cause = (err as { cause?: { code?: string } })?.cause?.code;
  const detail = cause ? ` (${cause})` : '';
  return new ProviderError(
    'UNREACHABLE',
    `Cannot reach ${meta.name} at ${baseUrl || '(no base URL)'}${detail}. ${meta.downHint}`,
  );
}

export async function readErrorDetail(res: Response): Promise<string> {
  try {
    const text = await res.text();
    try {
      const json = JSON.parse(text);
      const msg = json?.error?.message ?? json?.message ?? json?.detail;
      if (typeof msg === 'string' && msg) return msg.slice(0, 400);
    } catch {
      // not JSON
    }
    return text.slice(0, 300);
  } catch {
    return '';
  }
}

export function authError(id: ProviderId, status: number, detail: string): ProviderError {
  const meta = META[id];
  if (status === 401 || status === 403) {
    return new ProviderError('AUTH', `${meta.name} rejected the API key (HTTP ${status}). Check the key in Settings.`, status);
  }
  if (status === 429) {
    return new ProviderError('RATE_LIMIT', `${meta.name} is rate-limiting requests (HTTP 429). Wait a moment, then try again.`, status);
  }
  return new ProviderError('PROVIDER_HTTP', `${meta.name} returned HTTP ${status}${detail ? ': ' + detail : ''}`, status);
}

function openrouterFree(model: { id?: string; pricing?: { prompt?: string | number; completion?: string | number } }): boolean {
  const p = model.pricing;
  if (!p) return false;
  const prompt = Number(p.prompt);
  const completion = Number(p.completion);
  return Number.isFinite(prompt) && Number.isFinite(completion) && prompt === 0 && completion === 0;
}

async function listOllamaModels(baseUrl: string, signal?: AbortSignal): Promise<ModelInfo[]> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/tags`, { signal: combineSignals(MODEL_LIST_TIMEOUT_MS, signal) });
  } catch (err) {
    throw networkError('ollama', baseUrl, err);
  }
  if (!res.ok) throw authError('ollama', res.status, await readErrorDetail(res));
  const json = (await res.json()) as { models?: Array<{ name?: string; model?: string; details?: { parameter_size?: string; family?: string; quantization_level?: string } }> };
  const models = json.models ?? [];
  return models
    .map((m) => {
      const id = m.name || m.model || '';
      const bits = [m.details?.parameter_size, m.details?.quantization_level].filter(Boolean);
      return {
        id,
        name: id,
        provider: 'ollama' as const,
        description: bits.length ? bits.join(' · ') : undefined,
        local: true,
      };
    })
    .filter((m) => m.id);
}

async function listOpenAiModels(
  id: Exclude<ProviderId, 'ollama'>,
  baseUrl: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<ModelInfo[]> {
  const meta = META[id];
  if (meta.needsKey && !apiKey) {
    throw new ProviderError('NO_KEY', `${meta.name} needs a free API key. Add one in Settings.`);
  }
  if (!baseUrl) {
    throw new ProviderError('NO_BASE_URL', `${meta.name} needs a base URL. Add one in Settings.`);
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/models`, { headers, signal: combineSignals(MODEL_LIST_TIMEOUT_MS, signal) });
  } catch (err) {
    throw networkError(id, baseUrl, err);
  }
  if (!res.ok) throw authError(id, res.status, await readErrorDetail(res));
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new ProviderError('BAD_RESPONSE', `${meta.name} returned a response that is not JSON.`);
  }
  const data = ((json as { data?: unknown[]; models?: unknown[] })?.data ?? (json as { models?: unknown[] })?.models ?? []) as Array<{
    id?: string;
    name?: string;
    display_name?: string;
    context_length?: number;
    pricing?: { prompt?: string | number; completion?: string | number };
  }>;
  if (!Array.isArray(data)) return [];
  const list: ModelInfo[] = data
    .filter((m) => typeof m?.id === 'string' && m.id)
    .filter((m) => (id === 'openrouter' ? openrouterFree(m) || m.id === 'openrouter/free' : true))
    .map((m) => {
      let modelId = m.id as string;
      if (id === 'gemini') modelId = modelId.replace(/^models\//, '');
      const name = m.display_name || m.name || modelId;
      const contextLength = typeof m.context_length === 'number' && m.context_length > 0 ? m.context_length : undefined;
      return {
        id: modelId,
        name: name === modelId ? modelId : `${name} (${modelId})`,
        provider: id,
        description:
          modelId === 'openrouter/free'
            ? 'Picks an available free model for each reply'
            : contextLength
              ? `${Math.round(contextLength / 1000)}K context`
              : id === 'openrouter'
                ? 'Free model'
                : undefined,
        contextLength,
        free: true,
        local: id === 'custom',
      };
    });
  // OpenRouter's automatic free-models router is always offered first.
  if (id === 'openrouter' && !list.some((m) => m.id === 'openrouter/free')) {
    list.unshift({
      id: 'openrouter/free',
      name: 'Free Models Router (openrouter/free)',
      provider: 'openrouter',
      description: 'Picks an available free model for each reply',
      free: true,
    });
  }
  return list;
}

export async function listModels(id: ProviderId, settings: StoredSettings, signal?: AbortSignal): Promise<ModelInfo[]> {
  if (id === 'ollama') return listOllamaModels(effectiveBaseUrl(id, settings), signal);
  return listOpenAiModels(id, effectiveBaseUrl(id, settings), effectiveApiKey(id, settings), signal);
}

export async function checkProvider(id: ProviderId, settings: StoredSettings): Promise<ProviderStatus> {
  const baseUrl = effectiveBaseUrl(id, settings);
  const started = Date.now();
  try {
    // OpenRouter's /models endpoint is public, so it answers even with a bad or
    // missing key. Probe the authenticated /auth/key endpoint first so Settings,
    // /api/health and /api/models report the real connection state.
    if (id === 'openrouter') {
      const apiKey = effectiveApiKey(id, settings);
      if (apiKey) {
        let probeRes: Response;
        try {
          probeRes = await fetch(`${baseUrl}/auth/key`, {
            headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
            signal: combineSignals(MODEL_LIST_TIMEOUT_MS),
          });
        } catch (err) {
          throw networkError(id, baseUrl, err);
        }
        if (!probeRes.ok) {
          throw authError(id, probeRes.status, await readErrorDetail(probeRes));
        }
      }
    }
    const models = await listModels(id, settings);
    const latencyMs = Date.now() - started;
    if (models.length === 0) {
      return {
        provider: id,
        connected: false,
        reason:
          id === 'openrouter'
            ? 'Reached OpenRouter, but no free models are listed right now.'
            : `Reached ${META[id].name}, but it returned no models. Load or pull a model first.`,
        baseUrl,
        modelCount: 0,
        latencyMs,
      };
    }
    return {
      provider: id,
      connected: true,
      reason: id === 'ollama' ? `Ollama is running at ${baseUrl}.` : `Connected to ${META[id].name}.`,
      baseUrl,
      modelCount: models.length,
      latencyMs,
    };
  } catch (err) {
    const pe =
      err instanceof ProviderError
        ? err
        : new ProviderError('UNKNOWN', err instanceof Error ? err.message : String(err));
    return { provider: id, connected: false, reason: pe.message, baseUrl, latencyMs: Date.now() - started };
  }
}
