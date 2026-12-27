import { useState } from 'react';
import { API_BASE } from '../config';

export default function ChatPanel({
  matchId,
  userId,
  displayName,
  authToken,
  onRequireAuth,
  onDisplayNameChange,
  messages,
  isOffline,
  loading = false,
  fetchError = '',
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  async function handleSend(e) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || sending || isOffline) return;
    if (!authToken) {
      setError('Please log in to send chat messages.');
      if (onRequireAuth) onRequireAuth();
      return;
    }
    setError('');
    setSending(true);

    try {
      const res = await fetch(`${API_BASE}/api/matches/${matchId}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          userId,
          displayName,
          message: trimmed,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const retryMsg = data.retryAfterSec
          ? ` (Retry in ${data.retryAfterSec}s)`
          : '';
        setError((data.error || 'Message could not be sent') + retryMsg);
        return;
      }
      setText('');
    } catch {
      setError('Network error sending message');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex h-[460px] flex-col rounded-lg border border-slate-800 bg-slate-900/70">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Live Fan Chat
        </h3>
        <input
          type="text"
          value={displayName}
          maxLength={32}
          onChange={(e) => onDisplayNameChange(e.target.value)}
          aria-label="Display name"
          placeholder="Your name"
          className="min-h-[38px] w-36 rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
        />
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {loading && messages.length === 0 ? (
          <p role="status" aria-live="polite" className="text-xs text-slate-400">
            Loading chat messages...
          </p>
        ) : messages.length === 0 ? (
          <p className="text-xs text-slate-400">No messages yet. Start the match chat!</p>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className="break-words rounded bg-slate-950/60 px-2.5 py-1.5 text-xs"
            >
              <span className="font-semibold text-emerald-400">
                {m.display_name}:{' '}
              </span>
              <span className="text-slate-200">{m.message}</span>
            </div>
          ))
        )}
      </div>

      <form onSubmit={handleSend} className="border-t border-slate-800 p-3">
        {fetchError && (
          <p role="alert" className="mb-2 text-xs text-rose-400">
            {fetchError}
          </p>
        )}
        {isOffline && (
          <p role="status" aria-live="polite" className="mb-2 text-xs text-amber-300">
            Offline — reconnect to send chat messages.
          </p>
        )}
        {error && (
          <p role="alert" className="mb-2 text-xs text-rose-400">
            {error}
          </p>
        )}
        <div className="flex items-center justify-between gap-2">
          <input
            type="text"
            value={text}
            maxLength={280}
            disabled={isOffline}
            onChange={(e) => setText(e.target.value)}
            aria-label="Chat message"
            placeholder={isOffline ? 'Offline...' : 'Cheer for your team...'}
            className="min-h-[44px] min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-400 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={sending || isOffline || !text.trim()}
            className="min-h-[44px] shrink-0 rounded-md bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {sending ? 'Sending...' : 'Send'}
          </button>
        </div>
        <div className="mt-1 text-right text-[10px] text-slate-400">
          {text.length}/280
        </div>
      </form>
    </div>
  );
}
