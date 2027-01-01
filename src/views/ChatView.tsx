import { useEffect, useMemo, useRef, useState } from 'react';
import type { Attachment, Conversation, Message, Project, Settings, Status } from '../types';
import Composer from '../components/Composer';
import MessageItem from '../components/MessageItem';
import { EditIcon, MenuIcon } from '../components/Icons';
import { formatTokens } from '../format';

interface ChatViewProps {
  conversation: Conversation | null;
  project: Project | null;
  projects: Project[];
  messages: Message[];
  loading: boolean;
  loadError: string | null;
  streaming: boolean;
  settings: Settings | null;
  status: Status | null;
  connected: boolean;
  onSend: (text: string, attachments: Attachment[]) => Promise<boolean>;
  onStop: () => void;
  onApproval: (messageId: string, approvalId: string, approved: boolean) => void;
  onRetry: () => void;
  onReload: () => void;
  onOpenSidebar: () => void;
  onOpenSettings: () => void;
  onOpenModelPicker: () => void;
  onRenameConversation: (title: string) => void;
  onMoveToProject: (projectId: string | null) => void;
  onSignInOpenRouter?: () => void;
  signingInOpenRouter?: boolean;
}

const SUGGESTIONS = [
  { title: 'Plan my week', text: 'Help me plan a focused week. Ask me a few questions first, then suggest a simple day-by-day plan.' },
  { title: 'Explain a tricky idea', text: 'Explain how large language models work, in simple terms, with one everyday analogy.' },
  { title: 'Draft a warm reply', text: 'Draft a short, warm reply to a teammate who missed a deadline. Keep it kind and clear.' },
  { title: 'Review my code', text: 'Review a piece of code for bugs and readability. I will paste it next.' },
];

function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return 'Still up?';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

export default function ChatView({
  conversation,
  project,
  projects,
  messages,
  loading,
  loadError,
  streaming,
  settings,
  status,
  connected,
  onSend,
  onStop,
  onApproval,
  onRetry,
  onReload,
  onOpenSidebar,
  onOpenSettings,
  onOpenModelPicker,
  onRenameConversation,
  onMoveToProject,
  onSignInOpenRouter,
  signingInOpenRouter,
}: ChatViewProps) {
  const [draft, setDraft] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const lastCountRef = useRef(0);

  const isEmptyConversation = !conversation && messages.length === 0;
  const showSuggestions = isEmptyConversation || (!!conversation && messages.length === 0);

  useEffect(() => {
    stickRef.current = true;
    setEditingTitle(false);
  }, [conversation?.id]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const countChanged = messages.length !== lastCountRef.current;
    if (countChanged) {
      lastCountRef.current = messages.length;
      stickRef.current = true;
    }
    if (stickRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const title = conversation?.title || 'New chat';
  const startEditTitle = () => {
    if (!conversation) return;
    setTitleDraft(conversation.title || '');
    setEditingTitle(true);
  };
  const commitTitle = () => {
    setEditingTitle(false);
    const next = titleDraft.trim();
    if (conversation && next && next !== conversation.title) onRenameConversation(next);
  };

  const lastAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') return messages[i].id;
    }
    return null;
  }, [messages]);

  const providerName = status?.providers?.find((p) => p.id === status.provider)?.name || status?.provider || '';

  const totalTokens = useMemo(
    () => messages.reduce((sum, m) => sum + (m.usage?.totalTokens || 0), 0),
    [messages],
  );

  return (
    <div className="chat">
      <header className="chat-header">
        <button type="button" className="icon-btn mobile-only" onClick={onOpenSidebar} aria-label="Open sidebar">
          <MenuIcon size={20} />
        </button>
        <div className="chat-head-main">
          {editingTitle ? (
            <input
              className="title-input"
              value={titleDraft}
              autoFocus
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitTitle();
                if (e.key === 'Escape') setEditingTitle(false);
              }}
              aria-label="Chat title"
            />
          ) : (
            <button type="button" className="chat-title" onClick={startEditTitle} title="Click to rename">
              <span>{title}</span>
              {conversation && <EditIcon size={13} className="title-edit-icon" />}
            </button>
          )}
          <div className="chat-sub">
            {project && <span className="project-tag">{project.name}</span>}
            {totalTokens > 0 && (
              <span className="token-tag" title="Token usage of this chat (reported by the provider, or estimated)">
                {formatTokens(totalTokens)} tokens
              </span>
            )}
            {conversation && projects.length > 0 && (
              <select
                className="project-select"
                value={conversation.projectId || ''}
                onChange={(e) => onMoveToProject(e.target.value || null)}
                aria-label="Project"
                title="Move chat to a project"
              >
                <option value="">No project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
        <div className="chat-head-right">
          <button
            type="button"
            className={`status-pill${connected ? ' on' : ' off'}`}
            onClick={connected ? undefined : onOpenSettings}
            title={connected ? 'AI provider connected' : 'AI is disconnected — open settings'}
          >
            <span className={`dot ${connected ? 'on' : 'off'}`} />
            {connected ? (
              <span className="status-text">
                {providerName ? `${providerName}` : 'Connected'}
                {settings?.model ? ` · ${settings.model}` : ''}
              </span>
            ) : (
              <span className="status-text">AI disconnected</span>
            )}
          </button>
        </div>
      </header>

      <div className="messages" ref={scrollRef} onScroll={onScroll}>
        <div className="messages-inner">
          {loadError && (
            <div className="load-error">
              <p>{loadError}</p>
              <button type="button" className="btn ghost small" onClick={onReload}>
                Try again
              </button>
            </div>
          )}

          {loading && messages.length === 0 && (
            <div className="loading-chat">
              <span className="typing">
                <span />
                <span />
                <span />
              </span>
            </div>
          )}

          {!loading && !loadError && showSuggestions && (
            <div className="empty">
              <div className="empty-badge empty-burst" aria-hidden="true">
                <svg
                  width="30"
                  height="30"
                  viewBox="0 0 30 30"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                >
                  <path d="M15 3v24M3 15h24M6.5 6.5l17 17M23.5 6.5l-17 17" />
                </svg>
              </div>
              <h1 className="greeting">
                {project ? project.name : greeting()}
              </h1>
              <p className="empty-sub">
                {project
                  ? project.description || 'A focused space for this project. Ask anything to begin.'
                  : 'A quiet place to think out loud. Ask a question, draft something, or explore an idea.'}
              </p>
              {project?.instructions && (
                <div className="empty-project-note">
                  <span className="empty-project-label">Project instructions</span>
                  <p>{project.instructions}</p>
                </div>
              )}
              <div className="suggestions">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s.title}
                    type="button"
                    className="suggestion"
                    onClick={() => setDraft(s.text)}
                  >
                    <span className="suggestion-title">{s.title}</span>
                    <span className="suggestion-text">{s.text}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => (
            <MessageItem
              key={m.id}
              message={m}
              streaming={streaming && m.id === lastAssistantId && m.status === 'streaming'}
              onApproval={(approvalId, approved) => onApproval(m.id, approvalId, approved)}
              onRetry={onRetry}
            />
          ))}
        </div>
      </div>

      <Composer
        value={draft}
        onChange={setDraft}
        onSend={async (text, attachments) => {
          const ok = await onSend(text, attachments);
          if (ok) setDraft('');
          return ok;
        }}
        onStop={onStop}
        streaming={streaming}
        settings={settings}
        connected={connected}
        disconnectedReason={status?.reason}
        onOpenModelPicker={onOpenModelPicker}
        onOpenSettings={onOpenSettings}
        onSignInOpenRouter={onSignInOpenRouter}
        signingInOpenRouter={signingInOpenRouter}
        autoFocus
      />
    </div>
  );
}
