const WICKET_ALERTS_KEY = 'krikbuzz_wicket_alerts';

export function isWicketAlertSupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getNotificationPermission() {
  if (!isWicketAlertSupported()) return 'unsupported';
  return Notification.permission;
}

export function loadWicketAlertsEnabled() {
  if (!isWicketAlertSupported() || Notification.permission !== 'granted') {
    return false;
  }
  try {
    return localStorage.getItem(WICKET_ALERTS_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveWicketAlertsEnabled(enabled) {
  try {
    localStorage.setItem(WICKET_ALERTS_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage errors in private browsing
  }
}

export async function showWicketNotification({
  match,
  ball,
  battingTeam,
  overLabel,
}) {
  if (!isWicketAlertSupported() || Notification.permission !== 'granted') {
    return;
  }

  const team = battingTeam || match?.team_a || 'Match';
  const runs = match?.total_runs ?? 0;
  const wickets = match?.wickets ?? 0;
  const innings = match?.current_innings ?? 1;
  const matchId = match?.id || 'demo';
  const seq = ball?.seq ?? 0;

  const title = `WICKET! ${team} ${runs}/${wickets}`;
  const rawBody = ball?.commentary
    ? `${overLabel} · ${ball.commentary}`
    : `${overLabel} · Wicket falls!`;
  const body = rawBody.length > 140 ? `${rawBody.slice(0, 137)}...` : rawBody;

  const options = {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: `krikbuzz-wicket-${matchId}-${innings}-${seq}`,
  };

  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg?.active) {
      await reg.showNotification(title, options);
    } else {
      new Notification(title, options);
    }
  } catch (err) {
    console.warn('Wicket notification failed:', err?.message || err);
  }
}
