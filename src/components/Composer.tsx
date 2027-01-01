import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent } from 'react';
import { attachmentUrl, uploadAttachment } from '../api';
import type { Attachment, Settings } from '../types';
import { getDevicePrefs } from '../prefs';
import { AlertIcon, ArrowUpIcon, CloseIcon, FileIcon, ImageIcon, PaperclipIcon, StopIcon } from './Icons';
import { ModelPill } from './ModelPicker';

interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: (text: string, attachments: Attachment[]) => Promise<boolean>;
  onStop: () => void;
  streaming: boolean;
  settings: Settings | null;
  connected: boolean;
  disconnectedReason?: string;
  onOpenModelPicker: () => void;
  onOpenSettings: () => void;
  /** Desktop only: one-click sign-in to the user's own free OpenRouter account. */
  onSignInOpenRouter?: () => void;
  signingInOpenRouter?: boolean;
  autoFocus?: boolean;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function Composer({
  value,
  onChange,
  onSend,
  onStop,
  streaming,
  settings,
  connected,
  disconnectedReason,
  onOpenModelPicker,
  onOpenSettings,
  onSignInOpenRouter,
  signingInOpenRouter,
  autoFocus,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [value]);

  useEffect(() => {
    if (autoFocus) textareaRef.current?.focus();
  }, [autoFocus]);

  const addFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    setUploading((n) => n + list.length);
    for (const file of list) {
      if (file.size > 8 * 1024 * 1024) {
        setUploadError(`${file.name} is larger than 8 MB and was skipped.`);
        setUploading((n) => Math.max(0, n - 1));
        continue;
      }
      try {
        const attachment = await uploadAttachment(file);
        setAttachments((prev) => {
          if (prev.length >= 8) {
            setUploadError('A message can carry at most 8 attachments.');
            return prev;
          }
          return [...prev, attachment];
        });
      } catch (e: any) {
        setUploadError(e?.message || `Could not upload ${file.name}.`);
      } finally {
        setUploading((n) => Math.max(0, n - 1));
      }
    }
  };
  const [uploadError, setUploadError] = useState<string | null>(null);

  const onFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    setUploadError(null);
    if (e.target.files) void addFiles(e.target.files);
    e.target.value = '';
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer?.files?.length) {
      setUploadError(null);
      void addFiles(e.dataTransfer.files);
    }
  };

  const canSend = !streaming && !sending && uploading === 0 && (value.trim().length > 0 || attachments.length > 0);

  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      const ok = await onSend(value.trim(), attachments);
      if (ok) {
        setAttachments([]);
        setUploadError(null);
      }
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      // On the phone, Return adds a new line unless the user picks Send in Settings.
      if (getDevicePrefs().returnKey !== 'send') return;
      e.preventDefault();
      void submit();
    }
  };

  const showDisconnected = settings !== null && !connected;

  return (
    <div className="composer-zone">
      {showDisconnected && (
        <div className="disconnect-banner" role="status">
          <AlertIcon size={15} />
          <span className="disconnect-text">
            <strong>AI is disconnected.</strong> {disconnectedReason ? `${disconnectedReason} ` : ''}
            {onSignInOpenRouter
              ? 'Sign in with a free OpenRouter account, or connect another provider.'
              : 'Connect a provider to send messages.'}
          </span>
          {onSignInOpenRouter && (
            <button
              type="button"
              className="btn small primary"
              onClick={onSignInOpenRouter}
              disabled={signingInOpenRouter}
              title="Opens openrouter.ai in your browser. Each person signs in to their own free account."
            >
              {signingInOpenRouter ? 'Check your browser…' : 'Sign in with OpenRouter'}
            </button>
          )}
          <button type="button" className={`btn small${onSignInOpenRouter ? ' ghost' : ' primary'}`} onClick={onOpenSettings}>
            Connect provider
          </button>
        </div>
      )}

      <div
        className={`composer${dragging ? ' dragging' : ''}${showDisconnected ? ' offline' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        {(attachments.length > 0 || uploading > 0 || uploadError) && (
          <div className="chips">
            {attachments.map((a) => (
              <span key={a.id} className="chip" title={`${a.name} · ${formatSize(a.size)}`}>
                {a.kind === 'image' ? (
                  <img className="chip-thumb" src={attachmentUrl(a.id)} alt="" />
                ) : (
                  <span className="chip-icon">{a.kind === 'text' ? <FileIcon size={14} /> : <PaperclipIcon size={14} />}</span>
                )}
                <span className="chip-name">{a.name}</span>
                <span className="chip-size">{formatSize(a.size)}</span>
                <button
                  type="button"
                  className="chip-x"
                  aria-label={`Remove ${a.name}`}
                  onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))}
                >
                  <CloseIcon size={12} />
                </button>
              </span>
            ))}
            {Array.from({ length: uploading }).map((_, i) => (
              <span key={`up-${i}`} className="chip chip-loading">
                <span className="chip-spinner" />
                Uploading…
              </span>
            ))}
            {uploadError && (
              <span className="chip chip-error" role="alert">
                <AlertIcon size={13} />
                {uploadError}
                <button type="button" className="chip-x" onClick={() => setUploadError(null)} aria-label="Dismiss">
                  <CloseIcon size={12} />
                </button>
              </span>
            )}
          </div>
        )}

        <textarea
          ref={textareaRef}
          className="composer-input"
          placeholder={showDisconnected ? 'Connect a provider to start chatting…' : 'Write a message…'}
          value={value}
          rows={1}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label="Message"
        />

        <div className="composer-bar">
          <div className="composer-left">
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={onFileChange}
              aria-hidden="true"
              tabIndex={-1}
            />
            <button
              type="button"
              className="icon-btn"
              onClick={() => fileRef.current?.click()}
              title="Attach files"
              aria-label="Attach files"
            >
              <PaperclipIcon size={18} />
            </button>
            <ModelPill settings={settings} connected={connected} onClick={onOpenModelPicker} />
          </div>
          <div className="composer-right">
            {settings?.reasoning && settings.reasoning !== 'off' && connected && (
              <span className="reason-tag" title="Reasoning setting for the next reply">
                Reasoning: {settings.reasoning}
              </span>
            )}
            {attachments.some((a) => a.kind === 'image') && (
              <span className="reason-tag img-tag" title="Image attached">
                <ImageIcon size={13} />
              </span>
            )}
            {streaming ? (
              <button type="button" className="send-btn stop" onClick={onStop} aria-label="Stop generating" title="Stop">
                <StopIcon size={18} />
              </button>
            ) : (
              <button
                type="button"
                className="send-btn"
                onClick={() => void submit()}
                disabled={!canSend}
                aria-label="Send message"
                title={canSend ? 'Send' : 'Type a message first'}
              >
                <ArrowUpIcon size={19} />
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="composer-hint">
        <span>Enter to send · Shift+Enter for a new line</span>
      </div>
    </div>
  );
}
