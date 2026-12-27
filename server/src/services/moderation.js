const MAX_MESSAGE_LENGTH = 280;
const AI_TIMEOUT_MS = 3000;

// Concise list of severe slurs/abuse patterns; avoids blocking normal cricket banter.
const SEVERE_ABUSE_PATTERNS = [
  /\bn+[i1!]+g+[ae3]+r+s?\b/i,
  /\bf+[a@]+g+[o0]+t+s?\b/i,
  /\bk+[i1!]+k+[e3]+s?\b/i,
  /\bch+[i1!]+n+k+s?\b/i,
  /\btr+[a@]+n+n+(y|ies)\b/i,
  /\bretard(ed|s)?\b/i,
  /\bkys\b/i,
  /\bkill\s+your\s*self\b/i,
];

function runHeuristicFilter(rawMessage) {
  if (typeof rawMessage !== 'string') {
    return { allowed: false, reason: 'Message must be a string.', source: 'heuristic' };
  }

  const trimmed = rawMessage.trim();
  if (!trimmed) {
    return { allowed: false, reason: 'Message cannot be empty.', source: 'heuristic' };
  }

  if (trimmed.length > MAX_MESSAGE_LENGTH) {
    return {
      allowed: false,
      reason: `Message exceeds ${MAX_MESSAGE_LENGTH} characters.`,
      source: 'heuristic',
    };
  }

  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(trimmed)) {
    return {
      allowed: false,
      reason: 'Message contains invalid control characters.',
      source: 'heuristic',
    };
  }

  if (/(.)\1{11,}/u.test(trimmed)) {
    return {
      allowed: false,
      reason: 'Message contains excessive repeated characters.',
      source: 'heuristic',
    };
  }

  if (/(https?:\/\/|www\.)/i.test(trimmed)) {
    return {
      allowed: false,
      reason: 'Links are not allowed in live chat.',
      source: 'heuristic',
    };
  }

  for (const pattern of SEVERE_ABUSE_PATTERNS) {
    if (pattern.test(trimmed)) {
      return {
        allowed: false,
        reason: 'Message violates community guidelines.',
        source: 'heuristic',
      };
    }
  }

  return { allowed: true, reason: null, source: 'heuristic' };
}

async function moderateWithOpenAI(message) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  try {
    const response = await fetch('https://api.openai.com/v1/moderations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'omni-moderation-latest',
        input: message,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`OpenAI moderation HTTP ${response.status}`);
    }

    const data = await response.json();
    const result = data.results && data.results[0];
    if (result && result.flagged) {
      let topCategory = 'policy violation';
      if (result.category_scores) {
        let bestScore = -1;
        for (const [cat, score] of Object.entries(result.category_scores)) {
          if (score > bestScore) {
            bestScore = score;
            topCategory = cat.replace(/[/_]/g, ' ');
          }
        }
      }
      return {
        allowed: false,
        reason: `Flagged for ${topCategory}.`,
        source: 'openai',
      };
    }

    return { allowed: true, reason: null, source: 'openai' };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function moderateWithGemini(message) {
  const { GoogleGenAI } = require('@google/genai');
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const model = (
    process.env.GEMINI_MODERATION_MODEL ||
    process.env.GEMINI_MODEL ||
    'gemini-3.5-flash-lite'
  ).trim();

  const prompt = [
    'You are a live cricket match chat moderator.',
    'Allow enthusiastic sports banter (e.g., "kill the chase", "smashed him", "brutal yorker", "destroyed the stumps").',
    'Block harassment, hate speech, slurs, threats, sexual content, self-harm, or spam.',
    'Respond ONLY with strict JSON: {"allowed": boolean, "reason": string}.',
    `Message: ${JSON.stringify(message)}`,
  ].join('\n');

  const timeoutPromise = new Promise((_, reject) => {
    const id = setTimeout(() => reject(new Error('Gemini moderation timeout')), AI_TIMEOUT_MS);
    if (typeof id.unref === 'function') id.unref();
  });

  const apiPromise = ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
    },
  });

  const response = await Promise.race([apiPromise, timeoutPromise]);
  const text = (response && response.text ? response.text : '').trim();
  const parsed = JSON.parse(text);

  if (typeof parsed.allowed !== 'boolean') {
    throw new Error('Invalid Gemini moderation JSON shape');
  }

  return {
    allowed: parsed.allowed,
    reason: parsed.allowed ? null : String(parsed.reason || 'Message violates community guidelines.'),
    source: 'gemini',
  };
}

/**
 * Layered, fail-safe chat moderation pipeline.
 */
async function moderateMessage(message) {
  const heuristic = runHeuristicFilter(message);
  if (!heuristic.allowed) {
    return heuristic;
  }

  const trimmed = message.trim();
  const openAiKey = (process.env.OPENAI_API_KEY || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();

  if (openAiKey) {
    try {
      return await moderateWithOpenAI(trimmed);
    } catch (err) {
      console.warn('OpenAI moderation unavailable, falling back to heuristic:', err.message);
      return heuristic;
    }
  }

  if (geminiKey) {
    try {
      return await moderateWithGemini(trimmed);
    } catch (err) {
      console.warn('Gemini moderation unavailable, falling back to heuristic:', err.message);
      return heuristic;
    }
  }

  return heuristic;
}

module.exports = {
  moderateMessage,
  runHeuristicFilter,
};
