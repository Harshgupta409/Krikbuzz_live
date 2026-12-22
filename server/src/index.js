require('dotenv').config();

const http = require('http');
const express = require('express');
const cors = require('cors');
const { pool, initDb } = require('./db');
const authRoutes = require('./routes/auth');
const matchRoutes = require('./routes/matches');
const { attachWsHub, closeWsHub } = require('./services/wsHub');
const { startSimulator, stopSimulator } = require('./services/simulator');

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRoutes);
app.use('/api/matches', matchRoutes);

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
    await initDb();
    console.log('Database initialized and seeded');
    server.listen(PORT, () => {
      console.log(`Server listening on port ${PORT}`);
      startSimulator();
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

start();
