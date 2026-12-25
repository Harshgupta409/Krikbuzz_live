const { pool } = require('../db');
const { generateText } = require('./aiClient');
const { broadcastToMatch } = require('./wsHub');

function isAiCommentaryEnabled() {
  const raw = (process.env.AI_COMMENTARY_ENABLED || 'true').trim().toLowerCase();
  return raw !== 'false';
}

function sanitizeCommentary(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
  }

  return text.slice(0, 220).trim();
}

/**
 * Enhances a newly bowled delivery's commentary asynchronously without blocking playNextBall.
 * Uses ball.id in WHERE clause so a concurrent match reset never gets overwritten.
 */
async function enhanceBallCommentaryAsync(
  { match, ball, innings, overNum },
  deps = {}
) {
  if (!isAiCommentaryEnabled()) {
    return null;
  }

  const db = deps.pool || pool;
  const aiGenerate = deps.generateText || generateText;
  const broadcast = deps.broadcastToMatch || broadcastToMatch;

  const recentRes = await db.query(
    `SELECT seq, over_num, ball_in_over, batsman, bowler, runs, extra_type, is_wicket
     FROM balls
     WHERE match_id = $1 AND innings = $2 AND seq < $3
     ORDER BY seq DESC
     LIMIT 4`,
    [match.id, innings, ball.seq]
  );

  const recentDeliveries = recentRes.rows.reverse().map((r) => ({
    over: `${r.over_num}.${r.ball_in_over}`,
    batsman: r.batsman,
    bowler: r.bowler,
    runs: r.runs,
    extraType: r.extra_type,
    isWicket: r.is_wicket,
  }));

  const ballFacts = {
    match: `${match.team_a} vs ${match.team_b}`,
    innings,
    delivery: `${overNum}.${ball.ball_in_over}`,
    batsman: ball.batsman,
    bowler: ball.bowler,
    runs: ball.runs,
    extraType: ball.extra_type,
    isWicket: ball.is_wicket,
    postBallScore: `${match.total_runs}/${match.wickets}`,
    target: match.target,
    result: match.result,
    recentDeliveries,
  };

  const systemPrompt = [
    'You are a live cricket TV commentator.',
    'Write exactly 1 energetic, natural broadcast line (max 160 characters, plain text, no quotes, no markdown, no hashtags).',
    'Mention ONLY facts present in the provided JSON ball data.',
    'Do NOT invent ball speed, pitch bounce, fielding positions, shot types not implied by runs, crowd reactions, or unrecorded stats.',
    'Keep cricket extras accurate: do NOT say the batter scored runs off a wide or no_ball penalty.',
  ].join(' ');

  const aiRes = await aiGenerate({
    systemPrompt,
    userPrompt: `Ball data: ${JSON.stringify(ballFacts)}`,
    maxTokens: 90,
    temperature: 0.5,
  });

  if (!aiRes || !aiRes.text) {
    return null;
  }

  const cleaned = sanitizeCommentary(aiRes.text);
  if (!cleaned) {
    return null;
  }

  const updateRes = await db.query(
    `UPDATE balls
     SET commentary = $3
     WHERE id = $1 AND match_id = $2
     RETURNING id, seq, innings, over_num, ball_in_over, commentary`,
    [ball.id, match.id, cleaned]
  );

  if (updateRes.rows.length === 0) {
    return null;
  }

  const row = updateRes.rows[0];
  const payload = {
    type: 'ball_commentary',
    matchId: match.id,
    ballId: row.id,
    seq: row.seq,
    innings: row.innings,
    overNum: row.over_num,
    ballInOver: row.ball_in_over,
    commentary: row.commentary,
    source: aiRes.source,
  };

  broadcast(match.id, payload);
  return payload;
}

module.exports = {
  enhanceBallCommentaryAsync,
  sanitizeCommentary,
};
