import { useEffect, useState } from 'react';
import type { Conversation, Project } from '../types';
import { ArrowLeftIcon, MenuIcon, PlusIcon, TrashIcon } from '../components/Icons';

interface ProjectsViewProps {
  projects: Project[];
  conversations: Conversation[];
  activeProjectId: string | null;
  onOpenSidebar: () => void;
  onOpenProject: (id: string) => void;
  onBack: () => void;
  onCreate: (input: { name: string; description: string; instructions: string }) => Promise<Project | null>;
  onUpdate: (id: string, patch: { name?: string; description?: string; instructions?: string }) => Promise<Project | null>;
  onDelete: (id: string) => Promise<void>;
  onOpenConversation: (id: string) => void;
  onNewChatInProject: (projectId: string) => Promise<void>;
}

function NewProjectForm({
  onCreate,
  onCancel,
}: {
  onCreate: (input: { name: string; description: string; instructions: string }) => Promise<Project | null>;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    const created = await onCreate({ name: name.trim(), description: description.trim(), instructions: instructions.trim() });
    setBusy(false);
    if (created) onCancel();
  };

  return (
    <div className="card project-form">
      <div className="card-head">
        <h2>New project</h2>
        <p>A project keeps related chats together and adds standing instructions to them.</p>
      </div>
      <label className="field">
        <span>Name</span>
        <input
          className="input"
          value={name}
          autoFocus
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          placeholder="Example: Website refresh"
        />
      </label>
      <label className="field">
        <span>Description</span>
        <input
          className="input"
          value={description}
          maxLength={200}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What is this project about?"
        />
      </label>
      <label className="field">
        <span>Instructions</span>
        <textarea
          className="textarea"
          rows={3}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="Example: Always reply in simple English and suggest the next concrete step."
        />
      </label>
      <div className="form-actions">
        <button type="button" className="btn primary" onClick={() => void submit()} disabled={!name.trim() || busy}>
          {busy ? 'Creating…' : 'Create project'}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function ProjectWorkspace({
  project,
  conversations,
  onOpenSidebar,
  onBack,
  onUpdate,
  onDelete,
  onOpenConversation,
  onNewChatInProject,
}: {
  project: Project;
  conversations: Conversation[];
  onOpenSidebar: () => void;
  onBack: () => void;
  onUpdate: (id: string, patch: { name?: string; description?: string; instructions?: string }) => Promise<Project | null>;
  onDelete: (id: string) => Promise<void>;
  onOpenConversation: (id: string) => void;
  onNewChatInProject: (projectId: string) => Promise<void>;
}) {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [instructions, setInstructions] = useState(project.instructions);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setName(project.name);
    setDescription(project.description);
    setInstructions(project.instructions);
  }, [project]);

  const dirty = name !== project.name || description !== project.description || instructions !== project.instructions;

  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    await onUpdate(project.id, { name: name.trim(), description: description.trim(), instructions: instructions.trim() });
    setBusy(false);
  };

  const projectChats = conversations.filter((c) => c.projectId === project.id);

  return (
    <div className="page project-workspace">
      <header className="page-head">
        <button type="button" className="icon-btn mobile-only" onClick={onOpenSidebar} aria-label="Open sidebar">
          <MenuIcon size={20} />
        </button>
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back to projects" title="Back to projects">
          <ArrowLeftIcon size={19} />
        </button>
        <div className="page-head-main">
          <h1 className="page-title">{project.name}</h1>
          <p className="page-sub">{project.description || 'Project workspace'}</p>
        </div>
        <div className="page-head-actions">
          <button
            type="button"
            className="btn primary"
            disabled={creating}
            onClick={async () => {
              setCreating(true);
              await onNewChatInProject(project.id);
              setCreating(false);
            }}
          >
            <PlusIcon size={16} />
            {creating ? 'Opening…' : 'New chat in project'}
          </button>
        </div>
      </header>

      <div className="settings-grid">
        <section className="card">
          <div className="card-head">
            <h2>Project details</h2>
            <p>Instructions are sent with every chat in this project.</p>
          </div>
          <label className="field">
            <span>Name</span>
            <input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>Description</span>
            <input className="input" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <label className="field">
            <span>Instructions</span>
            <textarea
              className="textarea"
              rows={4}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Standing instructions for this project…"
            />
          </label>
          <div className="form-actions spread">
            <div className="form-actions">
              <button type="button" className="btn primary" onClick={() => void save()} disabled={!dirty || busy || !name.trim()}>
                {busy ? 'Saving…' : dirty ? 'Save changes' : 'Saved'}
              </button>
            </div>
            <button
              type="button"
              className="btn ghost danger"
              onClick={async () => {
                const ok = window.confirm(`Delete project "${project.name}"? Its chats stay in your history.`);
                if (ok) await onDelete(project.id);
              }}
            >
              <TrashIcon size={15} />
              Delete project
            </button>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Conversations</h2>
            <p>{projectChats.length === 0 ? 'No chats in this project yet.' : `${projectChats.length} chat${projectChats.length === 1 ? '' : 's'} in this project.`}</p>
          </div>
          {projectChats.length === 0 ? (
            <div className="inline-empty">
              Start a new chat in this project to use its instructions and keep it organised here.
            </div>
          ) : (
            <div className="project-chat-list">
              {projectChats.map((c) => (
                <button key={c.id} type="button" className="project-chat" onClick={() => onOpenConversation(c.id)}>
                  <span className="project-chat-title">{c.title || 'New chat'}</span>
                  <span className="project-chat-meta">
                    {c.messageCount != null ? `${c.messageCount} messages` : 'Open chat'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export default function ProjectsView({
  projects,
  conversations,
  activeProjectId,
  onOpenSidebar,
  onOpenProject,
  onBack,
  onCreate,
  onUpdate,
  onDelete,
  onOpenConversation,
  onNewChatInProject,
}: ProjectsViewProps) {
  const [showForm, setShowForm] = useState(false);
  const active = activeProjectId ? projects.find((p) => p.id === activeProjectId) : undefined;

  if (activeProjectId && active) {
    return (
      <ProjectWorkspace
        project={active}
        conversations={conversations}
        onOpenSidebar={onOpenSidebar}
        onBack={onBack}
        onUpdate={onUpdate}
        onDelete={onDelete}
        onOpenConversation={onOpenConversation}
        onNewChatInProject={onNewChatInProject}
      />
    );
  }

  return (
    <div className="page">
      <header className="page-head">
        <button type="button" className="icon-btn mobile-only" onClick={onOpenSidebar} aria-label="Open sidebar">
          <MenuIcon size={20} />
        </button>
        <div className="page-head-main">
          <h1 className="page-title">{activeProjectId ? 'Project not found' : 'Projects'}</h1>
          <p className="page-sub">
            {activeProjectId
              ? 'This project may have been deleted.'
              : 'Group related chats. Add standing instructions once and reuse them.'}
          </p>
        </div>
        <div className="page-head-actions">
          {activeProjectId ? (
            <button type="button" className="btn ghost" onClick={onBack}>
              Back to projects
            </button>
          ) : (
            <button type="button" className="btn primary" onClick={() => setShowForm((v) => !v)}>
              <PlusIcon size={16} />
              {showForm ? 'Close form' : 'New project'}
            </button>
          )}
        </div>
      </header>

      {showForm && <NewProjectForm onCreate={onCreate} onCancel={() => setShowForm(false)} />}

      {projects.length === 0 && !showForm ? (
        <div className="empty-block">
          <h3>No projects yet</h3>
          <p>Create a project for anything you return to: a codebase, a trip, a writing draft.</p>
          <button type="button" className="btn primary" onClick={() => setShowForm(true)}>
            <PlusIcon size={16} />
            New project
          </button>
        </div>
      ) : (
        <div className="proj-grid">
          {projects.map((p) => {
            const count = conversations.filter((c) => c.projectId === p.id).length;
            return (
              <article key={p.id} className="proj-card">
                <button type="button" className="proj-open" onClick={() => onOpenProject(p.id)}>
                  <h3>{p.name}</h3>
                  <p>{p.description || 'No description.'}</p>
                  <span className="proj-meta">
                    {count} chat{count === 1 ? '' : 's'}
                    {p.instructions ? ' · Has instructions' : ''}
                  </span>
                </button>
                <button
                  type="button"
                  className="icon-btn proj-delete"
                  aria-label={`Delete ${p.name}`}
                  title="Delete project"
                  onClick={async () => {
                    const ok = window.confirm(`Delete project "${p.name}"? Its chats stay in your history.`);
                    if (ok) await onDelete(p.id);
                  }}
                >
                  <TrashIcon size={15} />
                </button>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
