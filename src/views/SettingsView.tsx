import { useEffect, useMemo, useState } from 'react';
import { getAppInfo, getModels, getUsage } from '../api';
import type { AppInfo, DesktopServerConfig, KeyName, PcAccessMode, ProviderMeta, ReasoningLevel, Settings, SettingsPatch, Status, ThemeChoice, UsageSummary } from '../types';
import { formatTokens } from '../format';
import { toast } from '../components/toast';
import { AlertIcon, CheckIcon, MenuIcon, MonitorIcon, MoonIcon, SunIcon } from '../components/Icons';
import {
  getDevicePrefs,
  saveDevicePrefs,
  type DevicePrefs,
  type PhoneFont,
  type ReturnKeyMode,
  type TextSize,
} from '../prefs';

interface SettingsViewProps {
  settings: Settings;
  status: Status | null;
  onOpenSidebar: () => void;
  onSave: (
    patch: SettingsPatch,
    keys?: Partial<Record<KeyName, string | null>>,
  ) => Promise<Settings>;
  onThemeChange: (theme: ThemeChoice) => void;
  onReloadStatus: () => Promise<void>;
  /** Desktop only: one-click sign-in to the user's own free OpenRouter account. */
  onSignInOpenRouter?: () => void;
  signingInOpenRouter?: boolean;
  /** OpenRouter "Connect in 1 click": native sign-in on iPhone, OAuth PKCE in the browser. */
  onConnectOpenRouter?: () => void;
  connectingOpenRouter?: boolean;
}

const PROVIDERS: ProviderMeta[] = [
  {
    id: 'ollama',
    name: 'Ollama',
    tagline: 'Runs on your own machine. No key and no cost.',
    free: true,
    local: true,
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    tagline: 'Free models only (marked :free). You need a free OpenRouter key.',
    keyName: 'openrouter',
    keyLabel: 'OpenRouter API key',
    keyPlaceholder: 'sk-or-v1-…',
    keyUrl: 'https://openrouter.ai/keys',
    free: true,
    local: false,
  },
  {
    id: 'groq',
    name: 'Groq',
    tagline: 'Free tier with fast open models. You need a free Groq key.',
    keyName: 'groq',
    keyLabel: 'Groq API key',
    keyPlaceholder: 'gsk_…',
    keyUrl: 'https://console.groq.com/keys',
    free: true,
    local: false,
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    tagline: 'Free tier from Google AI Studio. You need a free Gemini key.',
    keyName: 'gemini',
    keyLabel: 'Gemini API key',
    keyPlaceholder: 'AIza…',
    keyUrl: 'https://aistudio.google.com/apikey',
    free: true,
    local: false,
  },
  {
    id: 'custom',
    name: 'Custom endpoint',
    tagline: 'Any OpenAI-compatible server: LM Studio, vLLM, llama.cpp and more.',
    keyName: 'custom',
    keyLabel: 'API key (optional)',
    keyPlaceholder: 'Leave empty if your server has no key',
    free: true,
    local: true,
  },
];

const REASONING_OPTIONS: { value: ReasoningLevel; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'No extra reasoning requested.' },
  { value: 'low', label: 'Low', hint: 'A little reasoning when the model supports it.' },
  { value: 'medium', label: 'Medium', hint: 'Balanced reasoning depth.' },
  { value: 'high', label: 'High', hint: 'More reasoning for hard problems. Slower.' },
];

export default function SettingsView({
  settings,
  status,
  onOpenSidebar,
  onSave,
  onThemeChange,
  onReloadStatus,
  onSignInOpenRouter,
  signingInOpenRouter,
  onConnectOpenRouter,
  connectingOpenRouter,
}: SettingsViewProps) {
  const [provider, setProvider] = useState(settings.provider);
  const [fallbackProvider, setFallbackProvider] = useState(settings.fallbackProvider);
  const [ollamaUrl, setOllamaUrl] = useState(settings.ollamaUrl);
  const [customBaseUrl, setCustomBaseUrl] = useState(settings.customBaseUrl);
  const [systemPrompt, setSystemPrompt] = useState(settings.systemPrompt);
  const [temperature, setTemperature] = useState(settings.temperature);
  const [reasoning, setReasoning] = useState<ReasoningLevel>(settings.reasoning);
  const [memoryEnabled, setMemoryEnabled] = useState(settings.memoryEnabled);
  const [pcAccessMode, setPcAccessMode] = useState<PcAccessMode>(settings.pcAccessMode);
  const [pcWorkspace, setPcWorkspace] = useState(settings.pcWorkspace);
  const [theme, setTheme] = useState<ThemeChoice>(settings.theme);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [keyInputs, setKeyInputs] = useState<Record<KeyName, string>>({
    openrouter: '',
    groq: '',
    gemini: '',
    custom: '',
  });
  const [prefs, setPrefs] = useState<DevicePrefs>(() => getDevicePrefs());
  const [manualKeyOpen, setManualKeyOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [savedFlash, setSavedFlash] = useState(false);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [checkingServer, setCheckingServer] = useState(false);

  // Desktop app only: target server (local or a remote Opus Shell server you host).
  const bridge = window.opusDesktop;
  const [serverConfig, setServerConfig] = useState<DesktopServerConfig | null>(null);
  const [serverMode, setServerMode] = useState<'local' | 'remote'>('local');
  const [remoteUrlInput, setRemoteUrlInput] = useState('');
  const [testingRemote, setTestingRemote] = useState(false);
  const [remoteTest, setRemoteTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [applyingServer, setApplyingServer] = useState(false);

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    bridge
      .getServerConfig()
      .then((cfg) => {
        if (!alive) return;
        setServerConfig(cfg);
        setServerMode(cfg.remoteUrl ? 'remote' : 'local');
        setRemoteUrlInput(cfg.remoteUrl || '');
      })
      .catch(() => {
        /* no desktop bridge available */
      });
    return () => {
      alive = false;
    };
  }, [bridge]);

  const testRemote = async () => {
    if (!bridge) return;
    setTestingRemote(true);
    setRemoteTest(null);
    try {
      const res = await bridge.testRemoteServer(remoteUrlInput.trim());
      setRemoteTest({ ok: res.ok, message: res.message });
    } catch (e: any) {
      setRemoteTest({ ok: false, message: e?.message || 'The test failed.' });
    } finally {
      setTestingRemote(false);
    }
  };

  const applyServer = async () => {
    if (!bridge) return;
    setApplyingServer(true);
    setRemoteTest(null);
    try {
      const target = serverMode === 'remote' ? remoteUrlInput.trim() : '';
      const res = await bridge.setRemoteServer(target);
      if (!res.ok) {
        setRemoteTest({ ok: false, message: res.error || 'Could not save the server address.' });
        setApplyingServer(false);
        return;
      }
      // The app window reloads from the main process. Stay busy until it unloads.
      window.setTimeout(() => setApplyingServer(false), 5000);
    } catch (e: any) {
      setRemoteTest({ ok: false, message: e?.message || 'Could not save the server address.' });
      setApplyingServer(false);
    }
  };

  const checkServer = async () => {
    setCheckingServer(true);
    setServerError(null);
    try {
      setAppInfo(await getAppInfo());
    } catch (e: any) {
      setAppInfo(null);
      setServerError(e?.message || 'The local Opus Shell server did not answer.');
    } finally {
      setCheckingServer(false);
    }
  };

  useEffect(() => {
    void checkServer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync form when settings reload from the server (e.g. theme quick toggle).
  useEffect(() => {
    setProvider(settings.provider);
    setFallbackProvider(settings.fallbackProvider);
    setOllamaUrl(settings.ollamaUrl);
    setCustomBaseUrl(settings.customBaseUrl);
    setSystemPrompt(settings.systemPrompt);
    setTemperature(settings.temperature);
    setReasoning(settings.reasoning);
    setMemoryEnabled(settings.memoryEnabled);
    setPcAccessMode(settings.pcAccessMode);
    setPcWorkspace(settings.pcWorkspace);
    setTheme(settings.theme);
  }, [settings]);

  useEffect(() => {
    let alive = true;
    getUsage()
      .then((u) => {
        if (alive) setUsage(u);
      })
      .catch(() => {
        if (alive) setUsage(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  const dirty = useMemo(() => {
    return (
      provider !== settings.provider ||
      fallbackProvider !== settings.fallbackProvider ||
      ollamaUrl !== settings.ollamaUrl ||
      customBaseUrl !== settings.customBaseUrl ||
      systemPrompt !== settings.systemPrompt ||
      temperature !== settings.temperature ||
      reasoning !== settings.reasoning ||
      memoryEnabled !== settings.memoryEnabled ||
      pcAccessMode !== settings.pcAccessMode ||
      pcWorkspace.trim() !== settings.pcWorkspace ||
      theme !== settings.theme ||
      (Object.keys(keyInputs) as KeyName[]).some((k) => keyInputs[k].trim().length > 0)
    );
  }, [provider, fallbackProvider, ollamaUrl, customBaseUrl, systemPrompt, temperature, reasoning, memoryEnabled, pcAccessMode, pcWorkspace, theme, keyInputs, settings]);

  const buildPatch = (): SettingsPatch => ({
    provider,
    fallbackProvider,
    ollamaUrl: ollamaUrl.trim(),
    customBaseUrl: customBaseUrl.trim(),
    systemPrompt,
    temperature,
    reasoning,
    memoryEnabled,
    pcAccessMode,
    pcWorkspace: pcWorkspace.trim(),
    theme,
  });

  const buildKeys = (): Partial<Record<KeyName, string | null>> => {
    const out: Partial<Record<KeyName, string | null>> = {};
    (Object.keys(keyInputs) as KeyName[]).forEach((k) => {
      const v = keyInputs[k].trim();
      if (v) out[k] = v;
    });
    return out;
  };

  const save = async (): Promise<boolean> => {
    setSaving(true);
    try {
      const keys = buildKeys();
      const updated = await onSave(buildPatch(), Object.keys(keys).length ? keys : undefined);
      setKeyInputs({ openrouter: '', groq: '', gemini: '', custom: '' });
      setProvider(updated.provider);
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 1600);
      return true;
    } catch (e: any) {
      toast(e?.message || 'Could not save settings.', 'error');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const removeKey = async (name: KeyName) => {
    try {
      await onSave({}, { [name]: null });
      toast('Key removed.', 'success');
    } catch (e: any) {
      toast(e?.message || 'Could not remove the key.', 'error');
    }
  };

  const testProvider = async (id: string) => {
    setTesting(id);
    setTestResults((prev) => ({ ...prev, [id]: { ok: true, message: 'Testing…' } }));
    try {
      if (dirty) {
        const ok = await save();
        if (!ok) {
          setTestResults((prev) => ({ ...prev, [id]: { ok: false, message: 'Fix the save error first.' } }));
          return;
        }
      }
      const res = await getModels(id);
      const own = res.providers.find((p) => p.id === id);
      const ok = own ? own.connected : res.connected;
      const reason = own?.reason || res.reason;
      if (ok) {
        const count = res.models.length;
        setTestResults((prev) => ({
          ...prev,
          [id]: { ok: true, message: `Connected. ${count} model${count === 1 ? '' : 's'} available.` },
        }));
      } else {
        setTestResults((prev) => ({
          ...prev,
          [id]: { ok: false, message: reason || 'Could not connect. Check the settings and try again.' },
        }));
      }
    } catch (e: any) {
      setTestResults((prev) => ({
        ...prev,
        [id]: { ok: false, message: e?.message || 'Connection test failed.' },
      }));
    } finally {
      setTesting(null);
    }
  };

  const providerStatus = (id: string) => status?.providers?.find((p) => p.id === id);
  const activeMeta = PROVIDERS.find((p) => p.id === provider);
  const isRemote = Boolean(serverConfig?.remoteUrl);
  const inDesktop = Boolean(serverConfig) || Boolean(appInfo?.desktop);
  const canApplyServer = serverMode === 'remote' ? remoteUrlInput.trim().length > 0 : isRemote;
  const themeOptions: { value: ThemeChoice; label: string; icon: React.ReactNode }[] = [
    { value: 'light', label: 'Light', icon: <SunIcon size={15} /> },
    { value: 'dark', label: 'Dark', icon: <MoonIcon size={15} /> },
    { value: 'system', label: 'System', icon: <MonitorIcon size={16} /> },
  ];
  const textSizeOptions: { value: TextSize; label: string }[] = [
    { value: 'small', label: 'Small' },
    { value: 'normal', label: 'Normal' },
    { value: 'large', label: 'Large' },
    { value: 'xlarge', label: 'XL' },
  ];
  const fontOptions: { value: PhoneFont; label: string }[] = [
    { value: 'serif', label: 'Serif' },
    { value: 'sans', label: 'Sans' },
  ];
  const returnKeyOptions: { value: ReturnKeyMode; label: string }[] = [
    { value: 'newline', label: 'New line' },
    { value: 'send', label: 'Send' },
  ];

  // Device comfort settings apply at once and are saved on this device.
  const updatePrefs = (patch: Partial<DevicePrefs>) => {
    const next = { ...prefs, ...patch };
    saveDevicePrefs(next);
    setPrefs(next);
  };

  return (
    <div className="page settings-page">
      <header className="page-head">
        <button type="button" className="icon-btn mobile-only" onClick={onOpenSidebar} aria-label="Open sidebar">
          <MenuIcon size={20} />
        </button>
        <div className="page-head-main">
          <h1 className="page-title">Settings</h1>
          <p className="page-sub">Choose how Opus Shell looks and which AI provider it talks to.</p>
        </div>
        <div className="page-head-actions">
          {savedFlash && (
            <span className="saved-flag">
              <CheckIcon size={14} /> Saved
            </span>
          )}
          <button type="button" className="btn primary" onClick={() => void save()} disabled={saving || !dirty}>
            {saving ? 'Saving…' : dirty ? 'Save changes' : 'Saved'}
          </button>
        </div>
      </header>

      <div className="settings-grid">
        <section className="card">
          <div className="card-head">
            <h2>Appearance</h2>
            <p>Light is warm neutral. Dark is true black. Your choice is saved on this device and on the server.</p>
          </div>
          <div className="segmented" role="radiogroup" aria-label="Theme">
            {themeOptions.map((o) => (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={theme === o.value}
                className={`seg-btn${theme === o.value ? ' active' : ''}`}
                onClick={() => {
                  setTheme(o.value);
                  onThemeChange(o.value);
                }}
              >
                {o.icon}
                {o.label}
              </button>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Phone</h2>
            <p>Make the app easier to read and use on the iPhone. These settings are saved on this device and apply at once.</p>
          </div>

          <div className="field">
            <span>Text size</span>
            <div className="segmented four" role="radiogroup" aria-label="Text size">
              {textSizeOptions.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={prefs.textSize === o.value}
                  className={`seg-btn${prefs.textSize === o.value ? ' active' : ''}`}
                  onClick={() => updatePrefs({ textSize: o.value })}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className="hint">Changes the text size on the phone screen.</span>
          </div>

          <div className="field">
            <span>Font</span>
            <div className="segmented" role="radiogroup" aria-label="Font">
              {fontOptions.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={prefs.font === o.value}
                  className={`seg-btn${prefs.font === o.value ? ' active' : ''}`}
                  onClick={() => updatePrefs({ font: o.value })}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className="hint">Serif is the default Opus Shell font. Sans uses the phone system font.</span>
          </div>

          <div className="field">
            <span>Return key</span>
            <div className="segmented" role="radiogroup" aria-label="Return key">
              {returnKeyOptions.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={prefs.returnKey === o.value}
                  className={`seg-btn${prefs.returnKey === o.value ? ' active' : ''}`}
                  onClick={() => updatePrefs({ returnKey: o.value })}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className="hint">
              On the iPhone keyboard, Return adds a new line by default. Choose Send to send the message with Return.
            </span>
          </div>

          <div className="row switch-row">
            <div>
              <div className="row-title">Reduce motion</div>
              <div className="hint">Turns off animations and smooth scrolling.</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.reduceMotion}
              aria-label="Reduce motion"
              className={`switch${prefs.reduceMotion ? ' on' : ''}`}
              onClick={() => updatePrefs({ reduceMotion: !prefs.reduceMotion })}
            >
              <span className="switch-knob" />
            </button>
          </div>

          <div className="row switch-row">
            <div>
              <div className="row-title">Show model and token counts</div>
              <div className="hint">Shows the model name and token count under each reply.</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.showMeta}
              aria-label="Show model and token counts"
              className={`switch${prefs.showMeta ? ' on' : ''}`}
              onClick={() => updatePrefs({ showMeta: !prefs.showMeta })}
            >
              <span className="switch-knob" />
            </button>
          </div>
        </section>

        <section className="card server-card">
          <div className="card-head">
            <h2>Server</h2>
            <p>
              This app starts its own Opus Shell server on this computer when it opens, and connects to it
              automatically. The server stops when you close the app. You can also connect to a remote Opus Shell
              server that you host.
            </p>
          </div>

          <div className="field">
            <span>Connection</span>
            <div className="current-model">
              <span className={`dot ${appInfo?.ok ? 'on' : 'off'}`} />
              {appInfo?.ok ? (
                <strong>
                  {isRemote ? 'Connected to the remote Opus Shell server' : 'Connected to the local Opus Shell server'}
                </strong>
              ) : (
                <em>
                  {checkingServer
                    ? `Checking ${isRemote ? 'the remote' : 'the local'} server…`
                    : `The ${isRemote ? 'remote' : 'local'} server did not answer.`}
                </em>
              )}
            </div>
            <span className="hint">
              Address:{' '}
              <code>{isRemote && serverConfig ? serverConfig.remoteUrl : window.location.origin}</code>
            </span>
          </div>

          {bridge && (
            <div className="field">
              <span>Server address</span>
              <div className="segmented" role="radiogroup" aria-label="Server address">
                <button
                  type="button"
                  role="radio"
                  aria-checked={serverMode === 'local'}
                  className={`seg-btn${serverMode === 'local' ? ' active' : ''}`}
                  onClick={() => setServerMode('local')}
                >
                  This computer
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={serverMode === 'remote'}
                  className={`seg-btn${serverMode === 'remote' ? ' active' : ''}`}
                  onClick={() => setServerMode('remote')}
                >
                  Remote server
                </button>
              </div>
              {serverMode === 'remote' && (
                <>
                  <input
                    className="input"
                    type="url"
                    value={remoteUrlInput}
                    onChange={(e) => setRemoteUrlInput(e.target.value)}
                    placeholder="https://opus.example.com"
                    spellCheck={false}
                    aria-label="Remote server URL"
                  />
                  <span className="hint">
                    The address of the Opus Shell server you host, with no <code>/api</code> at the end. Start that
                    server with <code>HOST=0.0.0.0</code> and put it behind HTTPS before you connect.
                  </span>
                </>
              )}
              {serverMode === 'local' && (
                <span className="hint">
                  Use the server inside this app. It runs on this computer and stops when you close the app.
                </span>
              )}
              <div className="test-row">
                {serverMode === 'remote' && (
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => void testRemote()}
                    disabled={testingRemote || applyingServer || !remoteUrlInput.trim()}
                  >
                    {testingRemote ? 'Testing…' : 'Test remote server'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => void applyServer()}
                  disabled={applyingServer || !canApplyServer}
                >
                  {applyingServer
                    ? 'Switching…'
                    : serverMode === 'remote'
                      ? 'Connect and reload'
                      : isRemote
                        ? 'Use local server and reload'
                        : 'Using local server'}
                </button>
                {remoteTest && (
                  <span className={`test-result ${remoteTest.ok ? 'ok' : 'fail'}`} role="status">
                    {remoteTest.ok ? <CheckIcon size={14} /> : <AlertIcon size={14} />}
                    {remoteTest.message}
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="field">
            <span>Mode</span>
            <div className="current-model">
              {inDesktop ? 'Desktop app window' : 'Browser window'}
              {appInfo?.version ? ` · version ${appInfo.version}` : ''}
            </div>
          </div>

          {appInfo?.dataDir && (
            <div className="field">
              <span>Data folder</span>
              <div className="server-path">
                <code>{appInfo.dataDir}</code>
              </div>
              <span className="hint">
                {isRemote
                  ? 'Chats, settings, memories and uploaded files stay in this folder on the remote server. The local fallback server keeps its own separate data.'
                  : 'Chats, settings, memories and uploaded files stay in this folder on your computer.'}
              </span>
            </div>
          )}

          {isRemote && serverConfig?.localUrl && (
            <div className="field">
              <span>Local fallback</span>
              <span className="hint">
                <code>{serverConfig.localUrl.replace(/\/+$/, '')}</code> still runs on this computer and serves this
                window. It is not used for chats while the remote server is selected.
              </span>
            </div>
          )}

          <div className="test-row">
            <button type="button" className="btn ghost" onClick={() => void checkServer()} disabled={checkingServer}>
              {checkingServer ? 'Checking…' : 'Check server'}
            </button>
            {appInfo?.ok && (
              <span className="test-result ok" role="status">
                <CheckIcon size={14} /> Server is running
              </span>
            )}
            {serverError && (
              <span className="test-result fail" role="status">
                <AlertIcon size={14} /> {serverError}
              </span>
            )}
          </div>

          <div className="provider-reason">
            <AlertIcon size={14} /> The server handles chats, projects, memory and settings. It is not an AI
            server. For AI replies, connect an AI provider below (for example Ollama, or a free key).
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>PC access</h2>
            <p>
              Give every AI model access to this PC's files and terminal: list and read files, write files, and run
              commands inside one workspace folder. This works the same for every provider and model you choose.
            </p>
          </div>
          <div className="field">
            <span>Access mode</span>
            <div className="segmented" role="radiogroup" aria-label="PC access mode">
              {([
                { value: 'off', label: 'Off' },
                { value: 'ask', label: 'Ask for approval' },
                { value: 'full', label: 'Full access' },
              ] as { value: PcAccessMode; label: string }[]).map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={pcAccessMode === o.value}
                  className={`seg-btn${pcAccessMode === o.value ? ' active' : ''}`}
                  onClick={() => setPcAccessMode(o.value)}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className="hint">
              {pcAccessMode === 'off' && 'PC access is off. The AI cannot touch files or run commands.'}
              {pcAccessMode === 'ask' &&
                'The AI asks before every single action, even reading a file or listing a folder. Nothing runs until you tap Approve in the chat.'}
              {pcAccessMode === 'full' &&
                'The AI reads and writes files and runs commands in the workspace folder without asking. It can still only reach files inside that folder.'}
              {!pcAccessMode || (!pcWorkspace.trim() && pcAccessMode !== 'off' && ' PC access stays off until you add a folder.')}
            </span>
          </div>
          <label className="field">
            <span>Workspace folder</span>
            <input
              className="input"
              type="text"
              value={pcWorkspace}
              onChange={(e) => setPcWorkspace(e.target.value)}
              placeholder={navigator.platform.toLowerCase().includes('win') ? 'C:\\Users\\you\\project' : '/home/you/project'}
              spellCheck={false}
            />
            <span className="hint">
              Full path of the folder on the computer that runs this server. The AI cannot touch files outside this
              folder. Commands run in this folder. Save changes to apply.
            </span>
          </label>
          <div className="provider-reason">
            <AlertIcon size={14} /> PC tools run on the server computer with your user rights. Each step is shown in
            the chat with its output. Only use Full access with folders and models you trust.
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>AI provider</h2>
            <p>
              Opus Shell shows AI as disconnected until a provider answers. No fake models and no paid keys are
              required.
            </p>
          </div>

          <div className="provider-grid" role="radiogroup" aria-label="Provider">
            {PROVIDERS.map((p) => {
              const st = providerStatus(p.id);
              const selected = provider === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`provider-card${selected ? ' active' : ''}`}
                  onClick={() => setProvider(p.id)}
                >
                  <span className="provider-top">
                    <span className="provider-name">{p.name}</span>
                    <span className={`provider-badge ${st?.connected ? 'on' : 'off'}`}>
                      <span className={`dot ${st?.connected ? 'on' : 'off'}`} />
                      {st?.connected ? 'Connected' : 'Not connected'}
                    </span>
                  </span>
                  <span className="provider-tagline">{p.tagline}</span>
                  <span className="provider-tags">
                    {p.local && <span className="mini-tag">Local</span>}
                    {!p.keyName && <span className="mini-tag">No key</span>}
                    {p.keyName && <span className="mini-tag">Free key</span>}
                  </span>
                </button>
              );
            })}
          </div>

          <label className="field">
            <span>Default fallback</span>
            <select
              className="input"
              value={fallbackProvider}
              onChange={(e) => setFallbackProvider(e.target.value)}
              aria-label="Default fallback provider"
            >
              <option value="auto">Automatic (connected free providers)</option>
              <option value="">None (no fallback)</option>
              {PROVIDERS.filter((p) => p.keyName).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <span className="hint">
              Automatic is the default. When the selected provider is down or rate-limits (HTTP 429), Opus Shell tries
              the other connected free providers (OpenRouter, Groq, Google Gemini) in order. Pick one provider to use
              it first, or choose None to turn the fallback off. Each provider needs its own key in Settings or its
              environment variable, for example <code>GROQ_API_KEY</code>.
            </span>
          </label>

          {activeMeta && (
            <div className="provider-config">
              <div className="config-title">{activeMeta.name} connection</div>

              {activeMeta.id === 'openrouter' && (
                <div className="field">
                  <span>One-click setup</span>
                  <div className="test-row">
                    <button
                      type="button"
                      className="btn primary"
                      onClick={onConnectOpenRouter ?? onSignInOpenRouter}
                      disabled={
                        connectingOpenRouter ||
                        signingInOpenRouter ||
                        !(onConnectOpenRouter || onSignInOpenRouter)
                      }
                    >
                      {connectingOpenRouter || signingInOpenRouter ? 'Waiting for OpenRouter…' : 'Connect in 1 click'}
                    </button>
                    {settings.hasKeys.openrouter && (
                      <span className="test-result ok" role="status">
                        <CheckIcon size={14} /> Connected
                      </span>
                    )}
                  </div>
                  <span className="hint">
                    Opens openrouter.ai to sign in or make a free account (no card needed). No key to copy: Opus Shell
                    saves your own key on this device. Free models only: 20 requests a minute and 50 a day on the free
                    plan. After you connect, the model is set to <code>openrouter/free</code>, which picks an available
                    free model for each reply.
                  </span>
                  <button
                    type="button"
                    className="link-btn manual-key-toggle"
                    onClick={() => setManualKeyOpen((v) => !v)}
                    aria-expanded={manualKeyOpen}
                  >
                    {manualKeyOpen ? 'Hide manual key' : 'or paste key manually'}
                  </button>
                </div>
              )}

              {activeMeta.id === 'ollama' && (
                <label className="field">
                  <span>Ollama server URL</span>
                  <input
                    className="input"
                    type="url"
                    value={ollamaUrl}
                    onChange={(e) => setOllamaUrl(e.target.value)}
                    placeholder="http://localhost:11434"
                    spellCheck={false}
                  />
                  <span className="hint">
                    Start Ollama on your machine, then run <code>ollama pull llama3.2</code> to get a model. Opus
                    Shell talks to Ollama directly from the server.
                  </span>
                </label>
              )}

              {activeMeta.id === 'custom' && (
                <label className="field">
                  <span>Base URL</span>
                  <input
                    className="input"
                    type="url"
                    value={customBaseUrl}
                    onChange={(e) => setCustomBaseUrl(e.target.value)}
                    placeholder="http://localhost:1234/v1"
                    spellCheck={false}
                  />
                  <span className="hint">
                    The OpenAI-compatible base URL, usually ending in /v1. Models are loaded from its /models
                    endpoint and chosen in the chat box.
                  </span>
                </label>
              )}

              {activeMeta.keyName && (activeMeta.id !== 'openrouter' || manualKeyOpen) && (
                <label className="field">
                  <span>
                    {activeMeta.keyLabel}
                    {settings.hasKeys[activeMeta.keyName] && <em className="key-saved">Saved</em>}
                  </span>
                  <div className="key-row">
                    <input
                      className="input"
                      type="password"
                      autoComplete="off"
                      value={keyInputs[activeMeta.keyName]}
                      onChange={(e) => setKeyInputs((prev) => ({ ...prev, [activeMeta.keyName!]: e.target.value }))}
                      placeholder={
                        settings.hasKeys[activeMeta.keyName]
                          ? 'Stored on the server. Type to replace.'
                          : activeMeta.keyPlaceholder
                      }
                      spellCheck={false}
                    />
                    {settings.hasKeys[activeMeta.keyName] && (
                      <button
                        type="button"
                        className="btn ghost danger small"
                        onClick={() => void removeKey(activeMeta.keyName!)}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <span className="hint">
                    Keys stay in the server database and are never shown again.
                    {activeMeta.keyUrl && (
                      <>
                        {' '}
                        <a href={activeMeta.keyUrl} target="_blank" rel="noreferrer noopener">
                          Get a free key
                        </a>
                      </>
                    )}
                  </span>
                </label>
              )}

              <div className="test-row">
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => void testProvider(activeMeta.id)}
                  disabled={testing !== null || saving}
                >
                  {testing === activeMeta.id ? 'Testing…' : dirty ? 'Save and test connection' : 'Test connection'}
                </button>
                <button type="button" className="btn ghost" onClick={() => void onReloadStatus()}>
                  Refresh status
                </button>
                {testResults[activeMeta.id] && (
                  <span className={`test-result ${testResults[activeMeta.id].ok ? 'ok' : 'fail'}`} role="status">
                    {testResults[activeMeta.id].ok ? <CheckIcon size={14} /> : <AlertIcon size={14} />}
                    {testResults[activeMeta.id].message}
                  </span>
                )}
              </div>
              {providerStatus(activeMeta.id)?.reason && !testResults[activeMeta.id] && (
                <div className="provider-reason">
                  <AlertIcon size={14} /> {providerStatus(activeMeta.id)?.reason}
                </div>
              )}
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Model and reasoning</h2>
            <p>Pick the model from the chat box. These settings shape how replies are generated.</p>
          </div>

          <div className="field">
            <span>Current model</span>
            <div className="current-model">
              <span className={`dot ${status?.connected ? 'on' : 'off'}`} />
              {status?.connected && settings.model ? (
                <strong>{settings.model}</strong>
              ) : (
                <em>Disconnected — connect a provider, then choose a model in the chat box.</em>
              )}
            </div>
          </div>

          <div className="field">
            <span>Reasoning</span>
            <div className="segmented four" role="radiogroup" aria-label="Reasoning">
              {REASONING_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={reasoning === o.value}
                  className={`seg-btn${reasoning === o.value ? ' active' : ''}`}
                  onClick={() => setReasoning(o.value)}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className="hint">
              {REASONING_OPTIONS.find((o) => o.value === reasoning)?.hint} It is sent only to providers and models
              that support it.
            </span>
          </div>

          <label className="field">
            <span className="field-row">
              <span>Temperature</span>
              <span className="value-badge">{temperature.toFixed(1)}</span>
            </span>
            <input
              className="range"
              type="range"
              min={0}
              max={1.5}
              step={0.1}
              value={temperature}
              onChange={(e) => setTemperature(Number(e.target.value))}
              aria-label="Temperature"
            />
            <span className="hint">Lower is steadier. Higher is more creative.</span>
          </label>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Behaviour</h2>
            <p>Tell the assistant who it is and how it should reply.</p>
          </div>
          <label className="field">
            <span>Custom instructions</span>
            <textarea
              className="textarea"
              rows={4}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="Example: Reply in clear, simple English. Be brief and direct."
            />
            <span className="hint">Added to every conversation's system prompt.</span>
          </label>
          <div className="row switch-row">
            <div>
              <div className="row-title">Use memory in chats</div>
              <div className="hint">Enabled memories are added to the system prompt.</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={memoryEnabled}
              aria-label="Use memory in chats"
              className={`switch${memoryEnabled ? ' on' : ''}`}
              onClick={() => setMemoryEnabled((v) => !v)}
            >
              <span className="switch-knob" />
            </button>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Token usage</h2>
            <p>How many tokens the AI has used on this server. Each reply also shows its own count.</p>
          </div>
          {usage && usage.requests > 0 ? (
            <>
              <div className="usage-grid">
                <div className="usage-item">
                  <span className="usage-value">{formatTokens(usage.totalTokens)}</span>
                  <span className="usage-label">Total tokens</span>
                </div>
                <div className="usage-item">
                  <span className="usage-value">{formatTokens(usage.promptTokens)}</span>
                  <span className="usage-label">Input tokens</span>
                </div>
                <div className="usage-item">
                  <span className="usage-value">{formatTokens(usage.completionTokens)}</span>
                  <span className="usage-label">Output tokens</span>
                </div>
                <div className="usage-item">
                  <span className="usage-value">{usage.requests}</span>
                  <span className="usage-label">Replies</span>
                </div>
              </div>
              {usage.estimatedRequests > 0 && (
                <p className="hint">
                  {usage.estimatedRequests} of {usage.requests} replies did not get token counts from the provider.
                  Those counts are estimates (about 4 characters per token) and start with ~.
                </p>
              )}
            </>
          ) : (
            <p className="hint">No token usage recorded yet. Send a chat message and the count appears here.</p>
          )}
        </section>
      </div>
    </div>
  );
}
