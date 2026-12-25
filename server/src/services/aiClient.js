const DEFAULT_AI_TIMEOUT_MS = 4000;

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
  const openAiKey = getApiKey('OPENAI_API_KEY');
  const geminiKey = getApiKey('GEMINI_API_KEY');

  const all = [];
  if (openAiKey) all.push({ provider: 'openai', apiKey: openAiKey });
  if (geminiKey) all.push({ provider: 'gemini', apiKey: geminiKey });

  if (!explicit) {
    return all;
  }

  if (explicit !== 'openai' && explicit !== 'gemini') {
    console.warn(`Unknown AI_PROVIDER "${explicit}". Expected "openai" or "gemini".`);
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
  const candidates = getProviderCandidates();
  if (candidates.length === 0) {
    return null;
  }

  const effectiveTimeout = resolveTimeoutMs(timeoutMs);

  for (const { provider, apiKey } of candidates) {
    try {
      const result =
        provider === 'openai'
          ? await callOpenAI({
              systemPrompt,
              userPrompt,
              maxTokens,
              temperature,
              timeoutMs: effectiveTimeout,
              apiKey,
            })
          : await callGemini({
              systemPrompt,
              userPrompt,
              maxTokens,
              temperature,
              timeoutMs: effectiveTimeout,
              apiKey,
            });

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
  generateText,
};
