const { WebSocketServer, WebSocket } = require('ws');
const { pool } = require('../db');

const HEARTBEAT_INTERVAL_MS = 30000;
const INITIAL_SNAPSHOT_LIMIT = 30;

let wss = null;
let heartbeatTimer = null;
const rooms = new Map();

function addToRoom(matchId, ws) {
  let room = rooms.get(matchId);
  if (!room) {
    room = new Set();
    rooms.set(matchId, room);
  }
  room.add(ws);
}

function removeFromRoom(matchId, ws) {
  const room = rooms.get(matchId);
  if (!room) return;
  room.delete(ws);
  if (room.size === 0) {
    rooms.delete(matchId);
  }
}

function parseLastSeq(raw) {
  if (raw === null || raw === '') return null;
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed >= 0) {
    return parsed;
  }
  return null;
}

function safeSend(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

async function handleConnection(ws, req) {
  const url = new URL(req.url, 'http://localhost');
  const matchId = url.searchParams.get('matchId') || 'demo';
  const lastSeq = parseLastSeq(url.searchParams.get('lastSeq'));

  ws.isAlive = true;
  ws.matchId = matchId;
  ws.isReplaying = true;
  ws.pendingMessages = [];

  addToRoom(matchId, ws);

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('close', () => {
    removeFromRoom(matchId, ws);
  });

  ws.on('error', () => {
    removeFromRoom(matchId, ws);
  });

  try {
    const matchRes = await pool.query('SELECT * FROM matches WHERE id = $1', [matchId]);
    if (matchRes.rows.length === 0) {
      safeSend(ws, { type: 'error', error: 'Match not found' });
      ws.close(1008, 'Match not found');
      return;
    }

    const match = matchRes.rows[0];
    let balls = [];
    let reset = false;

    if (lastSeq !== null && lastSeq <= match.last_seq) {
      const ballsRes = await pool.query(
        'SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC',
        [matchId, lastSeq]
      );
      balls = ballsRes.rows;
    } else {
      reset = lastSeq !== null && lastSeq > match.last_seq;
      const ballsRes = await pool.query(
        `SELECT * FROM (
           SELECT * FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT $2
         ) sub ORDER BY seq ASC`,
        [matchId, INITIAL_SNAPSHOT_LIMIT]
      );
      balls = ballsRes.rows;
    }

    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }

    safeSend(ws, {
      type: 'snapshot',
      match,
      balls,
      reset,
    });

    let maxSentSeq =
      balls.length > 0 ? balls[balls.length - 1].seq : match.last_seq;

    for (const pending of ws.pendingMessages) {
      if (pending.type === 'ball') {
        if (pending.ball && pending.ball.seq > maxSentSeq) {
          safeSend(ws, pending);
          maxSentSeq = pending.ball.seq;
        }
      } else {
        safeSend(ws, pending);
        if (pending.type === 'match_reset') {
          maxSentSeq = 0;
        }
      }
    }

    ws.pendingMessages = [];
    ws.isReplaying = false;
  } catch (err) {
    console.error('WebSocket replay error:', err);
    ws.pendingMessages = [];
    ws.isReplaying = false;
    if (ws.readyState === WebSocket.OPEN) {
      ws.close(1011, 'Internal server error');
    }
  }
}

/**
 * Attaches the WebSocket hub to an HTTP server at /ws.
 */
function attachWsHub(server) {
  wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    handleConnection(ws, req);
  });

  heartbeatTimer = setInterval(() => {
    if (!wss) return;
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        removeFromRoom(ws.matchId, ws);
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);

  return wss;
}

/**
 * Broadcasts a payload object to all connected clients in a match room.
 */
function broadcastToMatch(matchId, payload) {
  const room = rooms.get(matchId);
  if (!room || room.size === 0) return;

  const serialized = JSON.stringify(payload);
  for (const ws of room) {
    if (ws.isReplaying) {
      ws.pendingMessages.push(payload);
    } else if (ws.readyState === WebSocket.OPEN) {
      ws.send(serialized);
    }
  }
}

/**
 * Closes the WebSocket hub and stops the heartbeat timer.
 */
function closeWsHub() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (wss) {
    for (const ws of wss.clients) {
      ws.terminate();
    }
    wss.close();
    wss = null;
  }
  rooms.clear();
}

module.exports = {
  attachWsHub,
  broadcastToMatch,
  closeWsHub,
};
