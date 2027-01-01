import type {
  StoredSettings,
  TokenUsage,
  ToolStep,
} from './types';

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
  /** PC tools: when set, the model may call list_files, read_file, write_file and run_command. */
  toolLoop?: {
    workspace: string;
    onTool: (step: ToolStep) => void;
    /** When set, every tool call waits for the user's answer before it runs. */
    requireApproval?: (name: string, rawArgs: string) => Promise<boolean>;
    maxSteps?: number;
  };
}

export interface StreamChatResult {
  text: string;
  reasoning: string;
  usage?: TokenUsage;
  tools?: ToolStep[];
}

export function attachmentTextBlock(a: ChatAttachment): string {
  const bytes = a.size ?? 0;
  if (a.kind === 'text') {
    return `[Attached file: ${a.filename} (${a.mime})]\n\`\`\`\n${a.text ?? ''}\n\`\`\``;
  }
  if (a.kind === 'binary') {
    return `[Attached file: ${a.filename} (${a.mime}, ${bytes} bytes). This is a binary file and its content is not included.]`;
  }
  return `[Attached image: ${a.filename}]`;
}

export function turnText(turn: ChatTurn): string {
  const extra = (turn.attachments ?? []).filter((a) => a.kind !== 'image').map(attachmentTextBlock);
  return [turn.content, ...extra].filter((s) => s && s.trim().length > 0).join('\n\n');
}

export async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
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

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && (err.name === 'AbortError' || err.message === 'This operation was aborted'))
  );
}

export function isAborted(err: unknown): boolean {
  return isAbortError(err);
}
