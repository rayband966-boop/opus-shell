import { useEffect, useState } from 'react';
import { getModels } from '../api';
import type { ModelInfo, ProviderStatus, Settings, Status } from '../types';
import { AlertIcon, CheckIcon, ChevronDownIcon, RefreshIcon } from './Icons';

interface ModelPickerProps {
  open: boolean;
  onClose: () => void;
  settings: Settings;
  status: Status | null;
  onSelect: (provider: string, model: string) => void;
  onOpenSettings: () => void;
}

export default function ModelPicker({ open, onClose, settings, status, onSelect, onOpenSettings }: ModelPickerProps) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      // Live list from the active provider, or from the fallback provider when the active one is down.
      const res = await getModels();
      setModels(res.models);
    } catch (e: any) {
      setError(e?.message || 'Could not load models.');
      setModels([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setProviders(status?.providers ?? []);
      void load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    setProviders(status?.providers ?? []);
  }, [status]);

  if (!open) return null;

  const providerName = (id: string) => providers.find((p) => p.id === id)?.name || id;
  const activeProvider = models[0]?.provider || status?.provider || settings.provider;
  const activeStatus = providers.find((p) => p.id === activeProvider);

  return (
    <>
      <div className="popover-scrim" onClick={onClose} aria-hidden="true" />
      <div className="popover" role="dialog" aria-label="Choose a model">
        <div className="popover-head">
          <div>
            <div className="popover-title">Model</div>
            <div className="popover-sub">Live list from the active provider ({providerName(activeProvider)}).</div>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void load()}
            disabled={loading}
            aria-label="Refresh models"
            title="Refresh models"
          >
            <RefreshIcon size={15} className={loading ? 'spin' : ''} />
          </button>
        </div>

        <div className="popover-body">
          {loading && models.length === 0 && <div className="popover-note">Checking the provider…</div>}

          {!loading && error && (
            <div className="popover-empty">
              <AlertIcon size={16} />
              <span>{error}</span>
            </div>
          )}

          {!loading && !error && models.length === 0 && (
            <div className="popover-empty">
              <AlertIcon size={16} />
              <span>
                AI is disconnected. Connect Ollama, or add a free provider key in Settings. Groq is the default fallback and needs its own key.
              </span>
            </div>
          )}

          {models.length > 0 && (
            <div className="model-group">
              <div className="sidebar-label">{providerName(activeProvider)}</div>
              {models.map((m) => {
                const active = settings.model === m.id;
                return (
                  <button
                    key={`${m.provider}:${m.id}`}
                    type="button"
                    className={`model-item${active ? ' active' : ''}`}
                    onClick={() => {
                      onSelect(m.provider || activeProvider, m.id);
                      onClose();
                    }}
                  >
                    <span className="model-name">{m.name || m.id}</span>
                    <span className="model-meta">
                      {m.parameterSize || (m.contextLength ? `${Math.round(m.contextLength / 1000)}k ctx` : '')}
                    </span>
                    {active && <CheckIcon size={15} className="model-check" />}
                  </button>
                );
              })}
            </div>
          )}

          {providers.length > 0 && (
            <div className="provider-dots">
              {providers.map((p) => (
                <span key={p.id} className={`provider-dot ${p.connected ? 'on' : 'off'}`}>
                  <span className="dot" />
                  {p.name}
                  {activeProvider === p.id ? ' · active' : ''}
                </span>
              ))}
            </div>
          )}
          {activeStatus && !activeStatus.connected && activeStatus.reason && (
            <div className="popover-reason">{activeStatus.reason}</div>
          )}
        </div>

        <div className="popover-foot">
          <button
            type="button"
            className="btn ghost small"
            onClick={() => {
              onClose();
              onOpenSettings();
            }}
          >
            Provider settings
          </button>
        </div>
      </div>
    </>
  );
}

export function ModelPill({
  settings,
  connected,
  onClick,
}: {
  settings: Settings | null;
  connected: boolean;
  onClick: () => void;
}) {
  const label = connected ? settings?.model || 'Select model' : 'AI disconnected';
  return (
    <button type="button" className={`pill-btn${connected ? '' : ' off'}`} onClick={onClick} title="Choose model">
      <span className={`dot ${connected ? 'on' : 'off'}`} />
      <span className="pill-label">{label}</span>
      <ChevronDownIcon size={14} />
    </button>
  );
}
