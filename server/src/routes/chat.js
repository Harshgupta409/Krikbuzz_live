const express = require('express');
const { pool } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { sanitizeDisplayName } = require('../services/predictions');
const { checkChatRateLimit } = require('../services/rateLimiter');
const { moderateMessage } = require('../services/moderation');
const { broadcastToMatch } = require('../services/wsHub');

const router = express.Router();

router.get('/:id/chat', async (req, res) => {
  const { id } = req.params;
  const rawLimit = Number(req.query.limit);
  const limit = Number.isInteger(rawLimit)
    ? Math.min(Math.max(rawLimit, 1), 100)
    : 50;

  try {
    const matchRes = await pool.query('SELECT id FROM matches WHERE id = $1', [id]);
    if (matchRes.rows.length === 0) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const msgRes = await pool.query(
      `SELECT * FROM (
         SELECT id, match_id, user_id, display_name, message, created_at
         FROM chat_messages
         WHERE match_id = $1 AND moderation_status = 'approved'
         ORDER BY id DESC
         LIMIT $2
       ) sub ORDER BY id ASC`,
      [id, limit]
    );

    return res.json({ messages: msgRes.rows });
  } catch (err) {
    console.error('Get chat error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:id/chat', requireAuth, async (req, res) => {
  const { id } = req.params;
  const { displayName, message, text } = req.body || {};
  const rawMessage = message !== undefined ? message : text;

  if (typeof rawMessage !== 'string') {
    return res.status(400).json({ error: 'message must be a string' });
  }

  try {
    const matchRes = await pool.query('SELECT id FROM matches WHERE id = $1', [id]);
    if (matchRes.rows.length === 0) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const cleanUserId = String(req.user.id);
    const cleanName = sanitizeDisplayName(req.user.name || displayName);
    const trimmedMessage = rawMessage.trim();

    const rate = checkChatRateLimit({
      userId: cleanUserId,
      ip: req.ip,
      message: trimmedMessage,
    });
    if (!rate.allowed) {
      res.set('Retry-After', String(rate.retryAfterSec));
      return res.status(429).json({
        error: rate.reason,
        retryAfterSec: rate.retryAfterSec,
      });
    }

    const mod = await moderateMessage(rawMessage);
    const status = mod.allowed ? 'approved' : 'blocked';

    const insertRes = await pool.query(
      `INSERT INTO chat_messages (
         match_id, user_id, display_name, message,
         moderation_status, moderation_reason, moderation_source
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, match_id, user_id, display_name, message, created_at`,
      [
        id,
        cleanUserId,
        cleanName,
        trimmedMessage,
        status,
        mod.reason,
        mod.source,
      ]
    );

    if (!mod.allowed) {
      return res.status(422).json({
        error: mod.reason || 'Message blocked by moderation.',
        moderationStatus: 'blocked',
        source: mod.source,
      });
    }

    const publicMessage = insertRes.rows[0];
    broadcastToMatch(id, {
      type: 'chat_message',
      message: publicMessage,
    });

    return res.status(201).json({ message: publicMessage });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Post chat error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
