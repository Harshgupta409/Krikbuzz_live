const { pool } = require('../db');
const { broadcastToMatch } = require('./wsHub');

const RUNS_CHOICES = ['0-5', '6-10', '11+'];
const RUNS_POINTS = 10;
const RUNS_ADJACENT_POINTS = 3;

function sanitizeDisplayName(raw) {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
  return cleaned || 'Fan';
}

function getRunsBucket(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

function getAdjacentRunsBuckets(runsBucket) {
  const idx = RUNS_CHOICES.indexOf(runsBucket);
  if (idx === -1) return [];
  const adjacent = [];
  if (idx - 1 >= 0) adjacent.push(RUNS_CHOICES[idx - 1]);
  if (idx + 1 < RUNS_CHOICES.length) adjacent.push(RUNS_CHOICES[idx + 1]);
  return adjacent;
}

async function getOpenOverNum(match, db = pool) {
  if (!match || match.status === 'completed') {
    return null;
  }

  const res = await db.query(
    `SELECT EXISTS (
       SELECT 1 FROM balls
       WHERE match_id = $1 AND innings = $2 AND over_num = $3
     ) AS has_balls`,
    [match.id, match.current_innings, match.current_over]
  );

  if (!res.rows[0].has_balls) {
    return match.current_over;
  }

  const nextOver = match.current_over + 1;
  return nextOver <= 20 ? nextOver : null;
}

async function placePrediction({
  matchId,
  innings,
  overNum,
  userId,
  displayName,
  questionType = 'runs',
  choice,
}) {
  if (!userId || typeof userId !== 'string' || !userId.trim()) {
    const err = new Error('userId is required');
    err.status = 400;
    throw err;
  }

  if (questionType !== 'runs') {
    const err = new Error('Only runs bucket predictions are allowed');
    err.status = 400;
    throw err;
  }

  if (!RUNS_CHOICES.includes(choice)) {
    const err = new Error('Invalid runs bucket choice');
    err.status = 400;
    throw err;
  }

  const parsedInnings = Number(innings);
  const parsedOverNum = Number(overNum);
  if (!Number.isInteger(parsedInnings) || !Number.isInteger(parsedOverNum)) {
    const err = new Error('innings and overNum must be integers');
    err.status = 400;
    throw err;
  }

  const cleanName = sanitizeDisplayName(displayName);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const matchRes = await client.query(
      'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
      [matchId]
    );
    if (matchRes.rows.length === 0) {
      await client.query('ROLLBACK');
      const err = new Error('Match not found');
      err.status = 404;
      throw err;
    }

    const match = matchRes.rows[0];
    const openOverNum = await getOpenOverNum(match, client);

    const ballExistsRes = await client.query(
      `SELECT EXISTS (
         SELECT 1 FROM balls
         WHERE match_id = $1 AND innings = $2 AND over_num = $3
       ) AS has_balls`,
      [matchId, parsedInnings, parsedOverNum]
    );

    if (
      match.status === 'completed' ||
      parsedInnings !== match.current_innings ||
      openOverNum === null ||
      parsedOverNum !== openOverNum ||
      ballExistsRes.rows[0].has_balls
    ) {
      await client.query('ROLLBACK');
      const err = new Error('Prediction window for this over is closed');
      err.status = 409;
      throw err;
    }

    const insertRes = await client.query(
      `INSERT INTO predictions (
         match_id, innings, over_num, user_id, display_name, question_type, choice
       )
       VALUES ($1, $2, $3, $4, $5, 'runs', $6)
       ON CONFLICT (match_id, innings, over_num, user_id) DO NOTHING
       RETURNING *`,
      [
        matchId,
        parsedInnings,
        parsedOverNum,
        userId.trim(),
        cleanName,
        choice,
      ]
    );

    if (insertRes.rows.length === 0) {
      await client.query('ROLLBACK');
      const err = new Error('You already submitted a prediction for this over');
      err.status = 409;
      throw err;
    }

    await client.query('COMMIT');
    return insertRes.rows[0];
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {
      // ignore rollback error
    }
    throw err;
  } finally {
    client.release();
  }
}

async function getOverStats(matchId, innings, overNum) {
  const emptyRuns = RUNS_CHOICES.map((choice) => ({ choice, count: 0, pct: 0 }));

  if (overNum === null || overNum === undefined) {
    return {
      runs: emptyRuns,
      totalVotes: 0,
    };
  }

  const res = await pool.query(
    `SELECT choice, COUNT(*)::int AS count
     FROM predictions
     WHERE match_id = $1 AND innings = $2 AND over_num = $3 AND question_type = 'runs'
     GROUP BY choice`,
    [matchId, innings, overNum]
  );

  const counts = new Map(RUNS_CHOICES.map((c) => [c, 0]));
  for (const row of res.rows) {
    const bucket = row.choice === '11-15' || row.choice === '16+' ? '11+' : row.choice;
    if (counts.has(bucket)) {
      counts.set(bucket, (counts.get(bucket) || 0) + row.count);
    }
  }

  const totalVotes = RUNS_CHOICES.reduce((sum, c) => sum + (counts.get(c) || 0), 0);
  const runs = RUNS_CHOICES.map((choice) => {
    const count = counts.get(choice) || 0;
    return {
      choice,
      count,
      pct: totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0,
    };
  });

  return {
    runs,
    totalVotes,
  };
}

async function getLeaderboard(matchId) {
  const res = await pool.query(
    `SELECT
       user_id,
       MAX(display_name) AS display_name,
       COALESCE(SUM(points_awarded), 0)::int AS points,
       COUNT(*) FILTER (WHERE status = 'won')::int AS won,
       COUNT(*) FILTER (WHERE status = 'partial')::int AS partial,
       COUNT(*) FILTER (WHERE status IN ('won', 'partial', 'lost'))::int AS resolved
     FROM predictions
     WHERE match_id = $1
     GROUP BY user_id
     ORDER BY points DESC, won DESC, partial DESC, display_name ASC
     LIMIT 10`,
    [matchId]
  );
  return res.rows;
}

async function getUserPredictions(matchId, userId, limit = 20) {
  if (!userId) return [];
  const res = await pool.query(
    `SELECT * FROM predictions
     WHERE match_id = $1 AND user_id = $2
     ORDER BY innings DESC, over_num DESC, id DESC
     LIMIT $3`,
    [matchId, userId, limit]
  );
  return res.rows;
}

async function settleOverPredictions({ match, innings, overNum }) {
  const matchId = match.id;
  const client = await pool.connect();
  let actualRuns = 0;
  let actualWicket = false;
  let runsBucket = '0-5';
  let adjacentBuckets = [];

  try {
    await client.query('BEGIN');

    const statsRes = await client.query(
      `SELECT
         COALESCE(SUM(runs), 0)::int AS actual_runs,
         COALESCE(BOOL_OR(is_wicket), false) AS actual_wicket
       FROM balls
       WHERE match_id = $1 AND innings = $2 AND over_num = $3`,
      [matchId, innings, overNum]
    );

    actualRuns = statsRes.rows[0].actual_runs;
    actualWicket = statsRes.rows[0].actual_wicket;
    runsBucket = getRunsBucket(actualRuns);
    adjacentBuckets = getAdjacentRunsBuckets(runsBucket);

    await client.query(
      `UPDATE predictions
       SET status = CASE
             WHEN (CASE WHEN choice IN ('11-15', '16+') THEN '11+' ELSE choice END) = $4 THEN 'won'
             WHEN (CASE WHEN choice IN ('11-15', '16+') THEN '11+' ELSE choice END) = ANY($8::text[]) THEN 'partial'
             ELSE 'lost'
           END,
           points_awarded = CASE
             WHEN (CASE WHEN choice IN ('11-15', '16+') THEN '11+' ELSE choice END) = $4 THEN $7
             WHEN (CASE WHEN choice IN ('11-15', '16+') THEN '11+' ELSE choice END) = ANY($8::text[]) THEN $9
             ELSE 0
           END,
           actual_runs = $5,
           actual_wicket = $6,
           resolved_at = NOW()
       WHERE match_id = $1
         AND innings = $2
         AND over_num = $3
         AND status = 'pending'`,
      [
        matchId,
        innings,
        overNum,
        runsBucket,
        actualRuns,
        actualWicket,
        RUNS_POINTS,
        adjacentBuckets,
        RUNS_ADJACENT_POINTS,
      ]
    );

    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {
      // ignore rollback error
    }
    throw err;
  } finally {
    client.release();
  }

  const leaderboard = await getLeaderboard(matchId);
  broadcastToMatch(matchId, {
    type: 'prediction_resolved',
    matchId,
    innings,
    overNum,
    actualRuns,
    actualWicket,
    runsBucket,
    adjacentBuckets,
    leaderboard,
  });
}

async function voidOpenPredictions({ match, innings, overNum }) {
  const matchId = match.id;
  await pool.query(
    `UPDATE predictions
     SET status = 'void',
         points_awarded = 0,
         resolved_at = NOW()
     WHERE match_id = $1
       AND innings = $2
       AND over_num >= $3
       AND status = 'pending'`,
    [matchId, innings, overNum]
  );

  const leaderboard = await getLeaderboard(matchId);
  broadcastToMatch(matchId, {
    type: 'prediction_voided',
    matchId,
    innings,
    overNum,
    leaderboard,
  });
}

module.exports = {
  RUNS_CHOICES,
  sanitizeDisplayName,
  getRunsBucket,
  getAdjacentRunsBuckets,
  getOpenOverNum,
  placePrediction,
  getOverStats,
  getLeaderboard,
  getUserPredictions,
  settleOverPredictions,
  voidOpenPredictions,
};
