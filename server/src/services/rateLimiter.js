/**
 * In-memory sliding-window rate limiter for chat messages.
 * Note: Targets single-instance demo deployments; multi-instance hosting should use Redis.
 */

function parseEnvInt(name, fallback, { min = 0 } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.floor(parsed);
}

const COOLDOWN_MS = parseEnvInt('CHAT_COOLDOWN_MS', 0, { min: 0 });
const USER_MAX = parseEnvInt('CHAT_RATE_MAX_PER_USER', 5, { min: 1 });
const USER_WINDOW_MS = parseEnvInt('CHAT_RATE_WINDOW_MS', 10000, { min: 1000 });
const IP_MAX = parseEnvInt('CHAT_RATE_MAX_PER_IP', 60, { min: 1 });
const IP_WINDOW_MS = 60000;
const DUPLICATE_WINDOW_MS = parseEnvInt('DUPLICATE_WINDOW_MS', 0, { min: 0 });
const PRUNE_INTERVAL_MS = 60000;

const ASK_COOLDOWN_MS = parseEnvInt('ASK_COOLDOWN_MS', 2000, { min: 0 });
const ASK_USER_MAX = parseEnvInt('ASK_RATE_MAX_PER_USER', 12, { min: 1 });
const ASK_USER_WINDOW_MS = parseEnvInt('ASK_RATE_WINDOW_MS', 60000, { min: 1000 });
const ASK_IP_MAX = parseEnvInt('ASK_RATE_MAX_PER_IP', 40, { min: 1 });
const ASK_IP_WINDOW_MS = 60000;

const userTimestamps = new Map();
const ipTimestamps = new Map();
const userRecentMessages = new Map();
const askUserTimestamps = new Map();
const askIpTimestamps = new Map();

function pruneTimestamps(list, cutoff) {
  let idx = 0;
  while (idx < list.length && list[idx] <= cutoff) {
    idx++;
  }
  return idx > 0 ? list.slice(idx) : list;
}

function pruneMessages(list, cutoff) {
  let idx = 0;
  while (idx < list.length && list[idx].ts <= cutoff) {
    idx++;
  }
  return idx > 0 ? list.slice(idx) : list;
}

function normalizeMessage(msg) {
  return String(msg || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function checkChatRateLimit({ userId, ip, message, now = Date.now() }) {
  const userKey = typeof userId === 'string' ? userId.trim() : '';
  if (!userKey) {
    const err = new Error('userId is required');
    err.status = 400;
    throw err;
  }
  const ipKey = typeof ip === 'string' && ip.trim() ? ip.trim() : 'unknown';
  const normalizedMsg = normalizeMessage(message);

  // 1. Per-user cooldown & sliding window
  const recentUser = pruneTimestamps(
    userTimestamps.get(userKey) || [],
    now - USER_WINDOW_MS
  );
  if (COOLDOWN_MS > 0 && recentUser.length > 0) {
    const msSinceLast = now - recentUser[recentUser.length - 1];
    if (msSinceLast < COOLDOWN_MS) {
      const retryAfterSec = Math.max(1, Math.ceil((COOLDOWN_MS - msSinceLast) / 1000));
      return {
        allowed: false,
        retryAfterSec,
        reason: `Slow down! Wait ${retryAfterSec}s before sending another message.`,
      };
    }
  }

  if (recentUser.length >= USER_MAX) {
    const oldestInWindow = recentUser[0];
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldestInWindow + USER_WINDOW_MS - now) / 1000)
    );
    return {
      allowed: false,
      retryAfterSec,
      reason: `Rate limit reached (${USER_MAX} messages per ${Math.round(USER_WINDOW_MS / 1000)}s). Try again in ${retryAfterSec}s.`,
    };
  }

  // 2. Per-IP sliding window
  const recentIp = pruneTimestamps(ipTimestamps.get(ipKey) || [], now - IP_WINDOW_MS);
  if (recentIp.length >= IP_MAX) {
    const oldestInWindow = recentIp[0];
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldestInWindow + IP_WINDOW_MS - now) / 1000)
    );
    return {
      allowed: false,
      retryAfterSec,
      reason: `Too many messages from this network. Try again in ${retryAfterSec}s.`,
    };
  }

  // 3. Multi-message duplicate spam check (disabled when DUPLICATE_WINDOW_MS === 0)
  let recentMsgs = null;
  if (DUPLICATE_WINDOW_MS > 0) {
    recentMsgs = pruneMessages(
      userRecentMessages.get(userKey) || [],
      now - DUPLICATE_WINDOW_MS
    );
    if (normalizedMsg) {
      const duplicate = recentMsgs.find((entry) => entry.text === normalizedMsg);
      if (duplicate) {
        const retryAfterSec = Math.max(
          1,
          Math.ceil((duplicate.ts + DUPLICATE_WINDOW_MS - now) / 1000)
        );
        return {
          allowed: false,
          retryAfterSec,
          reason: 'Duplicate message detected. Please avoid repeating the same message.',
        };
      }
    }
  }

  // Record accepted timestamp & message only after all checks pass
  recentUser.push(now);
  recentIp.push(now);
  userTimestamps.set(userKey, recentUser);
  ipTimestamps.set(ipKey, recentIp);
  if (DUPLICATE_WINDOW_MS > 0 && normalizedMsg) {
    recentMsgs.push({ text: normalizedMsg, ts: now });
    userRecentMessages.set(userKey, recentMsgs);
  }

  return { allowed: true };
}

function pruneAll(now = Date.now()) {
  for (const [key, list] of userTimestamps.entries()) {
    const pruned = pruneTimestamps(list, now - USER_WINDOW_MS);
    if (pruned.length === 0) userTimestamps.delete(key);
    else userTimestamps.set(key, pruned);
  }
  for (const [key, list] of ipTimestamps.entries()) {
    const pruned = pruneTimestamps(list, now - IP_WINDOW_MS);
    if (pruned.length === 0) ipTimestamps.delete(key);
    else ipTimestamps.set(key, pruned);
  }
  if (DUPLICATE_WINDOW_MS > 0) {
    for (const [key, list] of userRecentMessages.entries()) {
      const pruned = pruneMessages(list, now - DUPLICATE_WINDOW_MS);
      if (pruned.length === 0) userRecentMessages.delete(key);
      else userRecentMessages.set(key, pruned);
    }
  } else {
    userRecentMessages.clear();
  }
  for (const [key, list] of askUserTimestamps.entries()) {
    const pruned = pruneTimestamps(list, now - ASK_USER_WINDOW_MS);
    if (pruned.length === 0) askUserTimestamps.delete(key);
    else askUserTimestamps.set(key, pruned);
  }
  for (const [key, list] of askIpTimestamps.entries()) {
    const pruned = pruneTimestamps(list, now - ASK_IP_WINDOW_MS);
    if (pruned.length === 0) askIpTimestamps.delete(key);
    else askIpTimestamps.set(key, pruned);
  }
}

function checkAskRateLimit({ userId, ip, now = Date.now() }) {
  const userKey = typeof userId === 'string' ? userId.trim() : '';
  if (!userKey) {
    const err = new Error('userId is required');
    err.status = 400;
    throw err;
  }
  const ipKey = typeof ip === 'string' && ip.trim() ? ip.trim() : 'unknown';

  const recentUser = pruneTimestamps(
    askUserTimestamps.get(userKey) || [],
    now - ASK_USER_WINDOW_MS
  );
  if (ASK_COOLDOWN_MS > 0 && recentUser.length > 0) {
    const msSinceLast = now - recentUser[recentUser.length - 1];
    if (msSinceLast < ASK_COOLDOWN_MS) {
      const retryAfterSec = Math.max(1, Math.ceil((ASK_COOLDOWN_MS - msSinceLast) / 1000));
      return {
        allowed: false,
        retryAfterSec,
        reason: `Please wait ${retryAfterSec}s before asking another question.`,
      };
    }
  }

  if (recentUser.length >= ASK_USER_MAX) {
    const oldest = recentUser[0];
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldest + ASK_USER_WINDOW_MS - now) / 1000)
    );
    return {
      allowed: false,
      retryAfterSec,
      reason: `Ask rate limit reached (${ASK_USER_MAX} questions per minute). Try again in ${retryAfterSec}s.`,
    };
  }

  const recentIp = pruneTimestamps(askIpTimestamps.get(ipKey) || [], now - ASK_IP_WINDOW_MS);
  if (recentIp.length >= ASK_IP_MAX) {
    const oldest = recentIp[0];
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldest + ASK_IP_WINDOW_MS - now) / 1000)
    );
    return {
      allowed: false,
      retryAfterSec,
      reason: `Too many questions from this network. Try again in ${retryAfterSec}s.`,
    };
  }

  recentUser.push(now);
  recentIp.push(now);
  askUserTimestamps.set(userKey, recentUser);
  askIpTimestamps.set(ipKey, recentIp);

  return { allowed: true };
}

const pruneTimer = setInterval(() => pruneAll(), PRUNE_INTERVAL_MS);
if (typeof pruneTimer.unref === 'function') {
  pruneTimer.unref();
}

module.exports = {
  checkChatRateLimit,
  checkAskRateLimit,
};
