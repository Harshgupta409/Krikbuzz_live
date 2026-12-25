import { useEffect, useRef, useState } from 'react';
import {
  API_BASE,
  WS_BASE,
  getOrCreateUserId,
  getStoredDisplayName,
  saveDisplayName,
} from './config';
import PredictPanel from './components/PredictPanel';
import ChatPanel from './components/ChatPanel';
import AskPanel from './components/AskPanel';

const MATCH_ID = 'demo';

function formatOvers(legalBalls = 0) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export default function App() {
  const [userId] = useState(() => getOrCreateUserId());
  const [displayName, setDisplayName] = useState(() => getStoredDisplayName());
  const [activeTab, setActiveTab] = useState('predict');
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [chatMessages, setChatMessages] = useState([]);
  const [predState, setPredState] = useState({
    openOverNum: 1,
    innings: 1,
    stats: { runs: [], totalVotes: 0 },
    leaderboard: [],
    userPredictions: [],
  });
  const [resolutionBanner, setResolutionBanner] = useState(null);
  const [resetNonce, setResetNonce] = useState(0);

  const lastSeqRef = useRef(0);

  function handleDisplayNameChange(name) {
    setDisplayName(name);
    saveDisplayName(name);
  }

  async function refreshPredictionsAndChat() {
    try {
      const [pRes, cRes] = await Promise.all([
        fetch(
          `${API_BASE}/api/matches/${MATCH_ID}/predictions?userId=${encodeURIComponent(userId)}`
        ),
        fetch(`${API_BASE}/api/matches/${MATCH_ID}/chat`),
      ]);
      if (pRes.ok) {
        const pData = await pRes.json();
        setPredState(pData);
      }
      if (cRes.ok) {
        const cData = await cRes.json();
        setChatMessages(cData.messages || []);
      }
    } catch {
      // ignore transient network errors on initial load
    }
  }

  useEffect(() => {
    refreshPredictionsAndChat();
  }, [userId]);

  useEffect(() => {
    let ws = null;
    let reconnectTimer = null;
    let closed = false;

    function connect() {
      if (closed) return;
      const qs =
        lastSeqRef.current > 0
          ? `matchId=${MATCH_ID}&lastSeq=${lastSeqRef.current}`
          : `matchId=${MATCH_ID}`;
      ws = new WebSocket(`${WS_BASE}/ws?${qs}`);

      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => {
        setWsConnected(false);
        if (!closed) {
          reconnectTimer = setTimeout(connect, 2000);
        }
      };

      ws.onmessage = (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === 'snapshot') {
          setMatch(msg.match);
          const incoming = msg.balls || [];
          if (msg.reset || lastSeqRef.current === 0) {
            setBalls(incoming);
          } else if (incoming.length > 0) {
            setBalls((prev) => {
              const seen = new Set(prev.map((b) => b.seq));
              const merged = [...prev];
              for (const b of incoming) {
                if (!seen.has(b.seq)) merged.push(b);
              }
              return merged.slice(-60);
            });
          }
          if (incoming.length > 0) {
            lastSeqRef.current = incoming[incoming.length - 1].seq;
          } else {
            lastSeqRef.current = msg.match?.last_seq || 0;
          }
          if (msg.reset) {
            setResolutionBanner(null);
            setResetNonce((n) => n + 1);
            refreshPredictionsAndChat();
          }
        } else if (msg.type === 'ball') {
          setMatch(msg.match);
          if (msg.ball) {
            lastSeqRef.current = Math.max(lastSeqRef.current, msg.ball.seq);
            setBalls((prev) => {
              if (prev.some((b) => b.seq === msg.ball.seq)) return prev;
              return [...prev, msg.ball].slice(-60);
            });
            refreshPredictionsAndChat();
          }
        } else if (msg.type === 'ball_commentary') {
          setBalls((prev) =>
            prev.map((item) =>
              item.id === msg.ballId || item.seq === msg.seq
                ? {
                    ...item,
                    commentary: msg.commentary,
                    commentarySource: msg.source,
                  }
                : item
            )
          );
        } else if (msg.type === 'status') {
          setMatch(msg.match);
        } else if (msg.type === 'match_reset') {
          setMatch(msg.match);
          setBalls([]);
          lastSeqRef.current = 0;
          setResolutionBanner(null);
          setResetNonce((n) => n + 1);
          refreshPredictionsAndChat();
        } else if (msg.type === 'prediction_stats') {
          setPredState((prev) => ({
            ...prev,
            stats: msg.stats,
          }));
        } else if (msg.type === 'prediction_resolved') {
          setResolutionBanner(msg);
          setPredState((prev) => ({
            ...prev,
            leaderboard: msg.leaderboard || prev.leaderboard,
          }));
          refreshPredictionsAndChat();
        } else if (msg.type === 'prediction_voided') {
          setPredState((prev) => ({
            ...prev,
            leaderboard: msg.leaderboard || prev.leaderboard,
          }));
          refreshPredictionsAndChat();
        } else if (msg.type === 'chat_message' && msg.message) {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev, msg.message].slice(-100);
          });
        }
      };
    }

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, []);

  function handlePredictionPlaced(data) {
    setPredState((prev) => ({
      ...prev,
      stats: data.stats || prev.stats,
      leaderboard: data.leaderboard || prev.leaderboard,
      userPredictions: data.prediction
        ? [data.prediction, ...prev.userPredictions]
        : prev.userPredictions,
    }));
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/90 px-4 py-3">
        <div className="mx-auto flex max-w-6xl items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="rounded bg-emerald-500 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-slate-950">
              Krikbuzz Live
            </span>
            <span className="text-sm font-semibold text-white">
              {match ? `${match.team_a} vs ${match.team_b}` : 'Loading match...'}
            </span>
          </div>
          <span
            className={`text-xs font-medium ${
              wsConnected ? 'text-emerald-400' : 'text-amber-400'
            }`}
          >
            {wsConnected ? '● Live WS' : '○ Reconnecting...'}
          </span>
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl gap-6 p-4 lg:grid-cols-12">
        <section className="space-y-4 lg:col-span-7">
          {match && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <div className="text-xs uppercase tracking-wider text-slate-400">
                    Innings {match.current_innings} · {match.status}
                  </div>
                  <div className="mt-1 text-3xl font-bold text-white">
                    {match.total_runs}/{match.wickets}{' '}
                    <span className="text-base font-normal text-slate-400">
                      ({formatOvers(match.legal_balls)} ov)
                    </span>
                  </div>
                </div>
                {match.target !== null && (
                  <div className="text-right text-xs text-slate-300">
                    <div>1st Inn: {match.first_innings_runs}/{match.first_innings_wickets}</div>
                    <div className="font-semibold text-amber-300">
                      Target: {match.target}
                    </div>
                  </div>
                )}
              </div>
              {match.result && (
                <div className="mt-2 rounded bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300">
                  {match.result}
                </div>
              )}
            </div>
          )}

          <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Ball-by-Ball Commentary
            </h2>
            <div className="mt-3 max-h-[420px] space-y-2 overflow-y-auto pr-1">
              {balls.length === 0 ? (
                <p className="text-xs text-slate-500">Waiting for next delivery...</p>
              ) : (
                [...balls].reverse().map((b) => (
                  <div
                    key={b.id || b.seq}
                    className="flex items-start gap-3 rounded-lg border border-slate-800/80 bg-slate-950/60 p-2.5 text-xs"
                  >
                    <span className="shrink-0 rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-200">
                      {b.over_num}.{b.ball_in_over}
                    </span>
                    <div className="flex-1">
                      <p className="leading-relaxed text-slate-200">
                        {b.commentary}
                      </p>
                      {b.commentarySource && (
                        <span className="mt-1 inline-block rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                          AI
                        </span>
                      )}
                    </div>
                    <span
                      className={`shrink-0 rounded px-2 py-0.5 font-bold ${
                        b.is_wicket
                          ? 'bg-rose-500/20 text-rose-300'
                          : b.runs >= 4
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {b.is_wicket
                        ? 'W'
                        : b.extra_type === 'wide'
                        ? 'WD'
                        : b.extra_type === 'no_ball'
                        ? 'NB'
                        : b.runs}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        <section className="space-y-4 lg:col-span-5">
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-slate-800 bg-slate-900 p-1">
            {[
              { id: 'predict', label: 'Predict' },
              { id: 'chat', label: 'Chat' },
              { id: 'ask', label: 'Ask' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-md py-1.5 text-xs font-semibold transition ${
                  activeTab === tab.id
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'predict' && (
            <PredictPanel
              matchId={MATCH_ID}
              userId={userId}
              displayName={displayName}
              predState={predState}
              onPredictionPlaced={handlePredictionPlaced}
              resolutionBanner={resolutionBanner}
            />
          )}

          {activeTab === 'chat' && (
            <ChatPanel
              matchId={MATCH_ID}
              userId={userId}
              displayName={displayName}
              onDisplayNameChange={handleDisplayNameChange}
              messages={chatMessages}
            />
          )}

          {activeTab === 'ask' && (
            <AskPanel
              matchId={MATCH_ID}
              userId={userId}
              resetNonce={resetNonce}
            />
          )}
        </section>
      </main>
    </div>
  );
}
