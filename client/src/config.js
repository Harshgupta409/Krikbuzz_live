const viteEnv = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {};

const fallbackOrigin =
  typeof window !== 'undefined' && !viteEnv.DEV
    ? window.location.origin
    : 'http://localhost:4000';

export const API_BASE = (viteEnv.VITE_API_URL || fallbackOrigin).replace(
  /\/$/,
  ''
);

export const WS_URL = (
  viteEnv.VITE_WS_URL || `${API_BASE.replace(/^http/, 'ws')}/ws`
).replace(/\/$/, '');

const USER_ID_KEY = 'krikbuzz_user_id';
const DISPLAY_NAME_KEY = 'krikbuzz_display_name';
const OFFLINE_SCORECARD_KEY = 'krikbuzz_offline_scorecard_v1';
const AUTH_TOKEN_KEY = 'krikbuzz_auth_token';

export function getOrCreateUserId() {
  let id = localStorage.getItem(USER_ID_KEY);
  if (!id) {
    id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `fan-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(USER_ID_KEY, id);
  }
  return id;
}

export function getStoredDisplayName() {
  return localStorage.getItem(DISPLAY_NAME_KEY) || 'Cricket Fan';
}

export function saveDisplayName(name) {
  localStorage.setItem(DISPLAY_NAME_KEY, name);
}

export function saveOfflineScorecard({ match, balls }) {
  if (!match) return;
  try {
    localStorage.setItem(
      OFFLINE_SCORECARD_KEY,
      JSON.stringify({
        match,
        balls: Array.isArray(balls) ? balls.slice(-30) : [],
        updatedAt: Date.now(),
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

export function formatBallOversLabel(overNum, ballInOver) {
  const completedOvers = Math.max(0, Number(overNum || 1) - 1);
  return `${completedOvers}.${ballInOver}`;
}

export function resolveMatchTeams(match) {
  if (!match) {
    return {
      firstInningsTeam: '',
      secondInningsTeam: '',
      battingTeam: '',
      bowlingTeam: '',
      isCompleted: false,
    };
  }
  const teamA = match.team_a || match.teamA || '';
  const teamB = match.team_b || match.teamB || '';
  const tossWinner = match.toss_winner || match.tossWinner || '';
  const tossDecision = (match.toss_decision || match.tossDecision || '').toLowerCase();

  let firstInningsTeam = teamA;
  if (
    tossWinner &&
    (tossWinner === teamA || tossWinner === teamB) &&
    (tossDecision === 'bat' || tossDecision === 'bowl')
  ) {
    firstInningsTeam =
      tossDecision === 'bat'
        ? tossWinner
        : tossWinner === teamA
        ? teamB
        : teamA;
  }

  const secondInningsTeam = firstInningsTeam === teamA ? teamB : teamA;
  const innings = Number(match.current_innings ?? match.currentInnings ?? 1);
  const battingTeam = innings === 2 ? secondInningsTeam : firstInningsTeam;
  const bowlingTeam = innings === 2 ? firstInningsTeam : secondInningsTeam;
  const status = (match.status || '').toLowerCase();
  const isCompleted = status === 'completed' || status === 'finished';

  return {
    firstInningsTeam,
    secondInningsTeam,
    battingTeam,
    bowlingTeam,
    isCompleted,
  };
}

export function loadOfflineScorecard() {
  try {
    const raw = localStorage.getItem(OFFLINE_SCORECARD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.match) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function getStoredAuthToken() {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function saveAuthToken(token) {
  try {
    if (token) {
      localStorage.setItem(AUTH_TOKEN_KEY, token);
    }
  } catch {
    // ignore storage errors
  }
}

export function clearAuthToken() {
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}
