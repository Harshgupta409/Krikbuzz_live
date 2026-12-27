const assert = require('assert');
const http = require('http');
const WebSocket = require('ws');
const { pool } = require('../src/db');

// Mock pool.query and pool.connect before requiring wsHub/simulator if needed,
// or stub pool.query / pool.connect directly since both modules hold the same pool reference.
const originalQuery = pool.query.bind(pool);
const originalConnect = pool.connect.bind(pool);

let mockMatch = {
  id: 'demo',
  team_a: 'IND',
  team_b: 'AUS',
  status: 'live',
  current_innings: 1,
  current_over: 1,
  total_runs: 10,
  wickets: 0,
  legal_balls: 5,
  last_seq: 5,
  striker_idx: 0,
  non_striker_idx: 1,
  current_bowler_idx: 0,
  prev_bowler_idx: null,
};

let mockBalls = [1, 2, 3, 4, 5].map((seq) => ({
  id: seq,
  match_id: 'demo',
  seq,
  innings: 1,
  over_num: 1,
  ball_in_over: seq,
  batsman: 'Rohit Sharma',
  bowler: 'Mitchell Starc',
  runs: 2,
  extra_type: null,
  is_wicket: false,
  commentary: `Ball ${seq}`,
}));

let queryDelayMs = 0;
let connectDelayMs = 0;

pool.query = async (sql, params = []) => {
  if (queryDelayMs > 0) {
    await new Promise((r) => setTimeout(r, queryDelayMs));
  }
  if (sql.includes('FROM matches WHERE id = $1')) {
    return { rows: params[0] === 'demo' ? [{ ...mockMatch }] : [] };
  }
  if (sql.includes('FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC')) {
    const since = Number(params[1]);
    return { rows: mockBalls.filter((b) => b.seq > since).map((b) => ({ ...b })) };
  }
  if (sql.includes('FROM balls WHERE match_id = $1 AND seq > 0 ORDER BY seq ASC')) {
    return { rows: mockBalls.filter((b) => b.seq > 0).map((b) => ({ ...b })) };
  }
  if (sql.includes('SELECT * FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT $2')) {
    const limit = Number(params[1]);
    return { rows: mockBalls.slice(-limit).map((b) => ({ ...b })) };
  }
  return { rows: [] };
};

pool.connect = async () => {
  return {
    query: async (sql, params = []) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [] };
      }
      if (sql.includes('FROM matches WHERE id = $1 FOR UPDATE')) {
        if (connectDelayMs > 0) {
          await new Promise((r) => setTimeout(r, connectDelayMs));
        }
        return { rows: [{ ...mockMatch }] };
      }
      if (sql.includes('FROM balls') && sql.includes('GROUP BY bowler')) {
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO balls')) {
        const nextSeq = mockMatch.last_seq + 1;
        const newBall = {
          id: nextSeq,
          match_id: 'demo',
          seq: nextSeq,
          innings: mockMatch.current_innings,
          over_num: mockMatch.current_over,
          ball_in_over: (mockMatch.legal_balls % 6) + 1,
          batsman: 'Rohit Sharma',
          bowler: 'Mitchell Starc',
          runs: 1,
          extra_type: null,
          is_wicket: false,
          commentary: `Live ball ${nextSeq}`,
        };
        mockBalls.push(newBall);
        return { rows: [newBall] };
      }
      if (sql.includes('UPDATE matches')) {
        mockMatch = {
          ...mockMatch,
          total_runs: mockMatch.total_runs + 1,
          legal_balls: mockMatch.legal_balls + 1,
          last_seq: mockMatch.last_seq + 1,
        };
        return { rows: [{ ...mockMatch }] };
      }
      return { rows: [] };
    },
    release: () => {},
  };
};

const { attachWsHub, broadcastToMatch, closeWsHub } = require('../src/services/wsHub');
const simulator = require('../src/services/simulator');

function collectMessages(url, count, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const msgs = [];
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`Timed out waiting for ${count} messages (got ${msgs.length})`));
    }, timeoutMs);

    ws.on('message', (raw) => {
      msgs.push(JSON.parse(raw.toString()));
      if (msgs.length >= count) {
        clearTimeout(timer);
        ws.close();
        resolve(msgs);
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  const server = http.createServer();
  attachWsHub(server);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const wsBase = `ws://127.0.0.1:${port}/ws`;

  try {
    // 1. ?since=<head-3> (head=5, since=2) -> seq 3, 4, 5 individual frames + live seq 6 after
    queryDelayMs = 80;
    const p1 = collectMessages(`${wsBase}?matchId=demo&since=2`, 4);
    setTimeout(() => {
      const liveBall = {
        id: 6,
        match_id: 'demo',
        seq: 6,
        innings: 1,
        over_num: 1,
        ball_in_over: 6,
        batsman: 'Rohit Sharma',
        bowler: 'Mitchell Starc',
        runs: 4,
        extra_type: null,
        is_wicket: false,
        commentary: 'Live ball 6',
      };
      mockMatch.last_seq = 6;
      mockBalls.push(liveBall);
      broadcastToMatch('demo', {
        type: 'ball',
        seq: 6,
        match: { ...mockMatch },
        ball: liveBall,
      });
    }, 30);

    const msgs1 = await p1;
    assert.deepStrictEqual(
      msgs1.map((m) => ({ type: m.type, seq: m.seq, ballSeq: m.ball?.seq })),
      [
        { type: 'ball', seq: 3, ballSeq: 3 },
        { type: 'ball', seq: 4, ballSeq: 4 },
        { type: 'ball', seq: 5, ballSeq: 5 },
        { type: 'ball', seq: 6, ballSeq: 6 },
      ]
    );
    for (const m of msgs1) {
      assert.strictEqual(Number.isInteger(m.seq), true);
      assert.ok(m.match && m.ball, 'nested match and ball must be preserved');
    }
    console.log('[PASS] ?since=<head-3> replays missed balls ascending before live ball with top-level seq');

    // 2. ?since=0 -> seq 1..head (1..6) in strictly ascending order
    queryDelayMs = 0;
    const msgs2 = await collectMessages(`${wsBase}?matchId=demo&since=0`, 6);
    assert.deepStrictEqual(
      msgs2.map((m) => m.seq),
      [1, 2, 3, 4, 5, 6]
    );
    assert.ok(msgs2.every((m) => m.type === 'ball' && Number.isInteger(m.seq)));
    console.log('[PASS] ?since=0 replays seq 1..head in strictly ascending order');

    // 3. ?since=99 (since > last_seq) -> match_reset + existing balls seq > 0
    const msgs3 = await collectMessages(`${wsBase}?matchId=demo&since=99`, 7);
    assert.strictEqual(msgs3[0].type, 'match_reset');
    assert.deepStrictEqual(
      msgs3.slice(1).map((m) => m.seq),
      [1, 2, 3, 4, 5, 6]
    );
    console.log('[PASS] ?since>last_seq sends match_reset then ascending balls');

    // 4. ?lastSeq=2 -> React client snapshot compatibility
    const msgs4 = await collectMessages(`${wsBase}?matchId=demo&lastSeq=2`, 1);
    assert.strictEqual(msgs4[0].type, 'snapshot');
    assert.strictEqual(msgs4[0].reset, false);
    assert.deepStrictEqual(
      msgs4[0].balls.map((b) => b.seq),
      [3, 4, 5, 6]
    );
    console.log('[PASS] ?lastSeq=2 preserves { type: "snapshot", match, balls, reset }');

    // 5. Simulator cadence <= 3000ms even with 600ms DB latency
    connectDelayMs = 600;
    const wsCadence = new WebSocket(`${wsBase}?matchId=demo&since=${mockMatch.last_seq}`);
    const timestamps = [];
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Cadence test timed out')), 12000);
      wsCadence.on('open', () => {
        simulator.startSimulator();
      });
      wsCadence.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') {
          assert.strictEqual(Number.isInteger(msg.seq), true);
          timestamps.push({ seq: msg.seq, ts: Date.now() });
          if (timestamps.length >= 4) {
            clearTimeout(timeout);
            simulator.stopSimulator();
            wsCadence.close();
            resolve();
          }
        }
      });
      wsCadence.on('error', (err) => {
        clearTimeout(timeout);
        simulator.stopSimulator();
        reject(err);
      });
    });

    const intervals = [];
    for (let i = 1; i < timestamps.length; i++) {
      intervals.push(timestamps[i].ts - timestamps[i - 1].ts);
    }
    console.log('[INFO] Ball-to-ball intervals (ms):', intervals);
    for (const dt of intervals) {
      assert.ok(dt <= 3000, `Expected interval <= 3000ms, got ${dt}ms`);
    }
    console.log('[PASS] Simulator ball-to-ball cadence <= 3000ms with 600ms simulated DB latency');
  } finally {
    simulator.stopSimulator();
    closeWsHub();
    server.close();
    pool.query = originalQuery;
    pool.connect = originalConnect;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
