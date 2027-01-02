import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from './api';
import type { StreamHandlers } from './api';
import type {
  Attachment,
  Conversation,
  KeyName,
  Memory,
  Message,
  Project,
  Settings,
  SettingsPatch,
  Status,
  ThemeChoice,
} from './types';
import Sidebar from './components/Sidebar';
import ModelPicker from './components/ModelPicker';
import Toaster from './components/Toaster';
import { toast } from './components/toast';
import {
  consumeOpenRouterCallback,
  getStoredOpenRouterKey,
  startOpenRouterAuth,
  takeOpenRouterReturnHash,
} from './openrouter-oauth';
import ChatView from './views/ChatView';
import SettingsView from './views/SettingsView';
import ProjectsView from './views/ProjectsView';
import MemoryView from './views/MemoryView';
import { OpusMark } from './components/Icons';

type Route =
  | { name: 'chat'; id: string | null }
  | { name: 'projects' }
  | { name: 'project'; id: string }
  | { name: 'memory' }
  | { name: 'settings' };

function parseHash(): Route {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const path = raw.split('?')[0];
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'chat', id: null };
  if (parts[0] === 'chat') return { name: 'chat', id: parts[1] ? decodeURIComponent(parts[1]) : null };
  if (parts[0] === 'projects') {
    return parts[1] ? { name: 'project', id: decodeURIComponent(parts[1]) } : { name: 'projects' };
  }
  if (parts[0] === 'memory') return { name: 'memory' };
  if (parts[0] === 'settings') return { name: 'settings' };
  return { name: 'chat', id: null };
}

function resolveTheme(choice: ThemeChoice): 'light' | 'dark' {
  if (choice === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return choice;
}

// OpenRouter chats work right away with its automatic free-models router.
function defaultModelFor(provider: string, modelIds: string[]): string | null {
  if (provider === 'openrouter' && (modelIds.length === 0 || modelIds.includes('openrouter/free'))) {
    return 'openrouter/free';
  }
  return modelIds[0] ?? null;
}

function applyTheme(choice: ThemeChoice): void {
  const resolved = resolveTheme(choice);
  document.documentElement.dataset.theme = resolved;
  try {
    localStorage.setItem('opus.theme', choice);
  } catch {
    /* storage may be disabled */
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#000000' : '#F6F2EC');
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseHash());
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [memories, setMemories] = useState<Memory[]>([]);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeConversation, setActiveConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingConv, setLoadingConv] = useState(false);
  const [convError, setConvError] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [signingInOpenRouter, setSigningInOpenRouter] = useState(false);

  const settingsRef = useRef<Settings | null>(null);
  const signingInOpenRouterRef = useRef(false);
  const activeIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamingRef = useRef(false);
  const streamingConvRef = useRef<string | null>(null);
  const interruptedRef = useRef(false);

  const setActiveConversationId = (id: string | null) => {
    activeIdRef.current = id;
    setActiveId(id);
  };
  const markStreaming = (v: boolean) => {
    streamingRef.current = v;
    setStreaming(v);
  };

  /* ---------- routing ---------- */

  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Track when the page is hidden while a reply is streaming, so the catch block
  // can show a friendly "interrupted" message instead of a generic error.
  useEffect(() => {
    const handler = () => {
      if (document.visibilityState === 'hidden' && streamingConvRef.current) {
        interruptedRef.current = true;
      }
    };
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  }, []);

  const navigate = useCallback((path: string) => {
    const target = `#${path}`;
    if (window.location.hash === target) {
      setRoute(parseHash());
    } else {
      window.location.hash = target;
    }
  }, []);

  const replaceRoute = useCallback((path: string) => {
    try {
      window.history.replaceState(null, '', `#${path}`);
    } catch {
      window.location.hash = path;
    }
    setRoute(parseHash());
  }, []);

  useEffect(() => {
    // Creating a new chat replaces the route right after its first reply starts.
    // Keep that reply alive; only stop streaming when leaving the chat it belongs to.
    const sameChat = route.name === 'chat' && route.id !== null && route.id === streamingConvRef.current;
    if (streamingRef.current && !sameChat) {
      abortRef.current?.abort();
    }
    setPickerOpen(false);
    if (route.name === 'chat') {
      if (!route.id) {
        if (activeIdRef.current !== null) {
          setActiveConversationId(null);
          setActiveConversation(null);
          setMessages([]);
          setConvError(null);
          setLoadingConv(false);
        }
      } else if (route.id !== activeIdRef.current) {
        void loadConversation(route.id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);

  /* ---------- initial load ---------- */

  const loadAll = useCallback(async () => {
    setBooting(true);
    setBootError(null);
    try {
      // Finish an OpenRouter "Connect in 1 click" sign-in when OpenRouter sends us back with ?code=.
      const callback = await consumeOpenRouterCallback().catch(() => null);
      const returnHash = callback ? takeOpenRouterReturnHash() : '';
      if (callback && 'error' in callback) {
        toast(callback.error, 'error');
      } else if (callback && 'key' in callback) {
        try {
          const before = await api.getSettings();
          const patch: SettingsPatch = { provider: 'openrouter', model: 'openrouter/free' };
          if (!before.fallbackProvider || before.fallbackProvider === 'groq') patch.fallbackProvider = 'auto';
          await api.updateSettings(patch, { openrouter: callback.key });
          toast('Connected to OpenRouter. Free models are ready.', 'success');
        } catch (e: any) {
          toast(e?.message || 'Could not save the OpenRouter key.', 'error');
        }
      }

      let s = await api.getSettings();
      // Use the key kept in this browser/device after the sign-in is already done.
      if (!s.hasKeys.openrouter) {
        const savedKey = getStoredOpenRouterKey();
        if (savedKey) {
          try {
            s = await api.updateSettings({}, { openrouter: savedKey });
          } catch {
            /* keep going without the stored key */
          }
        }
      }
      const [st, convs, projs, mems] = await Promise.all([
        api.getStatus().catch(() => null),
        api.listConversations().catch(() => [] as Conversation[]),
        api.listProjects().catch(() => [] as Project[]),
        api.listMemories().catch(() => [] as Memory[]),
      ]);
      // If the active provider is live but no offered model is saved yet, pick a good default.
      let sFinal = s;
      if (st && st.connected && st.models.length > 0 && !st.models.some((m) => m.id === s.model)) {
        const pick = defaultModelFor(st.provider, st.models.map((m) => m.id));
        if (pick) {
          try {
            sFinal = await api.updateSettings({ model: pick });
            st.model = sFinal.model;
          } catch {
            /* keep going without a preselected model */
          }
        }
      }
      settingsRef.current = sFinal;
      setSettings(sFinal);
      setStatus(st);
      setConversations(convs);
      setProjects(projs);
      setMemories(mems);
      applyTheme(sFinal.theme);
      const r = parseHash();
      setRoute(r);
      if (r.name === 'chat' && r.id) void loadConversation(r.id);
      if (returnHash && window.location.hash !== returnHash) window.location.hash = returnHash;
    } catch (e: any) {
      setBootError(e?.message || 'Could not load Opus Shell.');
    } finally {
      setBooting(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  /* ---------- theme ---------- */

  useEffect(() => {
    if (!settings) return;
    applyTheme(settings.theme);
    if (settings.theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme('system');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [settings]);

  /* ---------- helpers ---------- */

  const refreshStatus = useCallback(async (override?: Settings | null): Promise<Status | null> => {
    try {
      const st = await api.getStatus();
      setStatus(st);
      const cur = override ?? settingsRef.current;
      // Keep settings.model in sync when the server stored a model (for example after the first send).
      if (cur && st.model && cur.model !== st.model) {
        const next = { ...cur, model: st.model };
        settingsRef.current = next;
        setSettings(next);
      }
      return st;
    } catch {
      setStatus(null);
      return null;
    }
  }, []);

  // Reload settings and status after an OpenRouter sign-in saved a key (native bridge or browser PKCE).
  // OpenRouter then works at once: free-models router as the model, automatic free-tier failover.
  const refreshAfterLogin = useCallback(async (): Promise<Settings | null> => {
    try {
      let s = await api.getSettings();
      if (s.hasKeys.openrouter) {
        const patch: SettingsPatch = { provider: 'openrouter', model: 'openrouter/free' };
        if (!s.fallbackProvider || s.fallbackProvider === 'groq') patch.fallbackProvider = 'auto';
        s = await api.updateSettings(patch);
      }
      const st = await api.getStatus().catch(() => null);
      if (st && st.connected && st.models.length > 0 && !st.models.some((m) => m.id === s.model)) {
        const pick = defaultModelFor(st.provider, st.models.map((m) => m.id));
        if (pick) {
          try {
            s = await api.updateSettings({ model: pick });
            st.model = s.model;
          } catch {
            /* keep going without a preselected model */
          }
        }
      }
      settingsRef.current = s;
      setSettings(s);
      setStatus(st);
      return s;
    } catch {
      return null;
    }
  }, []);

  const signInOpenRouter = useCallback(async () => {
    const bridge = window.opusDesktop;
    if (!bridge?.openRouterLogin) {
      navigate('/settings');
      return;
    }
    if (signingInOpenRouterRef.current) return;
    signingInOpenRouterRef.current = true;
    setSigningInOpenRouter(true);
    try {
      const res = await bridge.openRouterLogin();
      if (res.ok) {
        await refreshAfterLogin();
        toast(res.message || 'Signed in to OpenRouter.', 'success');
      } else if (!res.cancelled) {
        toast(res.message || 'OpenRouter sign-in failed.', 'error');
      }
    } catch (e: any) {
      toast(e?.message || 'OpenRouter sign-in failed.', 'error');
    } finally {
      signingInOpenRouterRef.current = false;
      setSigningInOpenRouter(false);
    }
  }, [navigate, refreshAfterLogin]);

  // Settings "Connect in 1 click": use the native bridge when the app has one (iPhone),
  // otherwise OAuth PKCE in the browser. No server or app API key is needed.
  const connectOpenRouter = useCallback(async () => {
    if (window.opusDesktop?.openRouterLogin) {
      await signInOpenRouter();
      return;
    }
    if (signingInOpenRouterRef.current) return;
    signingInOpenRouterRef.current = true;
    setSigningInOpenRouter(true);
    try {
      await startOpenRouterAuth();
    } catch (e: any) {
      signingInOpenRouterRef.current = false;
      setSigningInOpenRouter(false);
      toast(e?.message || 'Could not start OpenRouter sign-in.', 'error');
    }
  }, [signInOpenRouter]);

  const refreshConversations = useCallback(async () => {
    try {
      const list = await api.listConversations();
      setConversations(list);
      const current = activeIdRef.current;
      if (current) {
        const match = list.find((c) => c.id === current);
        if (match) setActiveConversation(match);
      }
    } catch {
      /* keep existing list */
    }
  }, []);

  const loadConversation = useCallback(async (id: string) => {
    setActiveConversationId(id);
    setLoadingConv(true);
    setConvError(null);
    setMessages([]);
    setActiveConversation(null);
    try {
      const detail = await api.getConversation(id);
      if (activeIdRef.current !== id) return;
      setActiveConversation(detail.conversation);
      setMessages(detail.messages);
    } catch (e: any) {
      if (activeIdRef.current !== id) return;
      setConvError(e?.message || 'Could not load this conversation.');
    } finally {
      if (activeIdRef.current === id) setLoadingConv(false);
    }
  }, []);

  const saveSettings = useCallback(
    async (patch: SettingsPatch, keys?: Partial<Record<KeyName, string | null>>): Promise<Settings> => {
      let updated = await api.updateSettings(patch, keys);
      const st = await refreshStatus(updated);
      // If the chosen model is not offered by the active provider, use a good default model.
      if (st && st.connected) {
        const offered = Boolean(updated.model) && st.models.some((m) => m.id === updated.model);
        if (!offered) {
          const pick = defaultModelFor(st.provider, st.models.map((m) => m.id));
          if (pick) {
            updated = await api.updateSettings({ model: pick });
            await refreshStatus(updated);
          }
        }
      }
      settingsRef.current = updated;
      setSettings(updated);
      applyTheme(updated.theme);
      return updated;
    },
    [refreshStatus],
  );

  const changeTheme = useCallback(
    async (theme: ThemeChoice) => {
      applyTheme(theme);
      setSettings((prev) => {
        if (!prev) return prev;
        const next = { ...prev, theme };
        settingsRef.current = next;
        return next;
      });
      try {
        const updated = await api.updateSettings({ theme });
        settingsRef.current = updated;
        setSettings(updated);
      } catch (e: any) {
        toast(e?.message || 'Could not save the theme.', 'error');
      }
    },
    [],
  );

  /* ---------- chat streaming ---------- */

  const runStream = useCallback(
    async (
      convId: string,
      mode: 'send' | 'regenerate',
      payload: { content: string; attachmentIds: string[] } | null,
      tempUserId: string | null,
    ) => {
      const tempAsstId = `temp-a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const placeholder: Message = {
        id: tempAsstId,
        conversationId: convId,
        role: 'assistant',
        content: '',
        reasoning: '',
        status: 'streaming',
        createdAt: Date.now(),
      };
      setMessages((prev) => [...prev, placeholder]);
      markStreaming(true);
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      streamingConvRef.current = convId;
      let asstId = tempAsstId;
      let streamStarted = false;

      const patchAsst = (fn: (m: Message) => Message) => {
        setMessages((prev) => prev.map((m) => (m.id === asstId ? fn(m) : m)));
      };

      const handlers: StreamHandlers = {
        onMeta: (d) => {
          streamStarted = true;
          const na = d.assistantMessageId || d.assistantMessage?.id;
          const nu = d.userMessageId || d.userMessage?.id;
          if (na || nu) {
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id === tempAsstId && na) return { ...m, id: na };
                if (tempUserId && m.id === tempUserId && nu) return { ...m, id: nu };
                return m;
              }),
            );
          }
          if (na) asstId = na;
          if (d.conversation) setActiveConversation(d.conversation);
        },
        onDelta: (t) => {
          streamStarted = true;
          patchAsst((m) => ({ ...m, content: m.content + t }));
        },
        onReasoning: (t) => {
          streamStarted = true;
          patchAsst((m) => ({ ...m, reasoning: (m.reasoning || '') + t }));
        },
        onTool: (step) => {
          streamStarted = true;
          patchAsst((m) => ({ ...m, tools: [...(m.tools || []), step] }));
        },
        onApproval: (a) => {
          streamStarted = true;
          patchAsst((m) => ({
            ...m,
            approvals: [...(m.approvals || []), { id: a.id, name: a.name, args: a.args, status: 'pending' as const }],
          }));
        },
        onDone: (d) => {
          streamStarted = true;
          patchAsst((m) =>
            d.message
              ? { ...d.message, conversationId: convId, status: d.message.status || 'complete', approvals: m.approvals }
              : { ...m, status: 'complete' },
          );
        },
        onError: (msg) => patchAsst((m) => ({ ...m, status: 'error', error: msg })),
      };

      try {
        if (mode === 'send' && payload) {
          await api.sendMessage(convId, payload, handlers, ctrl.signal);
        } else {
          await api.regenerate(convId, handlers, ctrl.signal);
        }
        patchAsst((m) => (m.status === 'streaming' ? { ...m, status: 'complete' } : m));
      } catch (err: any) {
        if (interruptedRef.current) {
          // The page was hidden mid-stream (for example, the app was backgrounded).
          // iOS suspends the process and the connection drops; keep the partial reply.
          patchAsst((m) => ({
            ...m,
            status: 'error',
            error: 'You left the app before the reply finished. Tap retry to continue.',
            interrupted: true,
          }));
        } else if (err?.name === 'AbortError' || ctrl.signal.aborted) {
          patchAsst((m) => ({ ...m, status: 'stopped' }));
        } else {
          // No stream started means the server refused before saving the user message.
          const unsaved = !streamStarted;
          patchAsst((m) => ({
            ...m,
            status: 'error',
            error: err?.message || 'Something went wrong while contacting the provider.',
            unsaved,
          }));
        }
      } finally {
        interruptedRef.current = false;
        markStreaming(false);
        abortRef.current = null;
        streamingConvRef.current = null;
        void refreshConversations();
        void refreshStatus();
      }
    },
    [refreshConversations, refreshStatus],
  );

  const connected = Boolean(status?.connected);

  const beginSend = useCallback(
    (convId: string, text: string, attachments: Attachment[]) => {
      const tempUserId = `temp-u-${Date.now()}`;
      const userMsg: Message = {
        id: tempUserId,
        conversationId: convId,
        role: 'user',
        content: text,
        attachments,
        status: 'complete',
        createdAt: Date.now(),
      };
      setMessages((prev) => [...prev, userMsg]);
      void runStream(convId, 'send', { content: text, attachmentIds: attachments.map((a) => a.id) }, tempUserId);
    },
    [runStream],
  );

  const handleSend = useCallback(
    async (text: string, attachments: Attachment[]): Promise<boolean> => {
      const s = settingsRef.current;
      if (!s) return false;
      if (!connected) {
        toast('AI is disconnected. Connect a provider in Settings first.', 'error');
        return false;
      }
      if (streamingRef.current) return false;

      let convId = activeIdRef.current;
      if (!convId) {
        try {
          const conv = await api.createConversation({});
          convId = conv.id;
          setActiveConversationId(conv.id);
          setActiveConversation(conv);
          setMessages([]);
          setConversations((prev) => [conv, ...prev.filter((c) => c.id !== conv.id)]);
          replaceRoute(`/chat/${conv.id}`);
        } catch (e: any) {
          toast(e?.message || 'Could not create a new chat.', 'error');
          return false;
        }
      }
      beginSend(convId, text, attachments);
      return true;
    },
    [beginSend, connected, replaceRoute],
  );

  const handleRetry = useCallback(async () => {
    const convId = activeIdRef.current;
    if (!convId || streamingRef.current) return;
    if (!connected) {
      toast('AI is disconnected. Connect a provider in Settings first.', 'error');
      return;
    }
    let lastUser = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        lastUser = i;
        break;
      }
    }
    if (lastUser < 0) return;
    const lastUserMsg = messages[lastUser];
    let lastAssistant: Message | null = null;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') {
        lastAssistant = messages[i];
        break;
      }
    }
    if (lastAssistant && lastAssistant.status === 'error' && lastAssistant.interrupted) {
      // Re-run the last request. If the app was hidden before the stream opened,
      // the server may not have kept the user message, so send it again.
      let serverHasUser = false;
      try {
        const detail = await api.getConversation(convId);
        for (let i = detail.messages.length - 1; i >= 0; i--) {
          if (detail.messages[i].role === 'user') {
            serverHasUser = detail.messages[i].content === lastUserMsg.content;
            break;
          }
        }
      } catch {
        // Cannot check now. Try to regenerate and show its error if it fails.
        serverHasUser = true;
      }
      if (!serverHasUser) {
        setMessages(messages.slice(0, lastUser));
        beginSend(convId, lastUserMsg.content, lastUserMsg.attachments || []);
        return;
      }
    }
    if (lastAssistant && lastAssistant.status === 'error' && lastAssistant.unsaved) {
      // The first attempt never reached the provider, so the server has no user message to regenerate.
      setMessages(messages.slice(0, lastUser));
      beginSend(convId, lastUserMsg.content, lastUserMsg.attachments || []);
      return;
    }
    setMessages(messages.slice(0, lastUser + 1));
    void runStream(convId, 'regenerate', null, null);
  }, [beginSend, connected, messages, runStream]);

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleApproval = useCallback((messageId: string, approvalId: string, approved: boolean) => {
    const mark = (status: 'pending' | 'approved' | 'denied') =>
      setMessages((prev) =>
        prev.map((m) =>
          m.id !== messageId
            ? m
            : {
                ...m,
                approvals: (m.approvals || []).map((a) => (a.id === approvalId ? { ...a, status } : a)),
              },
        ),
      );
    mark(approved ? 'approved' : 'denied');
    void api.respondApproval(approvalId, approved).catch((e: any) => {
      mark('pending');
      toast(e?.message || 'Could not send your answer. Try again.', 'error');
    });
  }, []);

  /* ---------- conversation actions ---------- */

  const handleNewChat = useCallback(() => {
    setPickerOpen(false);
    if (route.name === 'chat' && !route.id && messages.length === 0 && !activeIdRef.current) {
      setActiveConversationId(null);
      setActiveConversation(null);
      setMessages([]);
    }
    navigate('/');
  }, [navigate, route, messages.length]);

  const handleOpenConversation = useCallback(
    (id: string) => {
      setPickerOpen(false);
      navigate(`/chat/${id}`);
    },
    [navigate],
  );

  const handleDeleteConversation = useCallback(
    async (id: string) => {
      if (!window.confirm('Delete this chat? This cannot be undone.')) return;
      try {
        if (id === activeIdRef.current) abortRef.current?.abort();
        await api.deleteConversation(id);
        setConversations((prev) => prev.filter((c) => c.id !== id));
        if (id === activeIdRef.current) {
          setActiveConversationId(null);
          setActiveConversation(null);
          setMessages([]);
          navigate('/');
        }
        toast('Chat deleted.', 'success');
      } catch (e: any) {
        toast(e?.message || 'Could not delete the chat.', 'error');
      }
    },
    [navigate],
  );

  const handleRenameConversation = useCallback(async (id: string, title: string) => {
    try {
      const updated = await api.updateConversation(id, { title });
      setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, ...updated } : c)));
      if (activeIdRef.current === id) setActiveConversation((prev) => (prev ? { ...prev, ...updated } : updated));
    } catch (e: any) {
      toast(e?.message || 'Could not rename the chat.', 'error');
    }
  }, []);

  const handleMoveToProject = useCallback(
    async (projectId: string | null) => {
      const id = activeIdRef.current;
      if (!id) return;
      try {
        const updated = await api.updateConversation(id, { projectId });
        setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, ...updated } : c)));
        setActiveConversation((prev) => (prev ? { ...prev, ...updated } : updated));
        toast(projectId ? 'Chat moved to project.' : 'Chat removed from project.', 'success');
      } catch (e: any) {
        toast(e?.message || 'Could not move the chat.', 'error');
      }
    },
    [],
  );

  /* ---------- model selection ---------- */

  const handleSelectModel = useCallback(
    async (provider: string, model: string) => {
      try {
        const s = settingsRef.current;
        // When the fallback provider is answering, keep the selected provider and change only the model.
        const fallbackActive = Boolean(status?.usingFallback && provider === status.fallbackProvider);
        const updated = await api.updateSettings(fallbackActive ? { model } : { provider, model });
        settingsRef.current = updated;
        setSettings(updated);
        void refreshStatus(updated).then(() => {
          if (s && updated.model) toast(`Model set to ${updated.model}`, 'success');
        });
      } catch (e: any) {
        toast(e?.message || 'Could not switch the model.', 'error');
      }
    },
    [refreshStatus, status],
  );

  /* ---------- projects ---------- */

  const handleCreateProject = useCallback(
    async (input: { name: string; description: string; instructions: string }): Promise<Project | null> => {
      try {
        const created = await api.createProject(input);
        setProjects((prev) => [created, ...prev]);
        toast('Project created.', 'success');
        return created;
      } catch (e: any) {
        toast(e?.message || 'Could not create the project.', 'error');
        return null;
      }
    },
    [],
  );

  const handleUpdateProject = useCallback(
    async (id: string, patch: { name?: string; description?: string; instructions?: string }): Promise<Project | null> => {
      try {
        const updated = await api.updateProject(id, patch);
        setProjects((prev) => prev.map((p) => (p.id === id ? { ...p, ...updated } : p)));
        toast('Project saved.', 'success');
        return updated;
      } catch (e: any) {
        toast(e?.message || 'Could not save the project.', 'error');
        return null;
      }
    },
    [],
  );

  const handleDeleteProject = useCallback(
    async (id: string) => {
      try {
        await api.deleteProject(id);
        setProjects((prev) => prev.filter((p) => p.id !== id));
        setConversations((prev) => prev.map((c) => (c.projectId === id ? { ...c, projectId: null } : c)));
        if (route.name === 'project' && route.id === id) navigate('/projects');
        toast('Project deleted. Its chats are still in your history.', 'success');
      } catch (e: any) {
        toast(e?.message || 'Could not delete the project.', 'error');
      }
    },
    [navigate, route],
  );

  const handleNewChatInProject = useCallback(
    async (projectId: string) => {
      try {
        const conv = await api.createConversation({ projectId });
        setConversations((prev) => [conv, ...prev.filter((c) => c.id !== conv.id)]);
        navigate(`/chat/${conv.id}`);
      } catch (e: any) {
        toast(e?.message || 'Could not start a chat in this project.', 'error');
      }
    },
    [navigate],
  );

  /* ---------- memories ---------- */

  const handleCreateMemory = useCallback(async (content: string): Promise<boolean> => {
    try {
      const created = await api.createMemory(content);
      setMemories((prev) => [created, ...prev]);
      toast('Memory added.', 'success');
      return true;
    } catch (e: any) {
      toast(e?.message || 'Could not add the memory.', 'error');
      return false;
    }
  }, []);

  const handleUpdateMemory = useCallback(async (id: string, patch: { content?: string; enabled?: boolean }) => {
    try {
      const updated = await api.updateMemory(id, patch);
      setMemories((prev) => prev.map((m) => (m.id === id ? { ...m, ...updated } : m)));
    } catch (e: any) {
      toast(e?.message || 'Could not update the memory.', 'error');
    }
  }, []);

  const handleDeleteMemory = useCallback(async (id: string) => {
    try {
      await api.deleteMemory(id);
      setMemories((prev) => prev.filter((m) => m.id !== id));
      toast('Memory deleted.', 'success');
    } catch (e: any) {
      toast(e?.message || 'Could not delete the memory.', 'error');
    }
  }, []);

  /* ---------- render ---------- */

  if (booting) {
    return (
      <div className="boot">
        <div className="boot-mark">
          <OpusMark size={26} />
        </div>
        <div className="boot-text">Opening Opus Shell…</div>
      </div>
    );
  }

  if (bootError || !settings) {
    return (
      <div className="boot">
        <div className="boot-mark">
          <OpusMark size={26} />
        </div>
        <div className="boot-text">Could not open Opus Shell</div>
        <div className="boot-sub">{bootError || 'The server did not respond.'}</div>
        {api.isRemoteServer() && <div className="boot-sub">Remote server: {api.serverBaseUrl()}</div>}
        <div className="test-row" style={{ justifyContent: 'center' }}>
          <button type="button" className="btn primary" onClick={() => void loadAll()}>
            Try again
          </button>
          {api.isRemoteServer() && window.opusDesktop && (
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                void window.opusDesktop?.setRemoteServer('');
              }}
            >
              Use local server
            </button>
          )}
        </div>
      </div>
    );
  }

  const activeView =
    route.name === 'project' ? 'projects' : route.name === 'chat' ? 'chats' : route.name;
  const activeProjectForChat =
    activeConversation?.projectId ? projects.find((p) => p.id === activeConversation.projectId) ?? null : null;

  return (
    <div className="app">
      <Sidebar
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        conversations={conversations}
        projects={projects}
        activeConversationId={activeId}
        activeView={activeView}
        theme={settings.theme}
        onToggleTheme={() => void changeTheme(settings.theme === 'dark' ? 'light' : 'dark')}
        onNewChat={handleNewChat}
        onOpenConversation={handleOpenConversation}
        onDeleteConversation={(id) => void handleDeleteConversation(id)}
        onRenameConversation={(id, title) => void handleRenameConversation(id, title)}
        onNavigate={navigate}
      />

      <main className="main">
        {route.name === 'chat' && (
          <ChatView
            conversation={activeConversation}
            project={activeProjectForChat}
            projects={projects}
            messages={messages}
            loading={loadingConv}
            loadError={convError}
            streaming={streaming}
            settings={settings}
            status={status}
            connected={connected}
            onSend={handleSend}
            onStop={handleStop}
            onApproval={handleApproval}
            onRetry={handleRetry}
            onReload={() => {
              if (activeIdRef.current) void loadConversation(activeIdRef.current);
            }}
            onOpenSidebar={() => setSidebarOpen(true)}
            onOpenSettings={() => navigate('/settings')}
            onOpenModelPicker={() => setPickerOpen(true)}
            onRenameConversation={(title) => {
              if (activeId) void handleRenameConversation(activeId, title);
            }}
            onMoveToProject={(pid) => void handleMoveToProject(pid)}
            onSignInOpenRouter={window.opusDesktop?.openRouterLogin ? () => void signInOpenRouter() : undefined}
            signingInOpenRouter={signingInOpenRouter}
          />
        )}

        {(route.name === 'projects' || route.name === 'project') && (
          <ProjectsView
            projects={projects}
            conversations={conversations}
            activeProjectId={route.name === 'project' ? route.id : null}
            onOpenSidebar={() => setSidebarOpen(true)}
            onOpenProject={(id) => navigate(`/projects/${id}`)}
            onBack={() => navigate('/projects')}
            onCreate={handleCreateProject}
            onUpdate={handleUpdateProject}
            onDelete={handleDeleteProject}
            onOpenConversation={handleOpenConversation}
            onNewChatInProject={handleNewChatInProject}
          />
        )}

        {route.name === 'memory' && (
          <MemoryView
            memories={memories}
            memoryEnabled={settings.memoryEnabled}
            onOpenSidebar={() => setSidebarOpen(true)}
            onCreate={handleCreateMemory}
            onUpdate={handleUpdateMemory}
            onDelete={handleDeleteMemory}
            onOpenSettings={() => navigate('/settings')}
          />
        )}

        {route.name === 'settings' && (
          <SettingsView
            settings={settings}
            status={status}
            onOpenSidebar={() => setSidebarOpen(true)}
            onSave={saveSettings}
            onThemeChange={(theme) => void changeTheme(theme)}
            onReloadStatus={async () => {
              await refreshStatus();
              toast('Provider status refreshed.', 'info');
            }}
            onSignInOpenRouter={window.opusDesktop?.openRouterLogin ? () => void signInOpenRouter() : undefined}
            signingInOpenRouter={signingInOpenRouter}
            onConnectOpenRouter={() => void connectOpenRouter()}
            connectingOpenRouter={signingInOpenRouter}
          />
        )}
      </main>

      <ModelPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        settings={settings}
        status={status}
        onSelect={(provider, model) => void handleSelectModel(provider, model)}
        onOpenSettings={() => navigate('/settings')}
      />

      <Toaster />
    </div>
  );
}
