import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type Row = Record<string, unknown>;

export class StoreBase {
  protected db: Database.Database;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'opus-shell.sqlite');
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        project_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        reasoning TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        error TEXT,
        model TEXT,
        provider TEXT,
        attachments TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        usage_estimated INTEGER NOT NULL DEFAULT 0,
        tools TEXT NOT NULL DEFAULT '[]',
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        kind TEXT NOT NULL,
        path TEXT NOT NULL,
        preview TEXT,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    // Backfill columns for older databases.
    const cols = this.db.prepare('PRAGMA table_info(messages)').all() as { name: string }[];
    const names = new Set(cols.map((c) => c.name));
    if (!names.has('reasoning')) this.db.exec("ALTER TABLE messages ADD COLUMN reasoning TEXT NOT NULL DEFAULT ''");
    if (!names.has('prompt_tokens')) this.db.exec('ALTER TABLE messages ADD COLUMN prompt_tokens INTEGER NOT NULL DEFAULT 0');
    if (!names.has('completion_tokens')) this.db.exec('ALTER TABLE messages ADD COLUMN completion_tokens INTEGER NOT NULL DEFAULT 0');
    if (!names.has('total_tokens')) this.db.exec('ALTER TABLE messages ADD COLUMN total_tokens INTEGER NOT NULL DEFAULT 0');
    if (!names.has('usage_estimated')) this.db.exec('ALTER TABLE messages ADD COLUMN usage_estimated INTEGER NOT NULL DEFAULT 0');
    if (!names.has('tools')) this.db.exec("ALTER TABLE messages ADD COLUMN tools TEXT NOT NULL DEFAULT '[]'");
    const convCols = this.db.prepare('PRAGMA table_info(conversations)').all() as { name: string }[];
    const convNames = new Set(convCols.map((c) => c.name));
    if (!convNames.has('project_id')) this.db.exec('ALTER TABLE conversations ADD COLUMN project_id TEXT');
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }

  // ---------------------------------------------------------------- attachments
  getAttachmentMetas(ids: string[]): import('./types').AttachmentMeta[] {
    if (!ids.length) return [];
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT * FROM attachments WHERE id IN (${placeholders})`).all(...ids) as Row[];
    const byId = new Map(rows.map((r) => [r.id as string, r]));
    return ids
      .map((id) => byId.get(id))
      .filter((r): r is Row => Boolean(r))
      .map((r) => ({
        id: r.id as string,
        filename: r.filename as string,
        mime: r.mime as string,
        size: Number(r.size),
        kind: r.kind as import('./types').AttachmentKind,
        preview: (r.preview as string | null) ?? undefined,
        createdAt: Number(r.created_at),
      }));
  }

  saveAttachment(input: {
    conversationId?: string | null;
    filename: string;
    mime: string;
    size: number;
    kind: import('./types').AttachmentKind;
    path: string;
    preview?: string;
  }): import('./types').AttachmentMeta {
    const id = crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare(
        'INSERT INTO attachments (id, conversation_id, filename, mime, size, kind, path, preview, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        input.conversationId ?? null,
        input.filename,
        input.mime,
        input.size,
        input.kind,
        input.path,
        input.preview ?? null,
        now,
      );
    const meta = this.getAttachmentMetas([id])[0];
    return meta;
  }

  getAttachment(id: string): { meta: import('./types').AttachmentMeta; path: string } | null {
    const row = this.db.prepare('SELECT * FROM attachments WHERE id = ?').get(id) as Row | undefined;
    if (!row) return null;
    return {
      meta: {
        id: row.id as string,
        filename: row.filename as string,
        mime: row.mime as string,
        size: Number(row.size),
        kind: row.kind as import('./types').AttachmentKind,
        preview: (row.preview as string | null) ?? undefined,
        createdAt: Number(row.created_at),
      },
      path: row.path as string,
    };
  }

  deleteAttachment(id: string): boolean {
    const att = this.getAttachment(id);
    if (!att) return false;
    try {
      fs.unlinkSync(att.path);
    } catch {
      // file may be gone already
    }
    const result = this.db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  listAttachments(conversationId: string): import('./types').AttachmentMeta[] {
    const rows = this.db.prepare('SELECT id FROM attachments WHERE conversation_id = ?').all(conversationId) as Row[];
    return this.getAttachmentMetas(rows.map((r) => r.id as string));
  }
}
