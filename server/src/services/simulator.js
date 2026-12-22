const { pool } = require('../db');
const { broadcastToMatch } = require('./wsHub');

const MAX_OVERS = 20;
const MAX_WICKETS = 10;
const AUTO_RESET_DELAY_MS = 15000;
const SIM_TICK_MS = Number(process.env.SIM_TICK_MS) || 4000;

const LINEUPS = {
  1: {
    batsmen: [
      'Rohit Sharma',
      'Yashasvi Jaiswal',
      'Virat Kohli',
      'Suryakumar Yadav',
      'Rishabh Pant',
      'Hardik Pandya',
      'Ravindra Jadeja',
      'Axar Patel',
      'Kuldeep Yadav',
      'Jasprit Bumrah',
      'Arshdeep Singh',
    ],
    bowlers: [
      'Mitchell Starc',
      'Josh Hazlewood',
      'Pat Cummins',
      'Adam Zampa',
      'Marcus Stoinis',
    ],
  },
  2: {
    batsmen: [
      'Travis Head',
      'Mitchell Marsh',
      'Glenn Maxwell',
      'Josh Inglis',
      'Marcus Stoinis',
      'Tim David',
      'Matthew Wade',
      'Pat Cummins',
      'Mitchell Starc',
      'Adam Zampa',
      'Josh Hazlewood',
    ],
    bowlers: [
      'Jasprit Bumrah',
      'Arshdeep Singh',
      'Hardik Pandya',
      'Kuldeep Yadav',
      'Axar Patel',
    ],
  },
};

const OUTCOME_TABLE = [
  { key: '0', weight: 30, runs: 0, extraType: null, isWicket: false, isLegal: true },
  { key: '1', weight: 30, runs: 1, extraType: null, isWicket: false, isLegal: true },
  { key: '2', weight: 8, runs: 2, extraType: null, isWicket: false, isLegal: true },
  { key: '3', weight: 2, runs: 3, extraType: null, isWicket: false, isLegal: true },
  { key: '4', weight: 13, runs: 4, extraType: null, isWicket: false, isLegal: true },
  { key: '6', weight: 6, runs: 6, extraType: null, isWicket: false, isLegal: true },
  { key: 'wide', weight: 4, runs: 1, extraType: 'wide', isWicket: false, isLegal: false },
  { key: 'no_ball', weight: 2, runs: 1, extraType: 'no_ball', isWicket: false, isLegal: false },
  { key: 'wicket', weight: 5, runs: 0, extraType: null, isWicket: true, isLegal: true },
];

const TOTAL_WEIGHT = OUTCOME_TABLE.reduce((sum, item) => sum + item.weight, 0);

let running = false;
let tickTimer = null;
let resetTimer = null;
let onOverCompleteCallback = null;

function setOnOverComplete(fn) {
  onOverCompleteCallback = typeof fn === 'function' ? fn : null;
}

function pickOutcome() {
  let roll = Math.random() * TOTAL_WEIGHT;
  for (const item of OUTCOME_TABLE) {
    roll -= item.weight;
    if (roll <= 0) {
      return item;
    }
  }
  return OUTCOME_TABLE[0];
}

function buildCommentary(outcome, batsman, bowler) {
  switch (outcome.key) {
    case '0':
      return `${bowler} to ${batsman}, no run. Good length delivery defended solidly.`;
    case '1':
      return `${bowler} to ${batsman}, 1 run. Pushed into the gap for a quick single.`;
    case '2':
      return `${bowler} to ${batsman}, 2 runs. Placed nicely through the outfield for a brace.`;
    case '3':
      return `${bowler} to ${batsman}, 3 runs. Driven deep, great running between the wickets.`;
    case '4':
      return `${bowler} to ${batsman}, FOUR! Cracked through the covers to the boundary!`;
    case '6':
      return `${bowler} to ${batsman}, SIX! Launched high and handsome over the ropes!`;
    case 'wide':
      return `${bowler} to ${batsman}, WIDE. Drifts down the leg side, extra run conceded.`;
    case 'no_ball':
      return `${bowler} to ${batsman}, NO BALL! Overstepped at the crease, free hit coming up.`;
    case 'wicket':
      return `${bowler} to ${batsman}, OUT! Clean strike from the bowler, huge breakthrough!`;
    default:
      return `${bowler} to ${batsman}, ${outcome.runs} run(s).`;
  }
}

function scheduleAutoReset(matchId) {
  if (resetTimer) {
    clearTimeout(resetTimer);
  }
  resetTimer = setTimeout(async () => {
    resetTimer = null;
    if (!running) return;
    try {
      await resetMatch(matchId);
    } catch (err) {
      console.error('Auto-reset error:', err);
    }
  }, AUTO_RESET_DELAY_MS);
}

/**
 * Bowls one simulated delivery for matchId inside a serialized row-locked transaction.
 */
async function playNextBall(matchId = 'demo', { allowPaused = false } = {}) {
  const client = await pool.connect();
  let committedMatch = null;
  let committedBall = null;
  let overCompletedInfo = null;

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

    if (match.status === 'completed') {
      await client.query('ROLLBACK');
      return null;
    }

    if (match.status === 'paused' && !allowPaused) {
      await client.query('ROLLBACK');
      return null;
    }

    const outcome = pickOutcome();
    const innings = match.current_innings;
    const prevLegalBalls = match.legal_balls;
    const overNum = Math.floor(prevLegalBalls / 6) + 1;

    const newLegalBalls = outcome.isLegal ? prevLegalBalls + 1 : prevLegalBalls;
    const ballInOver = outcome.isLegal
      ? ((newLegalBalls - 1) % 6) + 1
      : (prevLegalBalls % 6) + 1;

    const lineup = LINEUPS[innings] || LINEUPS[1];
    const strikerIdx = Math.min(
      (match.wickets + (prevLegalBalls % 2)) % lineup.batsmen.length,
      lineup.batsmen.length - 1
    );
    const batsman = lineup.batsmen[strikerIdx];
    const bowler = lineup.bowlers[(overNum - 1) % lineup.bowlers.length];
    const commentary = buildCommentary(outcome, batsman, bowler);

    const seq = match.last_seq + 1;

    const ballRes = await client.query(
      `INSERT INTO balls (
         match_id, seq, innings, over_num, ball_in_over,
         batsman, bowler, runs, extra_type, is_wicket, commentary
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        matchId,
        seq,
        innings,
        overNum,
        ballInOver,
        batsman,
        bowler,
        outcome.runs,
        outcome.extraType,
        outcome.isWicket,
        commentary,
      ]
    );
    committedBall = ballRes.rows[0];

    const newTotalRuns = match.total_runs + outcome.runs;
    const newWickets = match.wickets + (outcome.isWicket ? 1 : 0);
    const isOverFinished = outcome.isLegal && newLegalBalls > 0 && newLegalBalls % 6 === 0;

    let nextStatus = match.status;
    let nextInnings = innings;
    let nextOver = isOverFinished ? Math.min(overNum + 1, MAX_OVERS) : overNum;
    let nextRuns = newTotalRuns;
    let nextWickets = newWickets;
    let nextLegalBalls = newLegalBalls;
    let firstInningsRuns = match.first_innings_runs;
    let firstInningsWickets = match.first_innings_wickets;
    let target = match.target;
    let result = match.result;

    if (innings === 1) {
      const inningsEnded = newWickets >= MAX_WICKETS || newLegalBalls >= MAX_OVERS * 6;
      if (inningsEnded) {
        firstInningsRuns = newTotalRuns;
        firstInningsWickets = newWickets;
        target = newTotalRuns + 1;
        nextInnings = 2;
        nextOver = 1;
        nextRuns = 0;
        nextWickets = 0;
        nextLegalBalls = 0;
      }
    } else {
      const chased = match.target !== null && newTotalRuns >= match.target;
      const inningsEnded = chased || newWickets >= MAX_WICKETS || newLegalBalls >= MAX_OVERS * 6;
      if (inningsEnded) {
        nextStatus = 'completed';
        if (chased) {
          result = `${match.team_b} won by ${MAX_WICKETS - newWickets} wickets`;
        } else if (match.target !== null && newTotalRuns === match.target - 1) {
          result = 'Match tied';
        } else if (match.target !== null) {
          result = `${match.team_a} won by ${match.target - 1 - newTotalRuns} runs`;
        } else {
          result = 'Match completed';
        }
      }
    }

    const updatedMatchRes = await client.query(
      `UPDATE matches
       SET status = $2,
           current_innings = $3,
           current_over = $4,
           total_runs = $5,
           wickets = $6,
           legal_balls = $7,
           last_seq = $8,
           first_innings_runs = $9,
           first_innings_wickets = $10,
           target = $11,
           result = $12,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        matchId,
        nextStatus,
        nextInnings,
        nextOver,
        nextRuns,
        nextWickets,
        nextLegalBalls,
        seq,
        firstInningsRuns,
        firstInningsWickets,
        target,
        result,
      ]
    );
    committedMatch = updatedMatchRes.rows[0];

    await client.query('COMMIT');

    if (isOverFinished) {
      overCompletedInfo = {
        match: committedMatch,
        ball: committedBall,
        innings,
        overNum,
      };
    }
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }

  broadcastToMatch(matchId, {
    type: 'ball',
    match: committedMatch,
    ball: committedBall,
  });

  if (overCompletedInfo && onOverCompleteCallback) {
    try {
      await onOverCompleteCallback(overCompletedInfo);
    } catch (err) {
      console.error('onOverComplete hook error:', err);
    }
  }

  if (committedMatch.status === 'completed' && running) {
    scheduleAutoReset(matchId);
  }

  return {
    match: committedMatch,
    ball: committedBall,
  };
}

async function setMatchStatus(matchId, status) {
  const res = await pool.query(
    `UPDATE matches
     SET status = $2, updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [matchId, status]
  );

  if (res.rows.length === 0) {
    return null;
  }

  const match = res.rows[0];
  broadcastToMatch(matchId, {
    type: 'status',
    match,
  });
  return match;
}

async function pauseMatch(matchId = 'demo') {
  return setMatchStatus(matchId, 'paused');
}

async function resumeMatch(matchId = 'demo') {
  return setMatchStatus(matchId, 'live');
}

async function resetMatch(matchId = 'demo') {
  if (resetTimer) {
    clearTimeout(resetTimer);
    resetTimer = null;
  }

  const client = await pool.connect();
  let resetRow = null;

  try {
    await client.query('BEGIN');

    const checkRes = await client.query(
      'SELECT id FROM matches WHERE id = $1 FOR UPDATE',
      [matchId]
    );
    if (checkRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return null;
    }

    await client.query('DELETE FROM balls WHERE match_id = $1', [matchId]);

    const updateRes = await client.query(
      `UPDATE matches
       SET status = 'live',
           current_innings = 1,
           current_over = 1,
           total_runs = 0,
           wickets = 0,
           legal_balls = 0,
           last_seq = 0,
           first_innings_runs = NULL,
           first_innings_wickets = NULL,
           target = NULL,
           result = NULL,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [matchId]
    );

    resetRow = updateRes.rows[0];
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }

  broadcastToMatch(matchId, {
    type: 'match_reset',
    match: resetRow,
  });

  return resetRow;
}

function scheduleNextTick() {
  if (!running) return;
  tickTimer = setTimeout(async () => {
    tickTimer = null;
    if (!running) return;
    try {
      await playNextBall('demo');
    } catch (err) {
      console.error('Simulator tick error:', err);
    } finally {
      scheduleNextTick();
    }
  }, SIM_TICK_MS);
}

function startSimulator() {
  if (running) return;
  running = true;
  scheduleNextTick();
}

function stopSimulator() {
  running = false;
  if (tickTimer) {
    clearTimeout(tickTimer);
    tickTimer = null;
  }
  if (resetTimer) {
    clearTimeout(resetTimer);
    resetTimer = null;
  }
}

module.exports = {
  startSimulator,
  stopSimulator,
  playNextBall,
  pauseMatch,
  resumeMatch,
  resetMatch,
  setOnOverComplete,
};
