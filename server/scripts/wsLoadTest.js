const WebSocket = require('ws');

const BASE_URL = (process.env.BASE_URL || 'http://localhost:4000').replace(/\/$/, '');
const WS_URL = (process.env.WS_URL || `${BASE_URL.replace(/^http/, 'ws')}/ws`).replace(/\/$/, '');
const MATCH_ID = process.env.MATCH_ID || 'demo';
const CLIENTS = Number(process.env.CLIENTS) || 50;
const DURATION_MS = Number(process.env.DURATION_MS) || 20000;
const RECONNECT_COUNT = Math.min(Number(process.env.RECONNECT_COUNT) || 10, CLIENTS);
const MAX_P95_MS = Number(process.env.MAX_P95_MS) || 1000;
const ALLOW_TRIGGER = process.env.ALLOW_TRIGGER === 'true';

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function getAdminTokenIfNeeded() {
  try {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: process.env.ADMIN_EMAIL || 'admin@krikbuzz.com',
        password: process.env.ADMIN_PASSWORD || 'admin123',
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.token || null;
  } catch {
    return null;
  }
}

function connectClient(clientState, lastSeq = null) {
  return new Promise((resolve, reject) => {
    const qs =
      lastSeq !== null
        ? `matchId=${encodeURIComponent(MATCH_ID)}&lastSeq=${lastSeq}`
        : `matchId=${encodeURIComponent(MATCH_ID)}`;
    const ws = new WebSocket(`${WS_URL}?${qs}`);
    clientState.ws = ws;
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Client ${clientState.id} snapshot timeout`));
      }
    }, 8000);

    ws.on('error', (err) => {
      clientState.unexpectedErrors++;
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    ws.on('close', () => {
      if (!clientState.intentionalClose) {
        clientState.unexpectedDrops++;
      }
    });

    ws.on('message', (raw) => {
      const receivedAt = Date.now();
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.type === 'snapshot') {
        for (const b of msg.balls || []) {
          recordBall(clientState, b.seq, receivedAt, false);
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      } else if (msg.type === 'ball' && msg.ball) {
        recordBall(clientState, msg.ball.seq, receivedAt, true);
      } else if (msg.type === 'match_reset') {
        clientState.seqs = [];
        clientState.seen = new Set();
      }
      // ball_commentary, status, prediction_*, chat_message ignored for seq tracking
    });
  });
}

const seqArrivalTimes = new Map();

function recordBall(clientState, seq, receivedAt, isLive) {
  if (clientState.seen.has(seq)) {
    clientState.duplicates++;
    return;
  }
  if (clientState.seqs.length > 0) {
    const prev = clientState.seqs[clientState.seqs.length - 1];
    if (seq !== prev + 1) {
      clientState.gaps++;
    }
  }
  clientState.seen.add(seq);
  clientState.seqs.push(seq);
  clientState.lastSeq = seq;

  if (isLive && !clientState.isReconnecting) {
    let list = seqArrivalTimes.get(seq);
    if (!list) {
      list = [];
      seqArrivalTimes.set(seq, list);
    }
    list.push(receivedAt);
  }
}

async function main() {
  const clients = Array.from({ length: CLIENTS }, (_, i) => ({
    id: i + 1,
    ws: null,
    seqs: [],
    seen: new Set(),
    lastSeq: 0,
    duplicates: 0,
    gaps: 0,
    unexpectedDrops: 0,
    unexpectedErrors: 0,
    intentionalClose: false,
    isReconnecting: false,
  }));

  let triggerTimer = null;

  try {
    // 1. Staggered connect for 50 clients (~500ms)
    const connectPromises = clients.map(
      (c, idx) =>
        new Promise((resolve, reject) => {
          setTimeout(() => {
            connectClient(c, null).then(resolve).catch(reject);
          }, Math.floor((idx / CLIENTS) * 500));
        })
    );
    await Promise.all(connectPromises);
    console.log(`Connected ${CLIENTS} WebSocket clients and received initial snapshots.`);

    // Optionally trigger balls if match is paused or ALLOW_TRIGGER=true
    const matchInfo = await (await fetch(`${BASE_URL}/api/matches/${MATCH_ID}`)).json();
    if (ALLOW_TRIGGER || matchInfo.match?.status === 'paused') {
      const token = await getAdminTokenIfNeeded();
      if (token) {
        triggerTimer = setInterval(() => {
          fetch(`${BASE_URL}/api/matches/${MATCH_ID}/tick`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          }).catch(() => {});
        }, 1200);
      }
    }

    // 2. Mid-run drop & lastSeq reconnect for RECONNECT_COUNT clients
    const reconnectDelay = Math.min(3000, Math.floor(DURATION_MS * 0.25));
    await new Promise((r) => setTimeout(r, reconnectDelay));

    const subset = clients.slice(0, RECONNECT_COUNT);
    for (const c of subset) {
      c.isReconnecting = true;
      c.intentionalClose = true;
      if (c.ws) c.ws.close();
    }

    await new Promise((r) => setTimeout(r, 2500));

    await Promise.all(
      subset.map(async (c) => {
        c.intentionalClose = false;
        await connectClient(c, c.lastSeq);
        c.isReconnecting = false;
      })
    );
    console.log(`Reconnected ${RECONNECT_COUNT} clients with exact lastSeq.`);

    // Wait remaining duration
    const remaining = Math.max(2000, DURATION_MS - reconnectDelay - 2500);
    await new Promise((r) => setTimeout(r, remaining));

    if (triggerTimer) {
      clearInterval(triggerTimer);
      triggerTimer = null;
    }

    // 3. Compute fan-out spread per live broadcast seq
    const spreads = [];
    for (const [, times] of seqArrivalTimes.entries()) {
      if (times.length >= 2) {
        const minT = Math.min(...times);
        const maxT = Math.max(...times);
        spreads.push(maxT - minT);
      }
    }
    spreads.sort((a, b) => a - b);

    const minMs = spreads[0] ?? 0;
    const p50Ms = percentile(spreads, 50);
    const p95Ms = percentile(spreads, 95);
    const p99Ms = percentile(spreads, 99);
    const maxMs = spreads[spreads.length - 1] ?? 0;

    const totalGaps = clients.reduce((s, c) => s + c.gaps, 0);
    const totalDuplicates = clients.reduce((s, c) => s + c.duplicates, 0);
    const totalDrops = clients.reduce((s, c) => s + c.unexpectedDrops, 0);
    const totalErrors = clients.reduce((s, c) => s + c.unexpectedErrors, 0);

    console.log('\n=== 50-Client WebSocket Load Test Report ===');
    console.log(`Clients: ${CLIENTS} | Reconnected: ${RECONNECT_COUNT} | Live seqs measured: ${spreads.length}`);
    console.log(`Fan-out Latency (ms): min=${minMs}, p50=${p50Ms}, p95=${p95Ms}, p99=${p99Ms}, max=${maxMs}`);
    console.log(`Replay Gaps: ${totalGaps} | Duplicates: ${totalDuplicates} | Unexpected Drops: ${totalDrops} | Errors: ${totalErrors}`);

    if (spreads.length === 0) {
      throw new Error('No live ball broadcasts observed during load test window');
    }
    if (p95Ms >= MAX_P95_MS) {
      throw new Error(`p95 broadcast latency ${p95Ms}ms exceeded ${MAX_P95_MS}ms`);
    }
    if (totalGaps > 0 || totalDuplicates > 0 || totalDrops > 0 || totalErrors > 0) {
      throw new Error('Integrity or connection errors detected during load test');
    }

    console.log('WS LOAD TEST PASSED');
  } finally {
    if (triggerTimer) clearInterval(triggerTimer);
    for (const c of clients) {
      c.intentionalClose = true;
      if (c.ws) {
        try {
          c.ws.close();
        } catch {
          // ignore
        }
      }
    }
  }
}

main().catch((err) => {
  console.error('WS load test failed:', err);
  process.exit(1);
});
