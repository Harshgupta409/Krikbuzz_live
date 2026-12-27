CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CONSTRAINT users_role_check CHECK (role IN ('fan', 'admin'))
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live',
  current_innings INTEGER NOT NULL DEFAULT 1,
  current_over INTEGER NOT NULL DEFAULT 1,
  total_runs INTEGER NOT NULL DEFAULT 0,
  wickets INTEGER NOT NULL DEFAULT 0,
  legal_balls INTEGER NOT NULL DEFAULT 0,
  last_seq INTEGER NOT NULL DEFAULT 0,
  first_innings_runs INTEGER,
  first_innings_wickets INTEGER,
  target INTEGER,
  result TEXT,
  striker_idx INTEGER NOT NULL DEFAULT 0,
  non_striker_idx INTEGER NOT NULL DEFAULT 1,
  current_bowler_idx INTEGER NOT NULL DEFAULT 0,
  prev_bowler_idx INTEGER DEFAULT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS balls (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  innings INTEGER NOT NULL,
  over_num INTEGER NOT NULL,
  ball_in_over INTEGER NOT NULL,
  batsman TEXT NOT NULL,
  bowler TEXT NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0,
  extra_type TEXT,
  is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  commentary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_id, seq)
);

CREATE TABLE IF NOT EXISTS predictions (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
  over_num INTEGER NOT NULL CHECK (over_num >= 1 AND over_num <= 20),
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  question_type TEXT NOT NULL DEFAULT 'runs' CHECK (question_type = 'runs'),
  choice TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'won', 'partial', 'lost', 'void')),
  points_awarded INTEGER NOT NULL DEFAULT 0,
  actual_runs INTEGER,
  actual_wicket BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  CONSTRAINT predictions_match_innings_over_user_key UNIQUE (match_id, innings, over_num, user_id)
);

CREATE INDEX IF NOT EXISTS idx_predictions_match_lookup
  ON predictions (match_id, innings, over_num, status);

CREATE INDEX IF NOT EXISTS idx_predictions_match_user
  ON predictions (match_id, user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  message TEXT NOT NULL,
  moderation_status TEXT NOT NULL DEFAULT 'approved' CHECK (moderation_status IN ('approved', 'blocked')),
  moderation_reason TEXT,
  moderation_source TEXT NOT NULL DEFAULT 'heuristic',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_match_id_desc
  ON chat_messages (match_id, id DESC);

CREATE TABLE IF NOT EXISTS innings_summaries (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
  title TEXT,
  highlights JSONB NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('ai', 'sql_fallback')),
  provider TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_id, innings)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id TEXT,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_match_id
  ON push_subscriptions (match_id);
