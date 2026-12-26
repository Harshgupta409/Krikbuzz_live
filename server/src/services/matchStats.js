const { pool } = require('../db');
const { LINEUPS, MAX_OVERS } = require('./simulator');

function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function formatOverBall(overNumber, ballInOver) {
  return `${Math.max(0, Number(overNumber) - 1)}.${ballInOver}`;
}

function formatBallLabel(b) {
  if (b.extra_type === 'wide') return 'WD';
  if (b.extra_type === 'no_ball') return 'NB';
  if (b.is_wicket) return 'W';
  return String(b.runs);
}

/**
 * Computes deterministic, SQL-grounded match statistics for Ask the Match.
 */
async function getMatchSnapshotStats(matchId) {
  const matchRes = await pool.query('SELECT * FROM matches WHERE id = $1', [matchId]);
  if (matchRes.rows.length === 0) {
    return null;
  }

  const match = matchRes.rows[0];

  const [battingRes, bowlingRes, extrasRes, phaseRes, allBallsRes] = await Promise.all([
    pool.query(
      `SELECT
         innings,
         batsman,
         COALESCE(SUM(runs) FILTER (WHERE extra_type IS NULL), 0)::int AS runs,
         COUNT(*) FILTER (WHERE extra_type IS DISTINCT FROM 'wide')::int AS balls,
         COUNT(*) FILTER (WHERE extra_type IS NULL AND runs = 4)::int AS fours,
         COUNT(*) FILTER (WHERE extra_type IS NULL AND runs = 6)::int AS sixes,
         BOOL_OR(is_wicket) AS is_out
       FROM balls
       WHERE match_id = $1
       GROUP BY innings, batsman
       ORDER BY innings ASC, runs DESC, balls ASC, batsman ASC`,
      [matchId]
    ),
    pool.query(
      `SELECT
         innings,
         bowler,
         COUNT(*) FILTER (WHERE extra_type IS NULL)::int AS legal_balls,
         COALESCE(SUM(runs), 0)::int AS runs_conceded,
         COUNT(*) FILTER (WHERE is_wicket = TRUE)::int AS wickets,
         COUNT(*) FILTER (WHERE extra_type = 'wide')::int AS wides,
         COUNT(*) FILTER (WHERE extra_type = 'no_ball')::int AS no_balls,
         COUNT(*) FILTER (WHERE extra_type IS NULL AND runs = 0)::int AS dots
       FROM balls
       WHERE match_id = $1
       GROUP BY innings, bowler
       ORDER BY innings ASC, wickets DESC, runs_conceded ASC, bowler ASC`,
      [matchId]
    ),
    pool.query(
      `SELECT
         innings,
         COUNT(*) FILTER (WHERE extra_type = 'wide')::int AS wides,
         COUNT(*) FILTER (WHERE extra_type = 'no_ball')::int AS no_balls,
         COALESCE(SUM(runs) FILTER (WHERE extra_type IS NOT NULL), 0)::int AS total_extras
       FROM balls
       WHERE match_id = $1
       GROUP BY innings
       ORDER BY innings ASC`,
      [matchId]
    ),
    pool.query(
      `SELECT
         innings,
         CASE
           WHEN over_num BETWEEN 1 AND 6 THEN 'powerplay'
           WHEN over_num BETWEEN 7 AND 15 THEN 'middle'
           ELSE 'death'
         END AS phase,
         COALESCE(SUM(runs), 0)::int AS runs,
         COUNT(*) FILTER (WHERE is_wicket = TRUE)::int AS wickets,
         COUNT(*) FILTER (WHERE extra_type IS NULL)::int AS legal_balls
       FROM balls
       WHERE match_id = $1
       GROUP BY innings, phase
       ORDER BY innings ASC`,
      [matchId]
    ),
    pool.query(
      `SELECT seq, innings, over_num, ball_in_over, batsman, bowler, runs, extra_type, is_wicket
       FROM balls
       WHERE match_id = $1
       ORDER BY seq ASC`,
      [matchId]
    ),
  ]);

  const battingByInnings = { 1: [], 2: [] };
  for (const row of battingRes.rows) {
    const entry = {
      innings: row.innings,
      batsman: row.batsman,
      runs: row.runs,
      balls: row.balls,
      fours: row.fours,
      sixes: row.sixes,
      isOut: row.is_out,
      strikeRate: row.balls > 0 ? ((row.runs * 100) / row.balls).toFixed(1) : '0.0',
    };
    if (!battingByInnings[row.innings]) battingByInnings[row.innings] = [];
    battingByInnings[row.innings].push(entry);
  }

  const bowlingByInnings = { 1: [], 2: [] };
  for (const row of bowlingRes.rows) {
    const entry = {
      innings: row.innings,
      bowler: row.bowler,
      overs: formatOvers(row.legal_balls),
      legalBalls: row.legal_balls,
      runsConceded: row.runs_conceded,
      wickets: row.wickets,
      wides: row.wides,
      noBalls: row.no_balls,
      dots: row.dots,
      economy:
        row.legal_balls > 0
          ? ((row.runs_conceded * 6) / row.legal_balls).toFixed(2)
          : null,
    };
    if (!bowlingByInnings[row.innings]) bowlingByInnings[row.innings] = [];
    bowlingByInnings[row.innings].push(entry);
  }

  const extrasByInnings = {};
  for (const row of extrasRes.rows) {
    extrasByInnings[row.innings] = {
      wides: row.wides,
      noBalls: row.no_balls,
      totalExtras: row.total_extras,
    };
  }

  const phasesByInnings = {};
  for (const row of phaseRes.rows) {
    if (!phasesByInnings[row.innings]) {
      phasesByInnings[row.innings] = {};
    }
    phasesByInnings[row.innings][row.phase] = {
      runs: row.runs,
      wickets: row.wickets,
      legalBalls: row.legal_balls,
      overs: formatOvers(row.legal_balls),
      runRate:
        row.legal_balls > 0 ? ((row.runs * 6) / row.legal_balls).toFixed(2) : '0.00',
    };
  }

  const overMap = new Map();
  const fallOfWickets = [];

  for (const b of allBallsRes.rows) {
    const key = `${b.innings}-${b.over_num}`;
    let overEntry = overMap.get(key);
    if (!overEntry) {
      overEntry = {
        innings: b.innings,
        overNum: b.over_num,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        balls: [],
      };
      overMap.set(key, overEntry);
    }
    overEntry.runs += b.runs;
    if (b.is_wicket) {
      overEntry.wickets += 1;
      fallOfWickets.push({
        innings: b.innings,
        over: formatOverBall(b.over_num, b.ball_in_over),
        batsman: b.batsman,
        bowler: b.bowler,
        seq: b.seq,
      });
    }
    if (b.extra_type === null) {
      overEntry.legalBalls += 1;
    }
    overEntry.balls.push(formatBallLabel(b));
  }

  const overs = Array.from(overMap.values());
  const recentOvers = overs.slice(-3);

  const chase =
    match.current_innings === 2 &&
    match.target !== null &&
    match.status !== 'completed'
      ? (() => {
          const runsRemaining = Math.max(0, match.target - match.total_runs);
          const ballsRemaining = Math.max(0, MAX_OVERS * 6 - match.legal_balls);
          const requiredRunRate =
            ballsRemaining > 0
              ? ((runsRemaining * 6) / ballsRemaining).toFixed(2)
              : runsRemaining > 0
              ? 'N/A'
              : '0.00';
          return { runsRemaining, ballsRemaining, requiredRunRate };
        })()
      : null;

  const lineup = LINEUPS[match.current_innings] || LINEUPS[1];
  const crease =
    match.status !== 'completed'
      ? {
          striker: lineup.batsmen[match.striker_idx] || null,
          nonStriker: lineup.batsmen[match.non_striker_idx] || null,
          currentBowler: lineup.bowlers[match.current_bowler_idx] || null,
        }
      : null;

  const topBatter = {};
  const topBowler = {};
  for (const inn of [1, 2]) {
    if (battingByInnings[inn]?.length > 0) {
      topBatter[inn] = battingByInnings[inn][0];
    }
    if (bowlingByInnings[inn]?.length > 0) {
      topBowler[inn] = bowlingByInnings[inn][0];
    }
  }

  return {
    matchId: match.id,
    teams: { teamA: match.team_a, teamB: match.team_b },
    status: match.status,
    currentInnings: match.current_innings,
    score: {
      runs: match.total_runs,
      wickets: match.wickets,
      display: `${match.total_runs}/${match.wickets}`,
    },
    overs: formatOvers(match.legal_balls),
    legalBalls: match.legal_balls,
    totalBallsBowled: allBallsRes.rows.length,
    crr:
      match.legal_balls > 0
        ? ((match.total_runs * 6) / match.legal_balls).toFixed(2)
        : '0.00',
    firstInnings: {
      runs: match.first_innings_runs,
      wickets: match.first_innings_wickets,
      target: match.target,
    },
    chase,
    result: match.result,
    crease,
    battingByInnings,
    bowlingByInnings,
    extrasByInnings,
    phasesByInnings,
    overTotals: overs.map(({ balls, ...summary }) => summary),
    recentOvers,
    fallOfWickets,
    topBatter,
    topBowler,
  };
}

module.exports = {
  getMatchSnapshotStats,
  formatOverBall,
};
