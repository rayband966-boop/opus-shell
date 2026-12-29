import type { ModelInfo, ProviderId, StoredSettings, TokenUsage } from './types';
import { baseUrlFor, apiKeyFor } from './providers-base';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  reasoning?: StoredSettings['reasoning'];
  signal?: AbortSignal;
  onToken?: (text: string) => void;
  onReasoning?: (text: string) => void;
}

export interface ChatResult {
  content: string;
  reasoning: string;
  usage: TokenUsage | null;
  /** Provider-reported model that actually answered, if any. */
  model?: string;
}

function ollamaThinking(reasoning: StoredSettings['reasoning']): boolean | undefined {
  if (reasoning === 'off') return false;
  return true;
}

function estimateTokens(text: string): number {
  // Rough: 4 chars per token.
  return Math.max(1, Math.ceil(text.length / 4));
}

export async function chatOllama(settings: StoredSettings, opts: ChatOptions): Promise<ChatResult> {
  const baseUrl = baseUrlFor(settings, 'ollama');
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    stream: true,
    options: { temperature: opts.temperature ?? 0.7 },
  };
  if (opts.reasoning && opts.reasoning !== 'off') body.think = ollamaThinking(opts.reasoning);
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    throw new Error(`Ollama ${res.status}: ${text || res.statusText}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let usage: TokenUsage | null = null;
  let model: string | undefined;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let json: any;
      try {
        json = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (json.model) model = json.model;
      if (json.message?.content) {
        content += json.message.content;
        opts.onToken?.(json.message.content);
      }
      if (json.message?.thinking) {
        reasoning += json.message.thinking;
        opts.onReasoning?.(json.message.thinking);
      }
      if (json.done) {
        const promptTokens = Number(json.prompt_eval_count ?? 0);
        const completionTokens = Number(json.eval_count ?? 0);
        if (promptTokens || completionTokens) {
          usage = { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
        }
      }
    }
  }
  if (!usage) {
    const promptTokens = estimateTokens(opts.messages.map((m) => m.content).join('\n'));
    const completionTokens = estimateTokens(content + reasoning);
    usage = { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimated: true };
  }
  return { content, reasoning, usage, model };
}

export async function chatOpenAICompatible(
  provider: ProviderId,
  settings: StoredSettings,
  opts: ChatOptions,
): Promise<ChatResult> {
  const baseUrl = baseUrlFor(settings, provider);
  const key = apiKeyFor(settings, provider);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/rayband966-boop/opus-shell';
    headers['X-Title'] = 'Opus Shell';
  }
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.7,
    stream: true,
  };
  // Reasoning effort for models that support it (OpenAI-style).
  if (opts.reasoning && opts.reasoning !== 'off') {
    body.reasoning_effort = opts.reasoning;
  }
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    throw new Error(`${provider} ${res.status}: ${text || res.statusText}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let usage: TokenUsage | null = null;
  let model: string | undefined;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') continue;
      let json: any;
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      if (json.model) model = json.model;
      const choice = json.choices?.[0];
      const delta = choice?.delta || {};
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content;
        opts.onToken?.(delta.content);
      }
      // Reasoning deltas arrive under various keys.
      const rdelta =
        (typeof delta.reasoning_content === 'string' && delta.reasoning_content) ||
        (typeof delta.reasoning === 'string' && delta.reasoning) ||
        (typeof delta.thinking === 'string' && delta.thinking) ||
        '';
      if (rdelta) {
        reasoning += rdelta;
        opts.onReasoning?.(rdelta);
      }
      if (json.usage) {
        const promptTokens = Number(json.usage.prompt_tokens ?? json.usage.input_tokens ?? 0);
        const completionTokens = Number(json.usage.completion_tokens ?? json.usage.output_tokens ?? 0);
        const totalTokens = Number(json.usage.total_tokens ?? promptTokens + completionTokens);
        usage = { promptTokens, completionTokens, totalTokens };
      }
    }
  }
  if (!usage) {
    const promptTokens = estimateTokens(opts.messages.map((m) => m.content).join('\n'));
    const completionTokens = estimateTokens(content + reasoning);
    usage = { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimated: true };
  }
  return { content, reasoning, usage, model };
}

export async function chat(
  provider: ProviderId,
  settings: StoredSettings,
  opts: ChatOptions,
): Promise<ChatResult> {
  if (provider === 'ollama') return chatOllama(settings, opts);
  return chatOpenAICompatible(provider, settings, opts);
}
