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

export type Row = Record<string, any>;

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

export class StoreBase {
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
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        usage_estimated INTEGER NOT NULL DEFAULT 0,
        tools TEXT NOT NULL DEFAULT '[]',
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
    // Older databases: add the token usage and PC tool columns when they are missing.
    const columns = new Set((this.db.prepare('PRAGMA table_info(messages)').all() as Row[]).map((c) => String(c.name)));
    const addColumn = (name: string, definition: string) => {
      if (!columns.has(name)) this.db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${definition}`);
    };
    addColumn('prompt_tokens', 'INTEGER NOT NULL DEFAULT 0');
    addColumn('completion_tokens', 'INTEGER NOT NULL DEFAULT 0');
    addColumn('total_tokens', 'INTEGER NOT NULL DEFAULT 0');
    addColumn('usage_estimated', 'INTEGER NOT NULL DEFAULT 0');
    addColumn('tools', "TEXT NOT NULL DEFAULT '[]'");
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }

  protected getAttachmentMetas(ids: string[]): AttachmentMeta[] {
    const out: AttachmentMeta[] = [];
    const stmt = this.db.prepare('SELECT id, filename, mime, size, kind, text_content, created_at FROM attachments WHERE id = ?');
    for (const id of ids) {
      const row = stmt.get(id) as Row | undefined;
      if (row) out.push(this.metaFromRow(row));
    }
    return out;
  }

  protected metaFromRow(row: Row): AttachmentMeta {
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
