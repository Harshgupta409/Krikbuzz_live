const express = require('express');
const { checkAskRateLimit } = require('../services/rateLimiter');
const { answerMatchQuestion } = require('../services/askMatch');

const router = express.Router();

function sanitizeQuestion(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

router.post('/:id/ask', async (req, res) => {
  const { id } = req.params;
  const { userId, question } = req.body || {};

  if (typeof userId !== 'string' || !userId.trim()) {
    return res.status(400).json({ error: 'userId is required' });
  }

  const cleanQuestion = sanitizeQuestion(question);
  if (cleanQuestion.length < 3 || cleanQuestion.length > 300) {
    return res
      .status(400)
      .json({ error: 'question must be between 3 and 300 characters' });
  }

  try {
    const rate = checkAskRateLimit({
      userId: userId.trim(),
      ip: req.ip,
    });
    if (!rate.allowed) {
      res.set('Retry-After', String(rate.retryAfterSec));
      return res.status(429).json({
        error: rate.reason,
        retryAfterSec: rate.retryAfterSec,
      });
    }

    const result = await answerMatchQuestion({
      matchId: id,
      question: cleanQuestion,
    });

    return res.json(result);
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Ask match error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
