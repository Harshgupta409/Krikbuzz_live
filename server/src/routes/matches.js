const express = require('express');
const { pool } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const {
  playNextBall,
  pauseMatch,
  resumeMatch,
  resetMatch,
} = require('../services/simulator');
const { getInningsSummaries } = require('../services/inningsSummary');

const router = express.Router();

router.get('/', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM matches ORDER BY id ASC');
    return res.json({ matches: result.rows });
  } catch (err) {
    console.error('List matches error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const matchRes = await pool.query('SELECT * FROM matches WHERE id = $1', [id]);
    if (matchRes.rows.length === 0) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const [ballsRes, inningsSummaries] = await Promise.all([
      pool.query(
        `SELECT * FROM (
           SELECT * FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 30
         ) sub ORDER BY seq ASC`,
        [id]
      ),
      getInningsSummaries(id),
    ]);

    return res.json({
      match: matchRes.rows[0],
      recentBalls: ballsRes.rows,
      inningsSummaries,
    });
  } catch (err) {
    console.error('Get match error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/:id/balls', async (req, res) => {
  const { id } = req.params;
  const rawSince = req.query.since !== undefined ? req.query.since : req.query.afterSeq;
  const parsedSince = Number(rawSince);
  const afterSeq = Number.isInteger(parsedSince) && parsedSince >= 0 ? parsedSince : 0;

  const hasExplicitLimit = req.query.limit !== undefined && req.query.limit !== '';
  const rawLimit = Number(req.query.limit);
  const limit = hasExplicitLimit && Number.isInteger(rawLimit)
    ? Math.min(Math.max(rawLimit, 1), 5000)
    : 5000;

  try {
    const matchRes = await pool.query('SELECT id FROM matches WHERE id = $1', [id]);
    if (matchRes.rows.length === 0) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const ballsRes = await pool.query(
      `SELECT * FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC
       LIMIT $3`,
      [id, afterSeq, limit]
    );

    return res.json({ balls: ballsRes.rows });
  } catch (err) {
    console.error('Get match balls error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:id/simulate', requireAuth, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const action = (req.body && req.body.action ? String(req.body.action) : 'tick')
    .trim()
    .toLowerCase();

  try {
    if (action === 'tick') {
      const result = await playNextBall(id, { allowPaused: true });
      if (!result) {
        return res.status(409).json({ error: 'Match is already completed' });
      }
      return res.json(result);
    }
    if (action === 'pause') {
      const match = await pauseMatch(id);
      if (!match) return res.status(404).json({ error: 'Match not found' });
      return res.json({ match });
    }
    if (action === 'resume') {
      const match = await resumeMatch(id);
      if (!match) return res.status(404).json({ error: 'Match not found' });
      return res.json({ match });
    }
    if (action === 'reset') {
      const match = await resetMatch(id);
      if (!match) return res.status(404).json({ error: 'Match not found' });
      return res.json({ match });
    }
    return res.status(400).json({ error: 'Invalid action. Expected tick, pause, resume, or reset' });
  } catch (err) {
    if (err.status === 404) {
      return res.status(404).json({ error: 'Match not found' });
    }
    console.error('Simulate match error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:id/pause', requireAuth, requireAdmin, async (req, res) => {
  try {
    const match = await pauseMatch(req.params.id);
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }
    return res.json({ match });
  } catch (err) {
    console.error('Pause match error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:id/resume', requireAuth, requireAdmin, async (req, res) => {
  try {
    const match = await resumeMatch(req.params.id);
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }
    return res.json({ match });
  } catch (err) {
    console.error('Resume match error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:id/tick', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await playNextBall(req.params.id, { allowPaused: true });
    if (!result) {
      return res.status(409).json({ error: 'Match is already completed' });
    }
    return res.json(result);
  } catch (err) {
    if (err.status === 404) {
      return res.status(404).json({ error: 'Match not found' });
    }
    console.error('Tick match error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:id/reset', requireAuth, requireAdmin, async (req, res) => {
  try {
    const match = await resetMatch(req.params.id);
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }
    return res.json({ match });
  } catch (err) {
    console.error('Reset match error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
