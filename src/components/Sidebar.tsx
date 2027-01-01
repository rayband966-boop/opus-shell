import { useState } from 'react';
import type { Conversation, Project, ThemeChoice } from '../types';
import {
  ChatIcon,
  CloseIcon,
  EditIcon,
  FolderIcon,
  MemoryIcon,
  MoonIcon,
  OpusMark,
  PlusIcon,
  SettingsIcon,
  SunIcon,
  TrashIcon,
} from './Icons';

interface SidebarProps {
  open: boolean;
  onClose: () => void;
  conversations: Conversation[];
  projects: Project[];
  activeConversationId: string | null;
  activeView: string;
  theme: ThemeChoice;
  onToggleTheme: () => void;
  onNewChat: () => void;
  onOpenConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => void;
  onNavigate: (path: string) => void;
}

function dayGroup(value: number | string): string {
  const t = typeof value === 'number' ? value : Date.parse(value);
  if (!t || Number.isNaN(t)) return 'Earlier';
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (t >= start) return 'Today';
  if (t >= start - 86400000) return 'Yesterday';
  if (t >= start - 7 * 86400000) return 'Previous 7 days';
  return 'Earlier';
}

const GROUP_ORDER = ['Today', 'Yesterday', 'Previous 7 days', 'Earlier'];

export default function Sidebar({
  open,
  onClose,
  conversations,
  projects,
  activeConversationId,
  activeView,
  theme,
  onToggleTheme,
  onNewChat,
  onOpenConversation,
  onDeleteConversation,
  onRenameConversation,
  onNavigate,
}: SidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');

  const grouped = new Map<string, Conversation[]>();
  for (const c of conversations) {
    const g = dayGroup(c.updatedAt || c.createdAt);
    if (!grouped.has(g)) grouped.set(g, []);
    grouped.get(g)!.push(c);
  }

  const startRename = (c: Conversation) => {
    setEditingId(c.id);
    setEditTitle(c.title || 'New chat');
  };
  const commitRename = (c: Conversation) => {
    const next = editTitle.trim();
    setEditingId(null);
    if (next && next !== c.title) onRenameConversation(c.id, next);
  };

  const projectName = (id: string | null) => (id ? projects.find((p) => p.id === id)?.name : undefined);

  const navItem = (key: string, label: string, path: string, icon: React.ReactNode) => {
    const active = activeView === key;
    return (
      <button
        type="button"
        className={`nav-item${active ? ' active' : ''}`}
        onClick={() => {
          onNavigate(path);
          onClose();
        }}
      >
        <span className="nav-icon">{icon}</span>
        <span>{label}</span>
      </button>
    );
  };

  return (
    <>
      {open && <div className="sidebar-scrim" onClick={onClose} aria-hidden="true" />}
      <aside className={`sidebar${open ? ' open' : ''}`} aria-label="Primary">
        <div className="sidebar-head">
          <button type="button" className="brand" onClick={() => onNavigate('/')} title="Opus Shell home">
            <span className="brand-mark">
              <OpusMark size={20} />
            </span>
            <span className="brand-name">Opus</span>
          </button>
          <button type="button" className="icon-btn sidebar-close" onClick={onClose} aria-label="Close sidebar">
            <CloseIcon size={18} />
          </button>
        </div>

        <button
          type="button"
          className="new-chat"
          onClick={() => {
            onNewChat();
            onClose();
          }}
        >
          <PlusIcon size={17} />
          <span>New chat</span>
        </button>

        <nav className="nav" aria-label="Workspace">
          {navItem('chats', 'Chats', '/', <ChatIcon size={17} />)}
          {navItem('projects', 'Projects', '/projects', <FolderIcon size={17} />)}
          {navItem('memory', 'Memory', '/memory', <MemoryIcon size={17} />)}
        </nav>

        <div className="sidebar-scroll">
          {conversations.length === 0 && <div className="sidebar-empty">No conversations yet.</div>}
          {GROUP_ORDER.filter((g) => grouped.has(g)).map((group) => (
            <div key={group} className="conv-group">
              <div className="sidebar-label">{group}</div>
              {grouped.get(group)!.map((c) => {
                const pName = projectName(c.projectId);
                return (
                  <div
                    key={c.id}
                    className={`conv-item${c.id === activeConversationId && activeView === 'chat' ? ' active' : ''}`}
                  >
                    {editingId === c.id ? (
                      <input
                        className="conv-rename"
                        value={editTitle}
                        autoFocus
                        onChange={(e) => setEditTitle(e.target.value)}
                        onBlur={() => commitRename(c)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename(c);
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        aria-label="Conversation title"
                      />
                    ) : (
                      <button
                        type="button"
                        className="conv-main"
                        onClick={() => {
                          onOpenConversation(c.id);
                          onClose();
                        }}
                        title={c.title}
                      >
                        <span className="conv-title">{c.title || 'New chat'}</span>
                        {pName && <span className="conv-project">{pName}</span>}
                      </button>
                    )}
                    {editingId !== c.id && (
                      <span className="conv-actions">
                        <button
                          type="button"
                          className="conv-act"
                          onClick={() => startRename(c)}
                          aria-label={`Rename ${c.title}`}
                          title="Rename"
                        >
                          <EditIcon size={13} />
                        </button>
                        <button
                          type="button"
                          className="conv-act danger"
                          onClick={() => onDeleteConversation(c.id)}
                          aria-label={`Delete ${c.title}`}
                          title="Delete"
                        >
                          <TrashIcon size={13} />
                        </button>
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        <div className="sidebar-footer">
          <button
            type="button"
            className={`nav-item${activeView === 'settings' ? ' active' : ''}`}
            onClick={() => {
              onNavigate('/settings');
              onClose();
            }}
          >
            <span className="nav-icon">
              <SettingsIcon size={17} />
            </span>
            <span>Settings</span>
          </button>
          <button
            type="button"
            className="nav-item theme-quick"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Switch to light' : 'Switch to dark'}
          >
            <span className="nav-icon">{theme === 'dark' ? <SunIcon size={17} /> : <MoonIcon size={17} />}</span>
            <span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
          </button>
          <div className="sidebar-mobile-bottom">
            <span className="sidebar-avatar" aria-hidden="true">
              O
            </span>
            <button
              type="button"
              className="new-chat-pill"
              onClick={() => {
                onNewChat();
                onClose();
              }}
            >
              <PlusIcon size={20} />
              <span>New chat</span>
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
