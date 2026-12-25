# Krikbuzz Live

Real-time T20 cricket scorecard, always-live match simulator, gapless WebSocket replay, over-by-over fan predictions, rate-limited AI-moderated live chat, SQL-grounded "Ask the Match" Q&A (with Voice input/read-aloud), and offline PWA scorecard caching.

## Live Deployment URLs

| Service | Platform | URL |
| :--- | :--- | :--- |
| **Frontend PWA** | Vercel | `https://<your-app>.vercel.app` |
| **Backend API & WS** | Render | `https://<your-service>.onrender.com` |
| **Health Check** | Render | `https://<your-service>.onrender.com/api/health` |

## Architecture

```text
+------------------------------------------+       HTTPS / WSS        +------------------------------------------+
|  React 19 + Vite + Tailwind PWA (Vercel) | <=====================> |   Express 5 + ws Hub (Render / Node)     |
|  - Scoreboard & in-place AI commentary   |                          |   - /ws room fan-out & lastSeq replay    |
|  - Predict (M4 10/3 pts) + Leaderboard   |                          |   - Simulator (FOR UPDATE + T20 rotation)  |
|  - Chat + Voice Q&A (Web Speech API)     |                          |   - RateLimiter + Layered Moderation     |
|  - Service Worker (sw.js) offline cache  |                          |   - SQL MatchStats + Ask / Commentary AI |
+------------------------------------------+                          +--------------------+---------------------+
                                                                                           |
                                                                           +---------------+---------------+
                                                                           |                               |
                                                                           v                               v
                                                             +---------------------------+   +---------------------------+
                                                             | Neon PostgreSQL (SSL)     |   | OpenAI / Gemini (Optional)|
                                                             | matches, balls, users,    |   | - Async ball_commentary   |
                                                             | predictions, chat_messages|   | - Grounded Ask / Chat mod |
                                                             +---------------------------+   +---------------------------+
                                                             (Scale-out path: Redis for multi-instance rate limits & pub/sub)
```

## REST API & WebSocket Endpoints

### REST Endpoints

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Health check (`{ status: "ok" }`) |
| `POST` | `/api/auth/signup` | Public | Register fan account (`{ token, user }`) |
| `POST` | `/api/auth/login` | Public | Authenticate user (`{ token, user }`) |
| `GET` | `/api/matches` | Public | List matches |
| `GET` | `/api/matches/:id` | Public | Match state + latest 30 `recentBalls` |
| `GET` | `/api/matches/:id/balls` | Public | HTTP replay (`?afterSeq=0&limit=50`) |
| `POST` | `/api/matches/:id/pause` | Admin | Pause live simulator |
| `POST` | `/api/matches/:id/resume` | Admin | Resume live simulator |
| `POST` | `/api/matches/:id/tick` | Admin | Bowl one immediate delivery |
| `POST` | `/api/matches/:id/reset` | Admin | Reset match, balls, predictions, and chat |
| `GET` | `/api/matches/:id/predictions` | Public | Open over, crowd poll stats, leaderboard, user picks |
| `POST` | `/api/matches/:id/predictions` | Public | Submit runs bucket (`0-5`, `6-10`, `11-15`, `16+`) |
| `GET` | `/api/matches/:id/chat` | Public | Latest approved fan chat messages |
| `POST` | `/api/matches/:id/chat` | Public | Rate-limited, moderated chat message |
| `POST` | `/api/matches/:id/ask` | Public | SQL-grounded "Ask the Match" Q&A |

### WebSocket (`/ws?matchId=demo&lastSeq=<n>`)

- `snapshot` — Initial state `{ match, balls, reset }` (replays missed `seq > lastSeq` or latest 30 balls on fresh connect/reset).
- `ball` — Newly committed delivery `{ match, ball }`.
- `ball_commentary` — Async AI commentary patch `{ ballId, seq, commentary, source }`.
- `status` / `match_reset` — Live status change or full match reset.
- `prediction_stats` / `prediction_resolved` / `prediction_voided` — Live crowd poll & M4 settlement (`10` pts exact, `3` pts adjacent).
- `chat_message` — Approved live fan chat message.

## Local Setup & Verification

```bash
# 1. Backend
cd server
cp .env.example .env   # Fill DATABASE_URL, JWT_SECRET, optional AI keys
npm install
npm start              # Runs on http://localhost:4000

# 2. Frontend
cd client
cp .env.example .env   # VITE_API_URL, VITE_WS_URL
npm install
npm run dev            # Runs on http://localhost:5173
npm run build          # Production PWA build -> client/dist/

# 3. Automated Verification (with server running)
cd server
npm run test:contract  # REST + WS contract checks
npm run test:ws-load   # 50-client WS load + lastSeq reconnect replay test
```

## Environment Variables

- **Server (`server/.env`):** `PORT`, `DATABASE_URL`, `JWT_SECRET`, `SIM_TICK_MS`, `TRUST_PROXY`, `CORS_ORIGIN`, `CHAT_COOLDOWN_MS`, `CHAT_RATE_MAX_PER_USER`, `CHAT_RATE_WINDOW_MS`, `CHAT_RATE_MAX_PER_IP`, `ASK_COOLDOWN_MS`, `ASK_RATE_MAX_PER_USER`, `ASK_RATE_WINDOW_MS`, `ASK_RATE_MAX_PER_IP`, `AI_PROVIDER`, `AI_FALLBACK_ENABLED`, `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_COMMENTARY_ENABLED`, `AI_TIMEOUT_MS`.
- **Client (`client/.env`):** `VITE_API_URL`, `VITE_WS_URL`.

## Engineering Decisions & Trade-Offs

- **Postgres `FOR UPDATE` locking:** `playNextBall` serializes match state updates per match row inside `BEGIN ... COMMIT` and broadcasts only after `COMMIT` succeeds.
- **`ball.id` reset-race guard:** Async AI commentary updates `WHERE id = $1 AND match_id = $2` (the `SERIAL` primary key, not `seq`) so a stale LLM response after `resetMatch` updates `0` rows and never overwrites a new match's `seq = 1`.
- **Deterministic SQL grounding:** `matchStats.js` computes all batting, bowling, extras, CRR/RRR, and phase splits in PostgreSQL/JS; `askMatch.js` passes verified JSON to the LLM and falls back to `sql_fallback` if AI keys are unset or time out.
- **In-memory `Map` rate limits vs. Redis:** Single-instance `Map`s keep demo deployment zero-dependency; multi-instance horizontal scaling would swap to Redis (`SET ... PX ... NX` + Sorted Sets).
- **`trust proxy` hop count:** Configured as an explicit integer hop count (default `1` in production, `false` locally) rather than `true` to prevent `X-Forwarded-For` IP spoofing.
- **Fail-open moderation:** Local heuristics always enforce length, links, repeated chars, and severe abuse; external AI moderation falls back to the heuristic result on timeout/error.
- **Service Worker caching:** `sw.js` caches only the app shell and read-only scorecard `GET` routes, skipping `POST`s, `/ws`, `/api/health`, and cross-origin AI calls.
