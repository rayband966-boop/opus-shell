export type ProviderId = 'ollama' | 'openrouter' | 'groq' | 'gemini' | 'custom';
export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high';
export type ThemeSetting = 'light' | 'dark' | 'system';
export type MessageRole = 'user' | 'assistant';
export type MessageStatus = 'complete' | 'streaming' | 'error' | 'stopped';
export type AttachmentKind = 'text' | 'image' | 'binary';
export type KeyProviderId = 'openrouter' | 'groq' | 'gemini' | 'custom';

export interface AttachmentMeta {
  id: string;
  filename: string;
  mime: string;
  size: number;
  kind: AttachmentKind;
  preview?: string;
  createdAt: number;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** True when the provider did not report usage and the count is an estimate. */
  estimated?: boolean;
}

export interface ToolStep {
  name: string;
  args: string;
  ok: boolean;
  output: string;
  durationMs?: number;
}

export interface UsageSummary {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedRequests: number;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  reasoning: string;
  status: MessageStatus;
  error: string | null;
  model: string | null;
  provider: ProviderId | null;
  attachments: AttachmentMeta[];
  usage: TokenUsage | null;
  tools: ToolStep[];
  createdAt: number;
}

export interface ConversationRecord {
  id: string;
  title: string;
  projectId: string | null;
  createdAt: number;
  updatedAt: number;
  messageCount?: number;
  lastMessagePreview?: string | null;
}

export interface ProjectRecord {
  id: string;
  name: string;
  description: string;
  instructions: string;
  createdAt: number;
  updatedAt: number;
  conversationCount?: number;
}

export interface MemoryRecord {
  id: string;
  content: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export type PcAccessMode = 'off' | 'ask' | 'full';

export interface StoredSettings {
  provider: ProviderId;
  /**
   * Provider used when the selected provider does not answer or rate-limits (HTTP 429).
   * 'auto' tries the other connected free providers (OpenRouter, Groq, Gemini).
   * Empty string turns the fallback off.
   */
  fallbackProvider: ProviderId | 'auto' | '';
  model: string;
  ollamaUrl: string;
  customBaseUrl: string;
  apiKeys: Record<KeyProviderId, string>;
  systemPrompt: string;
  temperature: number;
  reasoning: ReasoningEffort;
  theme: ThemeSetting;
  memoryEnabled: boolean;
  /**
   * PC access mode for every AI model:
   *   'off'  - no PC tools.
   *   'ask'  - the app asks the user before every single PC action.
   *   'full' - the AI runs PC actions without asking.
   * Off by default.
   */
  pcAccessMode: PcAccessMode;
  /** Folder on the server computer that PC tools may use. */
  pcWorkspace: string;
}

export interface PublicApiKeyState {
  set: boolean;
  source: 'settings' | 'env' | null;
  hint: string | null;
}

export interface PublicSettings extends Omit<StoredSettings, 'apiKeys'> {
  apiKeys: Record<KeyProviderId, PublicApiKeyState>;
  /** True when pcAccessMode is 'ask' or 'full' (kept for older clients). */
  pcAccess: boolean;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: ProviderId;
  description?: string;
  contextLength?: number;
  local?: boolean;
  free?: boolean;
}

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  kind: 'local' | 'free-key' | 'custom';
  description: string;
  needsKey: boolean;
  free: boolean;
  defaultBaseUrl: string;
  docsUrl?: string;
  baseUrl: string;
  hasKey: boolean;
  configured: boolean;
}

export interface ProviderStatus {
  provider: ProviderId;
  connected: boolean;
  reason: string;
  baseUrl: string;
  modelCount?: number;
  latencyMs?: number;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}
