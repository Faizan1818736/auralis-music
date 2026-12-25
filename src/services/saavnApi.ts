import { Capacitor, CapacitorHttp } from '@capacitor/core';
import CryptoJS from 'crypto-js';
import type { AudioQuality, Track } from '../types/music';
import { decodeHtmlEntities, makeFallbackArtwork, normalizeCompare } from '../utils/format';

export const DEFAULT_SAAVN_ENDPOINT = 'https://www.jiosaavn.com/api.php';
export const SAAVN_API_STORAGE_KEY = 'saavn_api_url';
const SAAVN_DES_KEY = '38346591';
const REQUEST_TIMEOUT_MS = 10_000;

const ANDROID_CHROME_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36';

const SAAVN_HEADERS: Record<string, string> = {
  'User-Agent': ANDROID_CHROME_UA,
  Referer: 'https://www.jiosaavn.com/',
  Cookie: 'L=hindi%2Cenglish; gdpr_acceptance=true; DL=english',
  Accept: 'application/json, text/plain, */*',
};

interface RawSaavnSong {
  id?: string;
  title?: string;
  song?: string;
  name?: string;
  subtitle?: string;
  image?: string | Array<{ quality?: string; url?: string; link?: string } | string>;
  image_url?: string;
  album?: string | { name?: string };
  year?: string | number;
  language?: string;
  duration?: string | number;
  primary_artists?: string;
  singers?: string;
  encrypted_media_url?: string;
  '320kbps'?: string | boolean;
  more_info?: {
    encrypted_media_url?: string;
    '320kbps'?: string | boolean;
    album?: string;
    duration?: string | number;
    artistMap?: {
      primary_artists?: Array<{ name?: string }>;
      featured_artists?: Array<{ name?: string }>;
    };
    singers?: string;
    primary_artists?: string;
  };
  // Optional wrapper API fields (if user sets a custom saavn_api_url override)
  artists?: { primary?: Array<{ name?: string }> };
  downloadUrl?: Array<{ quality?: string; url?: string; link?: string }>;
}

function forceHttps(url?: string): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  return trimmed.replace(/^http:\/\//i, 'https://');
}

export function getSaavnOverrideUrl(override?: string): string {
  let raw = (override || '').trim();
  if (!raw) {
    try {
      raw = (localStorage.getItem(SAAVN_API_STORAGE_KEY) || '').trim();
    } catch {
      raw = '';
    }
  }
  return raw.replace(/\/+$/, '');
}

/**
 * Decrypts JioSaavn DES-ECB encrypted_media_url locally with crypto-js.
 */
export function decryptSaavnUrl(encryptedUrl: string): string {
  if (!encryptedUrl) return '';
  try {
    const key = CryptoJS.enc.Utf8.parse(SAAVN_DES_KEY);
    const decrypted = CryptoJS.DES.decrypt(
      { ciphertext: CryptoJS.enc.Base64.parse(encryptedUrl.trim()) } as CryptoJS.lib.CipherParams,
      key,
      {
        mode: CryptoJS.mode.ECB,
        padding: CryptoJS.pad.Pkcs7,
      },
    )
      .toString(CryptoJS.enc.Utf8)
      .trim();

    if (!decrypted || !/^https?:\/\//i.test(decrypted)) return '';
    return forceHttps(decrypted);
  } catch {
    return '';
  }
}

function resolveArtworkUrls(
  rawImg: RawSaavnSong['image'] | string | undefined,
  title: string,
): { artworkUrl: string; originalArtworkUrl: string } {
  let raw = '';
  if (Array.isArray(rawImg) && rawImg.length > 0) {
    const exact500 = rawImg.find(
      (entry) => typeof entry === 'object' && entry?.quality === '500x500' && (entry.url || entry.link),
    );
    const pick = exact500 || rawImg[rawImg.length - 1];
    raw = typeof pick === 'string' ? pick : pick?.url || pick?.link || '';
  } else if (typeof rawImg === 'string') {
    raw = rawImg;
  }

  const normalized = forceHttps(raw);
  if (normalized && /^https?:\/\//i.test(normalized)) {
    return {
      artworkUrl: normalized.replace(/(50x50|150x150|250x250)/g, '500x500'),
      originalArtworkUrl: normalized,
    };
  }

  const svg = makeFallbackArtwork(title);
  return { artworkUrl: svg, originalArtworkUrl: svg };
}

/**
 * Candidate chain: _320.mp4 (if 320k preferred/available) -> _160.mp4 -> unmodified decrypted URL.
 */
function buildSaavnCandidates(
  exactDecryptedUrl: string,
  has320k: boolean,
  preferred: AudioQuality,
): { url: string; quality: AudioQuality | '48k' }[] {
  if (!exactDecryptedUrl) return [];
  const replaceSuffix = (target: '320' | '160' | '96') =>
    exactDecryptedUrl.replace(/_(?:96|160|320)(\.[a-z0-9]+(?:\?.*)?)$/i, `_${target}$1`);

  const list: { url: string; quality: AudioQuality | '48k' }[] = [];
  const seen = new Set<string>();
  const push = (url: string, quality: AudioQuality | '48k') => {
    const safe = forceHttps(url);
    if (safe && !seen.has(safe)) {
      seen.add(safe);
      list.push({ url: safe, quality });
    }
  };

  if (preferred === '320k') {
    if (has320k) push(replaceSuffix('320'), '320k');
    push(replaceSuffix('160'), '160k');
    push(exactDecryptedUrl, '96k');
  } else if (preferred === '160k') {
    push(replaceSuffix('160'), '160k');
    push(exactDecryptedUrl, '96k');
  } else {
    push(exactDecryptedUrl, '96k');
    push(replaceSuffix('160'), '160k');
  }

  // Always include unmodified decrypted URL as final fallback
  push(exactDecryptedUrl, '96k');
  return list;
}

function extractArtists(raw: RawSaavnSong): string {
  const primaryMap = raw.more_info?.artistMap?.primary_artists;
  if (Array.isArray(primaryMap) && primaryMap.length > 0) {
    const names = primaryMap.map((a) => decodeHtmlEntities(a.name)).filter(Boolean);
    if (names.length > 0) return names.join(', ');
  }

  if (Array.isArray(raw.artists?.primary) && raw.artists.primary.length > 0) {
    const names = raw.artists.primary.map((a) => decodeHtmlEntities(a.name)).filter(Boolean);
    if (names.length > 0) return names.join(', ');
  }

  const flat =
    raw.more_info?.primary_artists || raw.primary_artists || raw.more_info?.singers || raw.singers;
  if (flat) return decodeHtmlEntities(flat);

  if (raw.subtitle) {
    const cleaned = decodeHtmlEntities(raw.subtitle);
    const parts = cleaned.split(' - ');
    return parts.length > 1 ? parts.slice(1).join(' - ') : cleaned;
  }

  return 'Unknown Artist';
}

function normalizeSaavnSong(raw: RawSaavnSong, preferred: AudioQuality): Track | null {
  const id = raw.id;
  if (!id) return null;

  const title = decodeHtmlEntities(raw.title || raw.song || raw.name);
  if (!title) return null;

  const artist = extractArtists(raw);
  const albumRaw =
    typeof raw.album === 'object' && raw.album !== null
      ? raw.album.name
      : raw.more_info?.album || raw.album;
  const album = decodeHtmlEntities(albumRaw || title);
  const durationSec = Number(raw.more_info?.duration ?? raw.duration ?? 0) || 0;
  const { artworkUrl, originalArtworkUrl } = resolveArtworkUrls(raw.image || raw.image_url, title);

  const has320k =
    raw.more_info?.['320kbps'] === 'true' ||
    raw.more_info?.['320kbps'] === true ||
    raw['320kbps'] === 'true' ||
    raw['320kbps'] === true;

  let fallbackUrls: { url: string; quality: AudioQuality | '48k' }[] = [];
  const encrypted = raw.more_info?.encrypted_media_url || raw.encrypted_media_url || '';

  if (encrypted) {
    const decrypted = decryptSaavnUrl(encrypted);
    if (decrypted) {
      fallbackUrls = buildSaavnCandidates(decrypted, has320k || preferred === '320k', preferred);
    }
  } else if (Array.isArray(raw.downloadUrl) && raw.downloadUrl.length > 0) {
    const rank = (q: string) => {
      const target = preferred === '320k' ? 320 : preferred === '160k' ? 160 : 96;
      const kbps = q.includes('320') ? 320 : q.includes('160') ? 160 : q.includes('96') ? 96 : 48;
      if (kbps === target) return 0;
      return kbps < target ? 100 - kbps : 200 - kbps;
    };
    fallbackUrls = [...raw.downloadUrl]
      .sort((a, b) => rank(a.quality || '') - rank(b.quality || ''))
      .map((entry) => {
        const url = forceHttps(entry.url || entry.link);
        const q = entry.quality || '';
        const quality: AudioQuality | '48k' = q.includes('320')
          ? '320k'
          : q.includes('160')
            ? '160k'
            : q.includes('96')
              ? '96k'
              : '48k';
        return url ? { url, quality } : null;
      })
      .filter((x): x is { url: string; quality: AudioQuality | '48k' } => Boolean(x));
  }

  const chosen = fallbackUrls[0];
  const qualityLabel = chosen?.quality || (has320k ? '320k' : preferred);
  const kbpsText =
    qualityLabel === '320k'
      ? '320 kbps'
      : qualityLabel === '160k'
        ? '160 kbps'
        : qualityLabel === '96k'
          ? '96 kbps'
          : '48 kbps';

  return {
    id: `saavn_${id}`,
    saavnId: id,
    source: 'saavn',
    title,
    artist,
    album,
    durationSec,
    artworkUrl,
    originalArtworkUrl,
    streamUrl: chosen?.url || '',
    qualityLabel,
    fallbackUrls: fallbackUrls.length > 0 ? fallbackUrls : undefined,
    encryptedMediaUrl: encrypted || undefined,
    year: raw.year ? String(raw.year) : undefined,
    language: raw.language,
    has320k: has320k || fallbackUrls.some((c) => c.quality === '320k'),
    sourceDetail: `JioSaavn · ${kbpsText}`,
  };
}

/**
 * Deduplicates strictly by normalizedTitle::normalizedPrimaryArtist
 * so same-title songs by different artists both appear.
 */
export function dedupeTracksByTitleAndArtist(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const track of tracks) {
    const primaryArtist = track.artist.split(',')[0] || track.artist;
    const key = `${normalizeCompare(track.title)}::${normalizeCompare(primaryArtist)}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(track);
    }
  }
  return out;
}

function parseResponseData<T>(data: unknown): T {
  if (typeof data === 'string') {
    return JSON.parse(data) as T;
  }
  return data as T;
}

/**
 * Executes a GET request natively via CapacitorHttp on Android (device IP)
 * or via fetch on web preview.
 */
async function saavnGetJson<T>(url: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<{
  status: number;
  data: T;
}> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({
      url,
      headers: SAAVN_HEADERS,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`JioSaavn returned HTTP ${res.status}`);
    }
    return {
      status: res.status,
      data: parseResponseData<T>(res.data),
    };
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      const host = (() => {
        try {
          return new URL(url).hostname;
        } catch {
          return 'api/saavn';
        }
      })();
      throw new Error(`${host} returned HTTP ${res.status}`);
    }
    const text = await res.text();
    return { status: res.status, data: JSON.parse(text) as T };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`JioSaavn request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

function isWrapperOverride(url: string): boolean {
  return Boolean(url) && !url.includes('api.php') && !url.includes('/api/saavn');
}

function resolveSaavnEndpointBase(override?: string): string {
  const custom = getSaavnOverrideUrl(override);
  if (custom) return custom;
  return Capacitor.isNativePlatform() ? DEFAULT_SAAVN_ENDPOINT : '/api/saavn';
}

export async function searchSaavn(
  query: string,
  options: { preferredQuality?: AudioQuality; apiOverride?: string; limit?: number } = {},
): Promise<Track[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const preferred = options.preferredQuality || '320k';
  const limit = options.limit ?? 25;
  const base = resolveSaavnEndpointBase(options.apiOverride);

  const url = isWrapperOverride(base)
    ? `${base.replace(/\/api$/i, '')}/api/search/songs?query=${encodeURIComponent(trimmed)}&page=0&limit=${limit}`
    : `${base}?__call=search.getResults&p=1&q=${encodeURIComponent(trimmed)}&_format=json&_marker=0&api_version=4&ctx=web6dot0&n=${limit}`;

  const { data } = await saavnGetJson<{
    results?: RawSaavnSong[];
    data?: { results?: RawSaavnSong[] };
  }>(url);

  const rawList = Array.isArray(data?.results)
    ? data.results
    : Array.isArray(data?.data?.results)
      ? data.data.results
      : [];

  const tracks = rawList
    .map((item) => normalizeSaavnSong(item, preferred))
    .filter((t): t is Track => Boolean(t));

  return dedupeTracksByTitleAndArtist(tracks);
}

export async function fetchSaavnSongDetails(
  songId: string,
  options: { preferredQuality?: AudioQuality; apiOverride?: string } = {},
): Promise<Track | null> {
  const cleanId = songId.replace(/^saavn_/, '').trim();
  if (!cleanId) return null;
  const preferred = options.preferredQuality || '320k';
  const base = resolveSaavnEndpointBase(options.apiOverride);

  const url = isWrapperOverride(base)
    ? `${base.replace(/\/api$/i, '')}/api/songs/${encodeURIComponent(cleanId)}`
    : `${base}?__call=song.getDetails&pids=${encodeURIComponent(cleanId)}&_format=json&_marker=0&api_version=4&ctx=web6dot0`;

  const { data } = await saavnGetJson<Record<string, unknown>>(url);

  let rawSong: RawSaavnSong | undefined;
  if (Array.isArray(data?.songs) && data.songs.length > 0) {
    rawSong = data.songs[0] as RawSaavnSong;
  } else if (Array.isArray(data?.data) && data.data.length > 0) {
    rawSong = data.data[0] as RawSaavnSong;
  } else if (data?.[cleanId] && typeof data[cleanId] === 'object') {
    rawSong = data[cleanId] as RawSaavnSong;
  }

  return rawSong ? normalizeSaavnSong(rawSong, preferred) : null;
}

export interface DiagnosticResult {
  ok: boolean;
  mode: string;
  httpStatus?: number;
  count: number;
  firstTrackTitle?: string;
  streamUrl?: string;
  streamStatus?: string;
  error?: string;
  testedUrl: string;
}

export async function runApiAndAudioDiagnostic(apiOverride?: string): Promise<DiagnosticResult> {
  const isNative = Capacitor.isNativePlatform();
  const base = resolveSaavnEndpointBase(apiOverride);
  const mode = isNative ? 'Native CapacitorHttp (Device IP)' : 'Web Preview Proxy (/api/saavn)';
  const testedUrl = isWrapperOverride(base)
    ? `${base.replace(/\/api$/i, '')}/api/search/songs?query=Arijit+Singh&limit=5`
    : `${base}?__call=search.getResults&p=1&q=${encodeURIComponent('Arijit Singh')}&_format=json&_marker=0&api_version=4&ctx=web6dot0&n=5`;

  try {
    const { status, data } = await saavnGetJson<{
      results?: RawSaavnSong[];
      data?: { results?: RawSaavnSong[] };
    }>(testedUrl, 10_000);

    const rawList = Array.isArray(data?.results)
      ? data.results
      : Array.isArray(data?.data?.results)
        ? data.data.results
        : [];
    const firstTrack = rawList[0] ? normalizeSaavnSong(rawList[0], '320k') : null;
    const streamUrl = firstTrack?.streamUrl || '';
    let streamStatus = 'No stream URL returned';

    if (streamUrl) {
      try {
        const res = await fetch(streamUrl, { method: 'HEAD' });
        streamStatus = `CDN HTTP ${res.status} (${res.headers.get('content-type') || 'audio/mp4'})`;
      } catch (err) {
        streamStatus = `HEAD check blocked (${err instanceof Error ? err.message : 'CORS'}) — direct <audio> may still play`;
      }
    }

    return {
      ok: true,
      mode,
      httpStatus: status,
      count: rawList.length,
      firstTrackTitle: firstTrack ? `${firstTrack.title} — ${firstTrack.artist}` : undefined,
      streamUrl: streamUrl || undefined,
      streamStatus,
      testedUrl,
    };
  } catch (err) {
    return {
      ok: false,
      mode,
      count: 0,
      error: err instanceof Error ? err.message : String(err),
      testedUrl,
    };
  }
}
