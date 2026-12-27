import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { Track } from '../types/music';
import { safeStorageGet, safeStorageSet } from '../utils/format';

const GEMINI_KEY_STORAGE = 'auralis_gemini_api_key';
const GEMINI_MODEL_STORAGE = 'auralis_gemini_model';
const LYRICS_AI_CACHE_KEY = 'auralis_lyrics_ai_cache';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_AI_PROXY_URL = 'https://auralis-ai.faizankhan93155.workers.dev';
export const DEFAULT_AI_PROXY_TOKEN = 'auralis-dj-f670ca8d0a3bf563c99b5403';
export const FREE_AI_DAILY_LIMIT = 20;
const FREE_AI_USAGE_KEY = 'auralis_free_ai_usage_v1';
const PROXY_TIMEOUT_MS = 15_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_READ_TIMEOUT_MS = 30_000;

export const GEMINI_MODEL_PRESETS = [
  { id: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite', desc: 'Fast · Free Tier' },
  { id: 'gemini-helium', label: 'gemini-helium', desc: 'Smarter · Free Tier' },
];

export interface FreeAiUsage {
  dateKey: string;
  used: number;
  remaining: number;
  limit: number;
}

function getLocalDateKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getFreeAiUsage(): FreeAiUsage {
  const dateKey = getLocalDateKey();
  try {
    const raw = localStorage.getItem(FREE_AI_USAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { dateKey?: string; count?: number };
      if (parsed.dateKey === dateKey && typeof parsed.count === 'number' && parsed.count >= 0) {
        const used = Math.min(FREE_AI_DAILY_LIMIT, Math.floor(parsed.count));
        return {
          dateKey,
          used,
          remaining: Math.max(0, FREE_AI_DAILY_LIMIT - used),
          limit: FREE_AI_DAILY_LIMIT,
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return { dateKey, used: 0, remaining: FREE_AI_DAILY_LIMIT, limit: FREE_AI_DAILY_LIMIT };
}

function consumeFreeAiQuota(): FreeAiUsage {
  const current = getFreeAiUsage();
  const used = Math.min(FREE_AI_DAILY_LIMIT, current.used + 1);
  try {
    localStorage.setItem(FREE_AI_USAGE_KEY, JSON.stringify({ dateKey: current.dateKey, count: used }));
  } catch {
    // ignore storage errors
  }
  return {
    dateKey: current.dateKey,
    used,
    remaining: Math.max(0, FREE_AI_DAILY_LIMIT - used),
    limit: FREE_AI_DAILY_LIMIT,
  };
}

export interface GeminiTestResult {
  ok: boolean;
  status?: number;
  model: string;
  message: string;
}

export interface GeminiModelListResult {
  ok: boolean;
  status?: number;
  models: string[];
  error?: string;
}

export interface AiPlaylistDraft {
  name: string;
  description: string;
  trackIndices: number[];
}

export interface AiDjPick {
  title: string;
  artist: string;
}

export interface AiDjHistoryTrack {
  id: string;
  title: string;
  artist: string;
  plays: number;
}

export type AiDjActionType =
  | 'create_playlist_from_history'
  | 'create_playlist_new'
  | 'play_or_queue'
  | 'chat';

export interface AiDjRouterResult {
  action: AiDjActionType;
  reply: string;
  playlistName?: string;
  trackIds?: string[];
  searchQueries?: AiDjPick[];
  topUpQuery?: string;
  usedFallbackModel?: boolean;
  modelUsed?: string;
}

export interface LyricsInsight {
  meaning: string;
  translation: string;
  targetLang: string;
  updatedAt: number;
}

export function getGeminiApiKey(): string {
  try {
    return (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
}

export function setGeminiApiKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) {
      localStorage.setItem(GEMINI_KEY_STORAGE, trimmed);
    } else {
      localStorage.removeItem(GEMINI_KEY_STORAGE);
    }
  } catch {
    // ignore storage errors
  }
}

export function getGeminiModel(): string {
  try {
    const saved = (localStorage.getItem(GEMINI_MODEL_STORAGE) || '').trim();
    return saved || DEFAULT_GEMINI_MODEL;
  } catch {
    return DEFAULT_GEMINI_MODEL;
  }
}

export function setGeminiModel(model: string): void {
  try {
    const trimmed = model.trim() || DEFAULT_GEMINI_MODEL;
    localStorage.setItem(GEMINI_MODEL_STORAGE, trimmed);
  } catch {
    // ignore
  }
}

export function hasGeminiKey(): boolean {
  return getGeminiApiKey().length >= 10;
}

export function isAiReady(): boolean {
  return hasGeminiKey() || Boolean(DEFAULT_AI_PROXY_URL);
}

function buildEndpoint(model: string): string {
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}

function extractGeminiText(data: unknown): string {
  const obj = typeof data === 'string' ? JSON.parse(data) : data;
  const candidates = (obj as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> })
    ?.candidates;
  const parts = candidates?.[0]?.content?.parts || [];
  return parts.map((p) => p.text || '').join('').trim();
}

function extractJsonBlock<T>(raw: string): T {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const match = cleaned.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
    if (match?.[1]) {
      return JSON.parse(match[1]) as T;
    }
    throw new Error('Gemini returned invalid JSON');
  }
}

function extractErrorMessage(body?: unknown): string {
  try {
    const parsed = typeof body === 'string' ? JSON.parse(body) : body;
    return (parsed as { error?: { message?: string } })?.error?.message || '';
  } catch {
    return '';
  }
}

function formatHttpError(status: number, body?: unknown, model?: string): string {
  const detail = extractErrorMessage(body);
  if (status === 401 || status === 403) {
    return `HTTP ${status}: Check that your Gemini API key is active and enabled in Google AI Studio.`;
  }
  if (status === 429) {
    return 'HTTP 429: Free-tier rate limit reached — please wait ~60s before trying again (no auto-retry).';
  }
  if (status === 404) {
    return model
      ? `HTTP 404: Model slug "${model}" not available on this API key${detail ? ` (${detail})` : ''}.`
      : `HTTP 404: Model not found. Try selecting ${DEFAULT_GEMINI_MODEL} or refreshing models.`;
  }
  return `HTTP ${status}${detail ? `: ${detail}` : ' error from Gemini API'}`;
}

function shouldSendThinkingCap(model: string): boolean {
  const lower = model.toLowerCase();
  // Cap reasoning latency for smarter / thinking models on fast structured JSON tasks
  if (lower.includes('flash-lite') || lower.includes('gemma')) return false;
  return (
    lower.includes('helium') ||
    lower.includes('2.5') ||
    lower.includes('thinking') ||
    lower.includes('pro')
  );
}

function isThinkingConfigError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('http 400') &&
    (lower.includes('thinking') ||
      lower.includes('thinkingconfig') ||
      lower.includes('thinking_config') ||
      lower.includes('thinkingbudget') ||
      lower.includes('thinking_budget'))
  );
}

function isFallbackEligibleError(message: string): boolean {
  const lower = message.toLowerCase();
  // Never fall back on auth errors or rate limits
  if (
    lower.includes('http 401') ||
    lower.includes('http 403') ||
    lower.includes('http 429') ||
    lower.includes('no gemini api key')
  ) {
    return false;
  }
  return true;
}

async function performGeminiPost(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  timeoutMs: number,
  model: string,
): Promise<{ text: string; status: number }> {
  const connectTimeout = DEFAULT_CONNECT_TIMEOUT_MS;
  const readTimeout = Math.max(timeoutMs, 10_000);

  // JS abort guard wraps both CapacitorHttp and fetch so no reasoning model can hang forever
  let abortTimer: number | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    abortTimer = window.setTimeout(() => {
      reject(new Error(`Timeout after ${Math.round(readTimeout / 1000)}s`));
    }, readTimeout);
  });

  if (Capacitor.isNativePlatform()) {
    try {
      const res = await Promise.race([
        CapacitorHttp.post({
          url,
          headers,
          data: body,
          connectTimeout,
          readTimeout,
        }),
        timeoutPromise,
      ]);
      if (res.status < 200 || res.status >= 300) {
        throw new Error(formatHttpError(res.status, res.data, model));
      }
      return { text: extractGeminiText(res.data), status: res.status };
    } finally {
      if (abortTimer !== undefined) window.clearTimeout(abortTimer);
    }
  }

  const controller = new AbortController();
  const fetchTimer = window.setTimeout(() => controller.abort(), readTimeout);
  try {
    const res = await Promise.race([
      fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      }),
      timeoutPromise,
    ]);
    const text = await res.text();
    if (!res.ok) {
      throw new Error(formatHttpError(res.status, text, model));
    }
    return { text: extractGeminiText(text), status: res.status };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`Timeout after ${Math.round(readTimeout / 1000)}s`);
    }
    throw err;
  } finally {
    window.clearTimeout(fetchTimer);
    if (abortTimer !== undefined) window.clearTimeout(abortTimer);
  }
}

/**
 * Core BYOK Gemini REST caller (NEVER sends deprecated top_k / temperature / top_p params,
 * never logs or commits API key, never auto-retries on 429).
 * Supports thinkingBudget latency cap with automatic strip+retry on HTTP 400.
 */
async function callGemini(
  prompt: string,
  options: {
    apiKey?: string;
    model?: string;
    jsonMode?: boolean;
    capThinking?: boolean;
    timeoutMs?: number;
  } = {},
): Promise<{ text: string; status: number; modelUsed: string }> {
  const apiKey = (options.apiKey ?? getGeminiApiKey()).trim();
  const model = (options.model ?? getGeminiModel()).trim() || DEFAULT_GEMINI_MODEL;
  if (!apiKey) {
    throw new Error('No Gemini API key set. Add your key in Settings → AI Features.');
  }

  const url = buildEndpoint(model);
  const timeoutMs = options.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
  const headers = {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey,
  };

  const makeBody = (includeThinking: boolean): Record<string, unknown> => {
    const generationConfig: Record<string, unknown> = {};
    if (options.jsonMode) {
      generationConfig.responseMimeType = 'application/json';
    }
    if (includeThinking) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    const payload: Record<string, unknown> = {
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }],
        },
      ],
    };
    if (Object.keys(generationConfig).length > 0) {
      payload.generationConfig = generationConfig;
    }
    return payload;
  };

  const tryThinkingCap = Boolean(options.capThinking && shouldSendThinkingCap(model));

  try {
    const res = await performGeminiPost(url, headers, makeBody(tryThinkingCap), timeoutMs, model);
    return { ...res, modelUsed: model };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Automatically strip thinkingConfig and retry once if this model rejects the field
    if (tryThinkingCap && isThinkingConfigError(msg)) {
      const res = await performGeminiPost(url, headers, makeBody(false), timeoutMs, model);
      return { ...res, modelUsed: model };
    }
    throw err;
  }
}

/**
 * Built-in free AI proxy (Cloudflare Worker `auralis-ai`).
 * Uses native CapacitorHttp on Android / fetch on web with a 15s timeout and
 * enforces a per-device daily free limit (20/day, bypassed when BYOK key is set).
 */
async function callBuiltInAiProxy(
  prompt: string,
  options: { jsonMode?: boolean; timeoutMs?: number } = {},
): Promise<{ text: string; status: number; modelUsed: string; usedFallback: boolean }> {
  const usage = getFreeAiUsage();
  if (usage.remaining <= 0) {
    throw new Error(
      `Daily free AI limit reached (${usage.limit}/${usage.limit}). Add your own Gemini key in Settings for unlimited use.`,
    );
  }

  const readTimeout = Math.min(Math.max(options.timeoutMs ?? PROXY_TIMEOUT_MS, 5_000), PROXY_TIMEOUT_MS);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Auralis-Token': DEFAULT_AI_PROXY_TOKEN,
  };
  const body = {
    prompt,
    jsonMode: Boolean(options.jsonMode),
  };

  let abortTimer: number | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    abortTimer = window.setTimeout(() => {
      reject(new Error('AI DJ is busy — try again in a moment'));
    }, readTimeout);
  });

  const parseProxyData = (raw: unknown): { text?: string; provider?: string; model?: string; error?: string } => {
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw) as { text?: string; provider?: string; model?: string; error?: string };
      } catch {
        return {};
      }
    }
    return (raw || {}) as { text?: string; provider?: string; model?: string; error?: string };
  };

  try {
    let status = 200;
    let rawData: unknown;

    if (Capacitor.isNativePlatform()) {
      const res = await Promise.race([
        CapacitorHttp.post({
          url: DEFAULT_AI_PROXY_URL,
          headers,
          data: body,
          connectTimeout: 10_000,
          readTimeout,
        }),
        timeoutPromise,
      ]);
      status = res.status;
      rawData = res.data;
    } else {
      const controller = new AbortController();
      const fetchTimer = window.setTimeout(() => controller.abort(), readTimeout);
      try {
        const res = await Promise.race([
          fetch(DEFAULT_AI_PROXY_URL, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: controller.signal,
          }),
          timeoutPromise,
        ]);
        status = res.status;
        rawData = await res.text();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw new Error('AI DJ is busy — try again in a moment');
        }
        throw err;
      } finally {
        window.clearTimeout(fetchTimer);
      }
    }

    const parsed = parseProxyData(rawData);
    if (status === 503) {
      throw new Error(parsed.error || 'AI DJ is busy — try again in a moment');
    }
    if (status < 200 || status >= 300) {
      throw new Error(parsed.error || `AI proxy error (HTTP ${status})`);
    }
    const text = (parsed.text || '').trim();
    if (!text) {
      throw new Error('AI DJ is busy — try again in a moment');
    }

    consumeFreeAiQuota();
    return {
      text,
      status,
      modelUsed: parsed.model || parsed.provider || 'auralis-ai',
      usedFallback: parsed.provider === 'workers-ai' || parsed.provider === 'groq',
    };
  } finally {
    if (abortTimer !== undefined) window.clearTimeout(abortTimer);
  }
}

/**
 * Unified AI entry point:
 *  - If the user saved a personal BYOK Gemini key in Settings, call Gemini directly (bypasses daily cap).
 *  - Otherwise, call the built-in free Cloudflare Worker AI proxy (20/day free cap).
 */
async function callGeminiWithFallback(
  prompt: string,
  options: {
    apiKey?: string;
    model?: string;
    jsonMode?: boolean;
    capThinking?: boolean;
    timeoutMs?: number;
    onFallback?: (fallbackModel: string) => void;
  } = {},
): Promise<{ text: string; status: number; modelUsed: string; usedFallback: boolean }> {
  const effectiveKey = (options.apiKey ?? getGeminiApiKey()).trim();
  if (!effectiveKey) {
    return callBuiltInAiProxy(prompt, {
      jsonMode: options.jsonMode,
      timeoutMs: PROXY_TIMEOUT_MS,
    });
  }

  const selectedModel = (options.model ?? getGeminiModel()).trim() || DEFAULT_GEMINI_MODEL;
  try {
    const res = await callGemini(prompt, { ...options, apiKey: effectiveKey, model: selectedModel });
    return { ...res, usedFallback: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (selectedModel !== DEFAULT_GEMINI_MODEL && isFallbackEligibleError(msg)) {
      options.onFallback?.(DEFAULT_GEMINI_MODEL);
      const fallbackRes = await callGemini(prompt, {
        ...options,
        apiKey: effectiveKey,
        model: DEFAULT_GEMINI_MODEL,
        capThinking: false,
      });
      return { ...fallbackRes, usedFallback: true };
    }
    throw err;
  }
}

/**
 * Queries GET /v1beta/models with the user's API key to return live supported model IDs.
 */
export async function listGeminiModels(apiKey?: string): Promise<GeminiModelListResult> {
  const key = (apiKey ?? getGeminiApiKey()).trim();
  if (!key) {
    return { ok: false, models: [], error: 'No Gemini API key set.' };
  }

  const url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100';
  const headers = { 'x-goog-api-key': key };
  const readTimeout = 15_000;

  let abortTimer: number | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    abortTimer = window.setTimeout(() => reject(new Error('Timeout after 15s')), readTimeout);
  });

  try {
    let rawData: unknown;
    let status = 200;

    if (Capacitor.isNativePlatform()) {
      const res = await Promise.race([
        CapacitorHttp.get({
          url,
          headers,
          connectTimeout: DEFAULT_CONNECT_TIMEOUT_MS,
          readTimeout,
        }),
        timeoutPromise,
      ]);
      status = res.status;
      rawData = res.data;
      if (status < 200 || status >= 300) {
        return { ok: false, status, models: [], error: formatHttpError(status, rawData) };
      }
    } else {
      const controller = new AbortController();
      const t = window.setTimeout(() => controller.abort(), readTimeout);
      try {
        const res = await Promise.race([
          fetch(url, { method: 'GET', headers, signal: controller.signal }),
          timeoutPromise,
        ]);
        status = res.status;
        const text = await res.text();
        if (!res.ok) {
          return { ok: false, status, models: [], error: formatHttpError(status, text) };
        }
        rawData = text;
      } finally {
        window.clearTimeout(t);
      }
    }

    const parsed = (typeof rawData === 'string' ? JSON.parse(rawData) : rawData) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const models = Array.from(
      new Set(
        (parsed?.models || [])
          .filter((m) => {
            const methods = m.supportedGenerationMethods || [];
            return methods.length === 0 || methods.includes('generateContent');
          })
          .map((m) => (m.name || '').replace(/^models\//, '').trim())
          .filter((id) => id && /gemini/i.test(id)),
      ),
    ).sort();

    return { ok: true, status, models };
  } catch (err) {
    const msg =
      err instanceof DOMException && err.name === 'AbortError'
        ? 'Timeout after 15s'
        : err instanceof Error
          ? err.message
          : String(err);
    return { ok: false, models: [], error: msg };
  } finally {
    if (abortTimer !== undefined) window.clearTimeout(abortTimer);
  }
}

export async function testGeminiConnection(
  apiKey?: string,
  model?: string,
): Promise<GeminiTestResult> {
  const effectiveModel = (model ?? getGeminiModel()).trim() || DEFAULT_GEMINI_MODEL;
  try {
    // 1) Check live model list first to surface exact 404 slug availability immediately
    const listRes = await listGeminiModels(apiKey);
    if (!listRes.ok && (listRes.status === 401 || listRes.status === 403)) {
      return {
        ok: false,
        status: listRes.status,
        model: effectiveModel,
        message: listRes.error || 'Authentication failed',
      };
    }
    if (listRes.ok && listRes.models.length > 0 && !listRes.models.includes(effectiveModel)) {
      const suggestion = listRes.models.includes(DEFAULT_GEMINI_MODEL)
        ? DEFAULT_GEMINI_MODEL
        : listRes.models[0];
      return {
        ok: false,
        status: 404,
        model: effectiveModel,
        message: `HTTP 404: Model slug "${effectiveModel}" not available on this API key. Try "${suggestion}" (tap Refresh Models to browse all).`,
      };
    }

    // 2) Confirm generateContent works within 30s
    const { status } = await callGemini('Reply with just the single word: OK', {
      apiKey,
      model: effectiveModel,
      capThinking: true,
      timeoutMs: DEFAULT_READ_TIMEOUT_MS,
    });
    return {
      ok: true,
      status,
      model: effectiveModel,
      message: `Connected (HTTP ${status}) · ${effectiveModel}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const codeMatch = msg.match(/HTTP (\d+)/);
    return {
      ok: false,
      status: codeMatch ? Number(codeMatch[1]) : undefined,
      model: effectiveModel,
      message: msg,
    };
  }
}

/**
 * Tool 1: Organize up to 100 tracks into 3–6 mood playlists in 1 batched JSON request.
 */
export async function organizeTracksWithAi(
  tracks: Track[],
  onFallback?: (fallbackModel: string) => void,
): Promise<AiPlaylistDraft[]> {
  const batch = tracks.slice(0, 100);
  if (batch.length < 3) {
    throw new Error('Save or like at least 3 tracks before organizing with AI.');
  }

  const catalog = batch.map((t, i) => `${i}|${t.title}|${t.artist.split(',')[0] || t.artist}`).join('\n');
  const prompt = [
    'You are a music curator. Organize the following songs into 3 to 6 cohesive mood/vibe playlists.',
    'Rules:',
    '- Return strictly a JSON object: {"playlists":[{"name":"...","description":"...","trackIndices":[0,1]}]}',
    '- Use only indices from the list below. A song may appear in at most 1 playlist unless it strongly fits.',
    '- Keep playlist names crisp (2–4 words, no emojis needed) and descriptions under 10 words.',
    '',
    'Songs (index|title|artist):',
    catalog,
  ].join('\n');

  const { text } = await callGeminiWithFallback(prompt, {
    jsonMode: true,
    capThinking: true,
    timeoutMs: DEFAULT_READ_TIMEOUT_MS,
    onFallback,
  });
  const parsed = extractJsonBlock<{ playlists?: AiPlaylistDraft[] }>(text);
  const raw = Array.isArray(parsed?.playlists) ? parsed.playlists : [];

  return raw
    .filter((p) => p && typeof p.name === 'string' && Array.isArray(p.trackIndices))
    .map((p) => ({
      name: p.name.trim().slice(0, 40),
      description: (p.description || '').trim().slice(0, 90),
      trackIndices: Array.from(
        new Set(
          p.trackIndices.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < batch.length),
        ),
      ),
    }))
    .filter((p) => p.name && p.trackIndices.length > 0)
    .slice(0, 6);
}

/**
 * Tool 2: History-Aware AI DJ Intent Router.
 * Classifies prompts into:
 *  - create_playlist_from_history (uses ONLY trackIds from user's played/liked/pinned tracks)
 *  - create_playlist_new (resolves fresh searchQueries & saves a playlist)
 *  - play_or_queue (resolves searchQueries to play/queue immediately)
 *  - chat (conversational answer, zero search)
 */
export async function routeAiDjPrompt(options: {
  prompt: string;
  historyTracks: AiDjHistoryTrack[];
  seedTrack?: Track | null;
  topArtistsSummary?: string;
  onFallback?: (fallbackModel: string) => void;
}): Promise<AiDjRouterResult> {
  const userText = options.prompt.trim();
  const compactHistory = options.historyTracks.slice(0, 120).map((t) => ({
    id: t.id,
    title: t.title,
    artist: t.artist.split(',')[0]?.trim() || t.artist,
    plays: t.plays,
  }));

  const allowedIds = new Set(compactHistory.map((t) => t.id));

  const systemPrompt = [
    'You are Auralis AI DJ, a natural, warm, music-savvy assistant who knows Bollywood, Hindi indie, Haryanvi (e.g. Masoom Sharma, Bintu Pabra, KD, Gulzaar Chhaniwala, Duryodhan Rana, Ajay Hooda, Renuka Panwar, Raju Punjabi, Sapna Choudhary, Sumit Goswami, Khasa Aala Chahar, Dhanda Nyoliwala), Punjabi, Urdu, Lo-fi, and global English music.',
    'Analyze the user request and return STRICTLY ONE JSON object with this schema:',
    '{',
    '  "action": "create_playlist_from_history" | "create_playlist_new" | "play_or_queue" | "chat",',
    '  "reply": "Short friendly spoken-style response (1–2 sentences, no markdown).",',
    '  "playlistName": "Short 2–4 word title (for playlist actions only)",',
    '  "trackIds": ["exact id strings copied ONLY from USER_HISTORY"],',
    '  "searchQueries": [{"title":"...","artist":"..."}],',
    '  "topUpQuery": "Short genre/vibe search phrase if history matches < 3 songs"',
    '}',
    '',
    'INTENT ROUTING RULES (CRITICAL):',
    '1. "create_playlist_from_history": Choose ONLY when the user asks to create/make/build a playlist from songs they ALREADY played, listened to, liked, saved, or have in their history (e.g. "make a Haryanvi playlist of songs I played", "create a romantic playlist from my history"). Match ONLY exact `id` values present in USER_HISTORY below. Do NOT invent IDs. Leave `searchQueries` empty.',
    '   - If fewer than 3 tracks in USER_HISTORY match, STILL return "create_playlist_from_history" with whatever matching trackIds exist, mention the exact count in "reply" (e.g. "I found 2 Haryanvi songs in your history—want me to top it up with more Haryanvi hits?"), and set "topUpQuery" to a clean search query.',
    '2. "create_playlist_new": Choose when the user asks to create/make a playlist of NEW, fresh, or general songs NOT restricted to their history. Return 4–6 targeted, real YouTube Music song queries in `searchQueries` and a crisp `playlistName`.',
    '3. "play_or_queue": Choose when the user wants to play, queue, or hear songs/vibes right now (including "More like this"). Return 4–6 targeted, real YouTube Music song queries in `searchQueries`.',
    '4. "chat": Choose when the user is asking a question, chatting, asking about their top vibe, or asking for artist info/suggestions conversationally WITHOUT asking to play or build a playlist. Reply warmly using USER_HISTORY & context; keep `trackIds` and `searchQueries` empty.',
    '',
    options.seedTrack
      ? `NOW_PLAYING: "${options.seedTrack.title}" by ${options.seedTrack.artist}`
      : 'NOW_PLAYING: none',
    options.topArtistsSummary ? `TOP_ARTISTS: ${options.topArtistsSummary}` : '',
    `USER_HISTORY (${compactHistory.length} tracks):`,
    JSON.stringify(compactHistory),
    '',
    `USER_REQUEST: ${userText || 'Play songs matching the mood of the currently playing track.'}`,
  ]
    .filter(Boolean)
    .join('\n');

  const { text, modelUsed, usedFallback } = await callGeminiWithFallback(systemPrompt, {
    jsonMode: true,
    capThinking: true,
    timeoutMs: DEFAULT_READ_TIMEOUT_MS,
    onFallback: options.onFallback,
  });

  const parsed = extractJsonBlock<{
    action?: string;
    reply?: string;
    playlistName?: string;
    trackIds?: unknown[];
    searchQueries?: Array<{ title?: string; artist?: string }>;
    topUpQuery?: string;
  }>(text);

  const validActions = new Set<AiDjActionType>([
    'create_playlist_from_history',
    'create_playlist_new',
    'play_or_queue',
    'chat',
  ]);
  const action: AiDjActionType = validActions.has(parsed?.action as AiDjActionType)
    ? (parsed.action as AiDjActionType)
    : Array.isArray(parsed?.trackIds) && parsed.trackIds.length > 0
      ? 'create_playlist_from_history'
      : Array.isArray(parsed?.searchQueries) && parsed.searchQueries.length > 0
        ? 'play_or_queue'
        : 'chat';

  const trackIds = Array.isArray(parsed?.trackIds)
    ? Array.from(
        new Set(
          parsed.trackIds
            .map((id) => (typeof id === 'string' ? id.trim() : ''))
            .filter((id) => id && allowedIds.has(id)),
        ),
      )
    : [];

  const searchQueries = Array.isArray(parsed?.searchQueries)
    ? parsed.searchQueries
        .filter((p) => p && typeof p.title === 'string' && p.title.trim())
        .map((p) => ({
          title: p.title!.trim(),
          artist: (p.artist || '').trim(),
        }))
        .slice(0, 12)
    : [];

  return {
    action,
    reply:
      (typeof parsed?.reply === 'string' ? parsed.reply.trim() : '') ||
      (action === 'chat'
        ? "I'm here! Ask me to build a playlist from your history, discover new tracks, or talk music."
        : 'Done!'),
    playlistName: (parsed?.playlistName || '').trim().slice(0, 48) || undefined,
    trackIds,
    searchQueries,
    topUpQuery: (parsed?.topUpQuery || '').trim() || undefined,
    usedFallbackModel: usedFallback,
    modelUsed,
  };
}

/**
 * Legacy helper kept for compatibility: returns 8–12 { title, artist } recommendations.
 */
export async function askAiDj(vibePrompt: string, seedTrack?: Track | null): Promise<AiDjPick[]> {
  const res = await routeAiDjPrompt({
    prompt: vibePrompt,
    historyTracks: [],
    seedTrack,
  });
  return res.searchQueries || [];
}

/**
 * Tool 3: Explain & Translate lyrics (cached locally per trackId).
 */
export function getCachedLyricsInsight(trackId: string): LyricsInsight | null {
  const cache = safeStorageGet<Record<string, LyricsInsight>>(LYRICS_AI_CACHE_KEY, {});
  return cache[trackId] || null;
}

export async function explainAndTranslateLyrics(
  track: Track,
  lyricsText: string,
  targetLang = 'English',
  forceRefresh = false,
): Promise<LyricsInsight> {
  if (!forceRefresh) {
    const cached = getCachedLyricsInsight(track.id);
    if (cached && cached.targetLang === targetLang) return cached;
  }

  const trimmed = lyricsText.trim().slice(0, 3500);
  if (!trimmed) {
    throw new Error('No lyrics available to explain for this track.');
  }

  const prompt = [
    `Song: "${track.title}" by ${track.artist}.`,
    `Analyze these lyrics and provide:`,
    `1. "meaning": a warm, insightful 2–4 sentence explanation of the poetic meaning, themes, and mood.`,
    `2. "translation": a clean natural ${targetLang} translation of the lyrics (keep line breaks concise; if already in ${targetLang}, paraphrase the poetic lines simply).`,
    `Return strictly JSON: {"meaning":"...","translation":"..."}`,
    '',
    'Lyrics:',
    trimmed,
  ].join('\n');

  const { text } = await callGeminiWithFallback(prompt, {
    jsonMode: true,
    capThinking: true,
    timeoutMs: DEFAULT_READ_TIMEOUT_MS,
  });
  const parsed = extractJsonBlock<{ meaning?: string; translation?: string }>(text);
  const insight: LyricsInsight = {
    meaning: (parsed?.meaning || '').trim() || 'Could not generate meaning summary.',
    translation: (parsed?.translation || '').trim() || 'No translation returned.',
    targetLang,
    updatedAt: Date.now(),
  };

  const cache = safeStorageGet<Record<string, LyricsInsight>>(LYRICS_AI_CACHE_KEY, {});
  cache[track.id] = insight;
  safeStorageSet(LYRICS_AI_CACHE_KEY, cache);
  return insight;
}

/**
 * Bonus Wrapped helper: short AI Vibe Title for Shareable Wrapped Card.
 */
export async function generateWrappedVibeTitle(summaryText: string): Promise<string> {
  const { text } = await callGeminiWithFallback(
    `Based on this music listening recap, create ONE catchy, poetic 2-to-4 word Spotify-Wrapped-style listener persona title (no quotes, no emojis):\n${summaryText}`,
    { timeoutMs: 20_000, capThinking: true },
  );
  return text.replace(/["'*.]+/g, '').trim().slice(0, 40) || 'Midnight Audiophile';
}
