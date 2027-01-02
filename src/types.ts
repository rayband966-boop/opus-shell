export type Role = 'user' | 'assistant' | 'system';
export type MessageStatus = 'complete' | 'streaming' | 'error' | 'stopped';
export type ThemeChoice = 'light' | 'dark' | 'system';
export type ReasoningLevel = 'off' | 'low' | 'medium' | 'high';
export type PcAccessMode = 'off' | 'ask' | 'full';

export interface ApprovalRequest {
  id: string;
  name: string;
  args: string;
  status: 'pending' | 'approved' | 'denied';
}

export type AttachmentKind = 'text' | 'image' | 'file';

export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: AttachmentKind;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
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

export interface Message {
  id: string;
  conversationId: string;
  role: Role;
  content: string;
  reasoning?: string | null;
  status?: MessageStatus | string;
  error?: string | null;
  attachments?: Attachment[];
  usage?: TokenUsage | null;
  tools?: ToolStep[];
  /** PC actions that wait for the user's yes or no (ask mode). Local only. */
  approvals?: ApprovalRequest[];
  createdAt: number | string;
  model?: string | null;
  /** Local only: the send failed before the server saved the user message. */
  unsaved?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  projectId: string | null;
  createdAt: number | string;
  updatedAt: number | string;
  messageCount?: number;
  preview?: string;
}

export interface ConversationDetail {
  conversation: Conversation;
  messages: Message[];
}

export interface Project {
  id: string;
  name: string;
  description: string;
  instructions: string;
  createdAt: number | string;
  updatedAt: number | string;
  conversationCount?: number;
}

export interface Memory {
  id: string;
  content: string;
  enabled: boolean;
  createdAt: number | string;
  updatedAt: number | string;
}

export interface ModelInfo {
  id: string;
  provider: string;
  name?: string;
  contextLength?: number;
  parameterSize?: string;
}

export interface ProviderStatus {
  id: string;
  name: string;
  connected: boolean;
  configured: boolean;
  keyRequired: boolean;
  reason?: string;
  baseUrl?: string;
}

export interface AppInfo {
  ok: boolean;
  name: string;
  version?: string;
  apiVersion?: number;
  dataDir?: string;
  desktop: boolean;
  checkedAt: number;
}

/** Desktop app bridge (preload script). Missing in a normal browser. */
export interface DesktopServerConfig {
  remoteUrl: string;
  localUrl: string;
}

export interface DesktopServerSetResult {
  ok: boolean;
  error?: string;
  remoteUrl?: string;
}

export interface DesktopServerTestResult {
  ok: boolean;
  message: string;
}

/** Result of the desktop-only "Sign in with OpenRouter" flow. The key stays in the main process. */
export interface DesktopLoginResult {
  ok: boolean;
  cancelled?: boolean;
  message?: string;
}

export interface OpusDesktopBridge {
  getServerConfig: () => Promise<DesktopServerConfig>;
  setRemoteServer: (url: string | null) => Promise<DesktopServerSetResult>;
  testRemoteServer: (url: string) => Promise<DesktopServerTestResult>;
  openRouterLogin: () => Promise<DesktopLoginResult>;
  // Optional: keep the app alive in the background while a reply streams.
  beginBackground?: () => void;
  endBackground?: () => void;
}

export interface Status {
  provider: string;
  model: string;
  connected: boolean;
  reason?: string;
  models: ModelInfo[];
  providers: ProviderStatus[];
  /** True when the selected provider is down and the fallback provider answers. */
  usingFallback?: boolean;
  fallbackProvider?: string;
}

export interface Settings {
  provider: string;
  fallbackProvider: string;
  model: string;
  ollamaUrl: string;
  customBaseUrl: string;
  systemPrompt: string;
  temperature: number;
  reasoning: ReasoningLevel;
  theme: ThemeChoice;
  memoryEnabled: boolean;
  pcAccessMode: PcAccessMode;
  pcWorkspace: string;
  hasKeys: Record<string, boolean>;
}

export interface SettingsPatch {
  provider?: string;
  fallbackProvider?: string;
  model?: string;
  ollamaUrl?: string;
  customBaseUrl?: string;
  systemPrompt?: string;
  temperature?: number;
  reasoning?: ReasoningLevel;
  theme?: ThemeChoice;
  memoryEnabled?: boolean;
  pcAccessMode?: PcAccessMode;
  pcWorkspace?: string;
}

export type KeyName = 'openrouter' | 'groq' | 'gemini' | 'custom';

export interface ProviderMeta {
  id: string;
  name: string;
  tagline: string;
  keyName?: KeyName;
  keyLabel?: string;
  keyPlaceholder?: string;
  keyUrl?: string;
  free: boolean;
  local: boolean;
}
