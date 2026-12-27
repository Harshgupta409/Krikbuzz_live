import { useEffect, useRef, useState } from 'react';
import {
  API_BASE,
  WS_URL,
  clearAuthToken,
  formatBallOversLabel,
  getOrCreateUserId,
  getStoredAuthToken,
  getStoredDisplayName,
  loadOfflineScorecard,
  resolveMatchTeams,
  saveAuthToken,
  saveDisplayName,
  saveOfflineScorecard,
} from './config';
import PredictPanel from './components/PredictPanel';
import ChatPanel from './components/ChatPanel';
import AskPanel from './components/AskPanel';
import AuthModal from './components/AuthModal';
import AdminControls from './components/AdminControls';
import InningsSummaryCard from './components/InningsSummaryCard';
import {
  getNotificationPermission,
  isWicketAlertSupported,
  loadWicketAlertsEnabled,
  saveWicketAlertsEnabled,
  showWicketNotification,
} from './utils/wicketAlerts';
import {
  fetchPushConfig,
  isWebPushSupported,
  subscribeToWicketPush,
  unsubscribeFromWicketPush,
} from './utils/pushClient';

const MATCH_ID = 'demo';
const TABS = [
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
];

function formatOvers(legalBalls = 0) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function formatCrr(totalRuns = 0, legalBalls = 0) {
  return legalBalls > 0 ? ((totalRuns * 6) / legalBalls).toFixed(2) : '0.00';
}

export default function App() {
  const [userId] = useState(() => getOrCreateUserId());
  const [displayName, setDisplayName] = useState(() => getStoredDisplayName());
  const [authToken, setAuthToken] = useState(() => getStoredAuthToken());
  const [authUser, setAuthUser] = useState(null);
  const [authModalMode, setAuthModalMode] = useState(null);
  const [activeTab, setActiveTab] = useState('predict');
  const [isOffline, setIsOffline] = useState(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [cachedAt, setCachedAt] = useState(null);
  const [match, setMatch] = useState(() => loadOfflineScorecard()?.match || null);
  const [balls, setBalls] = useState(() => loadOfflineScorecard()?.balls || []);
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
  const [inningsSummaries, setInningsSummaries] = useState([]);
  const [resetNonce, setResetNonce] = useState(0);
  const [matchLoading, setMatchLoading] = useState(() => !loadOfflineScorecard()?.match);
  const [matchFetchError, setMatchFetchError] = useState('');
  const [panelsLoading, setPanelsLoading] = useState(true);
  const [panelsFetchError, setPanelsFetchError] = useState('');
  const [alertsEnabled, setAlertsEnabled] = useState(() =>
    loadWicketAlertsEnabled()
  );
  const [alertsDeniedNote, setAlertsDeniedNote] = useState(false);
  const [pushSupported] = useState(() => isWebPushSupported());
  const [pushAvailable, setPushAvailable] = useState(false);
  const [pushPublicKey, setPushPublicKey] = useState(null);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState('');

  const lastSeqRef = useRef(0);
  const alertsEnabledRef = useRef(alertsEnabled);
  const pushEnabledRef = useRef(pushEnabled);
  const lastNotifiedWicketSeqRef = useRef(0);
  const authTriggerRef = useRef(null);
  const tabRefs = useRef({});

  useEffect(() => {
    alertsEnabledRef.current = alertsEnabled;
  }, [alertsEnabled]);

  useEffect(() => {
    pushEnabledRef.current = pushEnabled;
  }, [pushEnabled]);

  useEffect(() => {
    let active = true;
    async function initPush() {
      if (!pushSupported) return;
      const cfg = await fetchPushConfig(API_BASE);
      if (!active) return;
      setPushAvailable(cfg.enabled);
      setPushPublicKey(cfg.publicKey);
      if (!cfg.enabled) return;

      try {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (!active) return;
        setPushEnabled(Boolean(sub) && Notification.permission === 'granted');
      } catch {
        // Ignore SW readiness errors in unsupported contexts
      }
    }
    initPush();
    return () => {
      active = false;
    };
  }, [pushSupported]);

  async function handleToggleWebPush() {
    if (!pushSupported || !pushAvailable || pushBusy) return;
    setPushError('');
    setPushBusy(true);
    try {
      if (pushEnabled) {
        await unsubscribeFromWicketPush(API_BASE);
        setPushEnabled(false);
        setAlertsDeniedNote(false);
      } else {
        const result = await subscribeToWicketPush(
          API_BASE,
          pushPublicKey,
          MATCH_ID,
          authToken
        );
        if (result.ok) {
          setPushEnabled(true);
          setAlertsDeniedNote(false);
        } else if (result.reason === 'denied') {
          setPushEnabled(false);
          setAlertsDeniedNote(true);
        } else if (result.error) {
          setPushError(result.error);
        }
      }
    } catch {
      setPushError('Could not update notification settings.');
    } finally {
      setPushBusy(false);
    }
  }

  async function handleToggleWicketAlerts() {
    if (!isWicketAlertSupported()) return;

    if (alertsEnabled) {
      setAlertsEnabled(false);
      saveWicketAlertsEnabled(false);
      setAlertsDeniedNote(false);
      return;
    }

    const currentPerm = getNotificationPermission();
    if (currentPerm === 'granted') {
      setAlertsEnabled(true);
      saveWicketAlertsEnabled(true);
      setAlertsDeniedNote(false);
      return;
    }

    if (currentPerm === 'denied') {
      setAlertsEnabled(false);
      saveWicketAlertsEnabled(false);
      setAlertsDeniedNote(true);
      return;
    }

    try {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        setAlertsEnabled(true);
        saveWicketAlertsEnabled(true);
        setAlertsDeniedNote(false);
      } else {
        setAlertsEnabled(false);
        saveWicketAlertsEnabled(false);
        setAlertsDeniedNote(perm === 'denied');
      }
    } catch {
      setAlertsEnabled(false);
      saveWicketAlertsEnabled(false);
    }
  }

  function handleDisplayNameChange(name) {
    setDisplayName(name);
    saveDisplayName(name);
  }

  function handleAuthSuccess({ token, user }) {
    saveAuthToken(token);
    setAuthToken(token);
    setAuthUser(user);
    setAuthModalMode(null);
    if (user?.name) {
      handleDisplayNameChange(user.name);
    }
  }

  function handleLogout() {
    clearAuthToken();
    setAuthToken('');
    setAuthUser(null);
  }

  useEffect(() => {
    const token = getStoredAuthToken();
    if (!token) return;

    fetch(`${API_BASE}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => {
        if (res.status === 401) {
          clearAuthToken();
          setAuthToken('');
          setAuthUser(null);
          return null;
        }
        return res.ok ? res.json() : null;
      })
      .then((data) => {
        if (data?.user) {
          setAuthUser(data.user);
          if (data.user.name) {
            handleDisplayNameChange(data.user.name);
          }
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const initial = loadOfflineScorecard();
    if (initial?.updatedAt) {
      setCachedAt(initial.updatedAt);
    }

    function handleOnline() {
      setIsOffline(false);
    }
    function handleOffline() {
      setIsOffline(true);
      setWsConnected(false);
    }
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  async function refreshPredictionsAndChat() {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setPanelsLoading(false);
      return;
    }
    try {
      const token = getStoredAuthToken();
      const predHeaders = token ? { Authorization: `Bearer ${token}` } : undefined;
      const [pRes, cRes] = await Promise.all([
        fetch(
          `${API_BASE}/api/matches/${MATCH_ID}/predictions?userId=${encodeURIComponent(userId)}`,
          { headers: predHeaders }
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
      if (!pRes.ok || !cRes.ok) {
        setPanelsFetchError('Some match panels could not refresh.');
      } else {
        setPanelsFetchError('');
      }
    } catch {
      setPanelsFetchError('Unable to reach server for predictions/chat.');
    } finally {
      setPanelsLoading(false);
    }
  }

  useEffect(() => {
    if (!isOffline) {
      // Fetch REST scorecard so Service Worker caches it for offline reloads
      fetch(`${API_BASE}/api/matches/${MATCH_ID}`)
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((data) => {
          if (data?.match) {
            setMatch((prev) => prev || data.match);
            setBalls((prev) => (prev.length > 0 ? prev : data.recentBalls || []));
            saveOfflineScorecard({
              match: data.match,
              balls: data.recentBalls || [],
            });
            setCachedAt(Date.now());
            setMatchFetchError('');
            if (Array.isArray(data.inningsSummaries)) {
              setInningsSummaries(data.inningsSummaries);
            }
          }
        })
        .catch(() => {
          setMatchFetchError('Unable to fetch latest match snapshot. Showing cached or live WS data.');
        })
        .finally(() => {
          setMatchLoading(false);
        });

      refreshPredictionsAndChat();
    } else {
      setMatchLoading(false);
      setPanelsLoading(false);
    }
  }, [userId, isOffline]);

  useEffect(() => {
    if (isOffline) return undefined;

    let ws = null;
    let reconnectTimer = null;
    let closed = false;

    function connect() {
      if (closed || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        return;
      }
      const qs =
        lastSeqRef.current > 0
          ? `matchId=${MATCH_ID}&lastSeq=${lastSeqRef.current}`
          : `matchId=${MATCH_ID}`;
      ws = new WebSocket(`${WS_URL}?${qs}`);

      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => {
        setWsConnected(false);
        if (!closed && (typeof navigator === 'undefined' || navigator.onLine)) {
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
          let nextBalls = incoming;
          if (!msg.reset && lastSeqRef.current > 0 && incoming.length > 0) {
            setBalls((prev) => {
              const seen = new Set(prev.map((b) => b.seq));
              const merged = [...prev];
              for (const b of incoming) {
                if (!seen.has(b.seq)) merged.push(b);
              }
              nextBalls = merged.slice(-60);
              saveOfflineScorecard({ match: msg.match, balls: nextBalls });
              return nextBalls;
            });
          } else {
            setBalls(incoming);
            saveOfflineScorecard({ match: msg.match, balls: incoming });
          }
          setCachedAt(Date.now());

          const snapMaxSeq =
            incoming.length > 0
              ? incoming[incoming.length - 1].seq
              : msg.match?.last_seq || 0;
          if (incoming.length > 0) {
            lastSeqRef.current = incoming[incoming.length - 1].seq;
          } else {
            lastSeqRef.current = msg.match?.last_seq || 0;
          }
          if (msg.reset) {
            lastNotifiedWicketSeqRef.current = snapMaxSeq;
            setResolutionBanner(null);
            setInningsSummaries([]);
            setResetNonce((n) => n + 1);
            refreshPredictionsAndChat();
          } else {
            lastNotifiedWicketSeqRef.current = Math.max(
              lastNotifiedWicketSeqRef.current,
              snapMaxSeq
            );
          }
        } else if (msg.type === 'ball') {
          setMatch(msg.match);
          if (msg.ball) {
            const ballSeq = Number(msg.ball.seq) || 0;
            if (
              !pushEnabledRef.current &&
              alertsEnabledRef.current &&
              isWicketAlertSupported() &&
              Notification.permission === 'granted' &&
              Boolean(msg.ball.is_wicket) &&
              ballSeq > lastNotifiedWicketSeqRef.current
            ) {
              lastNotifiedWicketSeqRef.current = ballSeq;
              const { battingTeam } = resolveMatchTeams(msg.match);
              const overLabel = formatBallOversLabel(
                msg.ball.over_num,
                msg.ball.ball_in_over
              );
              showWicketNotification({
                match: msg.match,
                ball: msg.ball,
                battingTeam,
                overLabel,
              });
            }
            lastSeqRef.current = Math.max(lastSeqRef.current, msg.ball.seq);
            setBalls((prev) => {
              if (prev.some((b) => b.seq === msg.ball.seq)) return prev;
              const next = [...prev, msg.ball].slice(-60);
              saveOfflineScorecard({ match: msg.match, balls: next });
              return next;
            });
            setCachedAt(Date.now());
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
          lastNotifiedWicketSeqRef.current = 0;
          setResolutionBanner(null);
          setInningsSummaries([]);
          setResetNonce((n) => n + 1);
          saveOfflineScorecard({ match: msg.match, balls: [] });
          refreshPredictionsAndChat();
        } else if (msg.type === 'innings_summary' && msg.summary) {
          setInningsSummaries((prev) => {
            const filtered = prev.filter((s) => s.innings !== msg.summary.innings);
            return [...filtered, msg.summary].sort((a, b) => a.innings - b.innings);
          });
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
          setResolutionBanner(null);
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
  }, [isOffline]);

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

  function handleTabKeyDown(e, currentIdx) {
    let nextIdx = null;
    if (e.key === 'ArrowRight') {
      nextIdx = (currentIdx + 1) % TABS.length;
    } else if (e.key === 'ArrowLeft') {
      nextIdx = (currentIdx - 1 + TABS.length) % TABS.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = TABS.length - 1;
    }
    if (nextIdx !== null) {
      e.preventDefault();
      const nextTab = TABS[nextIdx];
      setActiveTab(nextTab.id);
      const btn = tabRefs.current[nextTab.id];
      if (btn) btn.focus();
    }
  }

  function closeAuthModal() {
    setAuthModalMode(null);
    setTimeout(() => {
      if (authTriggerRef.current) {
        authTriggerRef.current.focus();
      }
    }, 0);
  }

  return (
    <div className="min-h-screen overflow-x-hidden bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/90 px-4 py-3">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <h1 className="shrink-0 rounded bg-emerald-500 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-slate-950">
              Krikbuzz Live
            </h1>
            <span className="truncate text-sm font-semibold text-white">
              {match ? `${match.team_a} vs ${match.team_b}` : 'Loading match...'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <span
              role="status"
              aria-live="polite"
              className={`shrink-0 text-xs font-medium ${
                isOffline
                  ? 'text-amber-300'
                  : wsConnected
                  ? 'text-emerald-400'
                  : 'text-amber-400'
              }`}
            >
              {isOffline ? '● Offline' : wsConnected ? '● Live WS' : '○ Reconnecting'}
            </span>

            {pushSupported && pushAvailable ? (() => {
              const perm = getNotificationPermission();
              const isBlocked = perm === 'denied';
              return (
                <button
                  type="button"
                  onClick={handleToggleWebPush}
                  disabled={isBlocked || pushBusy}
                  aria-pressed={pushEnabled}
                  aria-label={
                    isBlocked
                      ? 'Wicket push alerts blocked in browser settings'
                      : pushEnabled
                      ? 'Disable wicket push alerts'
                      : 'Enable wicket push alerts'
                  }
                  className={`min-h-[36px] shrink-0 rounded-md border px-2.5 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                    isBlocked
                      ? 'cursor-not-allowed border-slate-800 bg-slate-900 text-slate-500'
                      : pushEnabled
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                      : 'border-slate-700 bg-slate-800 text-slate-200 hover:border-emerald-500/60 hover:text-white'
                  } disabled:opacity-60`}
                >
                  {isBlocked
                    ? 'Alerts Blocked'
                    : pushBusy
                    ? 'Saving...'
                    : pushEnabled
                    ? 'Alerts On'
                    : 'Alerts Off'}
                </button>
              );
            })() : isWicketAlertSupported() && (() => {
              const perm = getNotificationPermission();
              const isBlocked = perm === 'denied';
              return (
                <button
                  type="button"
                  onClick={handleToggleWicketAlerts}
                  disabled={isBlocked}
                  aria-pressed={alertsEnabled}
                  aria-label={
                    isBlocked
                      ? 'Wicket alerts blocked in browser settings'
                      : alertsEnabled
                      ? 'Disable open-tab wicket alerts'
                      : 'Enable open-tab wicket alerts'
                  }
                  className={`min-h-[36px] shrink-0 rounded-md border px-2.5 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                    isBlocked
                      ? 'cursor-not-allowed border-slate-800 bg-slate-900 text-slate-500'
                      : alertsEnabled
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                      : 'border-slate-700 bg-slate-800 text-slate-200 hover:border-emerald-500/60 hover:text-white'
                  }`}
                >
                  {isBlocked
                    ? 'Alerts Blocked'
                    : alertsEnabled
                    ? 'Alerts On'
                    : 'Alerts Off'}
                </button>
              );
            })()}

            {authUser ? (
              <div className="flex items-center gap-2">
                <span className="max-w-[120px] truncate text-xs font-medium text-slate-200">
                  {authUser.name}
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                    authUser.role === 'admin'
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'bg-emerald-500/20 text-emerald-300'
                  }`}
                >
                  {authUser.role}
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  aria-label="Log out"
                  className="min-h-[36px] rounded-md border border-slate-700 bg-slate-800 px-2.5 text-xs font-medium text-slate-200 hover:border-slate-500 hover:text-white"
                >
                  Log Out
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={(e) => {
                    authTriggerRef.current = e.currentTarget;
                    setAuthModalMode('login');
                  }}
                  aria-label="Open log in modal"
                  className="min-h-[36px] rounded-md border border-slate-700 bg-slate-800 px-2.5 text-xs font-medium text-slate-200 hover:border-emerald-500/60 hover:text-white"
                >
                  Log In
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    authTriggerRef.current = e.currentTarget;
                    setAuthModalMode('signup');
                  }}
                  aria-label="Open sign up modal"
                  className="min-h-[36px] rounded-md bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  Sign Up
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {(alertsDeniedNote || pushError) && (
        <div
          role="status"
          aria-live="polite"
          className="border-b border-amber-500/30 bg-amber-950/40 px-4 py-1.5 text-center text-xs text-amber-200"
        >
          {pushError || 'Notifications blocked in browser settings'}
        </div>
      )}

      {isOffline && (
        <div
          role="status"
          aria-live="polite"
          className="border-b border-amber-500/30 bg-amber-950/60 px-4 py-2 text-center text-xs text-amber-200"
        >
          Offline — showing cached scorecard
          {cachedAt
            ? ` (Last updated ${new Date(cachedAt).toLocaleTimeString()})`
            : ''}
        </div>
      )}

      {matchFetchError && !isOffline && (
        <div
          role="status"
          aria-live="polite"
          className="border-b border-rose-500/30 bg-rose-950/40 px-4 py-1.5 text-center text-xs text-rose-200"
        >
          {matchFetchError}
        </div>
      )}

      <main className="mx-auto grid max-w-6xl gap-4 p-3 sm:gap-6 sm:p-4 lg:grid-cols-12">
        <section className="min-w-0 space-y-4 lg:col-span-7">
          {authUser?.role === 'admin' && (
            <AdminControls
              matchId={MATCH_ID}
              matchStatus={match?.status}
              token={authToken}
              isOffline={isOffline}
            />
          )}

          {match ? (
            (() => {
              const teams = resolveMatchTeams(match);
              return (
                <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3 sm:p-4">
                  <div
                    aria-live="polite"
                    aria-atomic="true"
                    className="sr-only"
                  >
                    {`${teams.battingTeam} ${teams.isCompleted ? '' : 'batting, '}${match.total_runs} for ${match.wickets} in ${formatOvers(match.legal_balls)} overs, Innings ${match.current_innings}, status ${match.status}`}
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs uppercase tracking-wider text-slate-300">
                        <span>Innings {match.current_innings}</span>
                        <span>·</span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200">
                          {match.status}
                        </span>
                        <span>·</span>
                        <span>CRR {formatCrr(match.total_runs, match.legal_balls)}</span>
                        {!teams.isCompleted && teams.battingTeam && (
                          <>
                            <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                              {teams.battingTeam} BATTING
                            </span>
                            {teams.bowlingTeam && (
                              <span className="text-[11px] normal-case text-slate-300">
                                {teams.bowlingTeam} bowling
                              </span>
                            )}
                          </>
                        )}
                      </div>
                      <div
                        aria-label={`${teams.battingTeam} ${teams.isCompleted ? '' : 'batting, '}${match.total_runs} for ${match.wickets} in ${formatOvers(match.legal_balls)} overs`}
                        className="mt-1 text-2xl font-bold text-white sm:text-3xl"
                      >
                        <span className="text-emerald-400">{teams.battingTeam}</span>{' '}
                        {match.total_runs}/{match.wickets}{' '}
                        <span className="text-sm font-normal text-slate-300 sm:text-base">
                          ({formatOvers(match.legal_balls)} ov)
                        </span>
                      </div>
                    </div>
                    {match.target !== null && (
                      <div className="text-left text-xs text-slate-300 sm:text-right">
                        <div>
                          {teams.firstInningsTeam} 1st Inn: {match.first_innings_runs}/{match.first_innings_wickets}
                        </div>
                        <div className="font-semibold text-amber-300">
                          Target: {match.target}
                        </div>
                      </div>
                    )}
                  </div>
                  {match.result && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="mt-2 rounded bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300"
                    >
                      {match.result}
                    </div>
                  )}
                </div>
              );
            })()
          ) : (
            <div
              role="status"
              aria-live="polite"
              className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 text-xs text-slate-300"
            >
              {matchLoading ? 'Loading live scoreboard...' : 'Scoreboard unavailable.'}
            </div>
          )}

          <InningsSummaryCard summaries={inningsSummaries} />

          <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3 sm:p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Ball-by-Ball Commentary
            </h2>
            <div className="mt-3 max-h-[380px] space-y-2 overflow-y-auto pr-1 sm:max-h-[420px]">
              {balls.length === 0 ? (
                <p className="text-xs text-slate-400">
                  {isOffline
                    ? 'No cached deliveries available offline.'
                    : matchLoading
                    ? 'Loading recent deliveries...'
                    : 'Waiting for the first ball of the match...'}
                </p>
              ) : (
                [...balls].reverse().map((b) => (
                  <div
                    key={b.id || b.seq}
                    className="flex items-start gap-2.5 rounded-lg border border-slate-800/80 bg-slate-950/60 p-2.5 text-xs sm:gap-3"
                  >
                    <span className="shrink-0 rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-200">
                      {formatBallOversLabel(b.over_num, b.ball_in_over)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="break-words leading-relaxed text-slate-200">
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

        <section className="min-w-0 space-y-4 lg:col-span-5">
          <div
            role="tablist"
            aria-label="Match panels"
            className="grid grid-cols-3 gap-1 rounded-lg border border-slate-800 bg-slate-900 p-1"
          >
            {TABS.map((tab, idx) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[tab.id] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`tab-${tab.id}`}
                  aria-selected={isActive}
                  aria-controls={`panel-${tab.id}`}
                  tabIndex={isActive ? 0 : -1}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className={`min-h-[44px] rounded-md py-2 text-xs font-semibold transition ${
                    isActive
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div
            role="tabpanel"
            id={`panel-${activeTab}`}
            aria-labelledby={`tab-${activeTab}`}
            tabIndex={0}
          >
            {activeTab === 'predict' && (
              <PredictPanel
                matchId={MATCH_ID}
                userId={userId}
                displayName={displayName}
                authToken={authToken}
                onRequireAuth={() => setAuthModalMode('login')}
                predState={predState}
                onPredictionPlaced={handlePredictionPlaced}
                resolutionBanner={resolutionBanner}
                isOffline={isOffline}
                loading={panelsLoading}
                fetchError={panelsFetchError}
              />
            )}

            {activeTab === 'chat' && (
              <ChatPanel
                matchId={MATCH_ID}
                userId={userId}
                displayName={displayName}
                authToken={authToken}
                onRequireAuth={() => setAuthModalMode('login')}
                onDisplayNameChange={handleDisplayNameChange}
                messages={chatMessages}
                isOffline={isOffline}
                loading={panelsLoading}
                fetchError={panelsFetchError}
              />
            )}

            {activeTab === 'ask' && (
              <AskPanel
                matchId={MATCH_ID}
                userId={userId}
                authToken={authToken}
                resetNonce={resetNonce}
                isOffline={isOffline}
              />
            )}
          </div>
        </section>
      </main>

      {authModalMode && (
        <AuthModal
          initialMode={authModalMode}
          onClose={closeAuthModal}
          onSuccess={handleAuthSuccess}
        />
      )}
    </div>
  );
}
