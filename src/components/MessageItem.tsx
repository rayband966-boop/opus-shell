import { useEffect, useRef, useState } from 'react';
import type { Message } from '../types';
import { attachmentUrl } from '../api';
import { formatTokens } from '../format';
import Markdown from './Markdown';
import { AlertIcon, CheckIcon, ChevronRightIcon, CopyIcon, OpusMark, RefreshIcon, SparkIcon } from './Icons';

interface MessageItemProps {
  message: Message;
  streaming: boolean;
  onApproval?: (approvalId: string, approved: boolean) => void;
  onRetry: () => void;
}

const TOOL_LABELS: Record<string, string> = {
  list_files: 'List files',
  read_file: 'Read file',
  write_file: 'Write file',
  run_command: 'Run command',
};

function toolLabel(name: string): string {
  return TOOL_LABELS[name] || name;
}

function AttachmentChips({ message }: { message: Message }) {
  const list = message.attachments || [];
  if (!list.length) return null;
  return (
    <div className="msg-attachments">
      {list.map((a) => (
        <a
          key={a.id}
          className="msg-attachment"
          href={attachmentUrl(a.id)}
          target="_blank"
          rel="noreferrer noopener"
          title={a.name}
        >
          {a.kind === 'image' ? (
            <img src={attachmentUrl(a.id)} alt={a.name} className="msg-attachment-img" />
          ) : (
            <span className="msg-attachment-file">
              <span className="msg-attachment-name">{a.name}</span>
              <span className="msg-attachment-size">{Math.max(1, Math.round(a.size / 1024))} KB</span>
            </span>
          )}
        </a>
      ))}
    </div>
  );
}

export default function MessageItem({ message, streaming, onApproval, onRetry }: MessageItemProps) {
  const [copied, setCopied] = useState(false);
  const [showReasoning, setShowReasoning] = useState(false);
  const reasoningSeen = useRef(false);

  const reasoning = message.reasoning || '';
  const content = message.content || '';
  const isError = message.status === 'error';
  const isStopped = message.status === 'stopped';

  // Keep the reasoning block collapsed while streaming; show a compact status chip instead.
  useEffect(() => {
    if (reasoning && !content && !reasoningSeen.current) {
      reasoningSeen.current = true;
    }
  }, [reasoning, content]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  if (message.role === 'user') {
    return (
      <div className="msg user">
        <div className="bubble">
          <AttachmentChips message={message} />
          {content && <div className="bubble-text">{content}</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="msg assistant">
      <div className="avatar" aria-hidden="true">
        <OpusMark size={16} />
      </div>
      <div className="msg-body">
        {streaming && !content && (
          <div className="task-status" role="status" aria-live="polite">
            <SparkIcon size={14} className="task-status-icon" />
            <span className="task-status-text">
              {message.tools && message.tools.length > 0
                ? `Using ${toolLabel(message.tools[message.tools.length - 1].name)}…`
                : 'Thinking…'}
            </span>
          </div>
        )}
        {reasoning && (
          <div className={`thinking${showReasoning ? ' open' : ''}`}>
            <button type="button" className="thinking-toggle" onClick={() => setShowReasoning((v) => !v)}>
              <ChevronRightIcon size={14} className="thinking-chevron" />
              <span>{streaming && !content ? 'Thinking…' : 'Reasoning'}</span>
              <span className="thinking-len">{reasoning.length} chars</span>
            </button>
            {showReasoning && <div className="thinking-text">{reasoning}</div>}
          </div>
        )}

        {message.approvals && message.approvals.length > 0 && (
          <div className="approvals">
            {message.approvals.map((a) => (
              <div key={a.id} className={`approval-card ${a.status}`}>
                <div className="approval-head">
                  <span className="approval-title">
                    {a.status === 'pending'
                      ? 'Permission needed'
                      : a.status === 'approved'
                        ? 'Approved'
                        : 'Denied'}
                  </span>
                  <span className="approval-tool">{toolLabel(a.name)}</span>
                </div>
                {a.args && <pre className="approval-args">{a.args}</pre>}
                {a.status === 'pending' && (
                  <div className="approval-actions">
                    <button
                      type="button"
                      className="btn primary small"
                      onClick={() => onApproval?.(a.id, true)}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="btn ghost small"
                      onClick={() => onApproval?.(a.id, false)}
                    >
                      Deny
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {message.tools && message.tools.length > 0 && (
          <div className="pc-steps">
            <div className="pc-steps-title">PC steps ({message.tools.length})</div>
            {message.tools.map((t, i) => (
              <details key={`${t.name}-${i}`} className="pc-step">
                <summary>
                  <span className={`pc-step-dot ${t.ok ? 'ok' : 'fail'}`} />
                  <span className="pc-step-name">{toolLabel(t.name)}</span>
                  <span className="pc-step-args">{t.args}</span>
                </summary>
                <pre className="pc-step-output">{t.output || '(no output)'}</pre>
              </details>
            ))}
          </div>
        )}

        {content && (
          <div className="assistant-content">
            <Markdown text={content} />
            {streaming && <span className="stream-caret" aria-hidden="true" />}
          </div>
        )}

        {streaming && !content && !reasoning && (
          <div className="typing" aria-label="Assistant is thinking">
            <span />
            <span />
            <span />
          </div>
        )}
        {streaming && !content && reasoning && <span className="stream-caret" aria-hidden="true" />}

        {isError && (
          <div className="error-note" role="alert">
            <AlertIcon size={15} />
            <div className="error-text">
              <strong>{message.interrupted ? 'Reply interrupted.' : 'Reply failed.'}</strong>{' '}
              {message.error || 'The provider returned an error.'}
            </div>
            <button type="button" className="btn ghost small" onClick={onRetry}>
              <RefreshIcon size={13} />
              Retry
            </button>
          </div>
        )}

        {isStopped && !streaming && (
          <div className="stopped-note">
            <span>Stopped.</span>
            <button type="button" className="link-btn" onClick={onRetry}>
              Regenerate
            </button>
          </div>
        )}

        {!streaming && content && !isError && (
          <div className="msg-actions">
            <button type="button" className="msg-action" onClick={() => void copy()} title="Copy reply">
              {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
            {message.model && <span className="msg-model">{message.model}</span>}
            {message.usage && message.usage.totalTokens > 0 && (
              <span
                className="msg-model"
                title={
                  message.usage.estimated
                    ? 'The provider did not report token usage. This is an estimate (about 4 characters per token).'
                    : 'Token usage reported by the provider'
                }
              >
                {message.usage.estimated ? '~' : ''}
                {formatTokens(message.usage.promptTokens)} in · {formatTokens(message.usage.completionTokens)} out ·{' '}
                {formatTokens(message.usage.totalTokens)} tokens
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
