const express = require('express');
const { pool } = require('../db');
const { optionalAuth } = require('../middleware/auth');
const { isPushEnabled, getPublicKey } = require('../services/pushService');

const router = express.Router();

router.get('/public-key', (req, res) => {
  res.json({
    enabled: isPushEnabled(),
    publicKey: getPublicKey(),
  });
});

router.post('/subscribe', optionalAuth, async (req, res) => {
  if (!isPushEnabled()) {
    return res.status(503).json({
      error: 'Web Push is not configured on this server.',
    });
  }

  const { subscription, matchId = 'demo' } = req.body || {};
  const endpoint = subscription?.endpoint;
  const p256dh = subscription?.keys?.p256dh;
  const auth = subscription?.keys?.auth;

  if (typeof endpoint !== 'string' || !endpoint.trim()) {
    return res.status(400).json({ error: 'Valid subscription endpoint is required' });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(endpoint.trim());
  } catch {
    return res.status(400).json({ error: 'Invalid subscription endpoint URL' });
  }

  if (parsedUrl.protocol !== 'https:') {
    return res.status(400).json({ error: 'Subscription endpoint must use https:' });
  }

  if (typeof p256dh !== 'string' || !p256dh.trim()) {
    return res.status(400).json({ error: 'subscription.keys.p256dh is required' });
  }

  if (typeof auth !== 'string' || !auth.trim()) {
    return res.status(400).json({ error: 'subscription.keys.auth is required' });
  }

  if (typeof matchId !== 'string' || !matchId.trim()) {
    return res.status(400).json({ error: 'matchId must be a non-empty string' });
  }

  const cleanMatchId = matchId.trim();
  const userId = req.user?.id != null ? String(req.user.id) : null;

  try {
    await pool.query(
      `INSERT INTO push_subscriptions (match_id, user_id, endpoint, p256dh, auth, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (endpoint) DO UPDATE
         SET p256dh = EXCLUDED.p256dh,
             auth = EXCLUDED.auth,
             match_id = EXCLUDED.match_id,
             user_id = EXCLUDED.user_id,
             updated_at = NOW()`,
      [cleanMatchId, userId, endpoint.trim(), p256dh.trim(), auth.trim()]
    );

    return res.status(201).json({ subscribed: true });
  } catch (err) {
    if (err.code === '23503') {
      return res.status(404).json({ error: 'Match not found' });
    }
    console.error('Push subscribe error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/unsubscribe', async (req, res) => {
  const { endpoint } = req.body || {};
  if (typeof endpoint !== 'string' || !endpoint.trim()) {
    return res.status(400).json({ error: 'endpoint is required' });
  }

  try {
    await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [
      endpoint.trim(),
    ]);
    return res.json({ subscribed: false });
  } catch (err) {
    console.error('Push unsubscribe error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
