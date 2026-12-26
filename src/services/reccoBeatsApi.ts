import { CapacitorHttp } from '@capacitor/core';
import type { Track } from '../types/music';
import { decodeHtmlEntities } from '../utils/format';

const RECCO_BASE = 'https://api.reccobeats.com/v1';
const SEED_CACHE_KEY = 'auralis_recco_seed_cache_v1';
const MAX_CACHE_ENTRIES = 250;
const REQUEST_TIMEOUT_MS = 7000;

export interface ReccoAudioFeatures {
  valence?: number;
  energy?: number;
  tempo?: number;
  danceability?: number;
  acousticness?: number;
}

export interface ReccoSeedEntry {
  reccoId: string;
  spotifyId?: string;
  durationMs?: number;
  audioFeatures?: ReccoAudioFeatures;
  cachedAt: number;
}

export interface ReccoTrackCandidate {
  reccoId: string;
  spotifyId?: string;
  title: string;
  artist: string;
  durationMs?: number;
  popularity?: number;
  artworkUrl?: string;
  bucket: 'anchor' | 'adjacent' | 'discovery';
}

export interface ReccoRecsResponse {
  status: 'ok' | 'no_seed' | 'rate_limited' | 'error';
  reason?: string;
  seedIds: string[];
  negativeSeedIds: string[];
  candidates: ReccoTrackCandidate[];
}

const NOISE_CLEAN_RE =
  /\s*(\(|\[)\s*(official\s*(music\s*)?video|official\s*audio|lyric(al)?\s*video|lyrics?|full\s*song|full\s*video|music\s*video|audio\s*song|4k|uhd|8k|hd|hq|1080p|720p|remastered|visualizer|from\s+["']?[^)"'\]]+["']?|feat\.?[^)\]]*|ft\.?[^)\]]*)\s*(\)|\])/gi;

const TRAILING_NOISE_RE =
  /\s*(?:[-|•–—]\s*(?:official\s*(?:music\s*)?(?:video|audio)|lyrics?|full\s*song|audio|4k|hd)|(?:feat\.?|ft\.?)\s+[^-|•–—]+)$/gi;

let seedCache: Record<string, ReccoSeedEntry> | null = null;
let rateLimitedUntilMs = 0;

export function cleanReccoTitle(raw: string): string {
  const cleaned = decodeHtmlEntities(raw || '')
    .replace(NOISE_CLEAN_RE, ' ')
    .replace(TRAILING_NOISE_RE, ' ')
    .replace(/[|•]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || decodeHtmlEntities(raw || '').trim();
}

function normalizeToken(raw: string): string {
  return cleanReccoTitle(raw)
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f\u0600-\u06ff\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getPrimaryArtist(raw: string): string {
  return decodeHtmlEntities(raw || '')
    .replace(/\s*-\s*topic$/i, '')
    .split(/[,&/]/)[0]
    ?.trim() || '';
}

function buildCacheKey(title: string, artist: string): string {
  return `${normalizeToken(title)}::${normalizeToken(getPrimaryArtist(artist))}`;
}

function ensureCache(): Record<string, ReccoSeedEntry> {
  if (seedCache) return seedCache;
  try {
    const raw = localStorage.getItem(SEED_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, ReccoSeedEntry>;
      if (parsed && typeof parsed === 'object') {
        seedCache = parsed;
        return seedCache;
      }
    }
  } catch {
    // ignore storage errors
  }
  seedCache = {};
  return seedCache;
}

function persistCache(): void {
  if (!seedCache) return;
  const entries = Object.entries(seedCache);
  if (entries.length > MAX_CACHE_ENTRIES) {
    entries.sort((a, b) => (b[1].cachedAt || 0) - (a[1].cachedAt || 0));
    const trimmed: Record<string, ReccoSeedEntry> = {};
    for (const [k, v] of entries.slice(0, MAX_CACHE_ENTRIES)) {
      trimmed[k] = v;
    }
    seedCache = trimmed;
  }
  try {
    localStorage.setItem(SEED_CACHE_KEY, JSON.stringify(seedCache));
  } catch {
    // ignore quota errors
  }
}

function isRateLimited(): boolean {
  return Date.now() < rateLimitedUntilMs;
}

function parseRetryAfter(headers: Record<string, string> | undefined): number {
  if (!headers) return 30_000;
  const raw = headers['retry-after'] || headers['Retry-After'];
  if (!raw) return 30_000;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs > 0) return Math.min(180_000, secs * 1000);
  return 30_000;
}

async function reccoGet<T>(
  path: string,
  params?: Record<string, string | number | undefined>,
): Promise<{ ok: boolean; status: number; data?: T; reason?: string }> {
  if (isRateLimited()) {
    return { ok: false, status: 429, reason: 'ReccoBeats rate-limit backoff' };
  }

  const query = new URLSearchParams();
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') query.set(k, String(v));
    }
  }
  const qs = query.toString();
  const url = `${RECCO_BASE}${path}${qs ? `?${qs}` : ''}`;

  try {
    const res = await CapacitorHttp.get({
      url,
      headers: { Accept: 'application/json' },
      connectTimeout: REQUEST_TIMEOUT_MS,
      readTimeout: REQUEST_TIMEOUT_MS,
    });

    if (res.status === 429) {
      const waitMs = parseRetryAfter(res.headers as Record<string, string> | undefined);
      rateLimitedUntilMs = Date.now() + waitMs;
      return { ok: false, status: 429, reason: `HTTP 429 (cooldown ${Math.round(waitMs / 1000)}s)` };
    }
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, status: res.status, reason: `HTTP ${res.status}` };
    }
    const parsed = (typeof res.data === 'string' ? JSON.parse(res.data) : res.data) as T;
    return { ok: true, status: res.status, data: parsed };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      reason: err instanceof Error ? err.message : 'Network error',
    };
  }
}

interface RawReccoTrack {
  id?: string;
  trackTitle?: string;
  title?: string;
  name?: string;
  artists?: Array<{ id?: string; name?: string }>;
  durationMs?: number;
  duration_ms?: number;
  popularity?: number;
  href?: string;
  spotifyId?: string;
}

function extractArray(data: unknown): RawReccoTrack[] {
  if (!data) return [];
  if (Array.isArray(data)) return data as RawReccoTrack[];
  if (typeof data === 'object') {
    const obj = data as { content?: unknown; tracks?: unknown; items?: unknown; data?: unknown };
    if (Array.isArray(obj.content)) return obj.content as RawReccoTrack[];
    if (Array.isArray(obj.tracks)) return obj.tracks as RawReccoTrack[];
    if (Array.isArray(obj.items)) return obj.items as RawReccoTrack[];
    if (Array.isArray(obj.data)) return obj.data as RawReccoTrack[];
  }
  return [];
}

function extractSpotifyIdFromHref(href?: string): string | undefined {
  if (!href) return undefined;
  const match = href.match(/track\/([a-zA-Z0-9]{10,})/);
  return match?.[1];
}

function scoreReccoCandidate(
  item: RawReccoTrack,
  cleanTitleNorm: string,
  artistNorm: string,
  durationSec?: number,
): number {
  const itemTitle = normalizeToken(item.trackTitle || item.title || item.name || '');
  if (!itemTitle) return -1;

  let score = 0;
  if (itemTitle === cleanTitleNorm) score += 6;
  else if (itemTitle.includes(cleanTitleNorm) || cleanTitleNorm.includes(itemTitle)) score += 3.2;
  else {
    const qTokens = new Set(cleanTitleNorm.split(' ').filter((w) => w.length >= 2));
    const iTokens = itemTitle.split(' ').filter((w) => w.length >= 2);
    const shared = iTokens.filter((t) => qTokens.has(t)).length;
    if (shared === 0) return -1;
    score += (shared / Math.max(1, qTokens.size)) * 3;
  }

  const artistsText = (item.artists || []).map((a) => normalizeToken(a.name || '')).join(' ');
  if (artistNorm && artistsText) {
    if (artistsText.includes(artistNorm)) score += 4.2;
    else {
      const aTokens = artistNorm.split(' ').filter((w) => w.length >= 2);
      const hit = aTokens.some((t) => artistsText.includes(t));
      if (hit) score += 2.2;
    }
  }

  const itemDurMs = item.durationMs ?? item.duration_ms ?? 0;
  if (durationSec && durationSec > 0 && itemDurMs > 0) {
    const diffSec = Math.abs(itemDurMs / 1000 - durationSec);
    if (diffSec <= 6) score += 2.4;
    else if (diffSec <= 12) score += 1.2;
    else if (diffSec > 40) score -= 1.5;
  }

  return score;
}

/**
 * Non-blocking synchronous lookup for cached ReccoBeats mood/audio features.
 * Used by `moodLighting.ts` to refine `hype` / `sad` / `romantic` colors without stalling playback.
 */
export function getCachedTrackMoodFeatures(
  track: Pick<Track, 'title' | 'artist'> | null | undefined,
): ReccoAudioFeatures | null {
  if (!track) return null;
  const key = buildCacheKey(track.title, track.artist);
  if (!key || key === '::') return null;
  const entry = ensureCache()[key];
  return entry?.audioFeatures || null;
}

async function fetchAudioFeaturesForSeed(reccoId: string): Promise<ReccoAudioFeatures | undefined> {
  const res = await reccoGet<Record<string, unknown>>(
    `/track/${encodeURIComponent(reccoId)}/audio-features`,
  );
  if (!res.ok || !res.data || typeof res.data !== 'object') return undefined;
  const d = res.data;
  const num = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  const features: ReccoAudioFeatures = {
    valence: num(d.valence),
    energy: num(d.energy),
    tempo: num(d.tempo),
    danceability: num(d.danceability),
    acousticness: num(d.acousticness),
  };
  if (
    features.valence === undefined &&
    features.energy === undefined &&
    features.tempo === undefined
  ) {
    return undefined;
  }
  return features;
}

/**
 * Resolves a track to a ReccoBeats seed entry (with LRU cache in `localStorage`).
 * Primary: `GET /track/search?searchText=<cleanTitle>&size=10`.
 * Fallback: `GET /artist/search?searchText=<primaryArtist>&size=5` -> `GET /artist/:id/track`.
 */
export async function resolveReccoSeed(
  track: Pick<Track, 'title' | 'artist' | 'durationSec'>,
  options: { fetchFeatures?: boolean; allowNetwork?: boolean } = {},
): Promise<ReccoSeedEntry | null> {
  const key = buildCacheKey(track.title, track.artist);
  if (!key || key === '::') return null;

  const cache = ensureCache();
  const existing = cache[key];
  if (existing?.reccoId) {
    existing.cachedAt = Date.now();
    if (options.fetchFeatures && !existing.audioFeatures && options.allowNetwork !== false && !isRateLimited()) {
      fetchAudioFeaturesForSeed(existing.reccoId)
        .then((feat) => {
          if (feat) {
            existing.audioFeatures = feat;
            existing.cachedAt = Date.now();
            persistCache();
          }
        })
        .catch(() => {});
    }
    return existing;
  }

  if (options.allowNetwork === false || isRateLimited()) return null;

  const cleanTitle = cleanReccoTitle(track.title);
  const primaryArtist = getPrimaryArtist(track.artist);
  const cleanTitleNorm = normalizeToken(cleanTitle);
  const artistNorm = normalizeToken(primaryArtist);

  if (!cleanTitleNorm) return null;

  // 1) Primary track search
  let bestItem: RawReccoTrack | null = null;
  let bestScore = 0;

  const searchRes = await reccoGet<unknown>('/track/search', {
    searchText: cleanTitle,
    size: 10,
  });

  if (searchRes.ok) {
    const items = extractArray(searchRes.data);
    for (const item of items) {
      if (!item.id) continue;
      const sc = scoreReccoCandidate(item, cleanTitleNorm, artistNorm, track.durationSec);
      if (sc > bestScore) {
        bestScore = sc;
        bestItem = item;
      }
    }
  }

  // 2) Fallback artist search -> artist tracks if primary missed or 404
  if ((!bestItem || bestScore < 4.5) && primaryArtist && !isRateLimited()) {
    const artRes = await reccoGet<unknown>('/artist/search', {
      searchText: primaryArtist,
      size: 5,
    });
    if (artRes.ok) {
      const artists = extractArray(artRes.data);
      const firstArtistId = artists[0]?.id;
      if (firstArtistId) {
        const trkRes = await reccoGet<unknown>(
          `/artist/${encodeURIComponent(firstArtistId)}/track`,
          { size: 20 },
        );
        if (trkRes.ok) {
          for (const item of extractArray(trkRes.data)) {
            if (!item.id) continue;
            const sc = scoreReccoCandidate(item, cleanTitleNorm, artistNorm, track.durationSec);
            if (sc > bestScore) {
              bestScore = sc;
              bestItem = item;
            }
          }
        }
      }
    }
  }

  if (!bestItem?.id || bestScore < 2.2) return null;

  const entry: ReccoSeedEntry = {
    reccoId: bestItem.id,
    spotifyId: bestItem.spotifyId || extractSpotifyIdFromHref(bestItem.href),
    durationMs: bestItem.durationMs ?? bestItem.duration_ms,
    cachedAt: Date.now(),
  };

  if (options.fetchFeatures !== false && !isRateLimited()) {
    const features = await fetchAudioFeaturesForSeed(entry.reccoId).catch(() => undefined);
    if (features) entry.audioFeatures = features;
  }

  cache[key] = entry;
  persistCache();
  return entry;
}

/**
 * Fetches Spotify-style recommendations from ReccoBeats using positive seeds + negativeSeeds
 * resolved from `notInterestedStore`, plus gentle acoustic anchoring when cached features exist.
 */
export async function fetchReccoRecommendations(
  positiveTracks: Array<Pick<Track, 'title' | 'artist' | 'durationSec'>>,
  negativeTracks: Array<Pick<Track, 'title' | 'artist'>> = [],
  size = 20,
): Promise<ReccoRecsResponse> {
  if (isRateLimited()) {
    return {
      status: 'rate_limited',
      reason: 'ReccoBeats cooling down after HTTP 429',
      seedIds: [],
      negativeSeedIds: [],
      candidates: [],
    };
  }

  // Resolve up to 5 positive seeds (prefer cache hits + current track)
  const positiveSlice = positiveTracks.slice(0, 5);
  const posResolved = await Promise.all(
    positiveSlice.map((t, idx) =>
      resolveReccoSeed(t, { fetchFeatures: idx === 0, allowNetwork: idx < 3 }),
    ),
  );
  const seedEntries = posResolved.filter((s): s is ReccoSeedEntry => Boolean(s?.reccoId));
  const seedIds = Array.from(new Set(seedEntries.map((s) => s.reccoId))).slice(0, 5);

  if (seedIds.length === 0) {
    return {
      status: 'no_seed',
      reason: 'No ReccoBeats seed match for active track',
      seedIds: [],
      negativeSeedIds: [],
      candidates: [],
    };
  }

  // Resolve up to 5 negative seeds from recent Not Interested dismissals (cache-first + up to 2 lookups)
  const negSlice = negativeTracks.slice(0, 5);
  const negResolved = await Promise.all(
    negSlice.map((t, idx) =>
      resolveReccoSeed({ ...t, durationSec: 0 }, { fetchFeatures: false, allowNetwork: idx < 2 }),
    ),
  );
  const negativeSeedIds = Array.from(
    new Set(
      negResolved
        .filter((s): s is ReccoSeedEntry => Boolean(s?.reccoId))
        .map((s) => s.reccoId)
        .filter((id) => !seedIds.includes(id)),
    ),
  ).slice(0, 5);

  // Gentle acoustic anchoring from primary track features if available
  const anchorFeat = seedEntries[0]?.audioFeatures;
  const params: Record<string, string | number | undefined> = {
    size,
    seeds: seedIds.join(','),
    ...(negativeSeedIds.length > 0 ? { negativeSeeds: negativeSeedIds.join(',') } : {}),
    ...(anchorFeat?.energy !== undefined ? { energy: anchorFeat.energy.toFixed(2) } : {}),
    ...(anchorFeat?.valence !== undefined ? { valence: anchorFeat.valence.toFixed(2) } : {}),
  };

  let res = await reccoGet<unknown>('/track/recommendation', params);

  // Retry once without negativeSeeds/feature anchors if server rejected strict filters
  if (!res.ok && res.status !== 429 && (negativeSeedIds.length > 0 || anchorFeat)) {
    res = await reccoGet<unknown>('/track/recommendation', {
      size,
      seeds: seedIds.join(','),
    });
  }

  if (!res.ok) {
    return {
      status: res.status === 429 ? 'rate_limited' : 'error',
      reason: res.reason || `ReccoBeats HTTP ${res.status}`,
      seedIds,
      negativeSeedIds,
      candidates: [],
    };
  }

  const rawItems = extractArray(res.data);
  if (rawItems.length === 0) {
    return {
      status: 'no_seed',
      reason: 'ReccoBeats returned 0 tracks',
      seedIds,
      negativeSeedIds,
      candidates: [],
    };
  }

  // Classify into Spotify-style variance buckets (~30% anchors, ~40% adjacent, ~30% discovery)
  const seedArtistKeys = new Set(positiveSlice.map((t) => normalizeToken(getPrimaryArtist(t.artist))));
  const candidates: ReccoTrackCandidate[] = [];

  for (const item of rawItems) {
    const title = cleanReccoTitle(item.trackTitle || item.title || item.name || '');
    const artist = (item.artists || [])
      .map((a) => decodeHtmlEntities(a.name || '').trim())
      .filter(Boolean)
      .join(', ');
    if (!title || !artist || !item.id) continue;

    const primaryNorm = normalizeToken(getPrimaryArtist(artist));
    const pop = typeof item.popularity === 'number' ? item.popularity : 55;
    let bucket: ReccoTrackCandidate['bucket'];
    if (seedArtistKeys.has(primaryNorm) || pop >= 72) {
      bucket = 'anchor';
    } else if (pop <= 48) {
      bucket = 'discovery';
    } else {
      bucket = 'adjacent';
    }

    candidates.push({
      reccoId: item.id,
      spotifyId: item.spotifyId || extractSpotifyIdFromHref(item.href),
      title,
      artist,
      durationMs: item.durationMs ?? item.duration_ms,
      popularity: pop,
      bucket,
    });
  }

  return {
    status: 'ok',
    seedIds,
    negativeSeedIds,
    candidates,
  };
}
