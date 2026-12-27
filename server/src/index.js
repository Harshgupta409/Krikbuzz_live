require('dotenv').config();

const http = require('http');
const express = require('express');
const cors = require('cors');
const { pool, initDb } = require('./db');
const authRoutes = require('./routes/auth');
const matchRoutes = require('./routes/matches');
const predictionRoutes = require('./routes/predictions');
const chatRoutes = require('./routes/chat');
const askRoutes = require('./routes/ask');
const pushRoutes = require('./routes/push');
const { attachWsHub, closeWsHub } = require('./services/wsHub');
const {
  startSimulator,
  stopSimulator,
  setOnOverComplete,
  setOnInningsEnd,
} = require('./services/simulator');
const {
  settleOverPredictions,
  voidOpenPredictions,
} = require('./services/predictions');
const { generateInningsSummary } = require('./services/inningsSummary');

const app = express();
const PORT = process.env.PORT || 4000;

function parseTrustProxy(raw, nodeEnv) {
  if (raw === undefined || raw.trim() === '') {
    return nodeEnv === 'production' ? 1 : false;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'false' || normalized === '0') return false;
  const hops = Number(normalized);
  if (Number.isInteger(hops) && hops > 0) return hops;
  return false;
}

app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY, process.env.NODE_ENV));

function parseCorsOrigins(raw) {
  if (!raw || !raw.trim()) return true;
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : true;
}

app.use(
  cors({
    origin: parseCorsOrigins(process.env.CORS_ORIGIN || process.env.CLIENT_ORIGIN),
  })
);
app.use(express.json());

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRoutes);
app.use('/api/matches', matchRoutes);
app.use('/api/matches', predictionRoutes);
app.use('/api/matches', chatRoutes);
app.use('/api/matches', askRoutes);
app.use('/api/push', pushRoutes);

const server = http.createServer(app);
attachWsHub(server);

async function shutdown(signal) {
  console.log(`Received ${signal}, shutting down cleanly...`);
  stopSimulator();
  closeWsHub();
  server.close(async () => {
    try {
      await pool.end();
    } catch (err) {
      console.error('Error closing DB pool:', err);
    }
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

async function start() {
  try {
    if (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim()) {
      if (process.env.NODE_ENV === 'production') {
        console.error('FATAL: JWT_SECRET environment variable is required in production.');
        process.exit(1);
      } else {
        console.warn('Warning: JWT_SECRET is not set. Auth token signing/verification will fail.');
      }
    }
    await initDb();
    console.log('Database initialized and seeded');
    setOnOverComplete(settleOverPredictions);
    setOnInningsEnd(async (info) => {
      if (!info.isOverFinished) {
        await voidOpenPredictions(info);
      }
      generateInningsSummary({
        matchId: info.match.id,
        innings: info.innings,
      }).catch((err) =>
        console.warn('Async innings summary error:', err?.message || err)
      );
    });
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`Server listening on port ${PORT}`);
      startSimulator();
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

start();
