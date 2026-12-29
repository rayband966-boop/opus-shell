import type {
  KeyProviderId,
  ModelInfo,
  ProviderId,
  ProviderInfo,
  ProviderStatus,
  StoredSettings,
} from './types';

export const PROVIDERS: ProviderInfo[] = [
  {
    id: 'ollama',
    name: 'Ollama',
    kind: 'local',
    description: 'Run models on your own computer. No key needed.',
    needsKey: false,
    free: true,
    defaultBaseUrl: 'http://127.0.0.1:11434',
    docsUrl: 'https://ollama.com',
    baseUrl: '',
    hasKey: true,
    configured: true,
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    kind: 'free-key',
    description: 'Many models through one key. Free models available.',
    needsKey: true,
    free: true,
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    docsUrl: 'https://openrouter.ai/keys',
    baseUrl: '',
    hasKey: false,
    configured: false,
  },
  {
    id: 'groq',
    name: 'Groq',
    kind: 'free-key',
    description: 'Fast inference. Free tier available.',
    needsKey: true,
    free: true,
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    docsUrl: 'https://console.groq.com/keys',
    baseUrl: '',
    hasKey: false,
    configured: false,
  },
  {
    id: 'gemini',
    name: 'Gemini',
    kind: 'free-key',
    description: 'Google Gemini models. Free tier available.',
    needsKey: true,
    free: true,
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    docsUrl: 'https://aistudio.google.com/apikey',
    baseUrl: '',
    hasKey: false,
    configured: false,
  },
  {
    id: 'custom',
    name: 'Custom (OpenAI-compatible)',
    kind: 'custom',
    description: 'Any server that speaks the OpenAI chat format.',
    needsKey: false,
    free: false,
    defaultBaseUrl: '',
    baseUrl: '',
    hasKey: false,
    configured: false,
  },
];

export const DEFAULT_SETTINGS: StoredSettings = {
  provider: 'ollama',
  fallbackProvider: '',
  model: '',
  ollamaUrl: 'http://127.0.0.1:11434',
  customBaseUrl: '',
  apiKeys: { openrouter: '', groq: '', gemini: '', custom: '' },
  systemPrompt: '',
  temperature: 0.7,
  reasoning: 'off',
  theme: 'system',
  memoryEnabled: true,
  pcAccess: false,
  pcWorkspace: '',
};

export function envKey(provider: KeyProviderId): string {
  const map: Record<KeyProviderId, string | undefined> = {
    openrouter: process.env.OPENROUTER_API_KEY,
    groq: process.env.GROQ_API_KEY,
    gemini: process.env.GEMINI_API_KEY,
    custom: process.env.CUSTOM_API_KEY,
  };
  return (map[provider] || '').trim();
}

export function normalizeProvider(id: unknown): ProviderId {
  const v = String(id || '').trim().toLowerCase();
  if (v === 'ollama' || v === 'openrouter' || v === 'groq' || v === 'gemini' || v === 'custom') return v as ProviderId;
  return 'ollama';
}

export function normalizeReasoning(value: unknown): StoredSettings['reasoning'] {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'off' || v === 'low' || v === 'medium' || v === 'high') return v as StoredSettings['reasoning'];
  return 'off';
}

export function baseUrlFor(settings: StoredSettings, provider: ProviderId): string {
  if (provider === 'ollama') return settings.ollamaUrl.replace(/\/$/, '') || 'http://127.0.0.1:11434';
  if (provider === 'custom') return settings.customBaseUrl.replace(/\/$/, '');
  const found = PROVIDERS.find((p) => p.id === provider);
  return (found?.defaultBaseUrl || '').replace(/\/$/, '');
}

export function apiKeyFor(settings: StoredSettings, provider: ProviderId): string {
  if (provider === 'ollama') return '';
  if (provider === 'custom') return settings.apiKeys.custom || envKey('custom');
  const keyProvider = provider as KeyProviderId;
  return settings.apiKeys[keyProvider] || envKey(keyProvider);
}

export function hasKey(settings: StoredSettings, provider: ProviderId): boolean {
  if (provider === 'ollama') return true;
  return Boolean(apiKeyFor(settings, provider));
}

export function isConfigured(settings: StoredSettings, provider: ProviderId): boolean {
  if (provider === 'ollama') return true;
  if (provider === 'custom') return Boolean(baseUrlFor(settings, 'custom'));
  return hasKey(settings, provider);
}

export function publicApiKeyState(settings: StoredSettings, provider: KeyProviderId): { set: boolean; source: 'settings' | 'env' | null; hint: string | null } {
  const fromSettings = (settings.apiKeys[provider] || '').trim();
  const fromEnv = envKey(provider);
  if (fromSettings) {
    const hint = fromSettings.length > 8 ? fromSettings.slice(0, 4) + '…' + fromSettings.slice(-4) : '••••';
    return { set: true, source: 'settings', hint };
  }
  if (fromEnv) {
    const hint = fromEnv.length > 8 ? fromEnv.slice(0, 4) + '…' + fromEnv.slice(-4) : '••••';
    return { set: true, source: 'env', hint };
  }
  return { set: false, source: null, hint: null };
}

export function maskKey(key: string): string {
  const k = key.trim();
  if (!k) return '';
  if (k.length <= 8) return '••••';
  return k.slice(0, 4) + '…' + k.slice(-4);
}

export async function checkProvider(provider: ProviderId, settings: StoredSettings): Promise<ProviderStatus> {
  const baseUrl = baseUrlFor(settings, provider);
  const key = apiKeyFor(settings, provider);
  const start = Date.now();
  try {
    if (provider === 'ollama') {
      const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { models?: { name: string }[] };
      return { provider, connected: true, reason: 'connected', baseUrl, modelCount: data.models?.length ?? 0, latencyMs: Date.now() - start };
    }
    if (provider === 'gemini') {
      const res = await fetch(`${baseUrl}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { data?: unknown[]; models?: unknown[] };
      const count = (data.data ?? data.models ?? []).length;
      return { provider, connected: true, reason: 'connected', baseUrl, modelCount: count, latencyMs: Date.now() - start };
    }
    const res = await fetch(`${baseUrl}/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { data?: unknown[] };
    return { provider, connected: true, reason: 'connected', baseUrl, modelCount: data.data?.length ?? 0, latencyMs: Date.now() - start };
  } catch (err) {
    return { provider, connected: false, reason: err instanceof Error ? err.message : String(err), baseUrl, latencyMs: Date.now() - start };
  }
}

export async function fetchModels(provider: ProviderId, settings: StoredSettings): Promise<ModelInfo[]> {
  const baseUrl = baseUrlFor(settings, provider);
  const key = apiKeyFor(settings, provider);
  try {
    if (provider === 'ollama') {
      const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return [];
      const data = (await res.json()) as { models?: { name: string; details?: { parameter_size?: string } }[] };
      return (data.models ?? []).map((m) => ({
        id: m.name,
        name: m.name,
        provider,
        parameterSize: m.details?.parameter_size,
        local: true,
      }));
    }
    const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
    const res = await fetch(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: { id: string; name?: string }[]; models?: { id?: string; name?: string }[] };
    const list = data.data ?? data.models ?? [];
    return list
      .map((m) => ({
        id: String(m.id ?? m.name ?? ''),
        name: String(m.name ?? m.id ?? ''),
        provider,
      }))
      .filter((m) => m.id);
  } catch {
    return [];
  }
}
