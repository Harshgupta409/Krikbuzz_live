const WebSocket = require('ws');

const BASE_URL = (process.env.BASE_URL || 'http://localhost:4000').replace(/\/$/, '');
const WS_URL = (process.env.WS_URL || `${BASE_URL.replace(/^http/, 'ws')}/ws`).replace(/\/$/, '');
const MATCH_ID = process.env.MATCH_ID || 'demo';

const results = [];

function assert(cond, msg) {
  if (!cond) {
    throw new Error(msg);
  }
}

async function runCheck(name, fn) {
  const t0 = Date.now();
  try {
    const info = await fn();
    results.push({
      name,
      status: 'PASS',
      http: info?.http ?? '-',
      ms: Date.now() - t0,
      note: info?.note || '',
    });
  } catch (err) {
    results.push({
      name,
      status: 'FAIL',
      http: err.http ?? '-',
      ms: Date.now() - t0,
      note: err.message,
    });
  }
}

async function jsonFetch(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, options);
  const ct = res.headers.get('content-type') || '';
  assert(ct.includes('application/json'), `Expected JSON content-type, got "${ct}"`);
  const data = await res.json();
  return { res, data };
}

async function main() {
  const runId = Date.now();
  const fanEmail = `contract_${runId}@krikbuzz.com`;
  const userIdA = `contract-a-${runId}`;
  const userIdB = `contract-b-${runId}`;
  const userIdC = `contract-c-${runId}`;
  let fanToken = '';
  let adminToken = '';

  // 1. Health
  await runCheck('GET /api/health', async () => {
    const { res, data } = await jsonFetch('/api/health');
    assert(res.status === 200 && data.status === 'ok', `Unexpected status ${res.status}`);
    return { http: res.status };
  });

  // 2. Auth signup, login & /me
  await runCheck('POST /api/auth/signup (ignores role)', async () => {
    const { res, data } = await jsonFetch('/api/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Contract Fan',
        email: fanEmail,
        password: 'Password123!',
        role: 'admin',
      }),
    });
    assert(res.status === 201 && data.token && data.user?.role === 'fan', `Status ${res.status}`);
    fanToken = data.token;
    return { http: res.status };
  });

  await runCheck('GET /api/auth/me (401/200)', async () => {
    const unauth = await jsonFetch('/api/auth/me');
    assert(unauth.res.status === 401, `Expected 401 without token, got ${unauth.res.status}`);
    const ok = await jsonFetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${fanToken}` },
    });
    assert(ok.res.status === 200 && ok.data.user?.email === fanEmail && ok.data.user?.role === 'fan', `Status ${ok.res.status}`);
    return { http: '401/200' };
  });

  await runCheck('POST /api/auth/login (admin)', async () => {
    const { res, data } = await jsonFetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: process.env.ADMIN_EMAIL || 'admin@krikbuzz.com',
        password: process.env.ADMIN_PASSWORD || 'admin123',
      }),
    });
    assert(res.status === 200 && data.token && data.user?.role === 'admin', `Status ${res.status}`);
    adminToken = data.token;
    return { http: res.status };
  });

  // 3. Matches & balls
  await runCheck('GET /api/matches', async () => {
    const { res, data } = await jsonFetch('/api/matches');
    assert(res.status === 200 && Array.isArray(data.matches), `Status ${res.status}`);
    return { http: res.status };
  });

  await runCheck(`GET /api/matches/${MATCH_ID} + 404`, async () => {
    const { res, data } = await jsonFetch(`/api/matches/${MATCH_ID}`);
    assert(res.status === 200 && data.match?.id === MATCH_ID && Array.isArray(data.recentBalls), `Status ${res.status}`);
    const missing = await jsonFetch('/api/matches/nonexistent-match-999');
    assert(missing.res.status === 404, `Expected 404 for missing match, got ${missing.res.status}`);
    return { http: `${res.status}/404` };
  });

  await runCheck(`GET /api/matches/${MATCH_ID}/balls`, async () => {
    const { res, data } = await jsonFetch(`/api/matches/${MATCH_ID}/balls?afterSeq=0&limit=10`);
    assert(res.status === 200 && Array.isArray(data.balls), `Status ${res.status}`);
    return { http: res.status };
  });

  // 4. Admin control (pause / tick / resume)
  await runCheck('POST /api/matches/:id/pause (401/403/200)', async () => {
    const noAuth = await jsonFetch(`/api/matches/${MATCH_ID}/pause`, { method: 'POST' });
    assert(noAuth.res.status === 401, `Expected 401, got ${noAuth.res.status}`);
    const fanAuth = await jsonFetch(`/api/matches/${MATCH_ID}/pause`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
    });
    assert(fanAuth.res.status === 403, `Expected 403, got ${fanAuth.res.status}`);
    const admAuth = await jsonFetch(`/api/matches/${MATCH_ID}/pause`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(admAuth.res.status === 200 && admAuth.data.match?.status === 'paused', `Expected 200, got ${admAuth.res.status}`);
    return { http: '401/403/200' };
  });

  await runCheck('POST /api/matches/:id/tick + resume', async () => {
    const tick = await jsonFetch(`/api/matches/${MATCH_ID}/tick`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(tick.res.status === 200 && tick.data.ball && tick.data.match, `Tick status ${tick.res.status}`);
    const resume = await jsonFetch(`/api/matches/${MATCH_ID}/resume`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(resume.res.status === 200 && resume.data.match?.status === 'live', `Resume status ${resume.res.status}`);
    return { http: `${tick.res.status}/${resume.res.status}` };
  });

  if (process.env.ALLOW_RESET === 'true') {
    await runCheck('POST /api/matches/:id/reset', async () => {
      const r = await jsonFetch(`/api/matches/${MATCH_ID}/reset`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert(r.res.status === 200 && r.data.match?.last_seq === 0, `Reset status ${r.res.status}`);
      return { http: r.res.status };
    });
  }

  // 5. Predictions
  await runCheck('GET & POST /api/matches/:id/predictions (happy + 400 + 409)', async () => {
    const { res, data } = await jsonFetch(`/api/matches/${MATCH_ID}/predictions?userId=${encodeURIComponent(userIdA)}`);
    assert(res.status === 200 && Array.isArray(data.leaderboard) && data.stats, `GET status ${res.status}`);

    // Negative: invalid questionType -> 400
    const badType = await jsonFetch(`/api/matches/${MATCH_ID}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        innings: data.innings,
        overNum: data.openOverNum || 1,
        userId: userIdA,
        questionType: 'wicket',
        choice: 'yes',
      }),
    });
    assert(badType.res.status === 400, `Expected 400 for wicket, got ${badType.res.status}`);

    // Negative: missing userId -> 400
    const badUser = await jsonFetch(`/api/matches/${MATCH_ID}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        innings: data.innings,
        overNum: data.openOverNum || 1,
        userId: '  ',
        choice: '6-10',
      }),
    });
    assert(badUser.res.status === 400, `Expected 400 for blank userId, got ${badUser.res.status}`);

    if (data.openOverNum !== null) {
      const p1 = await jsonFetch(`/api/matches/${MATCH_ID}/predictions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          innings: data.innings,
          overNum: data.openOverNum,
          userId: userIdA,
          displayName: 'Contract Fan',
          choice: '6-10',
        }),
      });
      assert(p1.res.status === 201 && p1.data.prediction, `Expected 201, got ${p1.res.status}`);

      const pDup = await jsonFetch(`/api/matches/${MATCH_ID}/predictions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          innings: data.innings,
          overNum: data.openOverNum,
          userId: userIdA,
          displayName: 'Contract Fan',
          choice: '11-15',
        }),
      });
      assert(pDup.res.status === 409, `Expected 409 on duplicate, got ${pDup.res.status}`);
      return { http: '200/201/400/409' };
    }
    return { http: '200/400', note: 'openOverNum was null (end of innings/match)' };
  });

  // 6. Chat
  await runCheck('GET & POST /api/matches/:id/chat (happy + 400 + 422 + 429)', async () => {
    const getRes = await jsonFetch(`/api/matches/${MATCH_ID}/chat?limit=20`);
    assert(getRes.res.status === 200 && Array.isArray(getRes.data.messages), `GET status ${getRes.res.status}`);

    const badUser = await jsonFetch(`/api/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: '', message: 'Hello' }),
    });
    assert(badUser.res.status === 400, `Expected 400 blank userId, got ${badUser.res.status}`);

    const linkSpam = await jsonFetch(`/api/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: userIdB, message: 'Visit https://spam.example.com' }),
    });
    assert(linkSpam.res.status === 422, `Expected 422 link spam, got ${linkSpam.res.status}`);

    for (let i = 1; i <= 5; i++) {
      const ok = await jsonFetch(`/api/matches/${MATCH_ID}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: userIdA, displayName: 'Contract Fan', message: `What a match! #${i}` }),
      });
      assert(ok.res.status === 201 && ok.data.message?.id, `Expected 201 on msg #${i}, got ${ok.res.status}`);
    }

    const sixth = await jsonFetch(`/api/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: userIdA, displayName: 'Contract Fan', message: 'Sixth message!' }),
    });
    assert(sixth.res.status === 429, `Expected 429 on 6th message, got ${sixth.res.status}`);
    assert(Boolean(sixth.res.headers.get('retry-after')), 'Expected Retry-After header on 429');
    return { http: '200/201/400/422/429' };
  });

  // 7. Ask
  await runCheck('POST /api/matches/:id/ask (happy + 400 + 404 + 429)', async () => {
    const badUser = await jsonFetch(`/api/matches/${MATCH_ID}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: ' ', question: 'Who is batting?' }),
    });
    assert(badUser.res.status === 400, `Expected 400 blank userId, got ${badUser.res.status}`);

    const shortQ = await jsonFetch(`/api/matches/${MATCH_ID}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: userIdC, question: 'hi' }),
    });
    assert(shortQ.res.status === 400, `Expected 400 short question, got ${shortQ.res.status}`);

    const missing = await jsonFetch('/api/matches/nonexistent-match-999/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: userIdC, question: 'Who is batting?' }),
    });
    assert(missing.res.status === 404, `Expected 404 missing match, got ${missing.res.status}`);

    const ok = await jsonFetch(`/api/matches/${MATCH_ID}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: userIdA, question: 'Who is the top run scorer?' }),
    });
    assert(
      ok.res.status === 200 && ok.data.grounded === true && ok.data.statsSummary && typeof ok.data.answer === 'string',
      `Expected grounded 200, got ${ok.res.status}`
    );

    const cool = await jsonFetch(`/api/matches/${MATCH_ID}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: userIdA, question: 'Current run rate?' }),
    });
    if (cool.res.status === 429) {
      assert(Boolean(cool.res.headers.get('retry-after')), 'Expected Retry-After header on 429');
      return { http: '200/400/404/429' };
    }
    return { http: '200/400/404', note: 'ASK_COOLDOWN_MS=0 (429 skipped)' };
  });

  // 8. WebSocket snapshot & lastSeq contract
  await runCheck('WS /ws?matchId=demo&lastSeq=0', async () => {
    const snap = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('WS snapshot timeout')), 5000);
      const ws = new WebSocket(`${WS_URL}?matchId=${MATCH_ID}&lastSeq=0`);
      ws.on('error', (e) => {
        clearTimeout(t);
        reject(e);
      });
      ws.on('message', (raw) => {
        clearTimeout(t);
        const msg = JSON.parse(raw.toString());
        ws.close();
        resolve(msg);
      });
    });
    assert(
      snap.type === 'snapshot' && snap.match && Array.isArray(snap.balls) && typeof snap.reset === 'boolean',
      'Invalid WS snapshot shape'
    );
    return { http: 'WS 101' };
  });

  // Print summary table
  console.log('\n=== API & WS Contract Test Summary ===');
  let failures = 0;
  for (const r of results) {
    if (r.status === 'FAIL') failures++;
    const noteStr = r.note ? ` | ${r.note}` : '';
    console.log(
      `[${r.status}] ${r.name.padEnd(55)} | HTTP ${String(r.http).padEnd(15)} | ${String(r.ms).padStart(4)}ms${noteStr}`
    );
  }
  console.log(`Total: ${results.length}, Passed: ${results.length - failures}, Failed: ${failures}\n`);

  if (failures > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Contract test runner crashed:', err);
  process.exit(1);
});
