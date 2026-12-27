const webpush = require('web-push');
const { pool } = require('../db');

const vapidPublicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
const vapidPrivateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
const vapidSubject = (process.env.VAPID_SUBJECT || '').trim();

let pushEnabled = false;

if (vapidPublicKey && vapidPrivateKey && vapidSubject) {
  try {
    webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
    pushEnabled = true;
  } catch (err) {
    console.warn('[push] Invalid VAPID configuration; Web Push disabled:', err?.message || err);
  }
} else {
  console.warn('[push] VAPID env vars missing; Web Push disabled.');
}

function isPushEnabled() {
  return pushEnabled;
}

function getPublicKey() {
  return pushEnabled ? vapidPublicKey : null;
}

function resolveBattingTeam(match) {
  const teamA = match?.team_a || 'Team A';
  const teamB = match?.team_b || 'Team B';
  const firstInningsTeam =
    match?.toss_winner && match?.toss_decision
      ? match.toss_decision === 'bat'
        ? match.toss_winner
        : match.toss_winner === teamA
          ? teamB
          : teamA
      : teamA;
  const secondInningsTeam = firstInningsTeam === teamA ? teamB : teamA;
  return Number(match?.current_innings) === 2 ? secondInningsTeam : firstInningsTeam;
}

function formatOverBall(overNum, ballInOver) {
  return `${Math.max(0, Number(overNum || 1) - 1)}.${ballInOver ?? 0}`;
}

async function notifyWicket(match, ball) {
  if (!isPushEnabled() || !match?.id || !ball) {
    return;
  }

  const res = await pool.query(
    'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE match_id = $1',
    [match.id]
  );

  if (res.rows.length === 0) {
    return;
  }

  const battingTeam = resolveBattingTeam(match);
  const overLabel = formatOverBall(ball.over_num, ball.ball_in_over);
  const title = `WICKET! ${battingTeam} ${match.total_runs ?? 0}/${match.wickets ?? 0}`;
  const rawBody = ball.commentary
    ? `${overLabel} · ${ball.commentary}`
    : `${overLabel} · Wicket falls!`;
  const body = rawBody.length > 140 ? `${rawBody.slice(0, 137)}...` : rawBody;

  const payload = JSON.stringify({
    title,
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: `krikbuzz-wicket-${match.id}-${match.current_innings ?? 1}-${ball.seq ?? 0}`,
    url: '/',
  });

  await Promise.allSettled(
    res.rows.map(async (row) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: row.endpoint,
            keys: {
              p256dh: row.p256dh,
              auth: row.auth,
            },
          },
          payload,
          { TTL: 60 }
        );
      } catch (err) {
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          await pool
            .query('DELETE FROM push_subscriptions WHERE endpoint = $1', [row.endpoint])
            .catch(() => {});
          return;
        }
        console.warn(
          '[push] sendNotification failed:',
          err?.statusCode || err?.message || 'unknown error'
        );
      }
    })
  );
}

module.exports = {
  isPushEnabled,
  getPublicKey,
  notifyWicket,
};
