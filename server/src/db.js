const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false,
  },
});

/**
 * Initializes database tables from schema.sql and seeds the demo match and admin user.
 */
async function initDb() {
  // Upgrade legacy Phase 1 predictions/chat_messages tables if they lack Phase 3 columns
  await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'predictions'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'predictions' AND column_name = 'question_type'
      ) THEN
        DROP TABLE predictions;
      END IF;

      IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'chat_messages'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'chat_messages' AND column_name = 'message'
      ) THEN
        DROP TABLE chat_messages;
      END IF;
    END $$;
  `);

  const schemaPath = path.join(__dirname, 'schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');

  await pool.query(schemaSql);

  // Idempotent M4 migration for existing predictions table
  await pool.query(`
    DELETE FROM predictions WHERE question_type <> 'runs';

    DO $$
    DECLARE
      c RECORD;
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'predictions'::regclass
          AND conname = 'predictions_match_innings_over_user_key'
      ) THEN
        FOR c IN
          SELECT conname, pg_get_constraintdef(oid) AS def
          FROM pg_constraint
          WHERE conrelid = 'predictions'::regclass
            AND contype IN ('c', 'u')
        LOOP
          IF c.def LIKE '%question_type%' OR c.def LIKE '%status%' THEN
            EXECUTE format('ALTER TABLE predictions DROP CONSTRAINT %I', c.conname);
          END IF;
        END LOOP;

        ALTER TABLE predictions ALTER COLUMN question_type SET DEFAULT 'runs';
        ALTER TABLE predictions ADD CONSTRAINT predictions_question_type_check CHECK (question_type = 'runs');
        ALTER TABLE predictions ADD CONSTRAINT predictions_status_check CHECK (status IN ('pending', 'won', 'partial', 'lost', 'void'));
        ALTER TABLE predictions ADD CONSTRAINT predictions_match_innings_over_user_key UNIQUE (match_id, innings, over_num, user_id);
      END IF;
    END $$;
  `);

  // Idempotent M1 role constraint check on users
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'users'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%role%'
      ) THEN
        ALTER TABLE users
          ADD CONSTRAINT users_role_check CHECK (role IN ('fan', 'admin'));
      END IF;
    END $$;
  `);

  await pool.query(`
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS first_innings_runs INTEGER;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS first_innings_wickets INTEGER;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS target INTEGER;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS result TEXT;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS striker_idx INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS non_striker_idx INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS current_bowler_idx INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS prev_bowler_idx INTEGER DEFAULT NULL;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  `);

  await pool.query(
    `INSERT INTO matches (id, team_a, team_b, status, current_innings, current_over, total_runs, wickets, legal_balls, last_seq)
     VALUES ($1, $2, $3, $4, 1, 1, 0, 0, 0, 0)
     ON CONFLICT (id) DO NOTHING`,
    ['demo', 'IND', 'AUS', 'live']
  );

  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@krikbuzz.com')
    .trim()
    .toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';
  const adminHash = await bcrypt.hash(adminPassword, 10);
  await pool.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING`,
    ['Admin', adminEmail, adminHash, 'admin']
  );
}

module.exports = {
  pool,
  initDb,
};
