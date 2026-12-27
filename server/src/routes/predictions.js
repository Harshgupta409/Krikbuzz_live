const express = require('express');
const { pool } = require('../db');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const {
  getOpenOverNum,
  placePrediction,
  getOverStats,
  getLeaderboard,
  getUserPredictions,
} = require('../services/predictions');
const { broadcastToMatch } = require('../services/wsHub');

const router = express.Router();

router.get('/:id/predictions', optionalAuth, async (req, res) => {
  const { id } = req.params;
  const userId = req.user?.id
    ? String(req.user.id)
    : req.query.userId
    ? String(req.query.userId).trim()
    : '';

  try {
    const matchRes = await pool.query('SELECT * FROM matches WHERE id = $1', [id]);
    if (matchRes.rows.length === 0) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const match = matchRes.rows[0];
    const openOverNum = await getOpenOverNum(match);

    const [stats, leaderboard, userPredictions] = await Promise.all([
      getOverStats(id, match.current_innings, openOverNum),
      getLeaderboard(id),
      getUserPredictions(id, userId),
    ]);

    return res.json({
      openOverNum,
      innings: match.current_innings,
      stats,
      leaderboard,
      userPredictions,
    });
  } catch (err) {
    console.error('Get predictions error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/:id/leaderboard', async (req, res) => {
  const { id } = req.params;
  try {
    const matchRes = await pool.query('SELECT id FROM matches WHERE id = $1', [id]);
    if (matchRes.rows.length === 0) {
      return res.status(404).json({ error: 'Match not found' });
    }
    const leaderboard = await getLeaderboard(id);
    return res.json({ matchId: id, leaderboard });
  } catch (err) {
    console.error('Get leaderboard error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:id/predictions', requireAuth, async (req, res) => {
  const { id } = req.params;
  const {
    innings,
    overNum,
    over,
    displayName,
    questionType = 'runs',
    choice,
    bucket,
  } = req.body || {};

  const effectiveOverNum = overNum !== undefined ? overNum : over;
  const effectiveChoice = choice !== undefined ? choice : bucket;
  const authUserId = String(req.user.id);
  const authDisplayName = req.user.name || displayName;

  try {
    const prediction = await placePrediction({
      matchId: id,
      innings,
      overNum: effectiveOverNum,
      userId: authUserId,
      displayName: authDisplayName,
      questionType,
      choice: effectiveChoice,
    });

    const [stats, leaderboard] = await Promise.all([
      getOverStats(id, prediction.innings, prediction.over_num),
      getLeaderboard(id),
    ]);

    broadcastToMatch(id, {
      type: 'prediction_stats',
      matchId: id,
      innings: prediction.innings,
      overNum: prediction.over_num,
      stats,
    });

    return res.status(201).json({
      prediction,
      stats,
      leaderboard,
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Place prediction error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
