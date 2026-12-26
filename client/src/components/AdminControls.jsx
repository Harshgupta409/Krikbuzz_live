import { useState } from 'react';
import { API_BASE } from '../config';

export default function AdminControls({ matchId, matchStatus, token, isOffline }) {
  const [busyAction, setBusyAction] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', text: '' });

  async function runAction(action) {
    if (busyAction || isOffline) return;
    setBusyAction(action);
    setFeedback({ type: '', text: '' });

    try {
      const res = await fetch(`${API_BASE}/api/matches/${matchId}/${action}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          type: 'error',
          text: data.error || `Failed to ${action} (${res.status})`,
        });
        return;
      }

      const labels = {
        pause: 'Match paused.',
        resume: 'Match resumed.',
        tick: data.ball
          ? `Bowled ${data.ball.over_num - 1}.${data.ball.ball_in_over} (${data.ball.runs}r).`
          : 'Next ball bowled.',
        reset: 'Match reset.',
      };
      setFeedback({ type: 'ok', text: labels[action] || 'Done.' });
    } catch {
      setFeedback({ type: 'error', text: 'Network error running admin action.' });
    } finally {
      setBusyAction('');
      setConfirmReset(false);
    }
  }

  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-amber-300">
          Admin Match Controls
        </span>
        <span className="text-[11px] text-slate-400">
          Status: <strong className="text-slate-200">{matchStatus || 'live'}</strong>
        </span>
      </div>

      <div className="mt-2.5 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={Boolean(busyAction) || isOffline || matchStatus === 'paused'}
          onClick={() => runAction('pause')}
          className="min-h-[40px] rounded-md border border-slate-700 bg-slate-800 px-3 text-xs font-semibold text-slate-100 hover:border-amber-400/60 focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busyAction === 'pause' ? 'Pausing...' : 'Pause'}
        </button>

        <button
          type="button"
          disabled={Boolean(busyAction) || isOffline || matchStatus === 'live'}
          onClick={() => runAction('resume')}
          className="min-h-[40px] rounded-md border border-slate-700 bg-slate-800 px-3 text-xs font-semibold text-slate-100 hover:border-emerald-400/60 focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busyAction === 'resume' ? 'Resuming...' : 'Resume'}
        </button>

        <button
          type="button"
          disabled={Boolean(busyAction) || isOffline || matchStatus === 'completed'}
          onClick={() => runAction('tick')}
          className="min-h-[40px] rounded-md bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busyAction === 'tick' ? 'Bowling...' : 'Next Ball'}
        </button>

        {!confirmReset ? (
          <button
            type="button"
            disabled={Boolean(busyAction) || isOffline}
            onClick={() => setConfirmReset(true)}
            className="min-h-[40px] rounded-md border border-rose-500/40 bg-rose-950/40 px-3 text-xs font-semibold text-rose-200 hover:bg-rose-900/50 focus:outline-none focus:ring-2 focus:ring-rose-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Reset
          </button>
        ) : (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={Boolean(busyAction) || isOffline}
              onClick={() => runAction('reset')}
              className="min-h-[40px] rounded-md bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-400 disabled:opacity-50"
            >
              {busyAction === 'reset' ? 'Resetting...' : 'Confirm Reset'}
            </button>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => setConfirmReset(false)}
              className="min-h-[40px] rounded-md border border-slate-700 bg-slate-800 px-2.5 text-xs text-slate-300 hover:text-white focus:outline-none focus:ring-2 focus:ring-slate-500"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {feedback.text && (
        <p
          role={feedback.type === 'error' ? 'alert' : 'status'}
          aria-live={feedback.type === 'error' ? 'assertive' : 'polite'}
          className={`mt-2 text-xs ${
            feedback.type === 'error' ? 'text-rose-400' : 'text-emerald-300'
          }`}
        >
          {feedback.text}
        </p>
      )}
    </div>
  );
}
