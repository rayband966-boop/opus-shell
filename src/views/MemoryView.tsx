import { useState } from 'react';
import type { Memory } from '../types';
import { MemoryIcon, MenuIcon, PlusIcon, TrashIcon } from '../components/Icons';

interface MemoryViewProps {
  memories: Memory[];
  memoryEnabled: boolean;
  onOpenSidebar: () => void;
  onCreate: (content: string) => Promise<boolean>;
  onUpdate: (id: string, patch: { content?: string; enabled?: boolean }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onOpenSettings: () => void;
}

export default function MemoryView({
  memories,
  memoryEnabled,
  onOpenSidebar,
  onCreate,
  onUpdate,
  onDelete,
  onOpenSettings,
}: MemoryViewProps) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');

  const add = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    const ok = await onCreate(value);
    setBusy(false);
    if (ok) setText('');
  };

  const commitEdit = async (m: Memory) => {
    const value = editText.trim();
    setEditingId(null);
    if (value && value !== m.content) await onUpdate(m.id, { content: value });
  };

  const enabledCount = memories.filter((m) => m.enabled).length;

  return (
    <div className="page">
      <header className="page-head">
        <button type="button" className="icon-btn mobile-only" onClick={onOpenSidebar} aria-label="Open sidebar">
          <MenuIcon size={20} />
        </button>
        <div className="page-head-main">
          <h1 className="page-title">Memory</h1>
          <p className="page-sub">Small facts the assistant should remember in every chat.</p>
        </div>
      </header>

      {!memoryEnabled && (
        <div className="inline-banner">
          <MemoryIcon size={16} />
          <span>Memory is turned off in Settings. Saved notes stay here but are not sent to the model.</span>
          <button type="button" className="link-btn" onClick={onOpenSettings}>
            Open settings
          </button>
        </div>
      )}

      <div className="card memory-add">
        <label className="field">
          <span>Add a memory</span>
          <textarea
            className="textarea"
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void add();
              }
            }}
            placeholder="Example: My name is Alex. I prefer short answers and simple English."
            maxLength={1000}
          />
        </label>
        <div className="form-actions">
          <button type="button" className="btn primary" onClick={() => void add()} disabled={!text.trim() || busy}>
            <PlusIcon size={16} />
            {busy ? 'Adding…' : 'Add memory'}
          </button>
          <span className="hint">Tip: press Ctrl+Enter to add quickly.</span>
        </div>
      </div>

      <div className="section-label-row">
        <span className="sidebar-label">
          Saved memories {memories.length > 0 ? `· ${enabledCount} of ${memories.length} active` : ''}
        </span>
      </div>

      {memories.length === 0 ? (
        <div className="empty-block">
          <h3>Nothing remembered yet</h3>
          <p>Add a fact above. Enabled memories are added to the system prompt of every new reply.</p>
        </div>
      ) : (
        <div className="mem-list">
          {memories.map((m) => (
            <div key={m.id} className={`mem-item${m.enabled ? '' : ' off'}`}>
              <button
                type="button"
                role="switch"
                aria-checked={m.enabled}
                aria-label={m.enabled ? 'Disable memory' : 'Enable memory'}
                className={`switch${m.enabled ? ' on' : ''}`}
                onClick={() => void onUpdate(m.id, { enabled: !m.enabled })}
              >
                <span className="switch-knob" />
              </button>
              <div className="mem-body">
                {editingId === m.id ? (
                  <textarea
                    className="textarea"
                    rows={2}
                    autoFocus
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    onBlur={() => void commitEdit(m)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void commitEdit(m);
                      }
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                    maxLength={1000}
                  />
                ) : (
                  <button
                    type="button"
                    className="mem-text"
                    onClick={() => {
                      setEditingId(m.id);
                      setEditText(m.content);
                    }}
                    title="Click to edit"
                  >
                    {m.content}
                  </button>
                )}
                <span className="mem-meta">{m.enabled ? 'Active — sent with each reply' : 'Inactive'}</span>
              </div>
              <button
                type="button"
                className="icon-btn danger"
                aria-label="Delete memory"
                title="Delete memory"
                onClick={async () => {
                  const ok = window.confirm('Delete this memory?');
                  if (ok) await onDelete(m.id);
                }}
              >
                <TrashIcon size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
