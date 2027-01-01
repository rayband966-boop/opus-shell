import type {
  AppInfo,
  Attachment,
  Conversation,
  ConversationDetail,
  Memory,
  Message,
  ModelInfo,
  Project,
  ProviderStatus,
  Settings,
  SettingsPatch,
  Status,
  ToolStep,
  UsageSummary,
} from './types';

const API = '/api';

// Empty means the server that served this page (the local one). In the desktop
// app the user can point the app at a remote Opus Shell server instead.
let serverBase = '';

export async function initServerTarget(): Promise<void> {
  const bridge = window.opusDesktop;
  if (!bridge) {
    serverBase = '';
    return;
  }
  try {
    const cfg = await bridge.getServerConfig();
    serverBase = cfg?.remoteUrl ? cfg.remoteUrl.replace(/\/+$/, '') : '';
  } catch {
    serverBase = '';
  }
}

export function isRemoteServer(): boolean {
  return serverBase !== '';
}

export function serverBaseUrl(): string {
  return serverBase;
}

function unreachableMessage(): string {
  return serverBase
    ? `Cannot reach the remote Opus Shell server at ${serverBase}. Check the address and the server, then try again in Settings.`
    : 'Cannot reach the Opus server. Check that it is running.';
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `Request failed (${res.status})`;
    try {
      const data = JSON.parse(text);
      const msg = data?.error?.message ?? data?.error ?? data?.message ?? data?.detail;
      if (typeof msg === 'string' && msg) return msg;
    } catch {
      /* not json */
    }
    return text.slice(0, 300);
  } catch {
    return `Request failed (${res.status})`;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  let res: Response;
  try {
    res = await fetch(serverBase + API + path, { ...init, headers });
  } catch {
    throw new ApiError(unreachableMessage(), 0);
  }
  if (!res.ok) throw new ApiError(await errorMessage(res), res.status);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError('The server sent an unexpected response.', res.status);
  }
}

/* ---------- normalizers (accept camelCase, tolerate snake_case) ---------- */

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : v == null ? fallback : String(v);
}

function normAttachment(raw: any): Attachment {
  const kind = raw?.kind === 'image' ? 'image' : raw?.kind === 'text' ? 'text' : 'file';
  return {
    id: str(raw?.id),
    name: str(raw?.name ?? raw?.filename, 'file'),
    mime: str(raw?.mime ?? raw?.type, 'application/octet-stream'),
    size: Number(raw?.size ?? 0),
    kind: kind as Attachment['kind'],
  };
}

function normToolStep(raw: any): ToolStep {
  return {
    name: str(raw?.name, 'tool'),
    args: str(raw?.args ?? raw?.arguments),
    ok: Boolean(raw?.ok),
    output: str(raw?.output ?? raw?.result),
    durationMs: typeof raw?.durationMs === 'number' ? raw.durationMs : undefined,
  };
}

function normMessage(raw: any, conversationId = ''): Message {
  const rawStatus = str(raw?.status, 'complete');
  const status: Message['status'] =
    rawStatus === 'complete' || rawStatus === 'streaming' || rawStatus === 'error' || rawStatus === 'stopped'
      ? rawStatus
      : 'complete';
  const attachments = Array.isArray(raw?.attachments)
    ? raw.attachments.map(normAttachment)
    : Array.isArray(raw?.messageAttachments)
      ? raw.messageAttachments.map(normAttachment)
      : [];
  const rawUsage = raw?.usage;
  const usage =
    rawUsage && typeof rawUsage === 'object'
      ? {
          promptTokens: Number(rawUsage.promptTokens ?? rawUsage.prompt_tokens ?? 0),
          completionTokens: Number(rawUsage.completionTokens ?? rawUsage.completion_tokens ?? 0),
          totalTokens: Number(rawUsage.totalTokens ?? rawUsage.total_tokens ?? 0),
          estimated: Boolean(rawUsage.estimated),
        }
      : null;
  const tools = Array.isArray(raw?.tools) ? raw.tools.map(normToolStep) : [];
  return {
    id: str(raw?.id),
    conversationId: str(raw?.conversationId ?? raw?.conversation_id, conversationId),
    role: raw?.role === 'user' ? 'user' : raw?.role === 'system' ? 'system' : 'assistant',
    content: str(raw?.content),
    reasoning: raw?.reasoning == null ? null : str(raw.reasoning),
    status,
    error: raw?.error == null ? null : str(raw.error),
    attachments,
    usage,
    tools,
    createdAt: raw?.createdAt ?? raw?.created_at ?? Date.now(),
    model: raw?.model == null ? null : str(raw.model),
  };
}

function normConversation(raw: any): Conversation {
  return {
    id: str(raw?.id),
    title: str(raw?.title, 'New chat'),
    projectId: raw?.projectId ?? raw?.project_id ?? null,
    createdAt: raw?.createdAt ?? raw?.created_at ?? '',
    updatedAt: raw?.updatedAt ?? raw?.updated_at ?? '',
    messageCount:
      raw?.messageCount != null
        ? Number(raw.messageCount)
        : raw?.message_count != null
          ? Number(raw.message_count)
          : undefined,
    preview:
      typeof raw?.preview === 'string'
        ? raw.preview
        : typeof raw?.lastMessagePreview === 'string'
          ? raw.lastMessagePreview
          : undefined,
  };
}

function normProject(raw: any): Project {
  return {
    id: str(raw?.id),
    name: str(raw?.name, 'Untitled project'),
    description: str(raw?.description),
    instructions: str(raw?.instructions),
    createdAt: raw?.createdAt ?? raw?.created_at ?? '',
    updatedAt: raw?.updatedAt ?? raw?.updated_at ?? '',
    conversationCount:
      raw?.conversationCount != null
        ? Number(raw.conversationCount)
        : raw?.conversation_count != null
          ? Number(raw.conversation_count)
          : undefined,
  };
}

function normMemory(raw: any): Memory {
  return {
    id: str(raw?.id),
    content: str(raw?.content),
    enabled: raw?.enabled === undefined ? true : Boolean(raw.enabled),
    createdAt: raw?.createdAt ?? raw?.created_at ?? '',
    updatedAt: raw?.updatedAt ?? raw?.updated_at ?? '',
  };
}

function normModel(raw: any, fallbackProvider = ''): ModelInfo {
  return {
    id: str(raw?.id ?? raw?.name),
    provider: str(raw?.provider, fallbackProvider),
    name: typeof raw?.name === 'string' ? raw.name : undefined,
    contextLength:
      raw?.contextLength != null
        ? Number(raw.contextLength)
        : raw?.context_length != null
          ? Number(raw.context_length)
          : raw?.context_window != null
            ? Number(raw.context_window)
            : undefined,
    parameterSize: typeof raw?.parameterSize === 'string' ? raw.parameterSize : undefined,
  };
}

function unwrapList<T>(raw: any, key: string, map: (item: any) => T): T[] {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.[key]) ? raw[key] : [];
  return list.map(map);
}

function normSettings(raw: any): Settings {
  const apiKeys = raw?.apiKeys ?? raw?.api_keys ?? {};
  const hasKeysRaw = raw?.hasKeys ?? raw?.has_keys ?? {};
  const hasKeys: Record<string, boolean> = {};
  for (const k of ['openrouter', 'groq', 'gemini', 'custom']) {
    const entry = apiKeys[k];
    hasKeys[k] = entry && typeof entry === 'object' ? Boolean(entry.set) : Boolean(entry ?? hasKeysRaw[k]);
  }
  const reasoning = str(raw?.reasoning, 'off');
  const fallbackRaw = raw?.fallbackProvider ?? raw?.fallback_provider;
  const rawPcMode = raw?.pcAccessMode ?? raw?.pc_access_mode;
  const pcAccessMode: Settings['pcAccessMode'] =
    rawPcMode === 'ask' || rawPcMode === 'full' || rawPcMode === 'off'
      ? rawPcMode
      : Boolean(raw?.pcAccess ?? raw?.pc_access)
        ? 'full'
        : 'off';
  return {
    provider: str(raw?.provider, 'ollama'),
    fallbackProvider: fallbackRaw === undefined || fallbackRaw === null ? 'auto' : str(fallbackRaw),
    model: str(raw?.model),
    ollamaUrl: str(raw?.ollamaUrl ?? raw?.ollama_url, 'http://localhost:11434'),
    customBaseUrl: str(raw?.customBaseUrl ?? raw?.custom_base_url),
    systemPrompt: str(raw?.systemPrompt ?? raw?.system_prompt),
    temperature: typeof raw?.temperature === 'number' ? raw.temperature : Number(raw?.temperature ?? 0.7),
    reasoning: (reasoning === 'low' || reasoning === 'medium' || reasoning === 'high' ? reasoning : 'off') as Settings['reasoning'],
    theme: (raw?.theme === 'dark' || raw?.theme === 'system' ? raw.theme : 'light') as Settings['theme'],
    memoryEnabled: raw?.memoryEnabled === undefined && raw?.memory_enabled === undefined ? true : Boolean(raw?.memoryEnabled ?? raw?.memory_enabled),
    pcAccessMode,
    pcWorkspace: str(raw?.pcWorkspace ?? raw?.pc_workspace),
    hasKeys,
  };
}

/* ---------- status & settings ---------- */

// Tells the Settings page that the local Opus Shell server answers, and where it keeps data.
export async function getAppInfo(): Promise<AppInfo> {
  const raw = await request<any>('/health');
  return {
    ok: Boolean(raw?.ok),
    name: str(raw?.name, 'Opus Shell'),
    version: raw?.version == null ? undefined : str(raw.version),
    apiVersion: typeof raw?.apiVersion === 'number' ? raw.apiVersion : undefined,
    dataDir: raw?.dataDir == null ? undefined : str(raw.dataDir),
    desktop: Boolean(raw?.desktop),
    checkedAt: Date.now(),
  };
}

// The server exposes /api/providers, /api/providers/:id/status and /api/models.
// This builds the combined status the UI shows.
export async function getStatus(): Promise<Status> {
  const [settingsRaw, provRaw] = await Promise.all([request<any>('/settings'), request<any>('/providers')]);
  const settings = normSettings(settingsRaw);
  const active = str(provRaw?.active, settings.provider);
  const infos: any[] = Array.isArray(provRaw?.providers) ? provRaw.providers : [];

  const providers = await Promise.all(
    infos.map(async (p): Promise<ProviderStatus> => {
      const base = {
        id: str(p?.id),
        name: str(p?.name, str(p?.id)),
        configured: Boolean(p?.configured),
        keyRequired: Boolean(p?.needsKey),
        baseUrl: p?.baseUrl == null ? undefined : str(p.baseUrl),
      };
      try {
        const st = await request<any>(`/providers/${encodeURIComponent(base.id)}/status`);
        return {
          ...base,
          connected: Boolean(st?.connected),
          reason: st?.reason == null ? undefined : str(st.reason),
        };
      } catch (e: any) {
        return { ...base, connected: false, reason: e?.message || 'Status check failed.' };
      }
    }),
  );

  const activeStatus = providers.find((p) => p.id === active) ?? null;
  let connected = Boolean(activeStatus?.connected);
  let reason = activeStatus?.reason;
  let models: ModelInfo[] = [];
  let usingFallback = false;
  let fallbackProvider: string | undefined;

  // The selected provider is down. Ask the server which fallback answers: a picked
  // provider, or the best connected free provider when the setting is "auto".
  if (!connected && settings.fallbackProvider) {
    try {
      const raw = await request<any>('/models');
      if (raw?.fallback && raw?.connected) {
        const fbId = str(raw?.provider, settings.fallbackProvider);
        const fbModels = unwrapList(raw?.models, 'models', (m: any) => normModel(m, fbId));
        if (fbModels.length > 0) {
          connected = true;
          models = fbModels;
          usingFallback = true;
          fallbackProvider = fbId;
          const fbName = providers.find((p) => p.id === fbId)?.name || fbId;
          reason = str(raw?.reason) || `${activeStatus?.name || active} did not answer. Using ${fbName} as the fallback.`;
        }
      }
    } catch {
      /* fallback did not answer either */
    }
  }

  if (connected && models.length === 0) {
    try {
      const raw = await request<any>('/models');
      models = unwrapList(raw?.models, 'models', (m: any) => normModel(m, active));
      if (raw?.connected === false || models.length === 0) {
        connected = false;
        reason = raw?.reason ?? (models.length === 0 ? 'The provider did not list any models.' : reason);
      }
    } catch (e: any) {
      connected = false;
      reason = e?.message || 'Could not list models.';
    }
  }

  return { provider: active, usingFallback, fallbackProvider, model: settings.model, connected, reason, models, providers };
}

export async function getModels(provider?: string): Promise<{ models: ModelInfo[]; providers: ProviderStatus[]; connected: boolean; reason?: string }> {
  const raw = await request<any>('/models' + (provider ? `?provider=${encodeURIComponent(provider)}` : ''));
  const pid = str(raw?.provider, provider ?? '');
  return {
    models: unwrapList(raw?.models, 'models', (m: any) => normModel(m, pid)),
    providers: [],
    connected: raw?.connected === undefined ? true : Boolean(raw.connected),
    reason: raw?.reason == null ? undefined : str(raw.reason),
  };
}

export async function getUsage(): Promise<UsageSummary> {
  const raw = await request<any>('/usage');
  return {
    requests: Number(raw?.requests ?? 0),
    promptTokens: Number(raw?.promptTokens ?? raw?.prompt_tokens ?? 0),
    completionTokens: Number(raw?.completionTokens ?? raw?.completion_tokens ?? 0),
    totalTokens: Number(raw?.totalTokens ?? raw?.total_tokens ?? 0),
    estimatedRequests: Number(raw?.estimatedRequests ?? raw?.estimated_requests ?? 0),
  };
}

export async function getSettings(): Promise<Settings> {
  return normSettings(await request<any>('/settings'));
}

export async function updateSettings(
  patch: SettingsPatch,
  keys?: Partial<Record<'openrouter' | 'groq' | 'gemini' | 'custom', string | null>>,
): Promise<Settings> {
  const body: any = { ...patch };
  if (keys && Object.keys(keys).length) {
    // The server takes apiKeys as strings; an empty string clears a stored key.
    const apiKeys: Record<string, string> = {};
    for (const [k, v] of Object.entries(keys)) apiKeys[k] = v == null ? '' : v;
    body.apiKeys = apiKeys;
  }
  const raw = await request<any>('/settings', { method: 'PUT', body: JSON.stringify(body) });
  return raw?.settings ? normSettings(raw.settings) : normSettings(raw);
}

/* ---------- conversations ---------- */

export async function listConversations(): Promise<Conversation[]> {
  return unwrapList(await request<any>('/conversations'), 'conversations', normConversation);
}

export async function createConversation(input: { projectId?: string | null; title?: string } = {}): Promise<Conversation> {
  const raw = await request<any>('/conversations', { method: 'POST', body: JSON.stringify(input) });
  return normConversation(raw?.conversation ?? raw);
}

export async function getConversation(id: string): Promise<ConversationDetail> {
  const raw = await request<any>(`/conversations/${encodeURIComponent(id)}`);
  const conversation = normConversation(raw?.conversation ?? raw);
  const messages = unwrapList(raw?.messages, 'messages', (m: any) => normMessage(m, conversation.id));
  return { conversation, messages };
}

export async function updateConversation(id: string, patch: { title?: string; projectId?: string | null }): Promise<Conversation> {
  const raw = await request<any>(`/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
  return normConversation(raw?.conversation ?? raw);
}

export async function deleteConversation(id: string): Promise<void> {
  await request<any>(`/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/* ---------- streaming ---------- */

export interface StreamHandlers {
  onMeta?: (data: { userMessageId?: string; assistantMessageId?: string; userMessage?: Message; assistantMessage?: Message; conversation?: Conversation }) => void;
  onDelta?: (text: string) => void;
  onReasoning?: (text: string) => void;
  onTool?: (step: ToolStep) => void;
  onApproval?: (data: { id: string; name: string; args: string }) => void;
  onDone?: (data: { message?: Message; conversation?: Conversation }) => void;
  onError?: (message: string) => void;
}

function dispatchEvent(eventName: string, data: any, handlers: StreamHandlers): void {
  const type: string = (data && typeof data.type === 'string' && data.type) || eventName || 'message';
  if (type === 'meta') {
    const userMessage = data.userMessage ? normMessage(data.userMessage) : data.userMessageId ? undefined : undefined;
    handlers.onMeta?.({
      userMessageId: data.userMessageId ?? data.user_message_id ?? data.userMessage?.id,
      assistantMessageId: data.assistantMessageId ?? data.assistant_message_id ?? data.assistantMessage?.id,
      userMessage,
      assistantMessage: data.assistantMessage ? normMessage(data.assistantMessage) : undefined,
      conversation: data.conversation ? normConversation(data.conversation) : undefined,
    });
    return;
  }
  if (type === 'delta' || type === 'text' || type === 'token') {
    const text = typeof data === 'string' ? data : str(data.text ?? data.content ?? data.delta ?? '');
    if (text) handlers.onDelta?.(text);
    return;
  }
  if (type === 'reasoning' || type === 'thinking') {
    const text = typeof data === 'string' ? data : str(data.text ?? data.content ?? data.delta ?? '');
    if (text) handlers.onReasoning?.(text);
    return;
  }
  if (type === 'tool') {
    handlers.onTool?.(normToolStep(data));
    return;
  }
  if (type === 'approval') {
    handlers.onApproval?.({
      id: str(data.id),
      name: str(data.name, 'tool'),
      args: str(data.args ?? data.arguments),
    });
    return;
  }
  if (type === 'done' || type === 'complete') {
    handlers.onDone?.({
      message: data.message ? normMessage(data.message) : undefined,
      conversation: data.conversation ? normConversation(data.conversation) : undefined,
    });
    return;
  }
  if (type === 'error') {
    const msg =
      typeof data === 'string'
        ? data
        : str(data.message ?? data.error?.message ?? data.error ?? data.detail, 'The AI provider returned an error.');
    handlers.onError?.(msg);
    return;
  }
  // Unknown event types are ignored on purpose.
}

async function streamRequest(path: string, body: unknown, handlers: StreamHandlers, signal: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch(serverBase + API + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body ?? {}),
      signal,
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(unreachableMessage(), 0);
  }
  if (!res.ok) {
    throw new ApiError(await errorMessage(res), res.status);
  }
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json') || !res.body) {
    // Provider refused before streaming started, or plain JSON reply.
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* ignore */
    }
    if (data && (data.type === 'error' || data.error)) {
      const msg = str(data.message ?? data.error?.message ?? data.error ?? data.detail, 'The AI provider returned an error.');
      handlers.onError?.(msg);
      return;
    }
    if (data && (data.type === 'done' || data.message || data.content !== undefined)) {
      dispatchEvent('done', data, handlers);
      return;
    }
    throw new ApiError(text ? text.slice(0, 300) : 'The server sent an empty response.', res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const processBlock = (block: string) => {
    let eventName = '';
    const dataLines: string[] = [];
    for (const rawLine of block.split(/\r?\n/)) {
      if (!rawLine || rawLine.startsWith(':')) continue;
      if (rawLine.startsWith('event:')) {
        eventName = rawLine.slice(6).trim();
      } else if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice(5).replace(/^ /, ''));
      }
    }
    if (!dataLines.length) return;
    const joined = dataLines.join('\n');
    if (joined === '[DONE]') return;
    let data: any;
    try {
      data = JSON.parse(joined);
    } catch {
      data = joined;
    }
    dispatchEvent(eventName, data, handlers);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let match: RegExpExecArray | null;
      const sep = /\r?\n\r?\n/;
      while ((match = sep.exec(buffer))) {
        const block = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        processBlock(block);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) processBlock(buffer);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}

export async function sendMessage(
  conversationId: string,
  input: { content: string; attachmentIds: string[] },
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  await streamRequest(`/conversations/${encodeURIComponent(conversationId)}/messages`, input, handlers, signal);
}

export async function regenerate(
  conversationId: string,
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  await streamRequest(`/conversations/${encodeURIComponent(conversationId)}/regenerate`, {}, handlers, signal);
}

/* ---------- attachments ---------- */

// Ask mode: answer one waiting PC action (approve or deny it).
export async function respondApproval(id: string, approved: boolean): Promise<void> {
  await request<any>(`/approvals/${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({ approved }),
  });
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export async function uploadAttachment(file: File): Promise<Attachment> {
  const dataUrl = await readAsDataUrl(file);
  const comma = dataUrl.indexOf(',');
  const dataBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
  const raw = await request<any>('/attachments', {
    method: 'POST',
    body: JSON.stringify({
      filename: file.name,
      mime: file.type || 'application/octet-stream',
      dataBase64,
    }),
  });
  return normAttachment(raw?.attachment ?? raw);
}

export function attachmentUrl(id: string): string {
  return `${serverBase}${API}/attachments/${encodeURIComponent(id)}`;
}

/* ---------- projects ---------- */

export async function listProjects(): Promise<Project[]> {
  return unwrapList(await request<any>('/projects'), 'projects', normProject);
}

export async function createProject(input: { name: string; description?: string; instructions?: string }): Promise<Project> {
  const raw = await request<any>('/projects', { method: 'POST', body: JSON.stringify(input) });
  return normProject(raw?.project ?? raw);
}

export async function updateProject(id: string, patch: { name?: string; description?: string; instructions?: string }): Promise<Project> {
  const raw = await request<any>(`/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
  return normProject(raw?.project ?? raw);
}

export async function deleteProject(id: string): Promise<void> {
  await request<any>(`/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/* ---------- memories ---------- */

export async function listMemories(): Promise<Memory[]> {
  return unwrapList(await request<any>('/memories'), 'memories', normMemory);
}

export async function createMemory(content: string): Promise<Memory> {
  const raw = await request<any>('/memories', { method: 'POST', body: JSON.stringify({ content }) });
  return normMemory(raw?.memory ?? raw);
}

export async function updateMemory(id: string, patch: { content?: string; enabled?: boolean }): Promise<Memory> {
  const raw = await request<any>(`/memories/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
  return normMemory(raw?.memory ?? raw);
}

export async function deleteMemory(id: string): Promise<void> {
  await request<any>(`/memories/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
