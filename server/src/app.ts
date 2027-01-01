import http from 'node:http';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from './db';
import { APP_VERSION } from './version';
import {
  DEFAULT_SETTINGS,
  KEY_PROVIDER_IDS,
  PROVIDER_IDS,
  ProviderError,
  checkProvider,
  effectiveBaseUrl,
  fallbackCandidates,
  isAborted,
  listModels,
  providerMeta,
  streamChat,
  toPublicSettings,
  type ChatAttachment,
  type ChatTurn,
} from './providers';
import type { ToolStep } from './pc';
import type {
  AttachmentMeta,
  ConversationRecord,
  MemoryRecord,
  MessageRecord,
  ModelInfo,
  ProviderId,
  ProviderStatus,
  PublicSettings,
  ReasoningEffort,
  StoredSettings,
  ThemeSetting,
} from './types';

export interface StaticAsset {
  body: Buffer;
  mime: string;
}

export interface AppOptions {
  dataDir: string;
  staticDir?: string | null;
  /** In-memory client files used by the packaged executables (path -> asset). */
  staticAssets?: Record<string, StaticAsset> | null;
}

export interface App {
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  store: Store;
  close: () => void;
}

class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const MAX_JSON_BYTES = 16 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_ATTACHMENTS_PER_MESSAGE = 8;
const REASONING_VALUES: ReasoningEffort[] = ['off', 'low', 'medium', 'high'];
const THEME_VALUES: ThemeSetting[] = ['light', 'dark', 'system'];

const SSE_HEADERS: Record<string, string> = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
};

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function sendError(res: http.ServerResponse, status: number, code: string, message: string, details?: unknown): void {
  sendJson(res, status, { error: { code, message, ...(details !== undefined ? { details } : {}) } });
}

function sendNoContent(res: http.ServerResponse): void {
  res.writeHead(204);
  res.end();
}

function sendSse(res: http.ServerResponse, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // connection dropped
  }
}

async function readBody(req: http.IncomingMessage, limit = MAX_JSON_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let failed = false;
    req.on('data', (chunk: Buffer) => {
      if (failed) return;
      total += chunk.length;
      if (total > limit) {
        failed = true;
        reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', `The request body is larger than ${Math.round(limit / (1024 * 1024))} MB.`));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!failed) reject(err);
    });
  });
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const buf = await readBody(req);
  if (buf.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(buf.toString('utf8'));
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'The request body is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'INVALID_JSON', 'The request body must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function describeError(err: unknown): { code: string; message: string } {
  if (err instanceof ProviderError) return { code: err.code, message: err.message };
  if (err instanceof HttpError) return { code: err.code, message: err.message };
  if (err instanceof Error) {
    if (/fetch failed|ECONNREFUSED|ENOTFOUND|socket|network/i.test(err.message)) {
      return { code: 'NETWORK', message: `Network error: ${err.message}` };
    }
    return { code: 'INTERNAL', message: err.message || 'Unexpected server error.' };
  }
  return { code: 'INTERNAL', message: 'Unexpected server error.' };
}

function autoTitle(content: string, attachments: AttachmentMeta[]): string {
  const clean = content.replace(/\s+/g, ' ').trim();
  if (clean) {
    const firstLine = clean.split(/(?<=[.!?])\s/)[0] || clean;
    const short = firstLine.length > 56 ? firstLine.slice(0, 55).trimEnd() + '…' : firstLine;
    return short || 'New chat';
  }
  if (attachments.length) return `File: ${attachments[0].filename}`.slice(0, 60);
  return 'New chat';
}

function isWorkspaceDir(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function buildSystemPrompt(store: Store, settings: StoredSettings, conversation: ConversationRecord, workspace = ''): string {
  const parts: string[] = [];
  if (settings.systemPrompt.trim()) parts.push(settings.systemPrompt.trim());
  if (workspace) {
    parts.push(
      'You can use PC tools on the computer that runs this server. You may only touch files inside this workspace folder: ' +
        workspace +
        '\nUse list_files, read_file, write_file and run_command when the task needs real files or commands. ' +
        'Use paths relative to the workspace. Prefer small, safe steps. Never run destructive commands unless the user clearly asks. ' +
        'Tell the user what you changed or ran.',
    );
  }
  if (conversation.projectId) {
    const project = store.getProject(conversation.projectId);
    if (project?.instructions.trim()) {
      parts.push(`Project: ${project.name}\nProject instructions:\n${project.instructions.trim()}`);
    }
  }
  if (settings.memoryEnabled) {
    const memories = store.listMemories(true);
    if (memories.length) {
      parts.push(
        'Long-term memory about the user. The user saved these facts in the app settings:\n' +
          memories.map((m) => `- ${m.content}`).join('\n'),
      );
    }
  }
  return parts.join('\n\n');
}

function buildTurns(store: Store, conversationId: string, excludeMessageId: string): ChatTurn[] {
  const messages = store.listMessages(conversationId);
  const turns: ChatTurn[] = [];
  for (const msg of messages) {
    if (msg.id === excludeMessageId) continue;
    if (msg.role === 'assistant') {
      if (msg.status === 'error' && !msg.content.trim()) continue;
      if (msg.status === 'streaming') continue;
      if (!msg.content.trim()) continue;
      turns.push({ role: 'assistant', content: msg.content });
      continue;
    }
    // user message
    const attachments: ChatAttachment[] = [];
    for (const meta of msg.attachments) {
      const content = store.getAttachmentContent(meta.id);
      if (!content) continue;
      if (meta.kind === 'text') {
        attachments.push({ kind: 'text', filename: meta.filename, mime: meta.mime, text: content.textContent ?? '' });
      } else if (meta.kind === 'image') {
        attachments.push({
          kind: 'image',
          filename: meta.filename,
          mime: meta.mime,
          dataUrl: `data:${meta.mime};base64,${content.buffer.toString('base64')}`,
        });
      } else {
        attachments.push({ kind: 'binary', filename: meta.filename, mime: meta.mime, size: meta.size });
      }
    }
    if (!msg.content.trim() && attachments.length === 0) continue;
    turns.push({ role: 'user', content: msg.content, attachments });
  }
  // Keep the context bounded: newest 60 turns.
  return turns.length > 60 ? turns.slice(turns.length - 60) : turns;
}

function sanitizeSettingsPatch(current: StoredSettings, body: Record<string, unknown>): StoredSettings {
  const next: StoredSettings = { ...current, apiKeys: { ...current.apiKeys } };

  if (body.provider !== undefined) {
    if (typeof body.provider !== 'string' || !PROVIDER_IDS.includes(body.provider as ProviderId)) {
      throw new HttpError(400, 'INVALID_SETTING', `provider must be one of: ${PROVIDER_IDS.join(', ')}`);
    }
    next.provider = body.provider as ProviderId;
  }
  if (body.fallbackProvider !== undefined) {
    if (
      typeof body.fallbackProvider !== 'string' ||
      (body.fallbackProvider !== '' &&
        body.fallbackProvider !== 'auto' &&
        !PROVIDER_IDS.includes(body.fallbackProvider as ProviderId))
    ) {
      throw new HttpError(400, 'INVALID_SETTING', `fallbackProvider must be empty, auto or one of: ${PROVIDER_IDS.join(', ')}`);
    }
    next.fallbackProvider = body.fallbackProvider as ProviderId | 'auto' | '';
  }
  if (body.model !== undefined) {
    if (typeof body.model !== 'string') throw new HttpError(400, 'INVALID_SETTING', 'model must be a string.');
    next.model = body.model.trim().slice(0, 200);
  }
  if (body.reasoning !== undefined) {
    if (typeof body.reasoning !== 'string' || !REASONING_VALUES.includes(body.reasoning as ReasoningEffort)) {
      throw new HttpError(400, 'INVALID_SETTING', `reasoning must be one of: ${REASONING_VALUES.join(', ')}`);
    }
    next.reasoning = body.reasoning as ReasoningEffort;
  }
  if (body.theme !== undefined) {
    if (typeof body.theme !== 'string' || !THEME_VALUES.includes(body.theme as ThemeSetting)) {
      throw new HttpError(400, 'INVALID_SETTING', `theme must be one of: ${THEME_VALUES.join(', ')}`);
    }
    next.theme = body.theme as ThemeSetting;
  }
  if (body.temperature !== undefined) {
    const t = typeof body.temperature === 'number' ? body.temperature : Number(body.temperature);
    if (!Number.isFinite(t)) throw new HttpError(400, 'INVALID_SETTING', 'temperature must be a number.');
    next.temperature = Math.min(2, Math.max(0, Math.round(t * 100) / 100));
  }
  if (body.memoryEnabled !== undefined) {
    if (typeof body.memoryEnabled !== 'boolean') throw new HttpError(400, 'INVALID_SETTING', 'memoryEnabled must be true or false.');
    next.memoryEnabled = body.memoryEnabled;
  }
  if (body.pcAccessMode !== undefined) {
    if (typeof body.pcAccessMode !== 'string' || !['off', 'ask', 'full'].includes(body.pcAccessMode)) {
      throw new HttpError(400, 'INVALID_SETTING', 'pcAccessMode must be one of: off, ask, full');
    }
    next.pcAccessMode = body.pcAccessMode as StoredSettings['pcAccessMode'];
  } else if (body.pcAccess !== undefined) {
    // Older clients send a true/false switch. Keep them working.
    if (typeof body.pcAccess !== 'boolean') throw new HttpError(400, 'INVALID_SETTING', 'pcAccess must be true or false.');
    next.pcAccessMode = body.pcAccess ? 'full' : 'off';
  }
  if (body.pcWorkspace !== undefined) {
    if (typeof body.pcWorkspace !== 'string') throw new HttpError(400, 'INVALID_SETTING', 'pcWorkspace must be a string.');
    const folder = body.pcWorkspace.trim();
    if (folder.includes('\0')) throw new HttpError(400, 'INVALID_SETTING', 'pcWorkspace has an invalid character.');
    if (folder && !path.isAbsolute(folder)) {
      throw new HttpError(400, 'INVALID_SETTING', 'pcWorkspace must be a full folder path, for example /home/you/project or C:\\Users\\you\\project.');
    }
    next.pcWorkspace = folder.slice(0, 500);
  }
  if (body.systemPrompt !== undefined) {
    if (typeof body.systemPrompt !== 'string') throw new HttpError(400, 'INVALID_SETTING', 'systemPrompt must be a string.');
    next.systemPrompt = body.systemPrompt.slice(0, 20000);
  }
  if (body.ollamaUrl !== undefined) {
    if (typeof body.ollamaUrl !== 'string') throw new HttpError(400, 'INVALID_SETTING', 'ollamaUrl must be a string.');
    const url = body.ollamaUrl.trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\//i.test(url)) throw new HttpError(400, 'INVALID_SETTING', 'ollamaUrl must start with http:// or https://');
    next.ollamaUrl = (url || DEFAULT_SETTINGS.ollamaUrl).slice(0, 500);
  }
  if (body.customBaseUrl !== undefined) {
    if (typeof body.customBaseUrl !== 'string') throw new HttpError(400, 'INVALID_SETTING', 'customBaseUrl must be a string.');
    const url = body.customBaseUrl.trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\//i.test(url)) throw new HttpError(400, 'INVALID_SETTING', 'customBaseUrl must start with http:// or https://');
    next.customBaseUrl = url.slice(0, 500);
  }
  if (body.apiKeys !== undefined) {
    if (!body.apiKeys || typeof body.apiKeys !== 'object' || Array.isArray(body.apiKeys)) {
      throw new HttpError(400, 'INVALID_SETTING', 'apiKeys must be an object.');
    }
    const keys = body.apiKeys as Record<string, unknown>;
    for (const id of KEY_PROVIDER_IDS) {
      if (keys[id] !== undefined) {
        if (typeof keys[id] !== 'string') throw new HttpError(400, 'INVALID_SETTING', `apiKeys.${id} must be a string.`);
        next.apiKeys[id] = (keys[id] as string).trim().slice(0, 500);
      }
    }
  }
  return next;
}

interface ResolvedModel {
  provider: ProviderId;
  model: string;
  status: ProviderStatus;
  fallbackFrom?: { provider: ProviderId; reason: string };
}

async function pickModel(
  store: Store,
  settings: StoredSettings,
  provider: ProviderId,
  explicitModel?: string,
): Promise<string> {
  const models: ModelInfo[] = await listModels(provider, settings).catch(() => []);
  const ids = models.map((m) => m.id);
  // OpenRouter's free-models router always works, even when the model list is slow to include it.
  const allowed = (id: string): boolean => ids.includes(id) || (provider === 'openrouter' && id === 'openrouter/free');
  let model = '';
  if (explicitModel !== undefined && explicitModel !== '') {
    if (!allowed(explicitModel)) {
      throw new HttpError(422, 'MODEL_NOT_FOUND', `The model "${explicitModel}" is not offered by the active provider.`, {
        provider,
        available: ids,
      });
    }
    model = explicitModel;
  } else if (settings.model && allowed(settings.model)) {
    model = settings.model;
  } else {
    model = ids[0] ?? '';
    if (!model) throw new HttpError(422, 'NO_MODEL', 'The active provider did not list any models.');
    settings.model = model;
    store.saveSettings(settings);
  }
  if (!model) throw new HttpError(422, 'NO_MODEL', 'Pick a model in Settings first.');
  return model;
}

async function resolveModel(
  store: Store,
  settings: StoredSettings,
  explicitModel?: string,
): Promise<ResolvedModel> {
  const provider = settings.provider;
  const baseUrl = effectiveBaseUrl(provider, settings);
  const status = await checkProvider(provider, settings);
  if (status.connected) {
    const model = await pickModel(store, settings, provider, explicitModel);
    return { provider, model, status };
  }
  // The selected provider is down. Try each fallback in order: the picked provider
  // (or, with 'auto', each connected free tier) until one answers.
  const candidates = fallbackCandidates(settings, provider);
  let lastReason = '';
  for (const fallbackId of candidates) {
    const fbStatus = await checkProvider(fallbackId, settings);
    if (!fbStatus.connected) {
      lastReason = fbStatus.reason;
      continue;
    }
    const model = await pickModel(store, settings, fallbackId, explicitModel);
    return {
      provider: fallbackId,
      model,
      status: fbStatus,
      fallbackFrom: { provider, reason: status.reason },
    };
  }
  if (candidates.length > 0) {
    const names = candidates.map((id) => providerMeta(id).name).join(', ');
    throw new HttpError(
      503,
      'AI_DISCONNECTED',
      `${status.reason} The fallback provider (${names}) also did not answer: ${lastReason}`,
      {
        provider,
        reason: status.reason,
        baseUrl,
        fallbackProvider: candidates[0],
        fallbackReason: lastReason,
      },
    );
  }
  throw new HttpError(503, 'AI_DISCONNECTED', status.reason, { provider, reason: status.reason, baseUrl });
}

export function createApp(options: AppOptions): App {
  const dataDir = path.resolve(options.dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  const store = new Store(path.join(dataDir, 'opus.db'), path.join(dataDir, 'uploads'));
  store.markStaleStreaming();

  const staticDir = options.staticDir ? path.resolve(options.staticDir) : null;
  const staticAssets = options.staticAssets ?? null;
  // PC tool approvals in "ask" mode: approval id -> resolver. In memory only.
  const pendingApprovals = new Map<string, (approved: boolean) => void>();

  async function runAssistantStream(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    conversation: ConversationRecord,
    userMessage: MessageRecord,
    assistantId: string,
    resolved: ResolvedModel,
  ): Promise<void> {
    const settings = store.getStoredSettings();
    let provider = resolved.provider;
    let model = resolved.model;

    res.writeHead(200, { ...SSE_HEADERS, 'Access-Control-Allow-Origin': corsOrigin(req) ?? '*' });
    res.flushHeaders?.();
    sendSse(res, 'meta', {
      conversationId: conversation.id,
      userMessage,
      assistantMessageId: assistantId,
      provider,
      model,
      fallbackFrom: resolved.fallbackFrom ?? null,
    });

    const ac = new AbortController();
    let clientClosed = false;
    const approvalIds: string[] = [];
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        ac.abort();
        // A closed stream denies every action that is still waiting for an answer.
        for (const id of approvalIds) {
          const resolve = pendingApprovals.get(id);
          if (resolve) resolve(false);
        }
      }
    });

    let text = '';
    let reasoning = '';
    let usage: import('./types').TokenUsage | null = null;
    const toolSteps: ToolStep[] = [];
    const workspace = settings.pcWorkspace.trim();
    const pcMode = settings.pcAccessMode === 'full' || settings.pcAccessMode === 'ask' ? settings.pcAccessMode : 'off';
    const pcOn = Boolean(pcMode !== 'off' && workspace && isWorkspaceDir(workspace));
    try {
      const history = buildTurns(store, conversation.id, assistantId);
      const systemPrompt = buildSystemPrompt(store, settings, conversation, pcOn ? workspace : '');
      const triedProviders: ProviderId[] = [provider];
      let result: Awaited<ReturnType<typeof streamChat>> | null = null;
      for (;;) {
        try {
          result = await streamChat(provider, {
            settings,
            model,
            systemPrompt,
            turns: history,
            signal: ac.signal,
            toolLoop: pcOn
              ? {
                  workspace,
                  onTool: (step) => {
                    toolSteps.push(step);
                    sendSse(res, 'tool', step);
                  },
                  // Ask mode: every single action waits for the user's yes or no.
                  requireApproval:
                    pcMode === 'ask'
                      ? (name, args) =>
                          new Promise<boolean>((resolve) => {
                            if (clientClosed || ac.signal.aborted) {
                              resolve(false);
                              return;
                            }
                            const id = randomUUID();
                            let settled = false;
                            const finish = (approved: boolean) => {
                              if (settled) return;
                              settled = true;
                              clearTimeout(timer);
                              pendingApprovals.delete(id);
                              resolve(approved);
                            };
                            const timer = setTimeout(() => finish(false), 10 * 60 * 1000);
                            pendingApprovals.set(id, finish);
                            approvalIds.push(id);
                            sendSse(res, 'approval', { id, name, args });
                          })
                      : undefined,
                }
              : undefined,
            onDelta: (delta) => {
              if (delta.reasoning) {
                reasoning += delta.reasoning;
                sendSse(res, 'reasoning', { text: delta.reasoning });
              }
              if (delta.text) {
                text += delta.text;
                sendSse(res, 'delta', { text: delta.text });
              }
            },
          });
          break;
        } catch (err) {
          // Free-tier failover: on HTTP 429 before any text, try the other connected free providers.
          const rateLimited = err instanceof ProviderError && (err.status === 429 || err.code === 'RATE_LIMIT');
          if (!rateLimited || text || reasoning || clientClosed || ac.signal.aborted) throw err;
          let nextProvider: ProviderId | null = null;
          let nextModel = '';
          for (const candidate of fallbackCandidates(settings, provider)) {
            if (triedProviders.includes(candidate)) continue;
            triedProviders.push(candidate);
            const candidateStatus = await checkProvider(candidate, settings).catch(() => null);
            if (!candidateStatus?.connected) continue;
            try {
              nextModel = await pickModel(store, settings, candidate, undefined);
            } catch {
              continue;
            }
            nextProvider = candidate;
            break;
          }
          if (!nextProvider) throw err;
          const fallbackFrom = { provider, reason: describeError(err).message };
          provider = nextProvider;
          model = nextModel;
          sendSse(res, 'meta', { provider, model, fallbackFrom });
        }
      }
      if (!result) throw new ProviderError('EMPTY_RESPONSE', 'The provider did not return a reply.');
      usage = result.usage ?? null;
      // Safety: if a provider returned text without deltas, forward it once.
      if (!text && result.text) {
        text = result.text;
        sendSse(res, 'delta', { text: result.text });
      }
      if (!reasoning && result.reasoning) {
        reasoning = result.reasoning;
        sendSse(res, 'reasoning', { text: result.reasoning });
      }
      const final = store.updateMessage(assistantId, {
        content: result.text || text,
        reasoning: result.reasoning || reasoning,
        status: 'complete',
        error: null,
        model,
        provider,
        usage,
        tools: result.tools ?? toolSteps,
      });
      store.touchConversation(conversation.id);
      sendSse(res, 'done', { message: final, conversation: store.getConversation(conversation.id) });
    } catch (err) {
      if (clientClosed || ac.signal.aborted || isAborted(err)) {
        store.updateMessage(assistantId, {
          content: text,
          reasoning,
          status: 'stopped',
          error: null,
          model,
          provider,
          usage,
          tools: toolSteps,
        });
      } else {
        const info = describeError(err);
        const final = store.updateMessage(assistantId, {
          content: text,
          reasoning,
          status: 'error',
          error: info.message,
          model,
          provider,
          usage,
          tools: toolSteps,
        });
        sendSse(res, 'error', {
          code: info.code,
          message: info.message,
          assistantMessage: final,
        });
      }
    } finally {
      try {
        res.end();
      } catch {
        // already ended
      }
    }
  }

  async function handleSendMessage(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    conversationId: string,
  ): Promise<void> {
    const conversation = store.getConversation(conversationId);
    if (!conversation) throw new HttpError(404, 'NOT_FOUND', 'Conversation not found.');
    const body = await readJson(req);
    const content = asString(body.content) ?? '';
    if (content.length > 100_000) throw new HttpError(413, 'MESSAGE_TOO_LONG', 'The message is longer than 100,000 characters.');
    const rawIds = body.attachmentIds;
    const attachmentIds: string[] = [];
    if (rawIds !== undefined) {
      if (!Array.isArray(rawIds) || rawIds.some((x) => typeof x !== 'string')) {
        throw new HttpError(400, 'INVALID_ATTACHMENTS', 'attachmentIds must be an array of attachment ids.');
      }
      if (rawIds.length > MAX_ATTACHMENTS_PER_MESSAGE) {
        throw new HttpError(400, 'TOO_MANY_ATTACHMENTS', `A message can carry at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments.`);
      }
      for (const id of rawIds as string[]) {
        if (!store.getAttachmentMeta(id)) throw new HttpError(400, 'INVALID_ATTACHMENTS', `Attachment ${id} does not exist.`);
        if (!store.attachmentOwnedByConversation(id, conversationId)) {
          throw new HttpError(400, 'INVALID_ATTACHMENTS', `Attachment ${id} belongs to another conversation.`);
        }
        attachmentIds.push(id);
      }
    }
    const attachments = attachmentIds
      .map((id) => store.getAttachmentMeta(id))
      .filter((m): m is AttachmentMeta => Boolean(m));
    if (!content.trim() && attachments.length === 0) {
      throw new HttpError(400, 'EMPTY_MESSAGE', 'Write a message or attach a file before sending.');
    }

    const settings = store.getStoredSettings();
    const explicitModel = asString(body.model)?.trim() || undefined;
    const resolved = await resolveModel(store, settings, explicitModel);

    const firstUserMessage = !store.listMessages(conversation.id).some((m) => m.role === 'user');
    const userMessage = store.addMessage(conversation.id, {
      role: 'user',
      content,
      status: 'complete',
      attachmentIds,
    });
    if (firstUserMessage && (conversation.title === 'New chat' || !conversation.title.trim())) {
      store.updateConversation(conversation.id, { title: autoTitle(content, attachments) });
    }
    const assistant = store.addMessage(conversation.id, {
      role: 'assistant',
      content: '',
      reasoning: '',
      status: 'streaming',
      model: resolved.model,
      provider: resolved.provider,
    });
    await runAssistantStream(req, res, store.getConversation(conversation.id) ?? conversation, userMessage, assistant.id, resolved);
  }

  async function handleRegenerate(req: http.IncomingMessage, res: http.ServerResponse, conversationId: string): Promise<void> {
    const conversation = store.getConversation(conversationId);
    if (!conversation) throw new HttpError(404, 'NOT_FOUND', 'Conversation not found.');
    const body = await readJson(req);
    const messages = store.listMessages(conversationId);
    let lastUser: MessageRecord | null = null;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        lastUser = messages[i];
        break;
      }
    }
    if (!lastUser) throw new HttpError(409, 'NO_USER_MESSAGE', 'There is no user message to answer yet.');
    const settings = store.getStoredSettings();
    const explicitModel = asString(body.model)?.trim() || undefined;
    const resolved = await resolveModel(store, settings, explicitModel);
    store.deleteMessagesAfter(conversationId, lastUser.id);
    const assistant = store.addMessage(conversationId, {
      role: 'assistant',
      content: '',
      reasoning: '',
      status: 'streaming',
      model: resolved.model,
      provider: resolved.provider,
    });
    await runAssistantStream(req, res, conversation, lastUser, assistant.id, resolved);
  }

  function corsOrigin(req: http.IncomingMessage): string | null {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin) return origin;
    return null;
  }

  function serveEmbeddedStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): boolean {
    if (!staticAssets) return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    } catch {
      sendError(res, 400, 'BAD_PATH', 'Bad path.');
      return true;
    }
    if (decoded.includes('\0') || decoded.includes('\\')) {
      sendError(res, 400, 'BAD_PATH', 'Bad path.');
      return true;
    }
    const normalized = path.posix.normalize(decoded);
    if (!normalized.startsWith('/') || normalized.startsWith('/..')) {
      sendError(res, 403, 'FORBIDDEN', 'Forbidden.');
      return true;
    }
    const ext = path.posix.extname(normalized).toLowerCase();
    let asset = staticAssets[normalized] ?? null;
    let servePath = normalized;
    if (!asset && !ext && (req.method === 'GET' || req.method === 'HEAD')) {
      // SPA fallback for extension-less routes.
      asset = staticAssets['/index.html'] ?? null;
      servePath = '/index.html';
    }
    if (!asset) {
      sendError(res, 404, 'NOT_FOUND', 'Not found.');
      return true;
    }
    const serveExt = path.posix.extname(servePath).toLowerCase();
    const headers: Record<string, string | number> = {
      'Content-Type': asset.mime,
      'Content-Length': asset.body.length,
      'Cache-Control': serveExt === '.html' ? 'no-cache' : 'public, max-age=3600',
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else res.end(asset.body);
    return true;
  }

  function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
    if (serveEmbeddedStatic(req, res, pathname)) return;
    if (!staticDir || !fs.existsSync(staticDir)) {
      if (pathname === '/' || pathname === '/index.html') {
        sendJson(res, 200, {
          name: 'Opus Shell API',
          message: 'The client build is not present yet. Run the client build to create opus-shell/dist.',
        });
      } else {
        sendError(res, 404, 'NOT_FOUND', 'Not found.');
      }
      return;
    }
    const root = path.resolve(staticDir);
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    } catch {
      sendError(res, 400, 'BAD_PATH', 'Bad path.');
      return;
    }
    let file = path.resolve(root, '.' + decoded);
    if (file !== root && !file.startsWith(root + path.sep)) {
      sendError(res, 403, 'FORBIDDEN', 'Forbidden.');
      return;
    }
    let stat: fs.Stats | null = null;
    try {
      stat = fs.existsSync(file) ? fs.statSync(file) : null;
    } catch {
      stat = null;
    }
    if (!stat || !stat.isFile()) {
      // SPA fallback for extension-less routes.
      if ((req.method === 'GET' || req.method === 'HEAD') && !path.extname(decoded)) {
        file = path.join(root, 'index.html');
        stat = fs.existsSync(file) ? fs.statSync(file) : null;
      }
    }
    if (!stat || !stat.isFile()) {
      sendError(res, 404, 'NOT_FOUND', 'Not found.');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const mime = STATIC_MIME[ext] || 'application/octet-stream';
    const headers: Record<string, string | number> = {
      'Content-Type': mime,
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(file)
      .on('error', () => {
        try {
          res.end();
        } catch {
          // ignore
        }
      })
      .pipe(res);
  }

  async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    if (!pathname.startsWith('/api/') && pathname !== '/api') {
      serveStatic(req, res, pathname);
      return;
    }

    const origin = corsOrigin(req);
    res.setHeader('Access-Control-Allow-Origin', origin ?? '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Vary', 'Origin');
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // ---- health
    if (method === 'GET' && pathname === '/api/health') {
      const settings = store.getStoredSettings();
      const status = await checkProvider(settings.provider, settings);
      let ai: ProviderStatus & { fallback?: ProviderStatus } = status;
      if (!status.connected) {
        for (const fallbackId of fallbackCandidates(settings, settings.provider)) {
          const fbStatus = await checkProvider(fallbackId, settings);
          if (fbStatus.connected) {
            ai = { ...status, fallback: fbStatus };
            break;
          }
        }
      }
      sendJson(res, 200, {
        ok: true,
        name: 'Opus Shell',
        apiVersion: 1,
        version: APP_VERSION,
        dataDir,
        desktop: process.env.OPUS_DESKTOP === '1',
        time: Date.now(),
        ai,
      });
      return;
    }

    // ---- settings
    if (pathname === '/api/settings') {
      if (method === 'GET') {
        sendJson(res, 200, toPublicSettings(store.getStoredSettings()));
        return;
      }
      if (method === 'PUT') {
        const body = await readJson(req);
        const current = store.getStoredSettings();
        const next = sanitizeSettingsPatch(current, body);
        store.saveSettings(next);
        sendJson(res, 200, toPublicSettings(store.getStoredSettings()));
        return;
      }
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    // ---- token usage
    if (method === 'GET' && pathname === '/api/usage') {
      sendJson(res, 200, store.getUsageSummary());
      return;
    }

    // ---- providers
    if (method === 'GET' && pathname === '/api/providers') {
      const settings = store.getStoredSettings();
      const providers = PROVIDER_IDS.map((id) => {
        const meta = providerMeta(id);
        const baseUrl = effectiveBaseUrl(id, settings);
        const hasKey =
          id === 'ollama'
            ? false
            : Boolean((settings.apiKeys[id] || '').trim() || (process.env[id === 'openrouter' ? 'OPENROUTER_API_KEY' : id === 'groq' ? 'GROQ_API_KEY' : id === 'gemini' ? 'GEMINI_API_KEY' : 'CUSTOM_API_KEY'] || '').trim());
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
      sendJson(res, 200, { providers, active: settings.provider });
      return;
    }

    let match = pathname.match(/^\/api\/providers\/([a-z]+)\/status$/);
    if (method === 'GET' && match) {
      const id = match[1] as ProviderId;
      if (!PROVIDER_IDS.includes(id)) throw new HttpError(404, 'NOT_FOUND', 'Unknown provider.');
      const settings = store.getStoredSettings();
      sendJson(res, 200, await checkProvider(id, settings));
      return;
    }

    // ---- models
    if (method === 'GET' && pathname === '/api/models') {
      const settings = store.getStoredSettings();
      const requested = url.searchParams.get('provider') as ProviderId | null;
      const provider = requested || settings.provider;
      if (!PROVIDER_IDS.includes(provider)) throw new HttpError(400, 'INVALID_PROVIDER', `provider must be one of: ${PROVIDER_IDS.join(', ')}`);
      const status = await checkProvider(provider, settings);
      let models: ModelInfo[] = [];
      let effectiveProvider: ProviderId = provider;
      let fallback = false;
      let reason = status.reason;
      let connected = status.connected;
      if (status.connected) {
        models = await listModels(provider, settings).catch(() => []);
      } else if (!requested) {
        // The active provider is down. Report the first fallback that answers with real models.
        for (const fallbackId of fallbackCandidates(settings, provider)) {
          const fbStatus = await checkProvider(fallbackId, settings);
          if (!fbStatus.connected) continue;
          const fbModels = await listModels(fallbackId, settings).catch(() => []);
          if (fbModels.length > 0) {
            models = fbModels;
            effectiveProvider = fallbackId;
            fallback = true;
            connected = true;
            reason = `${status.reason} Using ${providerMeta(fallbackId).name} as the fallback.`;
            break;
          }
        }
      }
      sendJson(res, 200, {
        provider: effectiveProvider,
        requestedProvider: provider,
        fallback,
        connected: connected && models.length > 0,
        reason,
        models,
      });
      return;
    }

    // ---- PC action approvals ("ask" mode)
    match = pathname.match(/^\/api\/approvals\/([^/]+)$/);
    if (match) {
      if (method !== 'POST') throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
      const id = decodeURIComponent(match[1]);
      const body = await readJson(req);
      const resolve = pendingApprovals.get(id);
      if (!resolve) throw new HttpError(404, 'APPROVAL_NOT_FOUND', 'This action is no longer waiting for an answer.');
      resolve(Boolean(body.approved));
      sendJson(res, 200, { ok: true, approved: Boolean(body.approved) });
      return;
    }

    // ---- conversations
    if (pathname === '/api/conversations') {
      if (method === 'GET') {
        const projectParam = url.searchParams.get('projectId');
        const conversations =
          projectParam === null
            ? store.listConversations()
            : projectParam === 'none'
              ? store.listConversations(null)
              : store.listConversations(projectParam);
        sendJson(res, 200, { conversations });
        return;
      }
      if (method === 'POST') {
        const body = await readJson(req);
        const title = asString(body.title);
        const projectId = body.projectId === null ? null : asString(body.projectId);
        try {
          const conversation = store.createConversation({ title, projectId });
          sendJson(res, 201, conversation);
        } catch (err) {
          if (err instanceof Error && err.message === 'PROJECT_NOT_FOUND') {
            throw new HttpError(400, 'INVALID_PROJECT', 'That project does not exist.');
          }
          throw err;
        }
        return;
      }
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    match = pathname.match(/^\/api\/conversations\/([^/]+)$/);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (method === 'GET') {
        const conversation = store.getConversation(id);
        if (!conversation) throw new HttpError(404, 'NOT_FOUND', 'Conversation not found.');
        sendJson(res, 200, { conversation, messages: store.listMessages(id) });
        return;
      }
      if (method === 'PATCH') {
        const body = await readJson(req);
        const patch: { title?: string; projectId?: string | null } = {};
        if (body.title !== undefined) {
          if (typeof body.title !== 'string') throw new HttpError(400, 'INVALID_TITLE', 'title must be a string.');
          if (!body.title.trim()) throw new HttpError(400, 'INVALID_TITLE', 'title cannot be empty.');
          patch.title = body.title;
        }
        if (body.projectId !== undefined) {
          if (body.projectId !== null && typeof body.projectId !== 'string') {
            throw new HttpError(400, 'INVALID_PROJECT', 'projectId must be a string or null.');
          }
          patch.projectId = body.projectId;
        }
        try {
          const conversation = store.updateConversation(id, patch);
          if (!conversation) throw new HttpError(404, 'NOT_FOUND', 'Conversation not found.');
          sendJson(res, 200, conversation);
        } catch (err) {
          if (err instanceof Error && err.message === 'PROJECT_NOT_FOUND') {
            throw new HttpError(400, 'INVALID_PROJECT', 'That project does not exist.');
          }
          throw err;
        }
        return;
      }
      if (method === 'DELETE') {
        if (!store.deleteConversation(id)) throw new HttpError(404, 'NOT_FOUND', 'Conversation not found.');
        sendNoContent(res);
        return;
      }
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    match = pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (match) {
      if (method === 'POST') {
        await handleSendMessage(req, res, decodeURIComponent(match[1]));
        return;
      }
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    match = pathname.match(/^\/api\/conversations\/([^/]+)\/regenerate$/);
    if (match) {
      if (method === 'POST') {
        await handleRegenerate(req, res, decodeURIComponent(match[1]));
        return;
      }
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    // ---- projects
    if (pathname === '/api/projects') {
      if (method === 'GET') {
        sendJson(res, 200, { projects: store.listProjects() });
        return;
      }
      if (method === 'POST') {
        const body = await readJson(req);
        const name = asString(body.name)?.trim();
        if (!name) throw new HttpError(400, 'INVALID_NAME', 'A project needs a name.');
        const project = store.createProject({
          name,
          description: asString(body.description),
          instructions: asString(body.instructions),
        });
        sendJson(res, 201, project);
        return;
      }
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    match = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (method === 'GET') {
        const project = store.getProject(id);
        if (!project) throw new HttpError(404, 'NOT_FOUND', 'Project not found.');
        sendJson(res, 200, { project, conversations: store.listConversations(id) });
        return;
      }
      if (method === 'PATCH') {
        const body = await readJson(req);
        const patch: { name?: string; description?: string; instructions?: string } = {};
        if (body.name !== undefined) {
          if (typeof body.name !== 'string' || !body.name.trim()) throw new HttpError(400, 'INVALID_NAME', 'name must be a non-empty string.');
          patch.name = body.name;
        }
        if (body.description !== undefined) {
          if (typeof body.description !== 'string') throw new HttpError(400, 'INVALID_DESCRIPTION', 'description must be a string.');
          patch.description = body.description;
        }
        if (body.instructions !== undefined) {
          if (typeof body.instructions !== 'string') throw new HttpError(400, 'INVALID_INSTRUCTIONS', 'instructions must be a string.');
          patch.instructions = body.instructions;
        }
        const project = store.updateProject(id, patch);
        if (!project) throw new HttpError(404, 'NOT_FOUND', 'Project not found.');
        sendJson(res, 200, project);
        return;
      }
      if (method === 'DELETE') {
        if (!store.deleteProject(id)) throw new HttpError(404, 'NOT_FOUND', 'Project not found.');
        sendNoContent(res);
        return;
      }
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    // ---- memories
    if (pathname === '/api/memories') {
      if (method === 'GET') {
        sendJson(res, 200, { memories: store.listMemories() });
        return;
      }
      if (method === 'POST') {
        const body = await readJson(req);
        const content = asString(body.content)?.trim();
        if (!content) throw new HttpError(400, 'INVALID_CONTENT', 'Memory text cannot be empty.');
        const memory: MemoryRecord = store.createMemory(content);
        sendJson(res, 201, memory);
        return;
      }
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    match = pathname.match(/^\/api\/memories\/([^/]+)$/);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (method === 'PATCH') {
        const body = await readJson(req);
        const patch: { content?: string; enabled?: boolean } = {};
        if (body.content !== undefined) {
          if (typeof body.content !== 'string' || !body.content.trim()) throw new HttpError(400, 'INVALID_CONTENT', 'Memory text cannot be empty.');
          patch.content = body.content;
        }
        if (body.enabled !== undefined) {
          if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'INVALID_ENABLED', 'enabled must be true or false.');
          patch.enabled = body.enabled;
        }
        const memory = store.updateMemory(id, patch);
        if (!memory) throw new HttpError(404, 'NOT_FOUND', 'Memory not found.');
        sendJson(res, 200, memory);
        return;
      }
      if (method === 'DELETE') {
        if (!store.deleteMemory(id)) throw new HttpError(404, 'NOT_FOUND', 'Memory not found.');
        sendNoContent(res);
        return;
      }
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    // ---- attachments
    if (pathname === '/api/attachments') {
      if (method === 'POST') {
        const body = await readJson(req);
        const filename = asString(body.filename)?.trim();
        if (!filename) throw new HttpError(400, 'INVALID_FILENAME', 'filename is required.');
        let dataBase64 = asString(body.dataBase64);
        if (dataBase64 === undefined) throw new HttpError(400, 'INVALID_DATA', 'dataBase64 is required.');
        dataBase64 = dataBase64.replace(/^data:[^,]*,/, '');
        if (!dataBase64) throw new HttpError(400, 'INVALID_DATA', 'dataBase64 is empty.');
        if (dataBase64.length > Math.ceil(MAX_ATTACHMENT_BYTES * 1.37) + 100) {
          throw new HttpError(413, 'FILE_TOO_LARGE', `Files can be at most ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB.`);
        }
        const buffer = Buffer.from(dataBase64, 'base64');
        if (buffer.length === 0) throw new HttpError(400, 'INVALID_DATA', 'The file data could not be decoded.');
        if (buffer.length > MAX_ATTACHMENT_BYTES) {
          throw new HttpError(413, 'FILE_TOO_LARGE', `Files can be at most ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB.`);
        }
        let conversationId: string | null = null;
        if (body.conversationId !== undefined && body.conversationId !== null) {
          conversationId = asString(body.conversationId) ?? null;
          if (!conversationId || !store.getConversation(conversationId)) {
            throw new HttpError(400, 'INVALID_CONVERSATION', 'That conversation does not exist.');
          }
        }
        const meta = store.createAttachment({
          filename,
          mime: asString(body.mime),
          buffer,
          conversationId,
        });
        sendJson(res, 201, meta);
        return;
      }
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    match = pathname.match(/^\/api\/attachments\/([^/]+)$/);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (method === 'GET') {
        const found = store.getAttachmentContent(id);
        if (!found) throw new HttpError(404, 'NOT_FOUND', 'Attachment not found.');
        const asciiName = found.meta.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
        res.writeHead(200, {
          'Content-Type': found.meta.mime,
          'Content-Length': found.buffer.length,
          'Content-Disposition': `inline; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(found.meta.filename)}`,
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(found.buffer);
        return;
      }
      if (method === 'DELETE') {
        if (!store.deleteAttachment(id)) throw new HttpError(404, 'NOT_FOUND', 'Attachment not found.');
        sendNoContent(res);
        return;
      }
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    throw new HttpError(404, 'NOT_FOUND', `No API route for ${method} ${pathname}.`);
  }

  const handler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    route(req, res).catch((err) => {
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          // ignore
        }
        return;
      }
      if (err instanceof HttpError) {
        sendError(res, err.status, err.code, err.message, err.details);
        return;
      }
      console.error('[opus-shell] unhandled error:', err);
      sendError(res, 500, 'INTERNAL', 'Unexpected server error.');
    });
  };

  return {
    handler,
    store,
    close: () => store.close(),
  };
}
