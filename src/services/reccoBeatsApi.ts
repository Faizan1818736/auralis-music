import { CapacitorHttp } from '@capacitor/core';
import type { Track } from '../types/music';
import { decodeHtmlEntities } from '../utils/format';

const RECCO_BASE = 'https://api.reccobeats.com/v1';
const LEGACY_SEED_CACHE_KEY = 'auralis_recco_seed_cache_v1';
const SEED_CACHE_KEY = 'auralis_recco_seed_cache_v2';
const MAX_CACHE_ENTRIES = 250;
const REQUEST_TIMEOUT_MS = 7000;
const MIN_SEED_CONFIDENCE = 0.85;

export type ListeningContext = 'indian' | 'english' | 'mixed';

export const BLOCKED_FOREIGN_ISRC_COUNTRIES = new Set([
  'BR', 'PL', 'RU', 'DE', 'FR', 'ES', 'TR', 'IT', 'KR', 'JP',
  'MX', 'AR', 'CO', 'PT', 'NL', 'SE', 'NO', 'FI', 'UA', 'RO',
  'HU', 'CZ', 'SK', 'GR', 'TH', 'VN', 'ID', 'MY', 'PH', 'CL',
  'PE', 'BE', 'AT', 'CH', 'DK', 'HR', 'RS', 'BG', 'IL', 'TW',
  'HK', 'CN', 'EG', 'NG', 'ZA', 'VE', 'EC', 'UY', 'KZ', 'BY',
]);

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
  isrc?: string;
  confidence?: number;
  durationMs?: number;
  audioFeatures?: ReccoAudioFeatures;
  cachedAt: number;
}

export interface ReccoTrackCandidate {
  reccoId: string;
  spotifyId?: string;
  isrc?: string;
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
  anchorFeatures?: ReccoAudioFeatures;
  candidates: ReccoTrackCandidate[];
}

const NOISE_CLEAN_RE =
  /\s*(\(|\[)\s*(official\s*(music\s*)?video|official\s*audio|lyric(al)?\s*video|lyrics?|full\s*song|full\s*video|music\s*video|audio\s*song|4k|uhd|8k|hd|hq|1080p|720p|remastered|visualizer|from\s+["']?[^)"'\]]+["']?|feat\.?[^)\]]*|ft\.?[^)\]]*)\s*(\)|\])/gi;

const TRAILING_NOISE_RE =
  /\s*(?:[-|•–—]\s*(?:official\s*(?:music\s*)?(?:video|audio)|lyrics?|full\s*song|audio|4k|hd)|(?:feat\.?|ft\.?)\s+[^-|•–—]+)$/gi;

let seedCache: Record<string, ReccoSeedEntry> | null = null;
let rateLimitedUntilMs = 0;

// Immediately wipe poisoned v1 seed cache on module load
try {
  if (typeof localStorage !== 'undefined' && localStorage.getItem(LEGACY_SEED_CACHE_KEY)) {
    localStorage.removeItem(LEGACY_SEED_CACHE_KEY);
  }
} catch {
  // ignore storage errors
}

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
    .replace(/[^a-z0-9\u0900-\u097f\u0a00-\u0a7f\u0600-\u06ff\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getPrimaryArtist(raw: string): string {
  return (
    decodeHtmlEntities(raw || '')
      .replace(/\s*-\s*topic$/i, '')
      .split(/[,&/]/)[0]
      ?.trim() || ''
  );
}

export function extractIsrcCountry(isrc?: string): string {
  if (!isrc || typeof isrc !== 'string') return '';
  const cleaned = isrc.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length < 2) return '';
  const prefix = cleaned.slice(0, 2);
  return /^[A-Z]{2}$/.test(prefix) ? prefix : '';
}

function buildCacheKey(title: string, artist: string): string {
  return `${normalizeToken(title)}::${normalizeToken(getPrimaryArtist(artist))}`;
}

function ensureCache(): Record<string, ReccoSeedEntry> {
  if (seedCache) return seedCache;
  try {
    localStorage.removeItem(LEGACY_SEED_CACHE_KEY);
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
  isrc?: string;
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

/**
 * Strict seed confidence scorer (0..1).
 * NEVER accepts loose title-only matches — requires BOTH cleaned title AND primary artist overlap.
 */
function scoreReccoSeedConfidence(
  item: RawReccoTrack,
  cleanTitleNorm: string,
  artistNorm: string,
  durationSec?: number,
): number {
  const itemTitle = normalizeToken(item.trackTitle || item.title || item.name || '');
  if (!itemTitle || !cleanTitleNorm) return 0;

  // 1) Title similarity (0..0.50)
  let titleScore = 0;
  if (itemTitle === cleanTitleNorm) {
    titleScore = 0.50;
  } else {
    const qTokens = cleanTitleNorm.split(' ').filter((w) => w.length >= 2);
    const iTokens = itemTitle.split(' ').filter((w) => w.length >= 2);
    if (qTokens.length === 0 || iTokens.length === 0) return 0;
    const iSet = new Set(iTokens);
    const shared = qTokens.filter((t) => iSet.has(t)).length;
    const coverage = shared / Math.max(qTokens.length, iTokens.length);
    if (coverage < 0.7) return 0;
    titleScore = coverage * 0.46;
  }

  // 2) Artist overlap is MANDATORY (0..0.40)
  const itemArtists = (item.artists || []).map((a) => normalizeToken(a.name || '')).filter(Boolean);
  if (!artistNorm || itemArtists.length === 0) return 0;

  let artistScore = 0;
  if (itemArtists.some((a) => a === artistNorm)) {
    artistScore = 0.40;
  } else if (itemArtists.some((a) => a.includes(artistNorm) || artistNorm.includes(a))) {
    artistScore = 0.36;
  } else {
    const aTokens = artistNorm.split(' ').filter((w) => w.length >= 3);
    const allItemArtistWords = new Set(itemArtists.flatMap((a) => a.split(' ')));
    const sharedArtist = aTokens.filter((t) => allItemArtistWords.has(t)).length;
    if (aTokens.length === 0 || sharedArtist < aTokens.length) return 0;
    artistScore = 0.35;
  }

  // 3) Duration alignment bonus / mismatch penalty (-0.25..+0.10)
  let durDelta = 0;
  const itemDurMs = item.durationMs ?? item.duration_ms ?? 0;
  if (durationSec && durationSec > 0 && itemDurMs > 0) {
    const diffSec = Math.abs(itemDurMs / 1000 - durationSec);
    if (diffSec <= 6) durDelta = 0.10;
    else if (diffSec <= 15) durDelta = 0.04;
    else if (diffSec > 25) durDelta = -0.25;
  } else {
    // Without duration verification, require exact title + strong artist match to clear 0.85
    durDelta = 0;
  }

  return Math.max(0, Math.min(1, titleScore + artistScore + durDelta));
}

/**
 * Scores audio-feature vibe closeness (0..1, higher = closer energy/valence/tempo).
 */
export function scoreAudioFeatureCloseness(
  anchor: ReccoAudioFeatures | undefined,
  candidate: ReccoAudioFeatures | undefined,
): number {
  if (!anchor || !candidate) return 0.5;
  let scoreSum = 0;
  let weights = 0;

  if (anchor.energy !== undefined && candidate.energy !== undefined) {
    scoreSum += (1 - Math.min(1, Math.abs(anchor.energy - candidate.energy))) * 0.4;
    weights += 0.4;
  }
  if (anchor.valence !== undefined && candidate.valence !== undefined) {
    scoreSum += (1 - Math.min(1, Math.abs(anchor.valence - candidate.valence))) * 0.35;
    weights += 0.35;
  }
  if (anchor.tempo !== undefined && candidate.tempo !== undefined) {
    const tempoDiff = Math.abs(anchor.tempo - candidate.tempo);
    scoreSum += (1 - Math.min(1, tempoDiff / 80)) * 0.25;
    weights += 0.25;
  }

  return weights > 0 ? scoreSum / weights : 0.5;
}

/**
 * Non-blocking synchronous lookup for cached ReccoBeats mood/audio features.
 * Used by `moodLighting.ts` and vibe reranking without stalling playback.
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
 * Resolves a track to a verified ReccoBeats seed entry (confidence >= 0.85 required!).
 */
export async function resolveReccoSeed(
  track: Pick<Track, 'title' | 'artist' | 'durationSec'>,
  options: { fetchFeatures?: boolean; allowNetwork?: boolean } = {},
): Promise<ReccoSeedEntry | null> {
  const key = buildCacheKey(track.title, track.artist);
  if (!key || key === '::') return null;

  const cache = ensureCache();
  const existing = cache[key];
  if (existing?.reccoId && (existing.confidence ?? 0) >= MIN_SEED_CONFIDENCE) {
    existing.cachedAt = Date.now();
    if (
      options.fetchFeatures &&
      !existing.audioFeatures &&
      options.allowNetwork !== false &&
      !isRateLimited()
    ) {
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

  if (!cleanTitleNorm || !artistNorm) return null;

  // 1) Primary track search
  let bestItem: RawReccoTrack | null = null;
  let bestConf = 0;

  const searchRes = await reccoGet<unknown>('/track/search', {
    searchText: cleanTitle,
    size: 10,
  });

  if (searchRes.ok) {
    for (const item of extractArray(searchRes.data)) {
      if (!item.id) continue;
      const conf = scoreReccoSeedConfidence(item, cleanTitleNorm, artistNorm, track.durationSec);
      if (conf > bestConf) {
        bestConf = conf;
        bestItem = item;
      }
    }
  }

  // 2) Strict artist search fallback (ONLY if artist name actually matches!)
  if (bestConf < MIN_SEED_CONFIDENCE && primaryArtist && !isRateLimited()) {
    const artRes = await reccoGet<unknown>('/artist/search', {
      searchText: primaryArtist,
      size: 5,
    });
    if (artRes.ok) {
      const matchedArtist = extractArray(artRes.data).find((a) => {
        const nameNorm = normalizeToken(a.name || '');
        return Boolean(nameNorm && (nameNorm === artistNorm || nameNorm.includes(artistNorm)));
      });
      if (matchedArtist?.id) {
        const trkRes = await reccoGet<unknown>(
          `/artist/${encodeURIComponent(matchedArtist.id)}/track`,
          { size: 20 },
        );
        if (trkRes.ok) {
          for (const item of extractArray(trkRes.data)) {
            if (!item.id) continue;
            const conf = scoreReccoSeedConfidence(item, cleanTitleNorm, artistNorm, track.durationSec);
            if (conf > bestConf) {
              bestConf = conf;
              bestItem = item;
            }
          }
        }
      }
    }
  }

  // Hard reject any loose / uncertain seed match below 0.85 confidence
  if (!bestItem?.id || bestConf < MIN_SEED_CONFIDENCE) return null;

  const entry: ReccoSeedEntry = {
    reccoId: bestItem.id,
    spotifyId: bestItem.spotifyId || extractSpotifyIdFromHref(bestItem.href),
    isrc: bestItem.isrc,
    confidence: bestConf,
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
 * Fetches strictly guarded recommendations from ReccoBeats:
 * - Seeds MUST pass >= 0.85 exact title+artist match confidence.
 * - ISRC Country Guard: when context === 'indian', ONLY allows `IN` ISRCs or artists
 *   present in the user's listening history / known Indian artist pool.
 */
export async function fetchReccoRecommendations(
  positiveTracks: Array<Pick<Track, 'title' | 'artist' | 'durationSec'>>,
  negativeTracks: Array<Pick<Track, 'title' | 'artist'>> = [],
  size = 20,
  options: {
    context?: ListeningContext;
    allowedArtistKeys?: Set<string>;
    isKnownIndianArtist?: (artist: string) => boolean;
  } = {},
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
      reason: 'No high-confidence (>=0.85) ReccoBeats seed match',
      seedIds: [],
      negativeSeedIds: [],
      candidates: [],
    };
  }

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

  const anchorFeat = seedEntries[0]?.audioFeatures;
  const params: Record<string, string | number | undefined> = {
    size: Math.min(40, Math.max(size, 25)),
    seeds: seedIds.join(','),
    ...(negativeSeedIds.length > 0 ? { negativeSeeds: negativeSeedIds.join(',') } : {}),
    ...(anchorFeat?.energy !== undefined ? { energy: anchorFeat.energy.toFixed(2) } : {}),
    ...(anchorFeat?.valence !== undefined ? { valence: anchorFeat.valence.toFixed(2) } : {}),
  };

  let res = await reccoGet<unknown>('/track/recommendation', params);
  if (!res.ok && res.status !== 429 && (negativeSeedIds.length > 0 || anchorFeat)) {
    res = await reccoGet<unknown>('/track/recommendation', {
      size: Math.min(40, Math.max(size, 25)),
      seeds: seedIds.join(','),
    });
  }

  if (!res.ok) {
    return {
      status: res.status === 429 ? 'rate_limited' : 'error',
      reason: res.reason || `ReccoBeats HTTP ${res.status}`,
      seedIds,
      negativeSeedIds,
      anchorFeatures: anchorFeat,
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
      anchorFeatures: anchorFeat,
      candidates: [],
    };
  }

  const context = options.context || 'mixed';
  const seedArtistKeys = new Set(positiveSlice.map((t) => normalizeToken(getPrimaryArtist(t.artist))));
  const allowedHistoryArtists = options.allowedArtistKeys || new Set<string>();
  const candidates: ReccoTrackCandidate[] = [];

  for (const item of rawItems) {
    const title = cleanReccoTitle(item.trackTitle || item.title || item.name || '');
    const artist = (item.artists || [])
      .map((a) => decodeHtmlEntities(a.name || '').trim())
      .filter(Boolean)
      .join(', ');
    if (!title || !artist || !item.id) continue;

    const primaryNorm = normalizeToken(getPrimaryArtist(artist));
    const isrcCountry = extractIsrcCountry(item.isrc);
    const inUserHistory = allowedHistoryArtists.has(primaryNorm) || seedArtistKeys.has(primaryNorm);
    const isIndianArtist = Boolean(options.isKnownIndianArtist?.(artist));

    // Strict ISRC Country / Language Guard when listening to Indian music
    if (context === 'indian') {
      if (isrcCountry && BLOCKED_FOREIGN_ISRC_COUNTRIES.has(isrcCountry)) {
        continue;
      }
      const allowedByIndia = isrcCountry === 'IN' || inUserHistory || isIndianArtist;
      if (!allowedByIndia) {
        continue;
      }
    }

    const pop = typeof item.popularity === 'number' ? item.popularity : 55;
    let bucket: ReccoTrackCandidate['bucket'];
    if (seedArtistKeys.has(primaryNorm) || pop >= 72) {
      bucket = 'anchor';
    } else if (allowedHistoryArtists.has(primaryNorm) || pop >= 48) {
      bucket = 'adjacent';
    } else {
      bucket = 'discovery';
    }

    candidates.push({
      reccoId: item.id,
      spotifyId: item.spotifyId || extractSpotifyIdFromHref(item.href),
      isrc: item.isrc,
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
    anchorFeatures: anchorFeat,
    candidates,
  };
}
