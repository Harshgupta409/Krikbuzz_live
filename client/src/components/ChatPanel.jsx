import { useState } from 'react';
import { API_BASE } from '../config';

export default function ChatPanel({
  matchId,
  userId,
  displayName,
  onDisplayNameChange,
  messages,
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  async function handleSend(e) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setError('');
    setSending(true);

    try {
      const res = await fetch(`${API_BASE}/api/matches/${matchId}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          displayName,
          message: trimmed,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Message could not be sent');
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
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Live Fan Chat
        </span>
        <input
          type="text"
          value={displayName}
          maxLength={32}
          onChange={(e) => onDisplayNameChange(e.target.value)}
          aria-label="Display name"
          placeholder="Your name"
          className="w-36 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
        />
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {messages.length === 0 ? (
          <p className="text-xs text-slate-500">No messages yet. Say hello!</p>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="rounded bg-slate-950/60 px-2.5 py-1.5 text-xs">
              <span className="font-semibold text-emerald-400">
                {m.display_name}:{' '}
              </span>
              <span className="text-slate-200">{m.message}</span>
            </div>
          ))
        )}
      </div>

      <form onSubmit={handleSend} className="border-t border-slate-800 p-3">
        {error && <p className="mb-2 text-xs text-rose-400">{error}</p>}
        <div className="flex gap-2">
          <input
            type="text"
            value={text}
            maxLength={280}
            onChange={(e) => setText(e.target.value)}
            placeholder="Cheer for your team..."
            className="flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || !text.trim()}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Send
          </button>
        </div>
      </form>
    </div>
  );
}
