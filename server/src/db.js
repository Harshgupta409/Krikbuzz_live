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
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');

  await pool.query(schemaSql);

  await pool.query(`
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS first_innings_runs INTEGER;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS first_innings_wickets INTEGER;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS target INTEGER;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS result TEXT;
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
  `);

  await pool.query(
    `INSERT INTO matches (id, team_a, team_b, status, current_innings, current_over, total_runs, wickets, legal_balls, last_seq)
     VALUES ($1, $2, $3, $4, 1, 1, 0, 0, 0, 0)
     ON CONFLICT (id) DO NOTHING`,
    ['demo', 'IND', 'AUS', 'live']
  );

  const adminHash = await bcrypt.hash('admin123', 10);
  await pool.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING`,
    ['Admin', 'admin@krikbuzz.com', adminHash, 'admin']
  );
}

module.exports = {
  pool,
  initDb,
};
