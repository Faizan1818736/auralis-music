import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { Track } from '../types/music';
import { safeStorageGet, safeStorageSet } from '../utils/format';

const GEMINI_KEY_STORAGE = 'auralis_gemini_api_key';
const GEMINI_MODEL_STORAGE = 'auralis_gemini_model';
const LYRICS_AI_CACHE_KEY = 'auralis_lyrics_ai_cache';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export const GEMINI_MODEL_PRESETS = [
  { id: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite', desc: 'Fast · Free Tier' },
  { id: 'gemini-helium', label: 'gemini-helium', desc: 'Smarter · Free Tier' },
];

export interface GeminiTestResult {
  ok: boolean;
  status?: number;
  model: string;
  message: string;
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

function formatHttpError(status: number, body?: unknown): string {
  if (status === 401 || status === 403) {
    return `HTTP ${status}: Check that your Gemini API key is active and enabled in Google AI Studio.`;
  }
  if (status === 429) {
    return 'HTTP 429: Free-tier rate limit reached — please wait ~60s before trying again (no auto-retry).';
  }
  if (status === 404) {
    return `HTTP 404: Model not found. Try selecting gemini-3.5-flash-lite or another valid model ID.`;
  }
  let detail = '';
  try {
    const parsed = typeof body === 'string' ? JSON.parse(body) : body;
    detail =
      (parsed as { error?: { message?: string } })?.error?.message || '';
  } catch {
    // ignore
  }
  return `HTTP ${status}${detail ? `: ${detail}` : ' error from Gemini API'}`;
}

/**
 * Core BYOK Gemini REST caller (NEVER sends deprecated top_k / temperature / top_p params,
 * never logs or commits API key, never auto-retries on 429).
 */
async function callGemini(
  prompt: string,
  options: { apiKey?: string; model?: string; jsonMode?: boolean; timeoutMs?: number } = {},
): Promise<{ text: string; status: number }> {
  const apiKey = (options.apiKey ?? getGeminiApiKey()).trim();
  const model = (options.model ?? getGeminiModel()).trim() || DEFAULT_GEMINI_MODEL;
  if (!apiKey) {
    throw new Error('No Gemini API key set. Add your key in Settings → Gemini AI.');
  }

  const url = buildEndpoint(model);
  const body: Record<string, unknown> = {
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }],
      },
    ],
  };

  if (options.jsonMode) {
    body.generationConfig = {
      responseMimeType: 'application/json',
    };
  }

  const headers = {
    'Content-Type': 'application/json',
    'x-goog-api-key': apiKey,
  };

  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.post({
      url,
      headers,
      data: body,
      connectTimeout: 15_000,
      readTimeout: options.timeoutMs || 35_000,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(formatHttpError(res.status, res.data));
    }
    return { text: extractGeminiText(res.data), status: res.status };
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), options.timeoutMs || 35_000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(formatHttpError(res.status, text));
    }
    return { text: extractGeminiText(text), status: res.status };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Gemini request timed out');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function testGeminiConnection(
  apiKey?: string,
  model?: string,
): Promise<GeminiTestResult> {
  const effectiveModel = (model ?? getGeminiModel()).trim() || DEFAULT_GEMINI_MODEL;
  try {
    const { status } = await callGemini('Reply with just the single word: OK', {
      apiKey,
      model: effectiveModel,
      timeoutMs: 15_000,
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
export async function organizeTracksWithAi(tracks: Track[]): Promise<AiPlaylistDraft[]> {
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

  const { text } = await callGemini(prompt, { jsonMode: true, timeoutMs: 40_000 });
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
 * Tool 2: Ask AI DJ — returns 8–12 { title, artist } recommendations.
 */
export async function askAiDj(vibePrompt: string, seedTrack?: Track | null): Promise<AiDjPick[]> {
  const promptParts = [
    'You are an expert music DJ with deep knowledge of Bollywood, Hindi indie, Urdu, Punjabi, Lo-fi, and global English tracks.',
    seedTrack
      ? `Seed song: "${seedTrack.title}" by ${seedTrack.artist}.`
      : '',
    vibePrompt.trim()
      ? `User vibe request: "${vibePrompt.trim()}".`
      : 'Recommend songs matching the mood, tempo, language, and emotion of the seed song.',
    'Return strictly a JSON object: {"picks":[{"title":"...","artist":"..."}]} with 10 real, well-known songs (8 to 12 items). Avoid duplicates.',
  ].filter(Boolean);

  const { text } = await callGemini(promptParts.join('\n'), { jsonMode: true, timeoutMs: 30_000 });
  const parsed = extractJsonBlock<{ picks?: AiDjPick[] }>(text);
  const picks = Array.isArray(parsed?.picks) ? parsed.picks : [];
  return picks
    .filter((p) => p && typeof p.title === 'string' && p.title.trim())
    .map((p) => ({
      title: p.title.trim(),
      artist: (p.artist || '').trim(),
    }))
    .slice(0, 12);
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

  const { text } = await callGemini(prompt, { jsonMode: true, timeoutMs: 35_000 });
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
  const { text } = await callGemini(
    `Based on this music listening recap, create ONE catchy, poetic 2-to-4 word Spotify-Wrapped-style listener persona title (no quotes, no emojis):\n${summaryText}`,
    { timeoutMs: 18_000 },
  );
  return text.replace(/["'*.]+/g, '').trim().slice(0, 40) || 'Midnight Audiophile';
}
