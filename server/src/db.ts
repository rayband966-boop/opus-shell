import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AttachmentKind,
  AttachmentMeta,
  ConversationRecord,
  MemoryRecord,
  MessageRecord,
  MessageRole,
  MessageStatus,
  ProjectRecord,
  StoredSettings,
} from './types';
import { DEFAULT_SETTINGS } from './providers';

type Row = Record<string, any>;

const MAX_TEXT_CHARS = 200_000;

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'log', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'rb', 'php',
  'css', 'scss', 'less', 'html', 'htm', 'svg', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'sql', 'lua', 'r', 'swift', 'dart',
  'gradle', 'properties', 'gitignore', 'env.example', 'dockerfile', 'makefile',
]);

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp']);

export function classifyAttachment(filename: string, mime: string): AttachmentKind {
  const m = (mime || '').toLowerCase();
  const ext = path.extname(filename).toLowerCase().replace(/^\./, '');
  if (IMAGE_MIMES.has(m)) return 'image';
  if (m.startsWith('text/') || /json|xml|yaml|javascript|typescript|x-sh|x-python|sql|csv|x-latex/.test(m)) {
    if (m === 'text/csv' || m.startsWith('text/') || /json|xml|yaml|javascript|typescript|x-sh/.test(m)) return 'text';
  }
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  if (!m && ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) return 'image';
  return 'binary';
}

function baseName(name: string): string {
  const cleaned = (name || 'file').replace(/\\/g, '/').split('/').pop() || 'file';
  return cleaned.replace(/[\u0000-\u001f]/g, '').slice(0, 180) || 'file';
}

export class Store {
  db: DatabaseSync;
  uploadDir: string;

  constructor(dbFile: string, uploadDir: string) {
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    fs.mkdirSync(uploadDir, { recursive: true });
    this.uploadDir = uploadDir;
    this.db = new DatabaseSync(dbFile);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        reasoning TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'complete',
        error TEXT,
        model TEXT,
        provider TEXT,
        attachments TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        kind TEXT NOT NULL,
        text_content TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id);
    `);
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }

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
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      apiKeys: { ...DEFAULT_SETTINGS.apiKeys, ...(parsed.apiKeys ?? {}) },
    };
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
  private getAttachmentMetas(ids: string[]): AttachmentMeta[] {
    const out: AttachmentMeta[] = [];
    const stmt = this.db.prepare('SELECT id, filename, mime, size, kind, text_content, created_at FROM attachments WHERE id = ?');
    for (const id of ids) {
      const row = stmt.get(id) as Row | undefined;
      if (row) out.push(this.metaFromRow(row));
    }
    return out;
  }

  private metaFromRow(row: Row): AttachmentMeta {
    const kind = row.kind as AttachmentKind;
    const meta: AttachmentMeta = {
      id: row.id,
      filename: row.filename,
      mime: row.mime,
      size: Number(row.size),
      kind,
      createdAt: Number(row.created_at),
    };
    if (kind === 'text' && typeof row.text_content === 'string') {
      meta.preview = row.text_content.slice(0, 120);
    }
    return meta;
  }

  private messageFromRow(row: Row): MessageRecord {
    let attachmentIds: string[] = [];
    try {
      const parsed = JSON.parse(row.attachments || '[]');
      if (Array.isArray(parsed)) attachmentIds = parsed.filter((x) => typeof x === 'string');
    } catch {
      attachmentIds = [];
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
    };
    this.db
      .prepare('UPDATE messages SET content = ?, reasoning = ?, status = ?, error = ?, model = ?, provider = ? WHERE id = ?')
      .run(next.content, next.reasoning, next.status, next.error, next.model, next.provider, id);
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

  // ------------------------------------------------------------- attachments
  createAttachment(input: {
    filename: string;
    mime?: string;
    buffer: Buffer;
    conversationId?: string | null;
  }): AttachmentMeta {
    const id = crypto.randomUUID();
    const filename = baseName(input.filename);
    const mime = (input.mime || '').trim().slice(0, 120) || guessMime(filename);
    const kind = classifyAttachment(filename, mime);
    let textContent: string | null = null;
    if (kind === 'text') {
      textContent = input.buffer.toString('utf8').slice(0, MAX_TEXT_CHARS);
    }
    const now = Date.now();
    fs.writeFileSync(path.join(this.uploadDir, id), input.buffer);
    this.db
      .prepare(
        'INSERT INTO attachments (id, conversation_id, filename, mime, size, kind, text_content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, input.conversationId ?? null, filename, mime, input.buffer.length, kind, textContent, now);
    return this.getAttachmentMeta(id) as AttachmentMeta;
  }

  getAttachmentMeta(id: string): AttachmentMeta | null {
    const row = this.db
      .prepare('SELECT id, filename, mime, size, kind, text_content, created_at FROM attachments WHERE id = ?')
      .get(id) as Row | undefined;
    return row ? this.metaFromRow(row) : null;
  }

  getAttachmentContent(id: string): { meta: AttachmentMeta; textContent: string | null; buffer: Buffer } | null {
    const row = this.db
      .prepare('SELECT id, filename, mime, size, kind, text_content, created_at FROM attachments WHERE id = ?')
      .get(id) as Row | undefined;
    if (!row) return null;
    const file = path.join(this.uploadDir, id);
    if (!fs.existsSync(file)) return null;
    return { meta: this.metaFromRow(row), textContent: (row.text_content as string | null) ?? null, buffer: fs.readFileSync(file) };
  }

  deleteAttachment(id: string): boolean {
    const file = path.join(this.uploadDir, id);
    if (fs.existsSync(file)) {
      try {
        fs.unlinkSync(file);
      } catch {
        // ignore file errors
      }
    }
    const result = this.db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  attachmentOwnedByConversation(id: string, conversationId: string): boolean {
    const row = this.db.prepare('SELECT conversation_id FROM attachments WHERE id = ?').get(id) as Row | undefined;
    if (!row) return false;
    return row.conversation_id === null || row.conversation_id === conversationId;
  }
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  ts: 'text/typescript',
  pdf: 'application/pdf',
};

export function guessMime(filename: string): string {
  const ext = path.extname(filename).toLowerCase().replace(/^\./, '');
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}
