/**
 * Auralis Music — Free 3-Tier AI Proxy (Cloudflare Worker)
 * Tier 1 (optional secret): Google Gemini REST (GEMINI_API_KEY)
 * Tier 2 (built-in free):   Cloudflare Workers AI (env.AI — 10,000 free Neurons/day)
 * Tier 3 (optional secret): Groq Chat Completions (GROQ_API_KEY)
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Auralis-Token',
  'Access-Control-Max-Age': '86400',
};

const GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
];

const WORKERS_AI_MODELS = [
  '@cf/openai/gpt-oss-20b',
  '@cf/meta/llama-3.1-8b-instruct-fp8-fast',
];

const GROQ_MODELS = [
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
];

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function extractWorkersAiText(result) {
  if (!result) return '';
  if (typeof result === 'string') return result.trim();
  if (typeof result.response === 'string') return result.response.trim();
  const choiceText = result?.choices?.[0]?.message?.content;
  if (typeof choiceText === 'string') return choiceText.trim();
  if (Array.isArray(result?.output)) {
    const joined = result.output
      .map((item) => {
        if (typeof item === 'string') return item;
        if (typeof item?.text === 'string') return item.text;
        if (Array.isArray(item?.content)) {
          return item.content.map((c) => c?.text || '').join('');
        }
        return '';
      })
      .join('')
      .trim();
    if (joined) return joined;
  }
  return '';
}

async function callGeminiTier(apiKey, prompt, jsonMode) {
  for (const model of GEMINI_MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const body = {
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }],
        },
      ],
    };
    if (jsonMode) {
      body.generationConfig = { responseMimeType: 'application/json' };
    }
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts.map((p) => p?.text || '').join('').trim();
      if (text) {
        return { text, provider: 'gemini', model };
      }
    } catch {
      // Try next Gemini model
    }
  }
  return null;
}

async function callWorkersAiTier(aiBinding, prompt, jsonMode) {
  const systemPrompt = jsonMode
    ? 'You are Auralis AI DJ. Respond ONLY with a single valid JSON object matching the schema requested by the user. Do not wrap in markdown fences or add extra commentary.'
    : 'You are Auralis AI DJ, a helpful, concise music assistant.';

  for (const model of WORKERS_AI_MODELS) {
    try {
      const payload = {
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ],
        max_tokens: 1024,
      };
      const result = await aiBinding.run(model, payload);
      const text = extractWorkersAiText(result);
      if (text) {
        return { text, provider: 'workers-ai', model };
      }
    } catch {
      // Try next Workers AI model
    }
  }
  return null;
}

async function callGroqTier(apiKey, prompt, jsonMode) {
  const systemPrompt = jsonMode
    ? 'You are Auralis AI DJ. Respond ONLY with a single valid JSON object matching the requested schema.'
    : 'You are Auralis AI DJ, a helpful, concise music assistant.';

  for (const model of GROQ_MODELS) {
    try {
      const payload = {
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ],
        max_tokens: 1024,
      };
      if (jsonMode) {
        payload.response_format = { type: 'json_object' };
      }
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const text = (data?.choices?.[0]?.message?.content || '').trim();
      if (text) {
        return { text, provider: 'groq', model };
      }
    } catch {
      // Try next Groq model
    }
  }
  return null;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return jsonResponse({
        ok: true,
        service: 'auralis-ai',
        tiers: {
          gemini: Boolean(env.GEMINI_API_KEY),
          workersAi: Boolean(env.AI),
          groq: Boolean(env.GROQ_API_KEY),
        },
      });
    }

    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
    }

    if (env.APP_TOKEN) {
      const provided = request.headers.get('X-Auralis-Token') || '';
      if (!timingSafeEqual(provided, env.APP_TOKEN)) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: 'Invalid JSON body' }, 400);
    }

    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    const jsonMode = Boolean(body?.jsonMode);
    if (!prompt) {
      return jsonResponse({ error: 'Missing prompt' }, 400);
    }
    if (prompt.length > 24_000) {
      return jsonResponse({ error: 'Prompt too large' }, 413);
    }

    // Tier 1: Optional Google Gemini REST (if GEMINI_API_KEY secret is configured)
    if (env.GEMINI_API_KEY) {
      const geminiRes = await callGeminiTier(env.GEMINI_API_KEY, prompt, jsonMode);
      if (geminiRes) return jsonResponse(geminiRes, 200);
    }

    // Tier 2: Built-in Cloudflare Workers AI (always available with zero API key)
    if (env.AI) {
      const cfRes = await callWorkersAiTier(env.AI, prompt, jsonMode);
      if (cfRes) return jsonResponse(cfRes, 200);
    }

    // Tier 3: Optional Groq Chat Completions (if GROQ_API_KEY secret is configured)
    if (env.GROQ_API_KEY) {
      const groqRes = await callGroqTier(env.GROQ_API_KEY, prompt, jsonMode);
      if (groqRes) return jsonResponse(groqRes, 200);
    }

    return jsonResponse(
      { error: 'AI DJ is busy — try again in a moment' },
      503,
    );
  },
};
