const DEFAULT_AI_TIMEOUT_MS = 4000;
const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';

let cachedGeminiKey = '';
let cachedGeminiClient = null;

function getApiKey(envName) {
  return (process.env[envName] || '').trim();
}

function getGeminiClient(apiKey) {
  if (cachedGeminiClient && cachedGeminiKey === apiKey) {
    return cachedGeminiClient;
  }
  const { GoogleGenAI } = require('@google/genai');
  cachedGeminiClient = new GoogleGenAI({ apiKey });
  cachedGeminiKey = apiKey;
  return cachedGeminiClient;
}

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

function getProviderCandidates() {
  const explicit = (process.env.AI_PROVIDER || '').trim().toLowerCase();
  const groqKey = getApiKey('GROQ_API_KEY');
  const geminiKey = getApiKey('GEMINI_API_KEY');
  const openAiKey = getApiKey('OPENAI_API_KEY');

  const all = [];
  if (groqKey) all.push({ provider: 'groq', apiKey: groqKey, baseURL: GROQ_BASE_URL });
  if (geminiKey) all.push({ provider: 'gemini', apiKey: geminiKey });
  if (openAiKey) all.push({ provider: 'openai', apiKey: openAiKey });

  if (!explicit) {
    return all;
  }

  if (explicit !== 'groq' && explicit !== 'gemini' && explicit !== 'openai') {
    console.warn(
      `Unknown AI_PROVIDER "${explicit}". Expected "groq", "gemini", or "openai".`
    );
    return [];
  }

  const primary = all.filter((c) => c.provider === explicit);
  if (primary.length === 0) {
    return [];
  }

  const allowFallback =
    (process.env.AI_FALLBACK_ENABLED || 'true').trim().toLowerCase() !== 'false';
  const backup = allowFallback ? all.filter((c) => c.provider !== explicit) : [];
  return [...primary, ...backup];
}

function buildGroqPayload({
  systemPrompt,
  userPrompt,
  maxTokens = 512,
  temperature = 0.4,
  jsonMode = false,
}) {
  const model = (process.env.GROQ_MODEL || '').trim() || DEFAULT_GROQ_MODEL;
  const safeMaxTokens = Math.max(Number(maxTokens) || 512, 512);
  const safeTemp = temperature === 0 ? 0.2 : temperature;

  const payload = {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    max_completion_tokens: safeMaxTokens,
    temperature: safeTemp,
    reasoning_effort: 'low',
  };

  if (jsonMode) {
    payload.reasoning_format = 'hidden';
    payload.response_format = { type: 'json_object' };
  }

  return payload;
}

async function callGroq({
  systemPrompt,
  userPrompt,
  maxTokens,
  temperature,
  timeoutMs,
  apiKey,
  baseURL = GROQ_BASE_URL,
  jsonMode = false,
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const payload = buildGroqPayload({
      systemPrompt,
      userPrompt,
      maxTokens,
      temperature,
      jsonMode,
    });

    const res = await fetch(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Groq HTTP ${res.status}`);
    }

    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) {
      return null;
    }
    return { text: text.trim(), source: 'groq' };
  } finally {
    clearTimeout(timer);
  }
}

async function callOpenAI({
  systemPrompt,
  userPrompt,
  maxTokens,
  temperature,
  timeoutMs,
  apiKey,
}) {
  const model = (process.env.OPENAI_CHAT_MODEL || '').trim() || 'gpt-4o-mini';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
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

async function callGemini({
  systemPrompt,
  userPrompt,
  maxTokens,
  temperature,
  timeoutMs,
  apiKey,
}) {
  const model = (process.env.GEMINI_MODEL || '').trim();
  if (!model) {
    return null;
  }

  const ai = getGeminiClient(apiKey);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let onAbort;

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
    apiPromise.catch(() => {});

    const timeoutPromise = new Promise((_, reject) => {
      onAbort = () => reject(new Error('Gemini request timed out'));
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });

    const response = await Promise.race([apiPromise, timeoutPromise]);
    const text =
      response && typeof response.text === 'string' ? response.text.trim() : '';
    if (!text) {
      return null;
    }
    return { text, source: 'gemini' };
  } finally {
    clearTimeout(timer);
    if (onAbort) {
      controller.signal.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * Generates plain text from the configured AI provider (Groq, Gemini, or OpenAI),
 * returning { text, source } or null if unconfigured, timed out, or failed.
 */
async function generateText({
  systemPrompt,
  userPrompt,
  maxTokens = 200,
  temperature = 0.4,
  timeoutMs,
  jsonMode = false,
}) {
  const candidates = getProviderCandidates();
  if (candidates.length === 0) {
    return null;
  }

  const effectiveTimeout = resolveTimeoutMs(timeoutMs);

  for (const { provider, apiKey, baseURL } of candidates) {
    try {
      let result = null;
      if (provider === 'groq') {
        result = await callGroq({
          systemPrompt,
          userPrompt,
          maxTokens,
          temperature,
          timeoutMs: effectiveTimeout,
          apiKey,
          baseURL,
          jsonMode,
        });
      } else if (provider === 'openai') {
        result = await callOpenAI({
          systemPrompt,
          userPrompt,
          maxTokens,
          temperature,
          timeoutMs: effectiveTimeout,
          apiKey,
        });
      } else if (provider === 'gemini') {
        result = await callGemini({
          systemPrompt,
          userPrompt,
          maxTokens,
          temperature,
          timeoutMs: effectiveTimeout,
          apiKey,
        });
      }

      if (result) {
        return result;
      }
    } catch (err) {
      console.warn(`AI generateText (${provider}) failed:`, err.message);
    }
  }

  return null;
}

module.exports = {
  GROQ_BASE_URL,
  generateText,
  getProviderCandidates,
  buildGroqPayload,
};
