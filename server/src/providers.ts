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
  fallbackProvider: 'groq',
  model: '',
  ollamaUrl: 'http://localhost:11434',
  customBaseUrl: '',
  apiKeys: { openrouter: '', groq: '', gemini: '', custom: '' },
  systemPrompt: '',
  temperature: 0.7,
  reasoning: 'off',
  theme: 'light',
  memoryEnabled: true,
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

interface ProviderMeta {
  name: string;
  kind: 'local' | 'free-key' | 'custom';
  free: boolean;
  needsKey: boolean;
  defaultBaseUrl: string;
  docsUrl?: string;
  description: string;
  downHint: string;
}

const META: Record<ProviderId, ProviderMeta> = {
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
  return { ...settings, apiKeys };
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

function networkError(id: ProviderId, baseUrl: string, err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  const meta = META[id];
  const cause = (err as { cause?: { code?: string } })?.cause?.code;
  const detail = cause ? ` (${cause})` : '';
  return new ProviderError(
    'UNREACHABLE',
    `Cannot reach ${meta.name} at ${baseUrl || '(no base URL)'}${detail}. ${meta.downHint}`,
  );
}

async function readErrorDetail(res: Response): Promise<string> {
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

function authError(id: ProviderId, status: number, detail: string): ProviderError {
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
  return data
    .filter((m) => typeof m?.id === 'string' && m.id)
    .filter((m) => (id === 'openrouter' ? openrouterFree(m) : true))
    .map((m) => {
      let modelId = m.id as string;
      if (id === 'gemini') modelId = modelId.replace(/^models\//, '');
      const name = m.display_name || m.name || modelId;
      const contextLength = typeof m.context_length === 'number' && m.context_length > 0 ? m.context_length : undefined;
      return {
        id: modelId,
        name: name === modelId ? modelId : `${name} (${modelId})`,
        provider: id,
        description: contextLength ? `${Math.round(contextLength / 1000)}K context` : id === 'openrouter' ? 'Free model' : undefined,
        contextLength,
        free: true,
        local: id === 'custom',
      };
    });
}

export async function listModels(id: ProviderId, settings: StoredSettings, signal?: AbortSignal): Promise<ModelInfo[]> {
  if (id === 'ollama') return listOllamaModels(effectiveBaseUrl(id, settings), signal);
  return listOpenAiModels(id, effectiveBaseUrl(id, settings), effectiveApiKey(id, settings), signal);
}

export async function checkProvider(id: ProviderId, settings: StoredSettings): Promise<ProviderStatus> {
  const baseUrl = effectiveBaseUrl(id, settings);
  const started = Date.now();
  try {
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

export interface ChatAttachment {
  kind: 'text' | 'image' | 'binary';
  filename: string;
  mime: string;
  text?: string;
  dataUrl?: string;
  size?: number;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  attachments?: ChatAttachment[];
}

export interface StreamChatOptions {
  settings: StoredSettings;
  model: string;
  systemPrompt: string;
  turns: ChatTurn[];
  onDelta: (delta: { text?: string; reasoning?: string }) => void;
  signal?: AbortSignal;
}

export interface StreamChatResult {
  text: string;
  reasoning: string;
}

function attachmentTextBlock(a: ChatAttachment): string {
  const bytes = a.size ?? 0;
  if (a.kind === 'text') {
    return `[Attached file: ${a.filename} (${a.mime})]\n\`\`\`\n${a.text ?? ''}\n\`\`\``;
  }
  if (a.kind === 'binary') {
    return `[Attached file: ${a.filename} (${a.mime}, ${bytes} bytes). This is a binary file and its content is not included.]`;
  }
  return `[Attached image: ${a.filename}]`;
}

function turnText(turn: ChatTurn): string {
  const extra = (turn.attachments ?? []).filter((a) => a.kind !== 'image').map(attachmentTextBlock);
  return [turn.content, ...extra].filter((s) => s && s.trim().length > 0).join('\n\n');
}

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        yield line;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) yield buffer.trim();
  } finally {
    reader.releaseLock();
  }
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && (err.name === 'AbortError' || err.message === 'This operation was aborted'))
  );
}

export function isAborted(err: unknown): boolean {
  return isAbortError(err);
}

async function streamOllama(opts: StreamChatOptions): Promise<StreamChatResult> {
  const id: ProviderId = 'ollama';
  const baseUrl = effectiveBaseUrl(id, opts.settings);
  const messages: Array<{ role: string; content: string; images?: string[] }> = [];
  if (opts.systemPrompt.trim()) messages.push({ role: 'system', content: opts.systemPrompt });
  for (const turn of opts.turns) {
    const images = (turn.attachments ?? [])
      .filter((a) => a.kind === 'image' && a.dataUrl)
      .map((a) => (a.dataUrl as string).replace(/^data:[^;]+;base64,/, ''));
    const msg: { role: string; content: string; images?: string[] } = { role: turn.role, content: turnText(turn) };
    if (images.length) msg.images = images;
    messages.push(msg);
  }
  const useReasoning = opts.settings.reasoning !== 'off';

  const open = async (withReasoning: boolean): Promise<Response> => {
    const body: Record<string, unknown> = {
      model: opts.model,
      messages,
      stream: true,
      options: { temperature: opts.settings.temperature },
    };
    if (withReasoning) body.think = opts.settings.reasoning;
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
        body: JSON.stringify(body),
        signal: opts.signal,
      });
    } catch (err) {
      if (isAbortError(err)) throw err;
      throw networkError(id, baseUrl, err);
    }
    return res;
  };

  let res = await open(useReasoning);
  if (!res.ok && useReasoning && res.status === 400) {
    const detail = await readErrorDetail(res);
    if (/think|reason/i.test(detail)) {
      res = await open(false);
    } else {
      throw authError(id, res.status, detail);
    }
  }
  if (!res.ok) throw authError(id, res.status, await readErrorDetail(res));
  if (!res.body) throw new ProviderError('EMPTY_STREAM', 'Ollama closed the connection without a response.');

  let text = '';
  let reasoning = '';
  for await (const line of readLines(res.body)) {
    if (!line.trim()) continue;
    let json: { message?: { content?: string; thinking?: string }; response?: string; done?: boolean; error?: string };
    try {
      json = JSON.parse(line);
    } catch {
      continue;
    }
    if (json.error) throw new ProviderError('PROVIDER_ERROR', `Ollama error: ${json.error}`);
    const deltaText = json.message?.content ?? json.response ?? '';
    const deltaReasoning = json.message?.thinking ?? '';
    if (deltaReasoning) {
      reasoning += deltaReasoning;
      opts.onDelta({ reasoning: deltaReasoning });
    }
    if (deltaText) {
      text += deltaText;
      opts.onDelta({ text: deltaText });
    }
    if (json.done) break;
  }
  return { text, reasoning };
}

async function streamOpenAi(id: Exclude<ProviderId, 'ollama'>, opts: StreamChatOptions): Promise<StreamChatResult> {
  const baseUrl = effectiveBaseUrl(id, opts.settings);
  const apiKey = effectiveApiKey(id, opts.settings);
  if (META[id].needsKey && !apiKey) {
    throw new ProviderError('NO_KEY', `${META[id].name} needs a free API key. Add one in Settings.`);
  }
  const messages: Array<{ role: string; content: string | Array<Record<string, unknown>> }> = [];
  if (opts.systemPrompt.trim()) messages.push({ role: 'system', content: opts.systemPrompt });
  for (const turn of opts.turns) {
    const text = turnText(turn);
    const images = (turn.attachments ?? []).filter((a) => a.kind === 'image' && a.dataUrl);
    if (images.length) {
      const parts: Array<Record<string, unknown>> = [{ type: 'text', text }];
      for (const img of images) parts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
      messages.push({ role: turn.role, content: parts });
    } else {
      messages.push({ role: turn.role, content: text });
    }
  }
  const useReasoning = opts.settings.reasoning !== 'off';

  const buildBody = (withReasoning: boolean): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: opts.model,
      messages,
      stream: true,
      temperature: opts.settings.temperature,
    };
    if (withReasoning) {
      if (id === 'openrouter') body.reasoning = { effort: opts.settings.reasoning };
      else body.reasoning_effort = opts.settings.reasoning;
    }
    return body;
  };

  const open = async (withReasoning: boolean): Promise<Response> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (id === 'openrouter') {
      headers['HTTP-Referer'] = 'http://localhost:3000';
      headers['X-Title'] = 'Opus Shell';
    }
    try {
      return await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildBody(withReasoning)),
        signal: opts.signal,
      });
    } catch (err) {
      if (isAbortError(err)) throw err;
      throw networkError(id, baseUrl, err);
    }
  };

  let res = await open(useReasoning);
  if (!res.ok && useReasoning && res.status === 400) {
    const detail = await readErrorDetail(res);
    if (/reason|effort|think/i.test(detail)) {
      res = await open(false);
    } else {
      throw authError(id, res.status, detail);
    }
  }
  if (!res.ok) throw authError(id, res.status, await readErrorDetail(res));
  if (!res.body) throw new ProviderError('EMPTY_STREAM', `${META[id].name} closed the connection without a response.`);

  let text = '';
  let reasoning = '';
  let finished = false;
  for await (const line of readLines(res.body)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':')) continue;
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') {
      finished = true;
      break;
    }
    let json: {
      error?: { message?: string };
      choices?: Array<{
        delta?: { content?: string | null; reasoning?: string | null; reasoning_content?: string | null };
        message?: { content?: string | null };
      }>;
    };
    try {
      json = JSON.parse(payload);
    } catch {
      continue;
    }
    if (json.error) throw new ProviderError('PROVIDER_ERROR', `${META[id].name} error: ${json.error.message || 'unknown error'}`);
    const delta = json.choices?.[0]?.delta ?? json.choices?.[0]?.message;
    if (!delta) continue;
    const r = (delta as { reasoning?: string | null; reasoning_content?: string | null }).reasoning ??
      (delta as { reasoning_content?: string | null }).reasoning_content ?? '';
    const c = (delta as { content?: string | null }).content ?? '';
    if (r) {
      reasoning += r;
      opts.onDelta({ reasoning: r });
    }
    if (c) {
      text += c;
      opts.onDelta({ text: c });
    }
  }
  if (!finished && !text && !reasoning) {
    // Stream ended with no content and no DONE marker. Treat as an error so the UI can show it.
    throw new ProviderError('EMPTY_STREAM', `${META[id].name} ended the stream without sending any content.`);
  }
  return { text, reasoning };
}

export async function streamChat(id: ProviderId, opts: StreamChatOptions): Promise<StreamChatResult> {
  if (id === 'ollama') return streamOllama(opts);
  return streamOpenAi(id, opts);
}
