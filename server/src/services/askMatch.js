const { getMatchSnapshotStats } = require('./matchStats');
const { generateTextWithMeta } = require('./aiClient');

function buildStatsSummary(stats) {
  return {
    teams: stats.teams,
    status: stats.status,
    currentInnings: stats.currentInnings,
    score: stats.score,
    overs: stats.overs,
    crr: stats.crr,
    firstInnings: stats.firstInnings,
    chase: stats.chase,
    result: stats.result,
    crease: stats.crease,
    topBatter: stats.topBatter,
    topBowler: stats.topBowler,
    extrasByInnings: stats.extrasByInnings,
    phasesByInnings: stats.phasesByInnings,
    recentOvers: stats.recentOvers,
  };
}

function buildDeterministicAnswer(question, stats) {
  const q = question.toLowerCase();
  const inn = stats.currentInnings;

  if (
    /\b(toss|pitch|weather|temperature|rain|humidity|stadium|venue|ground|umpire|career|history|ipl|odi|test)\b/.test(
      q
    )
  ) {
    return 'That information is not available in the live match record. Ask about the current score, run rates, batters, bowlers, extras, phase splits, wickets, or recent overs.';
  }

  const requestedInnings = /\b(?:2nd|second)\s+innings\b/.test(q)
    ? 2
    : /\b(?:1st|first)\s+innings\b/.test(q)
      ? 1
      : null;
  const qNoInnings = q.replace(/\b(?:1st|first|2nd|second)\s+innings\b/g, '').trim();

  const isRunnerUpQuery =
    !/\b(?:bowl|bowler|bowling|wickets?\s+taken)\b/.test(qNoInnings) &&
    !/\b(?:2nd|second)\s+(?:over|wicket)s?\b/.test(qNoInnings) &&
    (/\brunner[\s-]?up\b/.test(qNoInnings) ||
      /\b(?:second|2nd)\s+(?:highest|top|most|best)\b/.test(qNoInnings));

  if (isRunnerUpQuery) {
    const targetInnings = requestedInnings || inn;
    const batters = stats.battingByInnings[targetInnings] || [];
    if (batters.length < 2) {
      return `Innings ${targetInnings} does not have a second-highest batter yet.`;
    }
    const [first, second] = batters;
    if (first.runs === second.runs) {
      return `Innings ${targetInnings} has a tie at the top on ${first.runs} runs between ${first.batsman} (${first.balls}b, SR ${first.strikeRate}) and ${second.batsman} (${second.balls}b, SR ${second.strikeRate}).`;
    }
    return `Innings ${targetInnings} second-highest scorer is ${second.batsman} with ${second.runs} runs off ${second.balls} balls (SR ${second.strikeRate}), behind ${first.batsman} (${first.runs}).`;
  }

  if (/\b(top|highest|most runs|leading|best bat|batter|batsman|batting|scorer)\b/.test(q)) {
    const leader = stats.topBatter[inn] || stats.topBatter[1];
    if (!leader) return 'No batting data is recorded yet.';
    const list = (stats.battingByInnings[leader.innings] || []).slice(0, 3);
    const details = list
      .map((b) => `${b.batsman}: ${b.runs} (${b.balls}b, SR ${b.strikeRate})`)
      .join('; ');
    return `Innings ${leader.innings} top scorer is ${leader.batsman} with ${leader.runs} runs off ${leader.balls} balls (SR ${leader.strikeRate}). Top batters: ${details}.`;
  }

  if (/\b(bowl|bowler|bowling|best figure|economy|wickets taken)\b/.test(q)) {
    const leader = stats.topBowler[inn] || stats.topBowler[1];
    if (!leader) return 'No bowling data is recorded yet.';
    const list = (stats.bowlingByInnings[leader.innings] || []).slice(0, 3);
    const details = list
      .map((b) => `${b.bowler}: ${b.wickets}/${b.runsConceded} (${b.overs} ov, econ ${b.economy ?? 'N/A'})`)
      .join('; ');
    return `Innings ${leader.innings} leading bowler is ${leader.bowler} with ${leader.wickets}/${leader.runsConceded} in ${leader.overs} overs. Top figures: ${details}.`;
  }

  if (/\b(extra|wide|no.?ball|noball)\b/.test(q)) {
    const ex = stats.extrasByInnings[inn] || { wides: 0, noBalls: 0, totalExtras: 0 };
    return `Innings ${inn} extras: ${ex.totalExtras} total (${ex.wides} wides, ${ex.noBalls} no-balls).`;
  }

  if (/\b(powerplay|middle|death|phase)\b/.test(q)) {
    const phases = stats.phasesByInnings[inn] || {};
    const parts = ['powerplay', 'middle', 'death']
      .filter((p) => phases[p])
      .map(
        (p) =>
          `${p}: ${phases[p].runs}/${phases[p].wickets} in ${phases[p].overs} ov (RR ${phases[p].runRate})`
      );
    return parts.length > 0
      ? `Innings ${inn} phase breakdown — ${parts.join('; ')}.`
      : 'No phase breakdown is available yet.';
  }

  if (/\b(fall of wicket|fow|wickets|out|dismiss)\b/.test(q)) {
    const fow = stats.fallOfWickets.filter((w) => w.innings === inn);
    if (fow.length === 0) return `No wickets have fallen in Innings ${inn} yet.`;
    const summary = fow
      .map((w) => `${w.batsman} (${w.over}, b ${w.bowler})`)
      .join('; ');
    return `Innings ${inn} wickets (${fow.length}): ${summary}.`;
  }

  if (/\b(recent|last over|last 2|last two|last 3|previous over)\b/.test(q)) {
    if (stats.recentOvers.length === 0) return 'No overs have been bowled yet.';
    const summary = stats.recentOvers
      .map(
        (o) =>
          `Inn ${o.innings} Over ${o.overNum}: ${o.runs} runs, ${o.wickets} wkts [${o.balls.join(' ')}]`
      )
      .join('; ');
    return `Recent overs: ${summary}.`;
  }

  if (/\b(score|rate|crr|rrr|required|target|chase|status|summary|result)\b/.test(q)) {
    let base = `${stats.teams.teamA} vs ${stats.teams.teamB}: Innings ${inn} is ${stats.score.display} in ${stats.overs} overs (CRR ${stats.crr}).`;
    if (stats.chase) {
      base += ` Target is ${stats.firstInnings.target}: need ${stats.chase.runsRemaining} runs from ${stats.chase.ballsRemaining} balls (RRR ${stats.chase.requiredRunRate}).`;
    } else if (stats.result) {
      base += ` Result: ${stats.result}.`;
    }
    if (stats.crease) {
      base += ` At the crease: ${stats.crease.striker}* & ${stats.crease.nonStriker}, bowler ${stats.crease.currentBowler}.`;
    }
    return base;
  }

  // General grounded summary
  let fallback = `${stats.teams.teamA} vs ${stats.teams.teamB} (${stats.status}): Innings ${inn} is ${stats.score.display} (${stats.overs} ov, CRR ${stats.crr}).`;
  if (stats.chase) {
    fallback += ` Need ${stats.chase.runsRemaining} off ${stats.chase.ballsRemaining} balls (RRR ${stats.chase.requiredRunRate}).`;
  } else if (stats.result) {
    fallback += ` ${stats.result}.`;
  }
  const topBat = stats.topBatter[inn];
  const topBowl = stats.topBowler[inn];
  if (topBat) {
    fallback += ` Top batter: ${topBat.batsman} ${topBat.runs}(${topBat.balls}).`;
  }
  if (topBowl) {
    fallback += ` Top bowler: ${topBowl.bowler} ${topBowl.wickets}/${topBowl.runsConceded}.`;
  }
  return fallback;
}

/**
 * Answers a user question strictly grounded in SQL-aggregated match stats.
 */
async function answerMatchQuestion({ matchId, question }) {
  const stats = await getMatchSnapshotStats(matchId);
  if (!stats) {
    const err = new Error('Match not found');
    err.status = 404;
    throw err;
  }

  const statsSummary = buildStatsSummary(stats);

  if (stats.totalBallsBowled === 0) {
    return {
      answer: 'No balls have been bowled yet in this match.',
      source: 'sql_fallback',
      grounded: true,
      fallbackReason: 'no_balls_bowled',
      statsSummary,
    };
  }

  const systemPrompt = [
    'You are a factual cricket match analyst.',
    "Answer the user's question using ONLY the JSON match data provided below.",
    'Every number, player name, and event you state MUST appear in or follow trivially from the JSON.',
    'Do NOT estimate, guess, or bring in external cricket knowledge (no career stats, weather, toss, stadium, ball speed, or fielding positions).',
    'If the data does not contain the answer, reply clearly that that information is not available in the live match record.',
    'Keep the answer concise (2-4 sentences, plain text, no markdown tables).',
  ].join(' ');

  const aiRes = await generateTextWithMeta({
    systemPrompt,
    userPrompt: `Question: ${question}\n\nVerified match JSON: ${JSON.stringify(stats)}`,
    maxTokens: 220,
    temperature: 0.2,
  });

  if (aiRes && aiRes.text) {
    return {
      answer: aiRes.text,
      source: aiRes.source,
      provider: aiRes.source,
      grounded: true,
      statsSummary,
    };
  }

  const fallbackReason = aiRes?.fallbackReason || 'ai_unavailable';
  console.warn(`Ask falling back to sql_fallback (${matchId}): ${fallbackReason}`);

  return {
    answer: buildDeterministicAnswer(question, stats),
    source: 'sql_fallback',
    grounded: true,
    fallbackReason,
    statsSummary,
  };
}

module.exports = {
  answerMatchQuestion,
  buildDeterministicAnswer,
};
