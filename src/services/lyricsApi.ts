import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { LyricsData, LyricsLine, LyricsSourceId, Track } from '../types/music';
import { decodeHtmlEntities, safeStorageGet, safeStorageSet } from '../utils/format';

const LYRICS_STORAGE_KEY = 'auralis_lyrics_cache_v2';
const MAX_CACHED_ENTRIES = 80;
const PROVIDER_TIMEOUT_MS = 6000;

export const LYRICS_PROVIDER_ORDER: Exclude<LyricsSourceId, 'none'>[] = [
  'lrclib',
  'kugou',
  'ytmusic',
  'jiosaavn',
  'lyricsovh',
];

const SOURCE_LABELS: Record<Exclude<LyricsSourceId, 'none'>, { synced: string; plain: string }> = {
  lrclib: { synced: 'Synced · LRCLIB', plain: 'LRCLIB' },
  kugou: { synced: 'Synced · KuGou', plain: 'KuGou' },
  ytmusic: { synced: 'Synced · YT Music', plain: 'YT Music' },
  jiosaavn: { synced: 'Synced · JioSaavn', plain: 'JioSaavn' },
  lyricsovh: { synced: 'Lyrics.ovh', plain: 'Lyrics.ovh' },
};

const memoryCache = new Map<string, LyricsData>();

function loadPersistedCache(): Record<string, LyricsData> {
  return safeStorageGet<Record<string, LyricsData>>(LYRICS_STORAGE_KEY, {});
}

function persistLyrics(trackId: string, data: LyricsData): void {
  memoryCache.set(trackId, data);
  if (data.source === 'none') return;
  try {
    const store = loadPersistedCache();
    store[trackId] = data;
    const keys = Object.keys(store);
    if (keys.length > MAX_CACHED_ENTRIES) {
      for (const k of keys.slice(0, keys.length - MAX_CACHED_ENTRIES)) {
        delete store[k];
      }
    }
    safeStorageSet(LYRICS_STORAGE_KEY, store);
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedLyrics(trackId: string): LyricsData | null {
  const mem = memoryCache.get(trackId);
  if (mem) return mem;
  const disk = loadPersistedCache();
  if (disk[trackId]) {
    memoryCache.set(trackId, disk[trackId]);
    return disk[trackId];
  }
  return null;
}

export function parseLrc(lrc: string): LyricsLine[] {
  const lines: LyricsLine[] = [];
  const rawLines = lrc.split(/\r?\n/);
  const timestampRegex = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

  for (const raw of rawLines) {
    const matches = [...raw.matchAll(timestampRegex)];
    if (matches.length === 0) continue;
    const text = raw.replace(timestampRegex, '').trim();
    if (!text) continue;
    // Skip LRC metadata headers like [ti:...], [ar:...], [by:...]
    if (/^\s*\[(?:ar|ti|al|by|offset|length|re|ve):/i.test(raw)) continue;

    for (const match of matches) {
      const mins = Number(match[1]) || 0;
      const secs = Number(match[2]) || 0;
      const fracRaw = match[3] || '0';
      const frac =
        fracRaw.length === 1
          ? Number(fracRaw) / 10
          : fracRaw.length === 2
            ? Number(fracRaw) / 100
            : Number(fracRaw) / 1000;
      lines.push({ timeSec: mins * 60 + secs + frac, text });
    }
  }

  return lines.sort((a, b) => a.timeSec - b.timeSec);
}

function cleanNoise(value: string): string {
  return decodeHtmlEntities(value)
    .replace(/\(from\s+["'“”]?[^)]+["'“”]?\)/gi, '')
    .replace(/\(feat\.?[^)]*\)/gi, '')
    .replace(/\(ft\.?[^)]*\)/gi, '')
    .replace(/\(with\s+[^)]*\)/gi, '')
    .replace(
      /\([^)]*(official|video|audio|lyric|lyrical|remix|slowed|reverb|lofi|lo-fi|hd|4k|full song|version|unplugged)[^)]*\)/gi,
      '',
    )
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\b(?:feat|ft)\.?\s+.+$/i, '')
    .replace(/\|.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function getCleanQueryParts(track: Track): { title: string; artist: string; durationSec: number } {
  const title = cleanNoise(track.title) || decodeHtmlEntities(track.title);
  const rawPrimary = track.artist.split(',')[0] || track.artist;
  const artist = cleanNoise(rawPrimary) || decodeHtmlEntities(rawPrimary);
  const durationSec = track.durationSec > 0 ? Math.round(track.durationSec) : 0;
  return { title, artist, durationSec };
}

function decodeBase64Utf8(base64: string): string {
  try {
    const cleaned = base64.replace(/\s+/g, '');
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    try {
      return atob(base64);
    } catch {
      return '';
    }
  }
}

async function httpGetJson(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = PROVIDER_TIMEOUT_MS,
): Promise<unknown | null> {
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await CapacitorHttp.get({
        url,
        headers,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
      });
      if (res.status < 200 || res.status >= 300) return null;
      return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    } catch {
      return null;
    }
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, headers });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function httpPostJson(
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  timeoutMs = PROVIDER_TIMEOUT_MS,
): Promise<unknown | null> {
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await CapacitorHttp.post({
        url,
        headers: { 'Content-Type': 'application/json', ...headers },
        data: body,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
      });
      if (res.status < 200 || res.status >= 300) return null;
      return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    } catch {
      return null;
    }
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

// 1) LRCLIB
async function fetchFromLrcLib(track: Track): Promise<LyricsData | null> {
  const { title, artist, durationSec } = getCleanQueryParts(track);
  const getParams = new URLSearchParams({ track_name: title, artist_name: artist });
  if (track.album && track.album !== 'YouTube' && track.album !== track.title) {
    getParams.set('album_name', cleanNoise(track.album));
  }
  if (durationSec > 0) getParams.set('duration', String(durationSec));

  interface LrcResp {
    trackName?: string;
    artistName?: string;
    duration?: number;
    plainLyrics?: string;
    syncedLyrics?: string;
  }

  const exact = (await httpGetJson(`https://lrclib.net/api/get?${getParams.toString()}`)) as LrcResp | null;
  if (exact?.syncedLyrics) {
    const lines = parseLrc(exact.syncedLyrics);
    if (lines.length > 0) {
      return {
        synced: true,
        lines,
        plainText: exact.plainLyrics,
        source: 'lrclib',
        sourceLabel: SOURCE_LABELS.lrclib.synced,
        trackName: exact.trackName,
        artistName: exact.artistName,
      };
    }
  }

  const searchQ = `${title} ${artist}`.trim();
  const list = (await httpGetJson(
    `https://lrclib.net/api/search?q=${encodeURIComponent(searchQ)}`,
  )) as LrcResp[] | null;

  if (Array.isArray(list) && list.length > 0) {
    const syncedMatch = list
      .filter((c) => Boolean(c.syncedLyrics))
      .sort((a, b) => {
        if (!durationSec) return 0;
        return Math.abs((a.duration || durationSec) - durationSec) - Math.abs((b.duration || durationSec) - durationSec);
      })[0];
    if (syncedMatch?.syncedLyrics) {
      const lines = parseLrc(syncedMatch.syncedLyrics);
      if (lines.length > 0) {
        return {
          synced: true,
          lines,
          plainText: syncedMatch.plainLyrics,
          source: 'lrclib',
          sourceLabel: SOURCE_LABELS.lrclib.synced,
          trackName: syncedMatch.trackName,
          artistName: syncedMatch.artistName,
        };
      }
    }

    const plainMatch = list.find((c) => Boolean(c.plainLyrics));
    if (plainMatch?.plainLyrics) {
      return {
        synced: false,
        lines: [],
        plainText: plainMatch.plainLyrics,
        source: 'lrclib',
        sourceLabel: SOURCE_LABELS.lrclib.plain,
        trackName: plainMatch.trackName,
        artistName: plainMatch.artistName,
      };
    }
  }

  if (exact?.plainLyrics) {
    return {
      synced: false,
      lines: [],
      plainText: exact.plainLyrics,
      source: 'lrclib',
      sourceLabel: SOURCE_LABELS.lrclib.plain,
      trackName: exact.trackName,
      artistName: exact.artistName,
    };
  }
  return null;
}

// 2) KuGou Synced Lyrics
async function fetchFromKuGou(track: Track): Promise<LyricsData | null> {
  const { title, artist, durationSec } = getCleanQueryParts(track);
  const keyword = `${title} ${artist}`.trim();
  const durationMs = durationSec > 0 ? durationSec * 1000 : 0;

  const searchUrl = `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=${encodeURIComponent(
    keyword,
  )}&duration=${durationMs}&hash=`;

  const searchData = (await httpGetJson(searchUrl, {
    'User-Agent':
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
  })) as {
    candidates?: Array<{ id?: string | number; accesskey?: string; duration?: number; song?: string; singer?: string }>;
  } | null;

  const candidates = Array.isArray(searchData?.candidates) ? searchData.candidates : [];
  if (candidates.length === 0) return null;

  const sorted = [...candidates].sort((a, b) => {
    if (!durationMs) return 0;
    return Math.abs((a.duration || durationMs) - durationMs) - Math.abs((b.duration || durationMs) - durationMs);
  });

  for (const cand of sorted.slice(0, 2)) {
    if (!cand.id || !cand.accesskey) continue;
    const dlUrl = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(
      String(cand.id),
    )}&accesskey=${encodeURIComponent(cand.accesskey)}&fmt=lrc&charset=utf8`;

    const dlData = (await httpGetJson(dlUrl)) as { content?: string } | null;
    if (!dlData?.content) continue;
    const decoded = decodeBase64Utf8(dlData.content);
    if (!decoded) continue;

    const lines = parseLrc(decoded);
    if (lines.length > 2) {
      return {
        synced: true,
        lines,
        plainText: lines.map((l) => l.text).join('\n'),
        source: 'kugou',
        sourceLabel: SOURCE_LABELS.kugou.synced,
        trackName: cand.song,
        artistName: cand.singer,
      };
    }
    if (decoded.trim().length > 25) {
      return {
        synced: false,
        lines: [],
        plainText: decoded.replace(/\[[^\]]*\]/g, '').trim(),
        source: 'kugou',
        sourceLabel: SOURCE_LABELS.kugou.plain,
        trackName: cand.song,
        artistName: cand.singer,
      };
    }
  }
  return null;
}

// 3) YouTube Music InnerTube (WEB_REMIX: search -> next -> browse)
async function fetchFromYtMusic(track: Track): Promise<LyricsData | null> {
  const { title, artist } = getCleanQueryParts(track);
  const ytHeaders = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Origin: 'https://music.youtube.com',
    Referer: 'https://music.youtube.com/',
  };
  const context = {
    client: {
      clientName: 'WEB_REMIX',
      clientVersion: '1.20250120.01.00',
      hl: 'en',
      gl: 'IN',
    },
  };

  let videoId = track.source === 'youtube' ? track.videoId || track.id.replace(/^yt_/, '') : '';

  if (!videoId) {
    const searchRes = await httpPostJson(
      'https://music.youtube.com/youtubei/v1/search?prettyPrint=false',
      { context, query: `${title} ${artist}`.trim() },
      ytHeaders,
    );
    if (!searchRes) return null;
    const rawStr = JSON.stringify(searchRes);
    const match = rawStr.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
    if (match) videoId = match[1];
  }
  if (!videoId) return null;

  const nextRes = await httpPostJson(
    'https://music.youtube.com/youtubei/v1/next?prettyPrint=false',
    { context, videoId },
    ytHeaders,
  );
  if (!nextRes) return null;

  const nextStr = JSON.stringify(nextRes);
  const browseMatch = nextStr.match(/"browseId":"(MPLYt_[^"]+)"/);
  if (!browseMatch) return null;

  const browseRes = (await httpPostJson(
    'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false',
    { context, browseId: browseMatch[1] },
    ytHeaders,
  )) as Record<string, unknown> | null;
  if (!browseRes) return null;

  // Extract timed lyrics lines if present, otherwise plain runs
  const timedLines: LyricsLine[] = [];
  const plainChunks: string[] = [];

  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (typeof obj.text === 'string' && typeof obj.startTimeMs === 'string') {
      const ms = Number(obj.startTimeMs);
      if (Number.isFinite(ms) && obj.text.trim()) {
        timedLines.push({ timeSec: ms / 1000, text: obj.text.trim() });
      }
      return;
    }
    if (obj.musicDescriptionShelfRenderer && typeof obj.musicDescriptionShelfRenderer === 'object') {
      const shelf = obj.musicDescriptionShelfRenderer as {
        description?: { runs?: Array<{ text?: string }> };
      };
      if (Array.isArray(shelf.description?.runs)) {
        plainChunks.push(shelf.description.runs.map((r) => r.text || '').join(''));
      }
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === 'object') walk(v);
    }
  };

  walk(browseRes);

  if (timedLines.length > 2) {
    const sorted = timedLines.sort((a, b) => a.timeSec - b.timeSec);
    return {
      synced: true,
      lines: sorted,
      plainText: sorted.map((l) => l.text).join('\n'),
      source: 'ytmusic',
      sourceLabel: SOURCE_LABELS.ytmusic.synced,
      trackName: title,
      artistName: artist,
    };
  }

  const plain = plainChunks.join('\n').trim();
  if (plain.length > 20) {
    return {
      synced: false,
      lines: [],
      plainText: plain,
      source: 'ytmusic',
      sourceLabel: SOURCE_LABELS.ytmusic.plain,
      trackName: title,
      artistName: artist,
    };
  }
  return null;
}

// 4) JioSaavn Native Lyrics
async function fetchFromJioSaavn(track: Track): Promise<LyricsData | null> {
  const saavnId = track.saavnId || (track.source === 'saavn' ? track.id.replace(/^saavn_/, '') : '');
  if (!saavnId) return null;

  const endpoint = Capacitor.isNativePlatform()
    ? 'https://www.jiosaavn.com/api.php'
    : '/api/saavn';

  const url = `${endpoint}?__call=lyrics.getLyrics&lyrics_id=${encodeURIComponent(
    saavnId,
  )}&_format=json&_marker=0&api_version=4&ctx=web6dot0`;

  const data = (await httpGetJson(url, {
    'User-Agent':
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
    Referer: 'https://www.jiosaavn.com/',
    Cookie: 'L=hindi%2Cenglish; gdpr_acceptance=true; DL=english',
  })) as { lyrics?: string } | null;

  if (!data?.lyrics) return null;
  const plain = decodeHtmlEntities(
    data.lyrics.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''),
  ).trim();

  if (plain.length < 15) return null;
  return {
    synced: false,
    lines: [],
    plainText: plain,
    source: 'jiosaavn',
    sourceLabel: SOURCE_LABELS.jiosaavn.plain,
    trackName: track.title,
    artistName: track.artist,
  };
}

// 5) Lyrics.ovh
async function fetchFromLyricsOvh(track: Track): Promise<LyricsData | null> {
  const { title, artist } = getCleanQueryParts(track);
  if (!title || !artist) return null;
  const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`;
  const data = (await httpGetJson(url)) as { lyrics?: string } | null;
  const plain = data?.lyrics?.trim();
  if (!plain || plain.length < 15) return null;
  return {
    synced: false,
    lines: [],
    plainText: plain,
    source: 'lyricsovh',
    sourceLabel: SOURCE_LABELS.lyricsovh.plain,
    trackName: title,
    artistName: artist,
  };
}

const PROVIDER_FNS: Record<Exclude<LyricsSourceId, 'none'>, (t: Track) => Promise<LyricsData | null>> = {
  lrclib: fetchFromLrcLib,
  kugou: fetchFromKuGou,
  ytmusic: fetchFromYtMusic,
  jiosaavn: fetchFromJioSaavn,
  lyricsovh: fetchFromLyricsOvh,
};

export type LyricsProviderId = Exclude<LyricsSourceId, 'none'>;

export interface NextLyricsResult {
  data: LyricsData;
  index: number;
  totalFound: number;
  checkedAll: boolean;
  looped: boolean;
}

const LYRICS_OFFSETS_KEY = 'auralis_lyrics_offsets';

// In-memory per-track per-provider cache (stores `null` when a provider returned nothing)
const providerTrackCache = new Map<string, Partial<Record<LyricsProviderId, LyricsData | null>>>();

function getTrackProviderBucket(
  trackId: string,
): Partial<Record<LyricsProviderId, LyricsData | null>> {
  let bucket = providerTrackCache.get(trackId);
  if (!bucket) {
    bucket = {};
    providerTrackCache.set(trackId, bucket);
  }
  return bucket;
}

export function getLyricsOffsetSec(trackId: string): number {
  const map = safeStorageGet<Record<string, number>>(LYRICS_OFFSETS_KEY, {});
  const val = map[trackId];
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

export function setLyricsOffsetSec(trackId: string, offsetSec: number): number {
  const rounded = Math.round(offsetSec * 2) / 2; // 0.5s steps
  const clamped = Math.max(-15, Math.min(15, rounded));
  const map = safeStorageGet<Record<string, number>>(LYRICS_OFFSETS_KEY, {});
  if (clamped === 0) {
    delete map[trackId];
  } else {
    map[trackId] = clamped;
  }
  safeStorageSet(LYRICS_OFFSETS_KEY, map);
  return clamped;
}

export function getWorkingLyricsProviders(trackId: string): LyricsData[] {
  const bucket = providerTrackCache.get(trackId);
  if (!bucket) return [];
  const hits: LyricsData[] = [];
  for (const id of LYRICS_PROVIDER_ORDER) {
    const entry = bucket[id];
    if (entry && (entry.synced || entry.plainText)) {
      hits.push(entry);
    }
  }
  return hits;
}

export function getLyricsPositionInfo(
  trackId: string,
  source: LyricsSourceId,
): { index: number; totalFound: number; checkedAll: boolean } {
  const bucket = providerTrackCache.get(trackId) || {};
  const working = getWorkingLyricsProviders(trackId);
  const checkedAll = LYRICS_PROVIDER_ORDER.every((id) => id in bucket);
  if (working.length === 0) {
    return { index: 0, totalFound: 0, checkedAll };
  }
  const idx = working.findIndex((item) => item.source === source);
  return {
    index: idx >= 0 ? idx + 1 : 1,
    totalFound: working.length,
    checkedAll,
  };
}

async function fetchProviderCached(
  track: Track,
  providerId: LyricsProviderId,
): Promise<LyricsData | null> {
  const bucket = getTrackProviderBucket(track.id);
  if (providerId in bucket) {
    return bucket[providerId] ?? null;
  }
  try {
    const result = await PROVIDER_FNS[providerId](track);
    const valid = result && (result.synced || result.plainText) ? result : null;
    bucket[providerId] = valid;
    return valid;
  } catch {
    bucket[providerId] = null;
    return null;
  }
}

export async function fetchSyncedLyrics(
  track: Track,
  options: { skipSources?: LyricsSourceId[]; forceRefresh?: boolean } = {},
): Promise<LyricsData> {
  const skip = new Set(options.skipSources || []);

  if (!options.forceRefresh && skip.size === 0) {
    const cached = getCachedLyrics(track.id);
    if (cached && (cached.synced || cached.plainText)) {
      if (cached.source !== 'none') {
        const bucket = getTrackProviderBucket(track.id);
        bucket[cached.source] = cached;
      }
      return cached;
    }
  }

  let bestPlain: LyricsData | null = null;

  // Smart cascade: prefer synced LRC over plain text
  for (const providerId of LYRICS_PROVIDER_ORDER) {
    if (skip.has(providerId)) continue;
    const result = await fetchProviderCached(track, providerId);
    if (!result) continue;
    if (result.synced && result.lines.length > 0) {
      persistLyrics(track.id, result);
      return result;
    }
    if (!bestPlain && result.plainText) {
      bestPlain = result;
    }
  }

  if (bestPlain) {
    persistLyrics(track.id, bestPlain);
    return bestPlain;
  }

  return { synced: false, lines: [], source: 'none', sourceLabel: 'Unavailable' };
}

/**
 * Cycles cleanly to the next working lyrics provider using modulo wrap-around.
 * NEVER replaces working lyrics with "Unavailable" if at least one provider returned lyrics.
 */
export async function fetchNextLyricsSource(
  track: Track,
  currentSource: LyricsSourceId,
): Promise<NextLyricsResult> {
  const bucket = getTrackProviderBucket(track.id);
  const startIdx =
    currentSource !== 'none'
      ? Math.max(0, LYRICS_PROVIDER_ORDER.indexOf(currentSource))
      : -1;
  const totalProviders = LYRICS_PROVIDER_ORDER.length;

  for (let offset = 1; offset <= totalProviders; offset += 1) {
    const rawIdx = startIdx + offset;
    const wrapped = rawIdx >= totalProviders;
    const idx = rawIdx % totalProviders;
    const providerId = LYRICS_PROVIDER_ORDER[idx];

    const res = await fetchProviderCached(track, providerId);
    if (res && (res.synced || res.plainText)) {
      persistLyrics(track.id, res);
      const working = getWorkingLyricsProviders(track.id);
      const pos = working.findIndex((item) => item.source === res.source);
      const checkedAll = LYRICS_PROVIDER_ORDER.every((id) => id in bucket);
      return {
        data: res,
        index: pos >= 0 ? pos + 1 : 1,
        totalFound: working.length,
        checkedAll,
        looped: wrapped || res.source === currentSource,
      };
    }
  }

  // Fallback safeguard: keep any previously working cached entry if one exists
  const working = getWorkingLyricsProviders(track.id);
  if (working.length > 0) {
    const first = working[0];
    return {
      data: first,
      index: 1,
      totalFound: working.length,
      checkedAll: true,
      looped: true,
    };
  }

  return {
    data: { synced: false, lines: [], source: 'none', sourceLabel: 'Unavailable' },
    index: 0,
    totalFound: 0,
    checkedAll: true,
    looped: false,
  };
}

