const { pool } = require('../db');
const { generateText } = require('./aiClient');
const { broadcastToMatch } = require('./wsHub');
const { formatOverBall } = require('./matchStats');

function isAiInningsSummaryEnabled() {
  const raw = process.env.AI_INNINGS_SUMMARY_ENABLED;
  if (raw === undefined || raw.trim() === '') return true;
  const normalized = raw.trim().toLowerCase();
  return normalized !== 'false' && normalized !== '0';
}

function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function parseAiHighlights(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return null;
  let cleaned = rawText.trim();
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  try {
    const parsed = JSON.parse(cleaned);
    if (!parsed || !Array.isArray(parsed.highlights) || parsed.highlights.length !== 3) {
      return null;
    }
    const items = parsed.highlights.map((item) =>
      typeof item === 'string' ? item.replace(/\s+/g, ' ').trim() : ''
    );
    if (items.some((s) => !s)) {
      return null;
    }
    return items;
  } catch {
    return null;
  }
}

async function buildInningsSummaryStats(matchId, innings, db = pool) {
  const matchRes = await db.query('SELECT * FROM matches WHERE id = $1', [matchId]);
  if (matchRes.rows.length === 0) return null;
  const match = matchRes.rows[0];

  const [totalsRes, battingRes, bowlingRes, oversRes, lastWicketRes] = await Promise.all([
    db.query(
      `SELECT
         COALESCE(SUM(runs), 0)::int AS runs,
         COUNT(*) FILTER (WHERE is_wicket = TRUE)::int AS wickets,
         COUNT(*) FILTER (WHERE extra_type IS NULL)::int AS legal_balls,
         COUNT(*) FILTER (WHERE extra_type IS NULL AND runs = 4)::int AS fours,
         COUNT(*) FILTER (WHERE extra_type IS NULL AND runs = 6)::int AS sixes,
         COALESCE(SUM(runs) FILTER (WHERE extra_type IS NOT NULL), 0)::int AS extras,
         COALESCE(SUM(runs) FILTER (WHERE over_num BETWEEN 1 AND 6), 0)::int AS powerplay_runs
       FROM balls
       WHERE match_id = $1 AND innings = $2`,
      [matchId, innings]
    ),
    db.query(
      `SELECT
         batsman,
         COALESCE(SUM(runs) FILTER (WHERE extra_type IS NULL), 0)::int AS runs,
         COUNT(*) FILTER (WHERE extra_type IS DISTINCT FROM 'wide')::int AS balls
       FROM balls
       WHERE match_id = $1 AND innings = $2
       GROUP BY batsman
       ORDER BY runs DESC, balls ASC, batsman ASC
       LIMIT 3`,
      [matchId, innings]
    ),
    db.query(
      `SELECT
         bowler,
         COUNT(*) FILTER (WHERE extra_type IS NULL)::int AS legal_balls,
         COALESCE(SUM(runs), 0)::int AS runs_conceded,
         COUNT(*) FILTER (WHERE is_wicket = TRUE)::int AS wickets
       FROM balls
       WHERE match_id = $1 AND innings = $2
       GROUP BY bowler
       ORDER BY wickets DESC, runs_conceded ASC, bowler ASC
       LIMIT 2`,
      [matchId, innings]
    ),
    db.query(
      `SELECT over_num, COALESCE(SUM(runs), 0)::int AS runs
       FROM balls
       WHERE match_id = $1 AND innings = $2
       GROUP BY over_num
       ORDER BY runs DESC, over_num ASC
       LIMIT 1`,
      [matchId, innings]
    ),
    db.query(
      `SELECT batsman, bowler, over_num, ball_in_over
       FROM balls
       WHERE match_id = $1 AND innings = $2 AND is_wicket = TRUE
       ORDER BY seq DESC
       LIMIT 1`,
      [matchId, innings]
    ),
  ]);

  const t = totalsRes.rows[0];
  const overs = formatOvers(t.legal_balls);
  const runRate = t.legal_balls > 0 ? ((t.runs * 6) / t.legal_balls).toFixed(2) : '0.00';

  const topBatters = battingRes.rows.map((r) => ({
    batsman: r.batsman,
    runs: r.runs,
    balls: r.balls,
    strikeRate: r.balls > 0 ? ((r.runs * 100) / r.balls).toFixed(1) : '0.0',
  }));

  const topBowlers = bowlingRes.rows.map((r) => ({
    bowler: r.bowler,
    wickets: r.wickets,
    runsConceded: r.runs_conceded,
    overs: formatOvers(r.legal_balls),
    economy: r.legal_balls > 0 ? ((r.runs_conceded * 6) / r.legal_balls).toFixed(2) : '0.00',
  }));

  const lw = lastWicketRes.rows[0];
  const notableWicket = lw
    ? {
        batsman: lw.batsman,
        bowler: lw.bowler,
        overBall: formatOverBall(lw.over_num, lw.ball_in_over),
      }
    : null;

  const ho = oversRes.rows[0];
  const highestOver = ho ? { label: `Over ${ho.over_num}`, runs: ho.runs } : null;

  const battingTeam = innings === 1 ? match.team_a : match.team_b;
  const title = `Innings ${innings} Summary — ${battingTeam} ${t.runs}/${t.wickets} (${overs} ov)`;

  return {
    matchId,
    innings,
    battingTeam,
    title,
    runs: t.runs,
    wickets: t.wickets,
    overs,
    runRate,
    fours: t.fours,
    sixes: t.sixes,
    extras: t.extras,
    powerplayRuns: t.powerplay_runs,
    target: innings === 2 ? match.target : null,
    result: innings === 2 ? match.result : null,
    topBatters,
    topBowlers,
    notableWicket,
    highestOver,
  };
}

function buildDeterministicInningsHighlights(summaryStats) {
  const s = summaryStats;
  const topBat = s.topBatters?.[0];
  const h1 = topBat
    ? `${s.battingTeam} finished Innings ${s.innings} on ${s.runs}/${s.wickets} in ${s.overs} overs (RR ${s.runRate}), led by ${topBat.batsman} with ${topBat.runs} off ${topBat.balls} balls (SR ${topBat.strikeRate}).`
    : `${s.battingTeam} finished Innings ${s.innings} on ${s.runs}/${s.wickets} in ${s.overs} overs (RR ${s.runRate}).`;

  const topBowl = s.topBowlers?.[0];
  let h2;
  if (topBowl && s.notableWicket) {
    h2 = `${topBowl.bowler} led the attack with ${topBowl.wickets}/${topBowl.runsConceded} (${topBowl.overs} ov, econ ${topBowl.economy}), with the final wicket of ${s.notableWicket.batsman} falling at ${s.notableWicket.overBall}.`;
  } else if (topBowl) {
    h2 = `${topBowl.bowler} returned ${topBowl.wickets}/${topBowl.runsConceded} in ${topBowl.overs} overs (econ ${topBowl.economy}) as ${s.wickets} wickets fell in the innings.`;
  } else {
    h2 = `No wickets were recorded in Innings ${s.innings}.`;
  }

  let h3;
  if (s.highestOver) {
    h3 = `Boundary count stood at ${s.fours} fours and ${s.sixes} sixes (extras: ${s.extras}, powerplay: ${s.powerplayRuns} runs), peaking in ${s.highestOver.label} with ${s.highestOver.runs} runs.`;
  } else {
    h3 = `Innings ${s.innings} included ${s.fours} fours, ${s.sixes} sixes, and ${s.extras} extras.`;
  }

  return [h1, h2, h3];
}

async function generateInningsSummary({ matchId, innings }, deps = {}) {
  const db = deps.pool || pool;
  const aiGenerate = deps.generateText || generateText;
  const broadcast = deps.broadcastToMatch || broadcastToMatch;

  const existing = await db.query(
    'SELECT * FROM innings_summaries WHERE match_id = $1 AND innings = $2',
    [matchId, innings]
  );
  if (existing.rows.length > 0) {
    return existing.rows[0];
  }

  const summaryStats = await buildInningsSummaryStats(matchId, innings, db);
  if (!summaryStats) return null;

  let highlights = null;
  let source = 'sql_fallback';
  let provider = null;

  if (isAiInningsSummaryEnabled()) {
    const systemPrompt = [
      'You are a factual cricket broadcast analyst.',
      'Return ONLY strict JSON: {"highlights": ["...", "...", "..."]} with exactly 3 crisp one-sentence highlights.',
      'Use ONLY facts and numbers in the provided JSON.',
      'Copy overBall and overs strings verbatim in 0-indexed notation.',
      'Do NOT invent players, numbers, or external context.',
    ].join(' ');

    const aiRes = await aiGenerate({
      systemPrompt,
      userPrompt: `Completed innings stats: ${JSON.stringify(summaryStats)}`,
      maxTokens: 260,
      temperature: 0.3,
    });

    if (aiRes && aiRes.text) {
      const parsed = parseAiHighlights(aiRes.text);
      if (parsed) {
        highlights = parsed;
        source = 'ai';
        provider = aiRes.source;
      }
    }
  }

  if (!highlights) {
    highlights = buildDeterministicInningsHighlights(summaryStats);
    source = 'sql_fallback';
    provider = null;
  }

  const insertRes = await db.query(
    `INSERT INTO innings_summaries (match_id, innings, title, highlights, source, provider)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6)
     ON CONFLICT (match_id, innings) DO NOTHING
     RETURNING *`,
    [
      matchId,
      innings,
      summaryStats.title,
      JSON.stringify(highlights),
      source,
      provider,
    ]
  );

  if (insertRes.rows.length === 0) {
    const raced = await db.query(
      'SELECT * FROM innings_summaries WHERE match_id = $1 AND innings = $2',
      [matchId, innings]
    );
    return raced.rows[0] || null;
  }

  const summary = insertRes.rows[0];
  broadcast(matchId, {
    type: 'innings_summary',
    matchId,
    innings,
    summary,
  });

  return summary;
}

async function getInningsSummaries(matchId, db = pool) {
  const res = await db.query(
    'SELECT * FROM innings_summaries WHERE match_id = $1 ORDER BY innings ASC',
    [matchId]
  );
  return res.rows;
}

module.exports = {
  isAiInningsSummaryEnabled,
  parseAiHighlights,
  buildInningsSummaryStats,
  buildDeterministicInningsHighlights,
  generateInningsSummary,
  getInningsSummaries,
};
