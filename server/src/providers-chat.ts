import type {
  ProviderId,
  TokenUsage,
  ToolStep,
} from './types';
import {
  ProviderError,
  META,
  effectiveBaseUrl,
  effectiveApiKey,
  networkError,
  authError,
  readErrorDetail,
} from './providers-base';
import {
  ChatTurn,
  StreamChatOptions,
  StreamChatResult,
  attachmentTextBlock,
  turnText,
  readLines,
  isAbortError,
  isAborted,
} from './chat-shared';
import { PC_TOOL_DEFS, deniedToolStep, executePcTool } from './pc';

function estimateTokenCount(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function estimateUsage(promptText: string, completionText: string): TokenUsage {
  const promptTokens = estimateTokenCount(promptText);
  const completionTokens = completionText ? estimateTokenCount(completionText) : 0;
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimated: true };
}

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    ...(a.estimated || b.estimated ? { estimated: true } : {}),
  };
}

interface OllamaMessage {
  role: string;
  content: string;
  images?: string[];
  tool_calls?: Array<{ function: { name: string; arguments?: unknown } }>;
}

async function streamOllama(opts: StreamChatOptions): Promise<StreamChatResult> {
  const id: ProviderId = 'ollama';
  const baseUrl = effectiveBaseUrl(id, opts.settings);
  const messages: OllamaMessage[] = [];
  if (opts.systemPrompt.trim()) messages.push({ role: 'system', content: opts.systemPrompt });
  for (const turn of opts.turns) {
    const images = (turn.attachments ?? [])
      .filter((a) => a.kind === 'image' && a.dataUrl)
      .map((a) => (a.dataUrl as string).replace(/^data:[^;]+;base64,/, ''));
    const msg: OllamaMessage = { role: turn.role, content: turnText(turn) };
    if (images.length) msg.images = images;
    messages.push(msg);
  }
  const useReasoning = opts.settings.reasoning !== 'off';
  const promptText = opts.systemPrompt + '\n' + opts.turns.map((t) => turnText(t)).join('\n');
  const toolLoop = opts.toolLoop;

  const postChat = async (body: Record<string, unknown>): Promise<Response> => {
    try {
      return await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: opts.signal,
      });
    } catch (err) {
      if (isAbortError(err)) throw err;
      throw networkError(id, baseUrl, err);
    }
  };

  // PC tool loop: call the model, run every tool call on this computer, then ask again.
  if (toolLoop?.workspace) {
    const maxSteps = toolLoop.maxSteps ?? 8;
    const steps: ToolStep[] = [];
    let text = '';
    let reasoning = '';
    let total: TokenUsage | null = null;
    for (let step = 0; ; step++) {
      const body: Record<string, unknown> = {
        model: opts.model,
        messages,
        stream: false,
        tools: PC_TOOL_DEFS,
        options: { temperature: opts.settings.temperature },
      };
      const res = await postChat(body);
      if (!res.ok) throw authError(id, res.status, await readErrorDetail(res));
      const json = (await res.json().catch(() => null)) as {
        error?: string;
        message?: { content?: string; thinking?: string; tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> };
        prompt_eval_count?: number;
        eval_count?: number;
      } | null;
      if (!json) throw new ProviderError('BAD_RESPONSE', 'Ollama returned a response that is not JSON.');
      if (json.error) throw new ProviderError('PROVIDER_ERROR', `Ollama error: ${json.error}`);
      if (typeof json.prompt_eval_count === 'number' || typeof json.eval_count === 'number') {
        const p = Number(json.prompt_eval_count ?? 0);
        const c = Number(json.eval_count ?? 0);
        const part: TokenUsage = { promptTokens: p, completionTokens: c, totalTokens: p + c };
        total = total ? addUsage(total, part) : part;
      }
      const msg = json.message ?? {};
      const content = msg.content ?? '';
      const thinking = msg.thinking ?? '';
      const calls = (msg.tool_calls ?? []).filter((t) => t?.function?.name);
      if (content) {
        text += content;
        opts.onDelta({ text: content });
      }
      if (thinking) {
        reasoning += thinking;
        opts.onDelta({ reasoning: thinking });
      }
      if (calls.length > 0 && step < maxSteps) {
        messages.push({
          role: 'assistant',
          content,
          tool_calls: calls.map((c) => ({ function: { name: String(c.function?.name), arguments: c.function?.arguments ?? {} } })),
        });
        for (const call of calls) {
          const rawArgs = call.function?.arguments;
          const argString = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs ?? {});
          const name = String(call.function?.name);
          const allowed = toolLoop.requireApproval ? await toolLoop.requireApproval(name, argString) : true;
          const result = allowed ? await executePcTool(name, argString, toolLoop.workspace) : deniedToolStep(name, argString);
          steps.push(result);
          toolLoop.onTool(result);
          messages.push({ role: 'tool', content: result.ok ? result.output : `Error: ${result.output}` });
        }
        continue;
      }
      if (calls.length > 0 && step >= maxSteps) {
        const note = '\n\n(Stopped: the PC tool step limit was reached.)';
        text += note;
        opts.onDelta({ text: note });
      }
      break;
    }
    return { text, reasoning, usage: total ?? estimateUsage(promptText, text), tools: steps };
  }

  const open = async (withReasoning: boolean): Promise<Response> => {
    const body: Record<string, unknown> = {
      model: opts.model,
      messages,
      stream: true,
      options: { temperature: opts.settings.temperature },
    };
    if (withReasoning) body.think = opts.settings.reasoning;
    return postChat(body);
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
  let usage: TokenUsage | null = null;
  for await (const line of readLines(res.body)) {
    if (!line.trim()) continue;
    let json: {
      message?: { content?: string; thinking?: string };
      response?: string;
      done?: boolean;
      error?: string;
      prompt_eval_count?: number;
      eval_count?: number;
    };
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
    if (json.done) {
      if (typeof json.prompt_eval_count === 'number' || typeof json.eval_count === 'number') {
        const p = Number(json.prompt_eval_count ?? 0);
        const c = Number(json.eval_count ?? 0);
        usage = { promptTokens: p, completionTokens: c, totalTokens: p + c };
      }
      break;
    }
  }
  return { text, reasoning, usage: usage ?? estimateUsage(promptText, text) };
}

interface OpenAiChatMessage {
  role: string;
  content: string | Array<Record<string, unknown>> | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

async function streamOpenAi(id: Exclude<ProviderId, 'ollama'>, opts: StreamChatOptions): Promise<StreamChatResult> {
  const baseUrl = effectiveBaseUrl(id, opts.settings);
  const apiKey = effectiveApiKey(id, opts.settings);
  if (META[id].needsKey && !apiKey) {
    throw new ProviderError('NO_KEY', `${META[id].name} needs a free API key. Add one in Settings.`);
  }
  const messages: OpenAiChatMessage[] = [];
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
  const toolLoop = opts.toolLoop;
  const toolsEnabled = Boolean(toolLoop?.workspace);
  const promptText = opts.systemPrompt + '\n' + opts.turns.map((turn) => turnText(turn)).join('\n');
  // Only these providers accept stream_options.include_usage. Others get an estimate.
  const reportUsage = id === 'openrouter' || id === 'groq' || id === 'gemini';
  const steps: ToolStep[] = [];
  const maxSteps = toolLoop?.maxSteps ?? 8;

  const buildBody = (withReasoning: boolean): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: opts.model,
      messages,
      stream: true,
      temperature: opts.settings.temperature,
    };
    if (reportUsage) body.stream_options = { include_usage: true };
    if (toolsEnabled) body.tools = PC_TOOL_DEFS;
    if (withReasoning) {
      if (id === 'openrouter') body.reasoning = { effort: opts.settings.reasoning };
      else body.reasoning_effort = opts.settings.reasoning;
    }
    return body;
  };

  const send = async (withReasoning: boolean): Promise<Response> => {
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

  let text = '';
  let reasoning = '';
  let usage: TokenUsage | null = null;
  let step = 0;

  for (;;) {
    let res = await send(useReasoning);
    if (!res.ok && useReasoning && res.status === 400) {
      const detail = await readErrorDetail(res);
      if (/reason|effort|think/i.test(detail)) {
        res = await send(false);
      } else {
        throw authError(id, res.status, detail);
      }
    }
    if (!res.ok) throw authError(id, res.status, await readErrorDetail(res));
    if (!res.body) throw new ProviderError('EMPTY_STREAM', `${META[id].name} closed the connection without a response.`);

    let stepText = '';
    let stepReasoning = '';
    let finished = false;
    const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();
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
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
          input_tokens?: number;
          output_tokens?: number;
        };
        choices?: Array<{
          delta?: {
            content?: string | null;
            reasoning?: string | null;
            reasoning_content?: string | null;
            tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
          };
          message?: {
            content?: string | null;
            tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
          };
        }>;
      };
      try {
        json = JSON.parse(payload);
      } catch {
        continue;
      }
      if (json.error) throw new ProviderError('PROVIDER_ERROR', `${META[id].name} error: ${json.error.message || 'unknown error'}`);
      if (json.usage) {
        const p = Number(json.usage.prompt_tokens ?? json.usage.input_tokens ?? 0);
        const c = Number(json.usage.completion_tokens ?? json.usage.output_tokens ?? 0);
        const t = Number(json.usage.total_tokens ?? p + c) || p + c;
        if (p || c || t) {
          const part: TokenUsage = { promptTokens: p, completionTokens: c, totalTokens: t };
          usage = usage ? addUsage(usage, part) : part;
        }
      }
      const choice = json.choices?.[0];
      const delta = choice?.delta ?? choice?.message;
      if (!delta) continue;
      const d = delta as {
        content?: string | null;
        reasoning?: string | null;
        reasoning_content?: string | null;
        tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
      };
      const r = d.reasoning ?? d.reasoning_content ?? '';
      const c = d.content ?? '';
      if (r) {
        stepReasoning += r;
        reasoning += r;
        opts.onDelta({ reasoning: r });
      }
      if (c) {
        stepText += c;
        text += c;
        opts.onDelta({ text: c });
      }
      if (Array.isArray(d.tool_calls)) {
        for (const tc of d.tool_calls) {
          const index = typeof tc.index === 'number' ? tc.index : 0;
          let entry = toolCalls.get(index);
          if (!entry) {
            entry = { id: '', name: '', arguments: '' };
            toolCalls.set(index, entry);
          }
          if (tc.id) entry.id = tc.id;
          if (tc.function?.name) entry.name += tc.function.name;
          if (tc.function?.arguments) entry.arguments += tc.function.arguments;
        }
      }
    }
    const calls = [...toolCalls.values()].filter((c) => c.name);
    if (toolsEnabled && calls.length > 0) {
      if (step >= maxSteps) {
        const note = '\n\n(Stopped: the PC tool step limit was reached.)';
        text += note;
        opts.onDelta({ text: note });
        break;
      }
      step++;
      const assistantCalls = calls.map((c, i) => ({
        id: c.id || `call_${step}_${i}`,
        type: 'function' as const,
        function: { name: c.name, arguments: c.arguments || '{}' },
      }));
      messages.push({ role: 'assistant', content: stepText || null, tool_calls: assistantCalls });
      for (const call of assistantCalls) {
        const allowed = toolLoop!.requireApproval
          ? await toolLoop!.requireApproval(call.function.name, call.function.arguments)
          : true;
        const result = allowed
          ? await executePcTool(call.function.name, call.function.arguments, toolLoop!.workspace)
          : deniedToolStep(call.function.name, call.function.arguments);
        steps.push(result);
        toolLoop!.onTool(result);
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: result.ok ? result.output : `Error: ${result.output}`,
        });
      }
      continue;
    }
    if (!finished && !stepText && !stepReasoning) {
      // Stream ended with no content and no DONE marker. Treat as an error so the UI can show it.
      throw new ProviderError('EMPTY_STREAM', `${META[id].name} ended the stream without sending any content.`);
    }
    break;
  }
  return {
    text,
    reasoning,
    usage: usage ?? estimateUsage(promptText, text),
    ...(steps.length ? { tools: steps } : {}),
  };
}

export async function streamChat(id: ProviderId, opts: StreamChatOptions): Promise<StreamChatResult> {
  if (id === 'ollama') return streamOllama(opts);
  return streamOpenAi(id, opts);
}
