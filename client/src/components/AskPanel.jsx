import { useEffect, useState } from 'react';
import { API_BASE } from '../config';

const QUICK_PROMPTS = [
  'Who is the top run scorer?',
  'Best bowling figures?',
  'Current run rate & target?',
  'Powerplay breakdown',
  'Last 2 overs summary',
  'What was the toss result?',
];

export default function AskPanel({ matchId, userId, resetNonce }) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState([]);
  const [openDrawerIdx, setOpenDrawerIdx] = useState(null);

  useEffect(() => {
    setHistory([]);
    setError('');
    setOpenDrawerIdx(null);
  }, [resetNonce]);

  async function submitQuestion(qText) {
    const trimmed = qText.trim();
    if (!trimmed || loading) return;
    setError('');
    setLoading(true);

    try {
      const res = await fetch(`${API_BASE}/api/matches/${matchId}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, question: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not answer question');
        return;
      }
      setHistory((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          question: trimmed,
          answer: data.answer,
          source: data.source,
          statsSummary: data.statsSummary,
        },
        ...prev,
      ]);
      setQuestion('');
    } catch {
      setError('Network error asking match analyst');
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    submitQuestion(question);
  }

  return (
    <div className="flex h-[460px] flex-col rounded-lg border border-slate-800 bg-slate-900/70">
      <div className="border-b border-slate-800 p-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Ask the Match (SQL-Grounded)
          </h3>
          <span className="text-[11px] text-slate-500">
            {question.length}/300
          </span>
        </div>

        <div className="mt-2 flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map((chip) => (
            <button
              key={chip}
              type="button"
              disabled={loading}
              onClick={() => submitQuestion(chip)}
              className="rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-300 hover:border-emerald-500/60 hover:text-white disabled:opacity-50"
            >
              {chip}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="mt-2.5 flex gap-2">
          <input
            type="text"
            value={question}
            maxLength={300}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about scores, batters, bowlers, overs..."
            className="flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading || question.trim().length < 3}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? 'Asking...' : 'Ask'}
          </button>
        </form>

        {error && <p className="mt-2 text-xs text-rose-400">{error}</p>}
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {history.length === 0 ? (
          <p className="text-xs text-slate-500">
            Tap a quick prompt or ask any question grounded in live PostgreSQL match data.
          </p>
        ) : (
          history.map((item, idx) => {
            const isSqlFallback = item.source === 'sql_fallback';
            const isOpen = openDrawerIdx === item.id;
            return (
              <div
                key={item.id}
                className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold text-slate-200">{item.question}</p>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      isSqlFallback
                        ? 'bg-slate-700/70 text-slate-300'
                        : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    {isSqlFallback ? 'SQL summary' : 'AI · SQL-grounded'}
                  </span>
                </div>
                <p className="mt-1.5 leading-relaxed text-slate-300">
                  {item.answer}
                </p>

                {item.statsSummary && (
                  <div className="mt-2">
                    <button
                      type="button"
                      onClick={() => setOpenDrawerIdx(isOpen ? null : item.id)}
                      className="text-[11px] font-medium text-emerald-400 hover:underline"
                    >
                      {isOpen
                        ? 'Hide verified match stats'
                        : 'Verified match stats used'}
                    </button>
                    {isOpen && (
                      <div className="mt-2 space-y-1 rounded border border-slate-800 bg-slate-900/80 p-2 text-[11px] text-slate-300">
                        <div>
                          Score: {item.statsSummary.score?.display} ({item.statsSummary.overs} ov, CRR{' '}
                          {item.statsSummary.crr})
                        </div>
                        {item.statsSummary.chase && (
                          <div>
                            Target {item.statsSummary.firstInnings?.target}: need{' '}
                            {item.statsSummary.chase.runsRemaining} off{' '}
                            {item.statsSummary.chase.ballsRemaining} balls (RRR{' '}
                            {item.statsSummary.chase.requiredRunRate})
                          </div>
                        )}
                        {item.statsSummary.topBatter?.[item.statsSummary.currentInnings] && (
                          <div>
                            Top Batter:{' '}
                            {item.statsSummary.topBatter[item.statsSummary.currentInnings].batsman}{' '}
                            {item.statsSummary.topBatter[item.statsSummary.currentInnings].runs}(
                            {item.statsSummary.topBatter[item.statsSummary.currentInnings].balls})
                          </div>
                        )}
                        {item.statsSummary.topBowler?.[item.statsSummary.currentInnings] && (
                          <div>
                            Top Bowler:{' '}
                            {item.statsSummary.topBowler[item.statsSummary.currentInnings].bowler}{' '}
                            {item.statsSummary.topBowler[item.statsSummary.currentInnings].wickets}/
                            {item.statsSummary.topBowler[item.statsSummary.currentInnings].runsConceded}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
