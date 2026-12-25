const DEFAULT_AI_TIMEOUT_MS = 4000;

function resolveTimeoutMs(override) {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return override;
  }
  const envVal = Number(process.env.AI_TIMEOUT_MS);
  if (Number.isFinite(envVal) && envVal > 0) {
    return envVal;
  }
  return DEFAULT_AI_TIMEOUT_MS;
}

function selectProvider() {
  const explicit = (process.env.AI_PROVIDER || '').trim().toLowerCase();
  const hasOpenAI = Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim());
  const hasGemini = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());

  if (explicit === 'openai') return hasOpenAI ? 'openai' : null;
  if (explicit === 'gemini') return hasGemini ? 'gemini' : null;
  if (hasOpenAI) return 'openai';
  if (hasGemini) return 'gemini';
  return null;
}

async function callOpenAI({ systemPrompt, userPrompt, maxTokens, temperature, timeoutMs }) {
  const model = (process.env.OPENAI_CHAT_MODEL || '').trim() || 'gpt-4o-mini';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        max_tokens: maxTokens,
        temperature,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`OpenAI HTTP ${res.status}`);
    }

    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) {
      return null;
    }
    return { text: text.trim(), source: 'openai' };
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini({ systemPrompt, userPrompt, maxTokens, temperature, timeoutMs }) {
  const model = (process.env.GEMINI_MODEL || '').trim();
  if (!model) {
    return null;
  }

  const { GoogleGenAI } = require('@google/genai');
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const apiPromise = ai.models.generateContent({
      model,
      contents: userPrompt,
      config: {
        systemInstruction: systemPrompt,
        maxOutputTokens: maxTokens,
        temperature,
        abortSignal: controller.signal,
      },
    });

    const timeoutPromise = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => {
        reject(new Error('Gemini request timed out'));
      });
    });

    const response = await Promise.race([apiPromise, timeoutPromise]);
    const text = response && typeof response.text === 'string' ? response.text.trim() : '';
    if (!text) {
      return null;
    }
    return { text, source: 'gemini' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Generates plain text from the configured AI provider (OpenAI or Gemini),
 * returning { text, source } or null if unconfigured, timed out, or failed.
 */
async function generateText({
  systemPrompt,
  userPrompt,
  maxTokens = 200,
  temperature = 0.4,
  timeoutMs,
}) {
  const provider = selectProvider();
  if (!provider) {
    return null;
  }

  const effectiveTimeout = resolveTimeoutMs(timeoutMs);

  try {
    if (provider === 'openai') {
      return await callOpenAI({
        systemPrompt,
        userPrompt,
        maxTokens,
        temperature,
        timeoutMs: effectiveTimeout,
      });
    }
    if (provider === 'gemini') {
      return await callGemini({
        systemPrompt,
        userPrompt,
        maxTokens,
        temperature,
        timeoutMs: effectiveTimeout,
      });
    }
    return null;
  } catch (err) {
    console.warn(`AI generateText (${provider}) failed:`, err.message);
    return null;
  }
}

module.exports = {
  generateText,
};
