import { useState } from 'react';
import { API_BASE } from '../config';

const RUNS_BUCKETS = ['0-5', '6-10', '11-15', '16+'];

function StatusBadge({ prediction }) {
  if (prediction.status === 'won') {
    return (
      <span className="shrink-0 rounded bg-emerald-500/20 px-2 py-0.5 text-xs font-medium text-emerald-300">
        Won +{prediction.points_awarded}
      </span>
    );
  }
  if (prediction.status === 'partial') {
    return (
      <span className="shrink-0 rounded bg-amber-500/20 px-2 py-0.5 text-xs font-medium text-amber-300">
        Next bucket +{prediction.points_awarded}
      </span>
    );
  }
  if (prediction.status === 'lost') {
    return (
      <span className="shrink-0 rounded bg-rose-500/20 px-2 py-0.5 text-xs font-medium text-rose-300">
        Lost
      </span>
    );
  }
  if (prediction.status === 'void') {
    return (
      <span className="shrink-0 rounded bg-slate-600/40 px-2 py-0.5 text-xs font-medium text-slate-300">
        Void
      </span>
    );
  }
  return (
    <span className="shrink-0 rounded bg-sky-500/20 px-2 py-0.5 text-xs font-medium text-sky-300">
      Pending
    </span>
  );
}

export default function PredictPanel({
  matchId,
  userId,
  displayName,
  authToken,
  onRequireAuth,
  predState,
  onPredictionPlaced,
  resolutionBanner,
  isOffline,
  loading = false,
  fetchError = '',
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const { openOverNum, innings, stats, leaderboard, userPredictions } = predState;
  const currentPick = userPredictions.find(
    (p) => p.innings === innings && p.over_num === openOverNum
  );

  async function handlePick(choice) {
    if (!openOverNum || currentPick || submitting || isOffline) return;
    if (!authToken) {
      setError('Please log in to submit predictions.');
      if (onRequireAuth) onRequireAuth();
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/api/matches/${matchId}/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          innings,
          overNum: openOverNum,
          userId,
          displayName,
          questionType: 'runs',
          choice,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not submit prediction');
        return;
      }
      onPredictionPlaced(data);
    } catch {
      setError('Network error submitting prediction');
    } finally {
      setSubmitting(false);
    }
  }

  const bucketStats = new Map((stats?.runs || []).map((r) => [r.choice, r]));

  return (
    <div className="space-y-4">
      {resolutionBanner && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-emerald-500/30 bg-emerald-950/50 p-3 text-xs text-emerald-200"
        >
          <div className="font-semibold">
            Over {resolutionBanner.overNum} settled: {resolutionBanner.actualRuns} runs
          </div>
          <div className="mt-0.5 text-emerald-300/90">
            Winning bucket:{' '}
            <span className="font-semibold">{resolutionBanner.runsBucket}</span>{' '}
            (+10 pts)
            {resolutionBanner.adjacentBuckets?.length > 0 && (
              <>
                {' · '}Adjacent:{' '}
                <span className="font-semibold">
                  {resolutionBanner.adjacentBuckets.join(', ')}
                </span>{' '}
                (+3 pts)
              </>
            )}
          </div>
        </div>
      )}

      <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">
            {openOverNum
              ? `Next Over Runs Bucket (Inn ${innings} · Over ${openOverNum})`
              : 'Predictions Closed'}
          </h3>
          <span className="text-[11px] text-slate-400">
            {(() => {
              const votes = stats?.totalVotes || 0;
              return `${votes} ${votes === 1 ? 'vote' : 'votes'}`;
            })()}
          </span>
        </div>
        <p className="mt-1 text-xs text-slate-400">
          Exact bucket: 10 pts · Adjacent bucket: 3 pts
        </p>

        {currentPick ? (
          <div className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            Locked — picked <span className="font-semibold">{currentPick.choice}</span> for Over{' '}
            {openOverNum}
          </div>
        ) : null}

        <div className="mt-3 grid grid-cols-2 gap-2">
          {RUNS_BUCKETS.map((choice) => {
            const st = bucketStats.get(choice) || { count: 0, pct: 0 };
            const isPicked = currentPick?.choice === choice;
            const disabled =
              !openOverNum || Boolean(currentPick) || submitting || isOffline;
            return (
              <button
                key={choice}
                type="button"
                disabled={disabled}
                onClick={() => handlePick(choice)}
                className={`flex min-h-[52px] flex-col items-start justify-center rounded-lg border px-3 py-2 text-left transition ${
                  isPicked
                    ? 'border-emerald-400 bg-emerald-500/20 text-white'
                    : disabled
                    ? 'cursor-not-allowed border-slate-800 bg-slate-900/40 text-slate-500'
                    : 'border-slate-700 bg-slate-800/70 text-slate-100 hover:border-emerald-500/60 hover:bg-slate-800'
                }`}
              >
                <span className="text-sm font-semibold">{choice} runs</span>
                <span className="text-[11px] text-slate-400">
                  {st.pct}% ({st.count})
                </span>
              </button>
            );
          })}
        </div>

        {fetchError && (
          <p role="alert" className="mt-2 text-xs text-rose-400">
            {fetchError}
          </p>
        )}
        {loading && (
          <p role="status" aria-live="polite" className="mt-2 text-xs text-slate-300">
            Loading predictions...
          </p>
        )}
        {isOffline && (
          <p role="status" aria-live="polite" className="mt-2 text-xs text-amber-300">
            Offline — reconnect to submit over predictions.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-2 text-xs text-rose-400">
            {error}
          </p>
        )}
      </div>

      <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Live Leaderboard
        </h3>
        {leaderboard.length === 0 ? (
          <p className="mt-2 text-xs text-slate-400">
            No predictions scored yet. Settled overs appear here.
          </p>
        ) : (
          <div className="mt-2 space-y-1.5">
            {leaderboard.map((row, idx) => (
              <div
                key={row.user_id}
                className="flex items-center justify-between gap-2 rounded bg-slate-950/60 px-2.5 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="w-5 shrink-0 text-slate-400">#{idx + 1}</span>
                  <span className="truncate font-medium text-slate-200">
                    {row.display_name}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="text-[11px] text-slate-400">
                    {row.won}W · {row.partial ?? 0}A / {row.resolved}
                  </span>
                  <span className="font-semibold text-emerald-400">
                    {row.points} pts
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Your Picks
        </h3>
        {userPredictions.length === 0 ? (
          <p className="mt-2 text-xs text-slate-400">
            No prediction submitted yet. Pick a runs bucket above before the over starts.
          </p>
        ) : (
          <div className="mt-2 max-h-40 space-y-1.5 overflow-y-auto">
            {userPredictions.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 rounded bg-slate-950/60 px-2.5 py-2 text-xs"
              >
                <span className="min-w-0 truncate text-slate-300">
                  Inn {p.innings} · Over {p.over_num}:{' '}
                  <strong className="text-white">{p.choice}</strong>
                </span>
                <StatusBadge prediction={p} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
