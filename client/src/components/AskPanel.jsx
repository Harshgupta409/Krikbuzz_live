import { useEffect, useRef, useState } from 'react';
import { API_BASE } from '../config';

const QUICK_PROMPTS = [
  'Who is the top run scorer?',
  'Best bowling figures?',
  'Current run rate & target?',
  'Powerplay breakdown',
  'Last 2 overs summary',
  'What was the toss result?',
];

function getSpeechRecognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function formatSpeechError(code) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission denied. Please allow mic access or type your question.';
    case 'no-speech':
      return 'No speech detected. Try speaking closer to your microphone.';
    case 'audio-capture':
      return 'No microphone detected on this device.';
    case 'network':
      return 'Speech recognition network error. You can type your question instead.';
    default:
      return 'Voice input stopped. You can edit or type your question.';
  }
}

export default function AskPanel({ matchId, userId, authToken, resetNonce, isOffline }) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [listening, setListening] = useState(false);
  const [speakingId, setSpeakingId] = useState(null);
  const [history, setHistory] = useState([]);
  const [openDrawerId, setOpenDrawerId] = useState(null);

  const recognitionRef = useRef(null);
  const speechSupported = Boolean(getSpeechRecognitionCtor());
  const ttsSupported =
    typeof window !== 'undefined' && 'speechSynthesis' in window;

  function stopRecognition() {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore stop errors
      }
      recognitionRef.current = null;
    }
    setListening(false);
  }

  function stopSpeech() {
    if (ttsSupported) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore cancel errors
      }
    }
    setSpeakingId(null);
  }

  useEffect(() => {
    stopRecognition();
    stopSpeech();
    setHistory([]);
    setError('');
    setVoiceError('');
    setOpenDrawerId(null);
  }, [resetNonce]);

  useEffect(() => {
    function handleVisibility() {
      if (document.hidden) {
        stopSpeech();
      }
    }
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      stopRecognition();
      stopSpeech();
    };
  }, []);

  function toggleListening() {
    if (isOffline || !speechSupported) return;
    if (listening) {
      stopRecognition();
      return;
    }

    const SpeechRecognition = getSpeechRecognitionCtor();
    if (!SpeechRecognition) return;

    setVoiceError('');
    try {
      const recognition = new SpeechRecognition();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = 'en-IN';

      recognition.onstart = () => setListening(true);
      recognition.onresult = (event) => {
        let transcript = '';
        for (let i = 0; i < event.results.length; i++) {
          transcript += event.results[i][0]?.transcript || '';
        }
        setQuestion(transcript.slice(0, 300));
      };
      recognition.onerror = (event) => {
        setVoiceError(formatSpeechError(event?.error));
        setListening(false);
        recognitionRef.current = null;
      };
      recognition.onend = () => {
        setListening(false);
        recognitionRef.current = null;
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      setVoiceError('Could not start voice input on this browser.');
      setListening(false);
    }
  }

  function toggleSpeak(item) {
    if (!ttsSupported) return;
    if (speakingId === item.id) {
      stopSpeech();
      return;
    }

    stopSpeech();
    try {
      const utterance = new SpeechSynthesisUtterance(item.answer);
      utterance.lang = 'en-IN';
      utterance.onend = () => setSpeakingId(null);
      utterance.onerror = () => setSpeakingId(null);
      setSpeakingId(item.id);
      window.speechSynthesis.speak(utterance);
    } catch {
      setSpeakingId(null);
    }
  }

  async function submitQuestion(qText) {
    const trimmed = qText.trim();
    if (!trimmed || loading || isOffline) return;
    stopRecognition();
    setError('');
    setVoiceError('');
    setLoading(true);

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      const res = await fetch(`${API_BASE}/api/matches/${matchId}/ask`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ userId, question: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        const retryMsg = data.retryAfterSec
          ? ` (Retry in ${data.retryAfterSec}s)`
          : '';
        setError((data.error || 'Could not answer question') + retryMsg);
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
    <div className="flex min-h-[460px] flex-col rounded-lg border border-slate-800 bg-slate-900/70">
      <div className="border-b border-slate-800 p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Ask the Match (SQL-Grounded)
          </h3>
          <span className="text-[11px] text-slate-400">
            {question.length}/300
          </span>
        </div>

        <div className="mt-2 flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map((chip) => (
            <button
              key={chip}
              type="button"
              disabled={loading || isOffline}
              onClick={() => submitQuestion(chip)}
              className="min-h-[36px] rounded-full border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs text-slate-300 hover:border-emerald-500/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              {chip}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={question}
            maxLength={300}
            disabled={isOffline}
            onChange={(e) => setQuestion(e.target.value)}
            aria-label="Ask a question about the match"
            placeholder={
              isOffline
                ? 'Offline — AI Q&A unavailable'
                : listening
                ? 'Listening...'
                : 'Ask about scores, batters, bowlers...'
            }
            className="min-h-[44px] min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-400 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
          />
          {speechSupported ? (
            <button
              type="button"
              onClick={toggleListening}
              disabled={loading || isOffline}
              aria-pressed={listening}
              aria-label={listening ? 'Stop voice input' : 'Start voice input'}
              className={`min-h-[44px] min-w-[44px] shrink-0 rounded-md border px-3 text-xs font-semibold transition ${
                listening
                  ? 'animate-pulse border-rose-400 bg-rose-500/20 text-rose-200'
                  : 'border-slate-700 bg-slate-800 text-slate-200 hover:border-emerald-500/60'
              } disabled:cursor-not-allowed disabled:opacity-50`}
            >
              {listening ? 'Stop Mic' : 'Mic'}
            </button>
          ) : (
            <button
              type="button"
              disabled
              aria-label="Voice input unsupported in this browser"
              title="Voice input is not supported in this browser"
              className="min-h-[44px] shrink-0 cursor-not-allowed rounded-md border border-slate-800 bg-slate-900 px-3 text-xs text-slate-400"
            >
              No Mic
            </button>
          )}
          <button
            type="submit"
            disabled={loading || isOffline || question.trim().length < 3}
            className="min-h-[44px] shrink-0 rounded-md bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? 'Checking...' : 'Ask'}
          </button>
        </form>

        {loading && (
          <p role="status" aria-live="polite" className="mt-2 text-xs text-emerald-300">
            Checking match stats...
          </p>
        )}
        {isOffline && (
          <p role="status" aria-live="polite" className="mt-2 text-xs text-amber-300">
            You are offline. Reconnect to ask live match questions.
          </p>
        )}
        {voiceError && (
          <p role="status" aria-live="polite" className="mt-2 text-xs text-amber-300">
            {voiceError}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-2 text-xs text-rose-400">
            {error}
          </p>
        )}
      </div>

      <div
        aria-live="polite"
        className="flex-1 space-y-3 overflow-y-auto p-3"
      >
        {history.length === 0 ? (
          <p className="text-xs text-slate-400">
            Tap a quick prompt, speak via Mic, or type any question grounded in live PostgreSQL match data.
          </p>
        ) : (
          history.map((item) => {
            const isSqlFallback = item.source === 'sql_fallback';
            const isOpen = openDrawerId === item.id;
            const isSpeaking = speakingId === item.id;
            return (
              <div
                key={item.id}
                className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="min-w-0 flex-1 break-words font-semibold text-slate-200">
                    {item.question}
                  </p>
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
                <p className="mt-1.5 break-words leading-relaxed text-slate-300">
                  {item.answer}
                </p>

                <div className="mt-2 flex flex-wrap items-center gap-3">
                  {ttsSupported && (
                    <button
                      type="button"
                      onClick={() => toggleSpeak(item)}
                      aria-label={
                        isSpeaking
                          ? `Stop reading answer for ${item.question}`
                          : `Listen to answer for ${item.question}`
                      }
                      className="min-h-[36px] rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-emerald-500/60"
                    >
                      {isSpeaking ? 'Stop Audio' : 'Listen'}
                    </button>
                  )}

                  {item.statsSummary && (
                    <button
                      type="button"
                      onClick={() => setOpenDrawerId(isOpen ? null : item.id)}
                      className="min-h-[36px] text-[11px] font-medium text-emerald-400 hover:underline"
                    >
                      {isOpen
                        ? 'Hide verified match stats'
                        : 'Verified match stats used'}
                    </button>
                  )}
                </div>

                {isOpen && item.statsSummary && (
                  <div className="mt-2 space-y-1 overflow-x-auto rounded border border-slate-800 bg-slate-900/80 p-2 text-[11px] text-slate-300">
                    <div>
                      Score: {item.statsSummary.score?.display} (
                      {item.statsSummary.overs} ov, CRR {item.statsSummary.crr})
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
            );
          })
        )}
      </div>
    </div>
  );
}
