import type {
  AttachmentMeta,
  ConversationRecord,
  MemoryRecord,
  MessageRecord,
  MessageRole,
  MessageStatus,
  ProjectRecord,
  StoredSettings,
  TokenUsage,
  ToolStep,
  UsageSummary,
} from './types';
import { DEFAULT_SETTINGS } from './providers';
import { StoreBase } from './store-base';
import type { Row } from './store-base';

export class Store extends StoreBase {
  // ---------------------------------------------------------------- settings
  getStoredSettings(): StoredSettings {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'app'").get() as { value: string } | undefined;
    let parsed: Partial<StoredSettings> = {};
    if (row) {
      try {
        parsed = JSON.parse(row.value) as Partial<StoredSettings>;
      } catch {
        parsed = {};
      }
    }
    const merged: StoredSettings = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      apiKeys: { ...DEFAULT_SETTINGS.apiKeys, ...(parsed.apiKeys ?? {}) },
    };
    // Older databases stored a true/false switch. Keep it working: true meant full access.
    const rawMode = (parsed as { pcAccessMode?: unknown; pcAccess?: unknown }).pcAccessMode;
    if (rawMode !== 'off' && rawMode !== 'ask' && rawMode !== 'full') {
      merged.pcAccessMode = (parsed as { pcAccess?: unknown }).pcAccess ? 'full' : 'off';
    }
    return merged;
  }

  saveSettings(settings: StoredSettings): void {
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES ('app', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(settings));
  }

  // ----------------------------------------------------------- conversations
  private conversationFromRow(row: Row): ConversationRecord {
    return {
      id: row.id,
      title: row.title,
      projectId: row.project_id ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...(row.message_count !== undefined ? { messageCount: Number(row.message_count) } : {}),
      ...(row.last_content !== undefined
        ? { lastMessagePreview: row.last_content ? String(row.last_content).replace(/\s+/g, ' ').trim().slice(0, 140) : null }
        : {}),
    };
  }

  listConversations(projectId?: string | null): ConversationRecord[] {
    const baseSelect = `
      SELECT c.*,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
        (SELECT m.content FROM messages m WHERE m.conversation_id = c.id ORDER BY m.rowid DESC LIMIT 1) AS last_content
      FROM conversations c`;
    const rows =
      projectId === undefined
        ? (this.db.prepare(`${baseSelect} ORDER BY c.updated_at DESC`).all() as Row[])
        : projectId === null
          ? (this.db.prepare(`${baseSelect} WHERE c.project_id IS NULL ORDER BY c.updated_at DESC`).all() as Row[])
          : (this.db.prepare(`${baseSelect} WHERE c.project_id = ? ORDER BY c.updated_at DESC`).all(projectId) as Row[]);
    return rows.map((r) => this.conversationFromRow(r));
  }

  getConversation(id: string): ConversationRecord | null {
    const row = this.db
      .prepare(
        `SELECT c.*,
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
         FROM conversations c WHERE c.id = ?`,
      )
      .get(id) as Row | undefined;
    return row ? this.conversationFromRow(row) : null;
  }

  createConversation(input: { title?: string; projectId?: string | null } = {}): ConversationRecord {
    const id = crypto.randomUUID();
    const now = Date.now();
    const title = (input.title ?? '').trim().slice(0, 160) || 'New chat';
    let projectId: string | null = null;
    if (input.projectId) {
      const project = this.getProject(input.projectId);
      if (!project) throw new Error('PROJECT_NOT_FOUND');
      projectId = project.id;
    }
    this.db
      .prepare('INSERT INTO conversations (id, title, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, title, projectId, now, now);
    return this.getConversation(id) as ConversationRecord;
  }

  updateConversation(id: string, patch: { title?: string; projectId?: string | null }): ConversationRecord | null {
    const current = this.getConversation(id);
    if (!current) return null;
    let title = current.title;
    let projectId = current.projectId;
    if (patch.title !== undefined) {
      title = String(patch.title).trim().slice(0, 160) || 'New chat';
    }
    if (patch.projectId !== undefined) {
      if (patch.projectId === null || patch.projectId === '') {
        projectId = null;
      } else {
        const project = this.getProject(patch.projectId);
        if (!project) throw new Error('PROJECT_NOT_FOUND');
        projectId = project.id;
      }
    }
    const now = Date.now();
    this.db
      .prepare('UPDATE conversations SET title = ?, project_id = ?, updated_at = ? WHERE id = ?')
      .run(title, projectId, now, id);
    return this.getConversation(id);
  }

  deleteConversation(id: string): boolean {
    const attachments = this.db.prepare('SELECT id FROM attachments WHERE conversation_id = ?').all(id) as Row[];
    for (const a of attachments) this.deleteAttachment(a.id);
    const result = this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  touchConversation(id: string, ts = Date.now()): void {
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(ts, id);
  }

  // ---------------------------------------------------------------- messages
  private messageFromRow(row: Row): MessageRecord {
    let attachmentIds: string[] = [];
    try {
      const parsed = JSON.parse(row.attachments || '[]');
      if (Array.isArray(parsed)) attachmentIds = parsed.filter((x) => typeof x === 'string');
    } catch {
      attachmentIds = [];
    }
    let tools: ToolStep[] = [];
    try {
      const parsed = JSON.parse(row.tools || '[]');
      if (Array.isArray(parsed)) tools = parsed;
    } catch {
      tools = [];
    }
    return {
      id: row.id,
      conversationId: row.conversation_id,
      role: row.role as MessageRole,
      content: row.content ?? '',
      reasoning: row.reasoning ?? '',
      status: row.status as MessageStatus,
      error: row.error ?? null,
      model: row.model ?? null,
      provider: (row.provider as MessageRecord['provider']) ?? null,
      attachments: this.getAttachmentMetas(attachmentIds),
      usage: {
        promptTokens: Number(row.prompt_tokens ?? 0),
        completionTokens: Number(row.completion_tokens ?? 0),
        totalTokens: Number(row.total_tokens ?? 0),
        estimated: Number(row.usage_estimated ?? 0) === 1,
      },
      tools,
      createdAt: Number(row.created_at),
    };
  }

  listMessages(conversationId: string): MessageRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY rowid ASC')
      .all(conversationId) as Row[];
    return rows.map((r) => this.messageFromRow(r));
  }

  getMessage(id: string): MessageRecord | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    return row ? this.messageFromRow(row) : null;
  }

  addMessage(
    conversationId: string,
    input: {
      role: MessageRole;
      content?: string;
      reasoning?: string;
      status?: MessageStatus;
      error?: string | null;
      model?: string | null;
      provider?: MessageRecord['provider'];
      attachmentIds?: string[];
    },
  ): MessageRecord {
    const id = crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, role, content, reasoning, status, error, model, provider, attachments, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        conversationId,
        input.role,
        input.content ?? '',
        input.reasoning ?? '',
        input.status ?? 'complete',
        input.error ?? null,
        input.model ?? null,
        input.provider ?? null,
        JSON.stringify(input.attachmentIds ?? []),
        now,
      );
    // Link new attachments to this conversation so they are cleaned up with it.
    for (const aid of input.attachmentIds ?? []) {
      this.db.prepare('UPDATE attachments SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL').run(conversationId, aid);
    }
    this.touchConversation(conversationId, now);
    return this.getMessage(id) as MessageRecord;
  }

  updateMessage(
    id: string,
    patch: {
      content?: string;
      reasoning?: string;
      status?: MessageStatus;
      error?: string | null;
      model?: string | null;
      provider?: MessageRecord['provider'];
      usage?: TokenUsage | null;
      tools?: ToolStep[];
    },
  ): MessageRecord | null {
    const current = this.getMessage(id);
    if (!current) return null;
    const next = {
      content: patch.content ?? current.content,
      reasoning: patch.reasoning ?? current.reasoning,
      status: patch.status ?? current.status,
      error: patch.error === undefined ? current.error : patch.error,
      model: patch.model === undefined ? current.model : patch.model,
      provider: patch.provider === undefined ? current.provider : patch.provider,
      usage: patch.usage === undefined ? current.usage : patch.usage,
      tools: patch.tools === undefined ? (current.tools ?? []) : patch.tools,
    };
    this.db
      .prepare('UPDATE messages SET content = ?, reasoning = ?, status = ?, error = ?, model = ?, provider = ?, prompt_tokens = ?, completion_tokens = ?, total_tokens = ?, usage_estimated = ?, tools = ? WHERE id = ?')
      .run(
        next.content,
        next.reasoning,
        next.status,
        next.error,
        next.model,
        next.provider,
        next.usage?.promptTokens ?? 0,
        next.usage?.completionTokens ?? 0,
        next.usage?.totalTokens ?? 0,
        next.usage?.estimated ? 1 : 0,
        JSON.stringify(next.tools ?? []),
        id,
      );
    return this.getMessage(id);
  }

  deleteMessagesAfter(conversationId: string, messageId: string): number {
    const row = this.db.prepare('SELECT rowid AS rid FROM messages WHERE id = ? AND conversation_id = ?').get(messageId, conversationId) as
      | Row
      | undefined;
    if (!row) return 0;
    const result = this.db
      .prepare('DELETE FROM messages WHERE conversation_id = ? AND rowid > ?')
      .run(conversationId, row.rid as number);
    return Number(result.changes);
  }

  deleteMessage(id: string): boolean {
    const result = this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  /** Mark rows left in "streaming" state by a previous process as interrupted. */
  markStaleStreaming(): number {
    const result = this.db
      .prepare("UPDATE messages SET status = 'error', error = 'The server restarted while this reply was streaming.' WHERE status = 'streaming'")
      .run();
    return Number(result.changes);
  }

  getUsageSummary(): UsageSummary {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS requests, COALESCE(SUM(prompt_tokens), 0) AS promptTokens, COALESCE(SUM(completion_tokens), 0) AS completionTokens, COALESCE(SUM(total_tokens), 0) AS totalTokens, COALESCE(SUM(usage_estimated), 0) AS estimatedRequests FROM messages WHERE role = 'assistant'",
      )
      .get() as Row | undefined;
    return {
      requests: Number(row?.requests ?? 0),
      promptTokens: Number(row?.promptTokens ?? 0),
      completionTokens: Number(row?.completionTokens ?? 0),
      totalTokens: Number(row?.totalTokens ?? 0),
      estimatedRequests: Number(row?.estimatedRequests ?? 0),
    };
  }

  // ---------------------------------------------------------------- projects
  private projectFromRow(row: Row): ProjectRecord {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? '',
      instructions: row.instructions ?? '',
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      ...(row.conversation_count !== undefined ? { conversationCount: Number(row.conversation_count) } : {}),
    };
  }

  listProjects(): ProjectRecord[] {
    const rows = this.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id) AS conversation_count
         FROM projects p ORDER BY p.updated_at DESC`,
      )
      .all() as Row[];
    return rows.map((r) => this.projectFromRow(r));
  }

  getProject(id: string): ProjectRecord | null {
    const row = this.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id) AS conversation_count
         FROM projects p WHERE p.id = ?`,
      )
      .get(id) as Row | undefined;
    return row ? this.projectFromRow(row) : null;
  }

  createProject(input: { name: string; description?: string; instructions?: string }): ProjectRecord {
    const id = crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare('INSERT INTO projects (id, name, description, instructions, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, input.name.trim().slice(0, 120), (input.description ?? '').trim().slice(0, 2000), (input.instructions ?? '').trim().slice(0, 20000), now, now);
    return this.getProject(id) as ProjectRecord;
  }

  updateProject(id: string, patch: { name?: string; description?: string; instructions?: string }): ProjectRecord | null {
    const current = this.getProject(id);
    if (!current) return null;
    const name = patch.name !== undefined ? String(patch.name).trim().slice(0, 120) || current.name : current.name;
    const description = patch.description !== undefined ? String(patch.description).trim().slice(0, 2000) : current.description;
    const instructions = patch.instructions !== undefined ? String(patch.instructions).trim().slice(0, 20000) : current.instructions;
    this.db
      .prepare('UPDATE projects SET name = ?, description = ?, instructions = ?, updated_at = ? WHERE id = ?')
      .run(name, description, instructions, Date.now(), id);
    return this.getProject(id);
  }

  deleteProject(id: string): boolean {
    const result = this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  // ---------------------------------------------------------------- memories
  private memoryFromRow(row: Row): MemoryRecord {
    return {
      id: row.id,
      content: row.content,
      enabled: Boolean(row.enabled),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  listMemories(onlyEnabled = false): MemoryRecord[] {
    const rows = (
      onlyEnabled
        ? this.db.prepare('SELECT * FROM memories WHERE enabled = 1 ORDER BY created_at ASC').all()
        : this.db.prepare('SELECT * FROM memories ORDER BY created_at ASC').all()
    ) as Row[];
    return rows.map((r) => this.memoryFromRow(r));
  }

  getMemory(id: string): MemoryRecord | null {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Row | undefined;
    return row ? this.memoryFromRow(row) : null;
  }

  createMemory(content: string): MemoryRecord {
    const id = crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare('INSERT INTO memories (id, content, enabled, created_at, updated_at) VALUES (?, ?, 1, ?, ?)')
      .run(id, content.trim().slice(0, 2000), now, now);
    return this.getMemory(id) as MemoryRecord;
  }

  updateMemory(id: string, patch: { content?: string; enabled?: boolean }): MemoryRecord | null {
    const current = this.getMemory(id);
    if (!current) return null;
    const content = patch.content !== undefined ? String(patch.content).trim().slice(0, 2000) || current.content : current.content;
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled;
    this.db.prepare('UPDATE memories SET content = ?, enabled = ?, updated_at = ? WHERE id = ?').run(content, enabled ? 1 : 0, Date.now(), id);
    return this.getMemory(id);
  }

  deleteMemory(id: string): boolean {
    const result = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

}
