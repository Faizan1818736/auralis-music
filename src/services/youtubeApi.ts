import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type {
  ArtistDetail,
  CatalogAlbum,
  CatalogArtist,
  CatalogPlaylist,
  CatalogSearchResult,
  CollectionDetail,
  SearchCategory,
  TopResultItem,
  Track,
} from '../types/music';
import { decodeHtmlEntities, makeFallbackArtwork } from '../utils/format';
import {
  isPluginAvailable,
  YouTubeCipher,
  type YouTubeCipherStatus,
} from './nativePlugins';
import { filterAndRankTracks } from './notInterestedStore';

// Last-resort fallback only (pipedapi.kavin.rocks intentionally removed)
export const DEFAULT_PIPED_INSTANCES = [
  'https://api.piped.private.coffee',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.in.projectsegfau.lt',
  'https://pipedapi.tokhmi.xyz',
];

// Matches PoTokenWebView's desktop Chromium UA for consistent BotGuard + CDN checks
const WEB_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const VISIONOS_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

const IOS_USER_AGENT =
  'com.google.ios.youtube/21.03.2 (iPhone16,2; U; CPU iOS 18_7_2 like Mac OS X)';

const INNERTUBE_SEARCH_URL = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';
const VISITOR_ID_URL = 'https://music.youtube.com/youtubei/v1/visitor_id?prettyPrint=false';
const GOOGLEAPIS_VISITOR_ID_URL = 'https://youtubei.googleapis.com/youtubei/v1/visitor_id?prettyPrint=false';
const GOOGLEAPIS_PLAYER_URL = 'https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false';

const VISIONOS_VISITOR_TTL_MS = 12 * 60 * 60 * 1000;
const DEGRADED_CLIENT_TTL_MS = 5 * 60 * 1000;
const STREAM_CACHE_MAX_AGE_MS = 3 * 60 * 60 * 1000;
const STREAM_EXPIRY_BUFFER_MS = 10 * 60 * 1000;
const IN_FLIGHT_STALE_MS = 12 * 1000;
const CLIENT_REQUEST_TIMEOUT_MS = 8000;
const DEEP_PROBE_RANGE = 'bytes=1572864-1573887';
const MAX_DIAG_EVENTS = 15;

type StreamClientId = 'VISIONOS' | 'IOS' | 'WEB_REMIX';

const STREAM_CLIENT_ORDER: StreamClientId[] = ['VISIONOS', 'IOS', 'WEB_REMIX'];

const WEB_CLIENTS = [
  {
    name: 'WEB_REMIX',
    playerUrl: 'https://music.youtube.com/youtubei/v1/player?prettyPrint=false',
    origin: 'https://music.youtube.com',
    referer: 'https://music.youtube.com/',
    clientId: '67',
    clientVersion: '1.20250210.01.00',
    ua: WEB_USER_AGENT,
    client: {
      clientName: 'WEB_REMIX',
      clientVersion: '1.20250210.01.00',
      hl: 'en',
      gl: 'IN',
    },
  },
  {
    name: 'WEB',
    playerUrl: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    origin: 'https://www.youtube.com',
    referer: 'https://www.youtube.com/',
    clientId: '1',
    clientVersion: '2.20250210.01.00',
    ua: WEB_USER_AGENT,
    client: {
      clientName: 'WEB',
      clientVersion: '2.20250210.01.00',
      hl: 'en',
      gl: 'IN',
    },
  },
] as const;

// In-memory session caches (cleared by resetYouTubeSessionState on failure, wake, or network switch)
let cachedVisitorData = '';
let cachedVisionOsVisitor: { value: string; fetchedAt: number } | null = null;
let cachedIosVisitor: { value: string; fetchedAt: number } | null = null;
let workingStreamClient: StreamClientId | null = null;
const degradedClients = new Map<string, number>();
let sessionDeepProbePassed = false;
const resolvedStreamCache = new Map<string, { stream: ResolvedYouTubeStream; cachedAt: number }>();
const inFlightResolves = new Map<
  string,
  { promise: Promise<ResolvedYouTubeStream | null>; startedAt: number }
>();
const youtubeDiagLog: { ts: number; message: string }[] = [];

export function recordYouTubeDiagEvent(message: string): void {
  const clean = message.trim();
  if (!clean) return;
  youtubeDiagLog.unshift({ ts: Date.now(), message: clean });
  if (youtubeDiagLog.length > MAX_DIAG_EVENTS) {
    youtubeDiagLog.length = MAX_DIAG_EVENTS;
  }
}

export function getYouTubeDiagLog(): { ts: number; message: string }[] {
  return [...youtubeDiagLog];
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`));
    }, ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export interface ResolvedYouTubeStream {
  url: string;
  userAgent: string;
  headers?: Record<string, string>;
  bitrateLabel: string;
  mimeType: string;
  itag?: number;
  resolver: string;
  expiresAt?: number;
  poTokenApplied?: boolean;
  poTokenError?: string;
  ciphered?: boolean;
  nTransformed?: boolean;
  sts?: number;
  playerHash?: string;
  loudnessDb?: number;
  error?: string;
}

interface PipedSearchItem {
  url?: string;
  type?: string;
  title?: string;
  thumbnail?: string;
  uploaderName?: string;
  duration?: number;
}

interface AudioFormat {
  url?: string;
  signatureCipher?: string;
  cipher?: string;
  itag?: number;
  mimeType?: string;
  bitrate?: number;
  averageBitrate?: number;
  format?: string;
  isDrc?: boolean;
  xtags?: string;
  audioTrack?: {
    id?: string;
    displayName?: string;
    audioIsDefault?: boolean;
  };
}

interface InnerTubePlayerResponse {
  playabilityStatus?: {
    status?: string;
    reason?: string;
  };
  responseContext?: {
    visitorData?: string;
  };
  playerConfig?: {
    audioConfig?: {
      loudnessDb?: number;
      perceptualLoudnessDb?: number;
    };
  };
  streamingData?: {
    adaptiveFormats?: AudioFormat[];
  };
  videoDetails?: {
    title?: string;
    author?: string;
    lengthSeconds?: string;
  };
}

function extractLoudnessDb(json: InnerTubePlayerResponse | null | undefined): number | undefined {
  const cfg = json?.playerConfig?.audioConfig;
  if (!cfg) return undefined;
  if (typeof cfg.loudnessDb === 'number' && Number.isFinite(cfg.loudnessDb)) {
    return cfg.loudnessDb;
  }
  if (typeof cfg.perceptualLoudnessDb === 'number' && Number.isFinite(cfg.perceptualLoudnessDb)) {
    return cfg.perceptualLoudnessDb;
  }
  return undefined;
}

/**
 * Extracts the `expire` Unix timestamp (in ms) from signed googlevideo.com URLs.
 */
export function extractStreamExpireMs(streamUrl?: string): number | undefined {
  if (!streamUrl) return undefined;
  try {
    const parsed = new URL(streamUrl);
    const expire = parsed.searchParams.get('expire');
    if (expire && /^\d+$/.test(expire)) {
      return Number(expire) * 1000;
    }
  } catch {
    const match = streamUrl.match(/[?&]expire=(\d+)/);
    if (match) return Number(match[1]) * 1000;
  }
  return undefined;
}

export function isStreamUrlExpired(
  streamUrl?: string,
  explicitExpireMs?: number,
  bufferMs = STREAM_EXPIRY_BUFFER_MS,
): boolean {
  if (!streamUrl) return true;
  const expiresAt = explicitExpireMs || extractStreamExpireMs(streamUrl);
  if (!expiresAt) return false;
  return Date.now() + bufferMs >= expiresAt;
}

function appendPoToken(streamUrl: string, poToken?: string): { url: string; applied: boolean } {
  if (!poToken || !poToken.trim()) return { url: streamUrl, applied: false };
  if (/[?&]pot=/.test(streamUrl)) return { url: streamUrl, applied: true };
  const sep = streamUrl.includes('?') ? '&' : '?';
  return {
    url: `${streamUrl}${sep}pot=${encodeURIComponent(poToken.trim())}`,
    applied: true,
  };
}

const CPN_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_';

function generateCpn(): string {
  let out = '';
  for (let i = 0; i < 16; i += 1) {
    out += CPN_CHARS[Math.floor(Math.random() * CPN_CHARS.length)];
  }
  return out;
}

function appendCpn(streamUrl: string, cpn: string): string {
  if (!cpn || /[?&]cpn=/.test(streamUrl)) return streamUrl;
  const sep = streamUrl.includes('?') ? '&' : '?';
  return `${streamUrl}${sep}cpn=${encodeURIComponent(cpn)}`;
}

function isClientDegraded(clientKey: string): boolean {
  const until = degradedClients.get(clientKey);
  if (!until) return false;
  if (Date.now() >= until) {
    degradedClients.delete(clientKey);
    return false;
  }
  return true;
}

function markClientDegraded(clientKey: string): void {
  degradedClients.set(clientKey, Date.now() + DEGRADED_CLIENT_TTL_MS);
  if (workingStreamClient === clientKey) {
    workingStreamClient = null;
  }
}

function shouldSkipClient(skipResolvers: string[], id: string, fullLabel?: string): boolean {
  if (skipResolvers.length === 0) return false;
  return skipResolvers.some((entry) => {
    if (entry === id || (fullLabel && entry === fullLabel)) return true;
    return entry.toUpperCase().startsWith(id.toUpperCase());
  });
}

function parseDurationText(text?: string): number {
  if (!text) return 0;
  const parts = text.split(':').map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function parseJsonSafe<T>(data: unknown): T {
  return typeof data === 'string' ? (JSON.parse(data) as T) : (data as T);
}

function extractVideoId(itemUrl?: string): string {
  if (!itemUrl) return '';
  const match = itemUrl.match(/[?&]v=([a-zA-Z0-9_-]{6,})/);
  if (match) return match[1];
  const shortMatch = itemUrl.match(/\/(?:watch|shorts|live)\/([a-zA-Z0-9_-]{6,})/);
  if (shortMatch) return shortMatch[1];
  return itemUrl.split('/').pop() || '';
}

function isDrcFormat(f: AudioFormat): boolean {
  if (f.isDrc === true) return true;
  const xtags = (f.xtags || '').toLowerCase();
  if (xtags.includes('drc')) return true;
  const trackId = (f.audioTrack?.id || '').toLowerCase();
  const trackName = (f.audioTrack?.displayName || '').toLowerCase();
  if (trackId.includes('drc') || trackName.includes('drc')) return true;
  const rawUrl = (f.url || '').toLowerCase();
  if (/[?&]xtags=[^&]*drc/i.test(rawUrl)) return true;
  return false;
}

function isOriginalAudioTrack(f: AudioFormat): boolean {
  if (!f.audioTrack) return true;
  if (f.audioTrack.audioIsDefault === true) return true;
  const id = (f.audioTrack.id || '').toLowerCase();
  const name = (f.audioTrack.displayName || '').toLowerCase();
  if (name.includes('original') || /\.4$/.test(id)) return true;
  return false;
}

export type YouTubeContainerPreference = 'mp4' | 'auto';

/**
 * Selects the best adaptive audio format (accepts direct url OR signatureCipher unless directUrlOnly):
 * - Filters out DRC-compressed variants (isDrc / xtags / audioTrack) whenever non-DRC formats exist.
 * - Prefers original/default audio track when multi-language audio tracks are present.
 * - When preferContainer === 'mp4' (downloads / MediaStore export): strictly prefers non-DRC audio/mp4 (itag 140).
 * - When preferContainer === 'auto' (live playback):
 *   - On Android native (ExoPlayer): prefers non-DRC Opus (itag 251, audio/webm), falling back to non-DRC AAC (itag 140, audio/mp4).
 *   - On Web preview: prefers non-DRC AAC (itag 140, audio/mp4), falling back to Opus (itag 251, audio/webm).
 */
function pickBestAudioFormat(
  formats: AudioFormat[] = [],
  preferContainer: YouTubeContainerPreference = 'auto',
  options: { directUrlOnly?: boolean } = {},
): {
  url?: string;
  signatureCipher?: string;
  bitrateLabel: string;
  mimeType: string;
  itag?: number;
} | null {
  const valid = formats.filter((f) => {
    const hasUrl = Boolean(f.url && f.url.startsWith('http'));
    if (options.directUrlOnly) return hasUrl;
    const hasCipher = Boolean(
      (f.signatureCipher && f.signatureCipher.trim()) || (f.cipher && f.cipher.trim()),
    );
    return hasUrl || hasCipher;
  });
  if (valid.length === 0) return null;

  const nonDrc = valid.filter((f) => !isDrcFormat(f));
  const afterDrc = nonDrc.length > 0 ? nonDrc : valid;
  const origLang = afterDrc.filter(isOriginalAudioTrack);
  const pool = origLang.length > 0 ? origLang : afterDrc;

  const isMp4Audio = (f: AudioFormat) => {
    const mime = (f.mimeType || '').toLowerCase();
    return (
      mime.includes('audio/mp4') ||
      mime.includes('mp4a') ||
      (f.format || '').toUpperCase() === 'M4A'
    );
  };
  const isWebmAudio = (f: AudioFormat) => {
    const mime = (f.mimeType || '').toLowerCase();
    return (
      mime.includes('audio/webm') ||
      mime.includes('opus') ||
      (f.format || '').toUpperCase() === 'WEBM'
    );
  };

  const isNative = Capacitor.isNativePlatform();
  const score = (f: AudioFormat) => {
    const rate = f.averageBitrate || f.bitrate || 0;
    if (preferContainer === 'mp4') {
      // Strictly prefer ANY non-DRC audio/mp4 over webm/opus (top priority: itag 140)
      const mp4Bonus = isMp4Audio(f) ? 50_000_000 : 0;
      const itag140Bonus = f.itag === 140 ? 30_000_000 : 0;
      const itag251Bonus = f.itag === 251 ? 15_000_000 : 0;
      const webmBonus = isWebmAudio(f) ? 5_000_000 : 0;
      return mp4Bonus + itag140Bonus + itag251Bonus + webmBonus + rate;
    }
    if (isNative) {
      const itag251Bonus = f.itag === 251 ? 60_000_000 : 0;
      const itag140Bonus = f.itag === 140 ? 45_000_000 : 0;
      const webmBonus = isWebmAudio(f) ? 25_000_000 : 0;
      const mp4Bonus = isMp4Audio(f) ? 15_000_000 : 0;
      return itag251Bonus + itag140Bonus + webmBonus + mp4Bonus + rate;
    }
    const itag140Bonus = f.itag === 140 ? 60_000_000 : 0;
    const itag251Bonus = f.itag === 251 ? 45_000_000 : 0;
    const mp4Bonus = isMp4Audio(f) ? 25_000_000 : 0;
    const webmBonus = isWebmAudio(f) ? 10_000_000 : 0;
    return itag140Bonus + itag251Bonus + mp4Bonus + webmBonus + rate;
  };

  const best = [...pool].sort((a, b) => score(b) - score(a))[0];
  const rawRate = best.averageBitrate || best.bitrate || 0;
  const kbps = rawRate > 0 ? Math.round(rawRate / 1000) : 0;
  const cleanMime = (best.mimeType || (isMp4Audio(best) ? 'audio/mp4' : 'audio/webm')).trim();

  return {
    url: best.url && best.url.startsWith('http') ? best.url : undefined,
    signatureCipher: best.signatureCipher || best.cipher || undefined,
    bitrateLabel: kbps > 0 ? `${kbps}k` : isMp4Audio(best) ? 'M4A' : 'Opus',
    mimeType: cleanMime,
    itag: best.itag,
  };
}

function parseInnerTubeSearchItems(data: Record<string, unknown>, limit: number): Track[] {
  const rc = data.responseContext as { visitorData?: string } | undefined;
  if (rc?.visitorData) {
    cachedVisitorData = rc.visitorData;
  }

  const tracks: Track[] = [];
  const seen = new Set<string>();

  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object' || tracks.length >= limit) return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.videoRenderer && typeof obj.videoRenderer === 'object') {
      const vr = obj.videoRenderer as Record<string, unknown>;
      const videoId = typeof vr.videoId === 'string' ? vr.videoId : '';
      if (videoId && !seen.has(videoId)) {
        seen.add(videoId);
        const titleObj = vr.title as
          | { runs?: Array<{ text?: string }>; simpleText?: string }
          | undefined;
        const title = decodeHtmlEntities(
          titleObj?.runs?.map((r) => r.text || '').join('') || titleObj?.simpleText || '',
        );
        const ownerObj = vr.ownerText as { runs?: Array<{ text?: string }> } | undefined;
        const shortOwner = vr.shortBylineText as { runs?: Array<{ text?: string }> } | undefined;
        const artist = decodeHtmlEntities(
          ownerObj?.runs?.[0]?.text || shortOwner?.runs?.[0]?.text || 'YouTube',
        ).replace(/\s*-\s*Topic$/i, '');
        const lenObj = vr.lengthText as { simpleText?: string } | undefined;
        const durationSec = parseDurationText(lenObj?.simpleText);
        const thumbObj = vr.thumbnail as { thumbnails?: Array<{ url?: string }> } | undefined;
        const thumbs = thumbObj?.thumbnails || [];
        const rawThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url || '' : '';
        const thumb = rawThumb.startsWith('//') ? `https:${rawThumb}` : rawThumb;

        if (title) {
          tracks.push({
            id: `yt_${videoId}`,
            source: 'youtube',
            videoId,
            title,
            artist,
            album: 'YouTube',
            durationSec,
            artworkUrl: thumb || makeFallbackArtwork(title, tracks.length),
            originalArtworkUrl: thumb || undefined,
            streamUrl: '',
            qualityLabel: 'YT',
            sourceDetail: 'YouTube · Audio',
          });
        }
      }
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };

  walk(data);
  return tracks;
}

/**
 * Fetches/reuses a valid YouTube visitorData token for session BotGuard PO token binding.
 */
async function ensureVisitorData(forceRefresh = false): Promise<string> {
  if (cachedVisitorData && !forceRefresh) return cachedVisitorData;

  try {
    const res = await withTimeout(
      CapacitorHttp.post({
        url: VISITOR_ID_URL,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': WEB_USER_AGENT,
          'Accept-Language': 'en-IN,en;q=0.9',
          Origin: 'https://music.youtube.com',
          Referer: 'https://music.youtube.com/',
          'X-YouTube-Client-Name': '67',
          'X-YouTube-Client-Version': '1.20250210.01.00',
        },
        data: {
          context: {
            client: {
              clientName: 'WEB_REMIX',
              clientVersion: '1.20250210.01.00',
              hl: 'en',
              gl: 'IN',
            },
          },
        },
        connectTimeout: 6000,
        readTimeout: 6000,
      }),
      CLIENT_REQUEST_TIMEOUT_MS,
      'visitor_id (WEB_REMIX)',
    );
    if (res.status >= 200 && res.status < 300) {
      const json = parseJsonSafe<{ responseContext?: { visitorData?: string } }>(res.data);
      const vd = json?.responseContext?.visitorData;
      if (vd) {
        cachedVisitorData = vd;
        return vd;
      }
    }
  } catch {
    // Fall back to search/sw.js_data below
  }

  try {
    const res = await withTimeout(
      CapacitorHttp.get({
        url: 'https://www.youtube.com/sw.js_data',
        headers: { 'User-Agent': WEB_USER_AGENT },
        responseType: 'text',
        connectTimeout: 6000,
        readTimeout: 6000,
      }),
      CLIENT_REQUEST_TIMEOUT_MS,
      'sw.js_data',
    );
    if (res.status >= 200 && res.status < 300 && typeof res.data === 'string') {
      const match = res.data.match(/"(Cg[a-zA-Z0-9_%-]{20,})"/);
      if (match?.[1]) {
        cachedVisitorData = decodeURIComponent(match[1]);
        return cachedVisitorData;
      }
    }
  } catch {
    // ignore
  }

  return cachedVisitorData;
}

function stripStaleYouTubeStreamUrlsFromStorage(): void {
  const trackListKeys = ['auralis_recently_played', 'auralis_liked_songs', 'auralis_pinned_tracks'];
  for (const key of trackListKeys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;
      let changed = false;
      const cleaned = list.map((item) => {
        if (item && item.source === 'youtube' && (item.streamUrl || item.streamExpiresAt)) {
          changed = true;
          return {
            ...item,
            streamUrl: '',
            streamExpiresAt: undefined,
            streamHeaders: undefined,
          };
        }
        return item;
      });
      if (changed) localStorage.setItem(key, JSON.stringify(cleaned));
    } catch {
      // ignore storage errors
    }
  }

  try {
    const rawPl = localStorage.getItem('auralis_playlists');
    if (rawPl) {
      const pls = JSON.parse(rawPl);
      if (Array.isArray(pls)) {
        let changed = false;
        const cleaned = pls.map((pl) => {
          if (!pl || !Array.isArray(pl.tracks)) return pl;
          const nextTracks = pl.tracks.map((t: Record<string, unknown>) => {
            if (t && t.source === 'youtube' && (t.streamUrl || t.streamExpiresAt)) {
              changed = true;
              return { ...t, streamUrl: '', streamExpiresAt: undefined, streamHeaders: undefined };
            }
            return t;
          });
          return { ...pl, tracks: nextTracks };
        });
        if (changed) localStorage.setItem('auralis_playlists', JSON.stringify(cleaned));
      }
    }
  } catch {
    // ignore storage errors
  }
}

function pruneStaleInFlight(targetVideoId?: string): void {
  const now = Date.now();
  for (const [key, entry] of inFlightResolves.entries()) {
    const matchesVideo = targetVideoId ? key.startsWith(`${targetVideoId}::`) : false;
    if (matchesVideo || now - entry.startedAt >= IN_FLIGHT_STALE_MS) {
      inFlightResolves.delete(key);
    }
  }
}

function clearResolvedUrlCache(targetVideoId?: string, clearAllUrls = true): void {
  if (clearAllUrls || !targetVideoId) {
    resolvedStreamCache.clear();
    return;
  }
  for (const key of resolvedStreamCache.keys()) {
    if (key.startsWith(`${targetVideoId}::`)) {
      resolvedStreamCache.delete(key);
    }
  }
}

/**
 * Fully resets in-memory YouTube resolver session state:
 * - cached visitorData (WEB_REMIX/WEB, VISIONOS, IOS)
 * - cached player script / STS / zemer-cipher decipher & PO token state
 * - client cooldown / degradedClients timers & workingStreamClient
 * - cached stream URLs (all or for a specific videoId)
 * - stale inFlightResolves entries (> 12s) or entries matching videoId
 */
export async function resetYouTubeSessionState(
  options: {
    videoId?: string;
    clearAllUrls?: boolean;
    refreshVisitor?: boolean;
    reason?: string;
  } = {},
): Promise<{ ok: boolean; visitorDataRefreshed: boolean }> {
  const clearAll = options.clearAllUrls !== false;
  cachedVisitorData = '';
  cachedVisionOsVisitor = null;
  cachedIosVisitor = null;
  workingStreamClient = null;
  degradedClients.clear();
  sessionDeepProbePassed = false;
  clearResolvedUrlCache(options.videoId, clearAll);
  if (clearAll) {
    inFlightResolves.clear();
    stripStaleYouTubeStreamUrlsFromStorage();
  } else {
    pruneStaleInFlight(options.videoId);
  }

  recordYouTubeDiagEvent(
    `Session reset${options.reason ? ` (${options.reason})` : ''}`,
  );

  if (isPluginAvailable('YouTubeCipher')) {
    try {
      await withTimeout(
        YouTubeCipher.onStreamRejected(),
        4500,
        'YouTubeCipher.onStreamRejected',
      );
    } catch {
      // ignore
    }
  }

  let visitorDataRefreshed = false;
  if (options.refreshVisitor !== false && Capacitor.isNativePlatform()) {
    try {
      const [vdWeb, vdVision] = await Promise.all([
        ensureVisitorData(true).catch(() => ''),
        ensureVisionOsVisitorData(true).catch(() => ''),
      ]);
      visitorDataRefreshed = Boolean(vdWeb || vdVision);
    } catch {
      visitorDataRefreshed = false;
    }
  }
  return { ok: true, visitorDataRefreshed };
}

/**
 * Purges cached YouTube visitorData, stale stream URLs, and refreshes the native cipher/session state.
 * Safe to invoke on OTA bundle changes or from Settings -> Diagnostics -> Reset YouTube Session.
 */
export async function resetYouTubeSession(options: { refreshVisitor?: boolean } = {}): Promise<{
  ok: boolean;
  visitorDataRefreshed: boolean;
}> {
  return resetYouTubeSessionState({
    clearAllUrls: true,
    refreshVisitor: options.refreshVisitor,
    reason: 'manual/OTA reset',
  });
}

/**
 * Fetches/reuses a VISIONOS visitorData token from `youtubei.googleapis.com/youtubei/v1/visitor_id`
 * cached for 12 hours and discarded immediately on any HTTP 403.
 */
async function ensureVisionOsVisitorData(forceRefresh = false): Promise<string> {
  if (
    cachedVisionOsVisitor &&
    !forceRefresh &&
    Date.now() - cachedVisionOsVisitor.fetchedAt < VISIONOS_VISITOR_TTL_MS
  ) {
    return cachedVisionOsVisitor.value;
  }

  try {
    const res = await withTimeout(
      CapacitorHttp.post({
        url: GOOGLEAPIS_VISITOR_ID_URL,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': VISIONOS_USER_AGENT,
          'Accept-Language': 'en-IN,en;q=0.9',
          'X-YouTube-Client-Name': '101',
          'X-YouTube-Client-Version': '1.02',
        },
        data: {
          context: {
            client: {
              clientName: 'VISIONOS',
              clientVersion: '1.02',
              deviceMake: 'Apple',
              deviceModel: 'RealityDevice14,1',
              osName: 'visionOS',
              osVersion: '1.3.21O771',
              hl: 'en',
              gl: 'IN',
            },
          },
        },
        connectTimeout: 7000,
        readTimeout: 7000,
      }),
      CLIENT_REQUEST_TIMEOUT_MS,
      'visitor_id (VISIONOS)',
    );
    if (res.status >= 200 && res.status < 300) {
      const json = parseJsonSafe<{ responseContext?: { visitorData?: string } }>(res.data);
      const vd = json?.responseContext?.visitorData;
      if (vd) {
        cachedVisionOsVisitor = { value: vd, fetchedAt: Date.now() };
        return vd;
      }
    }
  } catch {
    // ignore
  }
  return cachedVisionOsVisitor?.value || '';
}

async function ensureIosVisitorData(forceRefresh = false): Promise<string> {
  if (
    cachedIosVisitor &&
    !forceRefresh &&
    Date.now() - cachedIosVisitor.fetchedAt < VISIONOS_VISITOR_TTL_MS
  ) {
    return cachedIosVisitor.value;
  }

  try {
    const res = await withTimeout(
      CapacitorHttp.post({
        url: GOOGLEAPIS_VISITOR_ID_URL,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': IOS_USER_AGENT,
          'Accept-Language': 'en-IN,en;q=0.9',
          'X-YouTube-Client-Name': '5',
          'X-YouTube-Client-Version': '21.03.2',
        },
        data: {
          context: {
            client: {
              clientName: 'IOS',
              clientVersion: '21.03.2',
              deviceMake: 'Apple',
              deviceModel: 'iPhone16,2',
              osName: 'iPhone',
              osVersion: '18.7.2',
              hl: 'en',
              gl: 'IN',
            },
          },
        },
        connectTimeout: 7000,
        readTimeout: 7000,
      }),
      CLIENT_REQUEST_TIMEOUT_MS,
      'visitor_id (IOS)',
    );
    if (res.status >= 200 && res.status < 300) {
      const json = parseJsonSafe<{ responseContext?: { visitorData?: string } }>(res.data);
      const vd = json?.responseContext?.visitorData;
      if (vd) {
        cachedIosVisitor = { value: vd, fetchedAt: Date.now() };
        return vd;
      }
    }
  } catch {
    // ignore
  }
  return cachedIosVisitor?.value || '';
}

async function resolveViaVisionOS(
  videoId: string,
  preferContainer: YouTubeContainerPreference,
  forceRefreshVisitor = false,
): Promise<{ stream: ResolvedYouTubeStream | null; error?: string; status?: number }> {
  const cpn = generateCpn();
  const visitorData = await ensureVisionOsVisitorData(forceRefreshVisitor);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': VISIONOS_USER_AGENT,
    'Accept-Language': 'en-IN,en;q=0.9',
    'X-YouTube-Client-Name': '101',
    'X-YouTube-Client-Version': '1.02',
  };
  if (visitorData) headers['X-Goog-Visitor-Id'] = visitorData;

  try {
    const res = await withTimeout(
      CapacitorHttp.post({
        url: GOOGLEAPIS_PLAYER_URL,
        headers,
        data: {
          context: {
            client: {
              clientName: 'VISIONOS',
              clientVersion: '1.02',
              deviceMake: 'Apple',
              deviceModel: 'RealityDevice14,1',
              osName: 'visionOS',
              osVersion: '1.3.21O771',
              hl: 'en',
              gl: 'IN',
              ...(visitorData ? { visitorData } : {}),
            },
          },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
          cpn,
        },
        connectTimeout: 7500,
        readTimeout: 7500,
      }),
      CLIENT_REQUEST_TIMEOUT_MS,
      'VISIONOS player',
    );

    if (res.status === 403 || res.status === 400) {
      cachedVisionOsVisitor = null;
      return { stream: null, status: res.status, error: `VISIONOS: HTTP ${res.status}` };
    }
    if (res.status < 200 || res.status >= 300) {
      return { stream: null, status: res.status, error: `VISIONOS: HTTP ${res.status}` };
    }

    const json = parseJsonSafe<InnerTubePlayerResponse>(res.data);
    if (json.responseContext?.visitorData && !visitorData) {
      cachedVisionOsVisitor = { value: json.responseContext.visitorData, fetchedAt: Date.now() };
    }
    if (json.playabilityStatus?.status !== 'OK') {
      return {
        stream: null,
        error: `VISIONOS: ${json.playabilityStatus?.reason || json.playabilityStatus?.status || 'Not playable'}`,
      };
    }

    const audioOnly = (json.streamingData?.adaptiveFormats || []).filter((f) =>
      (f.mimeType || '').startsWith('audio/'),
    );
    const picked = pickBestAudioFormat(audioOnly, preferContainer, { directUrlOnly: true });
    if (!picked?.url) {
      return { stream: null, error: 'VISIONOS: no direct audio URL returned' };
    }
    const finalUrl = appendCpn(picked.url, cpn);
    if (isStreamUrlExpired(finalUrl, undefined, 60_000)) {
      return { stream: null, error: 'VISIONOS: stream URL expired' };
    }
    return {
      stream: {
        url: finalUrl,
        userAgent: VISIONOS_USER_AGENT,
        bitrateLabel: picked.bitrateLabel,
        mimeType: picked.mimeType,
        itag: picked.itag,
        resolver: 'VISIONOS 1.02',
        expiresAt: extractStreamExpireMs(finalUrl),
        poTokenApplied: false,
        ciphered: false,
        nTransformed: false,
        loudnessDb: extractLoudnessDb(json),
      },
    };
  } catch (err) {
    return {
      stream: null,
      error: `VISIONOS: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function resolveViaIOS(
  videoId: string,
  preferContainer: YouTubeContainerPreference,
  forceRefreshVisitor = false,
): Promise<{ stream: ResolvedYouTubeStream | null; error?: string; status?: number }> {
  const cpn = generateCpn();
  const visitorData = await ensureIosVisitorData(forceRefreshVisitor);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': IOS_USER_AGENT,
    'Accept-Language': 'en-IN,en;q=0.9',
    'X-YouTube-Client-Name': '5',
    'X-YouTube-Client-Version': '21.03.2',
  };
  if (visitorData) headers['X-Goog-Visitor-Id'] = visitorData;

  try {
    const res = await withTimeout(
      CapacitorHttp.post({
        url: GOOGLEAPIS_PLAYER_URL,
        headers,
        data: {
          context: {
            client: {
              clientName: 'IOS',
              clientVersion: '21.03.2',
              deviceMake: 'Apple',
              deviceModel: 'iPhone16,2',
              osName: 'iPhone',
              osVersion: '18.7.2',
              hl: 'en',
              gl: 'IN',
              ...(visitorData ? { visitorData } : {}),
            },
          },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
          cpn,
        },
        connectTimeout: 7500,
        readTimeout: 7500,
      }),
      CLIENT_REQUEST_TIMEOUT_MS,
      'IOS player',
    );

    if (res.status === 403 || res.status === 400) {
      cachedIosVisitor = null;
      return { stream: null, status: res.status, error: `IOS: HTTP ${res.status}` };
    }
    if (res.status < 200 || res.status >= 300) {
      return { stream: null, status: res.status, error: `IOS: HTTP ${res.status}` };
    }

    const json = parseJsonSafe<InnerTubePlayerResponse>(res.data);
    if (json.responseContext?.visitorData && !visitorData) {
      cachedIosVisitor = { value: json.responseContext.visitorData, fetchedAt: Date.now() };
    }
    if (json.playabilityStatus?.status !== 'OK') {
      return {
        stream: null,
        error: `IOS: ${json.playabilityStatus?.reason || json.playabilityStatus?.status || 'Not playable'}`,
      };
    }

    const audioOnly = (json.streamingData?.adaptiveFormats || []).filter((f) =>
      (f.mimeType || '').startsWith('audio/'),
    );
    const picked = pickBestAudioFormat(audioOnly, preferContainer, { directUrlOnly: true });
    if (!picked?.url) {
      return { stream: null, error: 'IOS: no direct audio URL returned' };
    }
    const finalUrl = appendCpn(picked.url, cpn);
    if (isStreamUrlExpired(finalUrl, undefined, 60_000)) {
      return { stream: null, error: 'IOS: stream URL expired' };
    }
    return {
      stream: {
        url: finalUrl,
        userAgent: IOS_USER_AGENT,
        bitrateLabel: picked.bitrateLabel,
        mimeType: picked.mimeType,
        itag: picked.itag,
        resolver: 'IOS 21.03.2',
        expiresAt: extractStreamExpireMs(finalUrl),
        poTokenApplied: false,
        ciphered: false,
        nTransformed: false,
        loudnessDb: extractLoudnessDb(json),
      },
    };
  } catch (err) {
    return {
      stream: null,
      error: `IOS: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Direct phone-IP YouTube InnerTube search via CapacitorHttp on Android.
 * Retries once with refreshed visitorData on HTTP 400/403 or empty results.
 */
async function nativeInnerTubeSearch(query: string, limit: number): Promise<Track[]> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await CapacitorHttp.post({
      url: INNERTUBE_SEARCH_URL,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': WEB_USER_AGENT,
        'Accept-Language': 'en-IN,en;q=0.9',
        Origin: 'https://www.youtube.com',
        Referer: 'https://www.youtube.com/',
        ...(cachedVisitorData ? { 'X-Goog-Visitor-Id': cachedVisitorData } : {}),
      },
      data: {
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20250210.01.00',
            hl: 'en',
            gl: 'IN',
            ...(cachedVisitorData ? { visitorData: cachedVisitorData } : {}),
          },
        },
        query,
      },
      connectTimeout: 8000,
      readTimeout: 8000,
    });

    if (res.status === 400 || res.status === 403) {
      if (attempt === 0) {
        cachedVisitorData = '';
        await ensureVisitorData(true).catch(() => '');
        continue;
      }
      throw new Error(`YouTube InnerTube search returned HTTP ${res.status}`);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`YouTube InnerTube search returned HTTP ${res.status}`);
    }
    const parsed = parseJsonSafe<Record<string, unknown>>(res.data);
    const tracks = parseInnerTubeSearchItems(parsed, limit);
    if (tracks.length === 0 && attempt === 0 && cachedVisitorData) {
      cachedVisitorData = '';
      await ensureVisitorData(true).catch(() => '');
      continue;
    }
    return tracks;
  }
  return [];
}

/**
 * Direct phone-IP YouTube Web resolver (`WEB_REMIX` -> `WEB`) powered by `ZemerTeam/zemer-cipher`:
 * 1. Fetches/reuses valid `visitorData`
 * 2. Fetches active `signatureTimestamp` (`sts`) from zemer-cipher's player JS
 * 3. Generates session `playerRequestPoToken` + per-video `streamingDataPoToken` via BotGuard WebView
 * 4. Calls `/youtubei/v1/player` with `serviceIntegrityDimensions.poToken` + `signatureTimestamp`
 * 5. Prefers `audio/mp4` (`itag 140`), falls back to `audio/webm` Opus (`itag 251`)
 * 6. Runs `deobfuscateStream` (sig decipher + `n`-parameter transform) and appends `&pot=<streamingDataPoToken>`
 */
async function nativeWebCipherStreams(
  videoId: string,
  options: {
    skipResolvers?: string[];
    forceRefreshPoToken?: boolean;
    forceRefreshConfig?: boolean;
    preferContainer?: YouTubeContainerPreference;
  } = {},
): Promise<{ stream: ResolvedYouTubeStream | null; errors: string[] }> {
  const skip = options.skipResolvers || [];
  const errors: string[] = [];
  const cipherAvailable = isPluginAvailable('YouTubeCipher');

  if (options.forceRefreshConfig && cipherAvailable) {
    await withTimeout(YouTubeCipher.onStreamRejected(), 4500, 'onStreamRejected').catch(() => {});
  }

  let visitorData = await ensureVisitorData(Boolean(options.forceRefreshPoToken));

  // Fetch active signatureTimestamp (sts) matching the JS that will decipher the response
  let sts: number | undefined;
  let playerHash: string | undefined;
  if (cipherAvailable) {
    try {
      const stsRes = await withTimeout(
        YouTubeCipher.getSignatureTimestamp(),
        CLIENT_REQUEST_TIMEOUT_MS,
        'getSignatureTimestamp',
      );
      if (stsRes.ok && typeof stsRes.sts === 'number') {
        sts = stsRes.sts;
      }
      if (stsRes.playerHash) playerHash = stsRes.playerHash;
    } catch (err) {
      errors.push(`sts: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Generate session playerRequestPoToken + per-video streamingDataPoToken
  let playerRequestPoToken: string | undefined;
  let streamingDataPoToken: string | undefined;
  let poTokenError: string | undefined;
  if (cipherAvailable && visitorData) {
    try {
      const potRes = await withTimeout(
        YouTubeCipher.getPoToken({
          visitorData,
          videoId,
          forceRefresh: Boolean(options.forceRefreshPoToken),
        }),
        CLIENT_REQUEST_TIMEOUT_MS,
        'getPoToken',
      );
      if (potRes.ok && potRes.playerRequestPoToken && potRes.streamingDataPoToken) {
        playerRequestPoToken = potRes.playerRequestPoToken;
        streamingDataPoToken = potRes.streamingDataPoToken;
      } else {
        poTokenError = potRes.error || 'PoToken generation failed';
        errors.push(`poToken: ${poTokenError}`);
      }
    } catch (err) {
      poTokenError = err instanceof Error ? err.message : String(err);
      errors.push(`poToken: ${poTokenError}`);
    }
  } else if (!cipherAvailable) {
    poTokenError = 'YouTubeCipher plugin unavailable';
    errors.push(poTokenError);
  } else if (!visitorData) {
    poTokenError = 'Could not obtain YouTube visitorData';
    errors.push(poTokenError);
  }

  for (const cfg of WEB_CLIENTS) {
    if (shouldSkipClient(skip, cfg.name)) continue;

    try {
      const requestBody: Record<string, unknown> = {
        context: {
          client: {
            ...cfg.client,
            ...(visitorData ? { visitorData } : {}),
          },
        },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      };

      if (typeof sts === 'number') {
        requestBody.playbackContext = {
          contentPlaybackContext: {
            html5Preference: 'HTML5_PREF_WANTS',
            signatureTimestamp: sts,
          },
        };
      }

      if (playerRequestPoToken) {
        requestBody.serviceIntegrityDimensions = {
          poToken: playerRequestPoToken,
        };
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': cfg.ua,
        'Accept-Language': 'en-IN,en;q=0.9',
        Origin: cfg.origin,
        Referer: cfg.referer,
        'X-YouTube-Client-Name': cfg.clientId,
        'X-YouTube-Client-Version': cfg.clientVersion,
      };
      if (visitorData) headers['X-Goog-Visitor-Id'] = visitorData;

      const res = await withTimeout(
        CapacitorHttp.post({
          url: cfg.playerUrl,
          headers,
          data: requestBody,
          connectTimeout: 7500,
          readTimeout: 7500,
        }),
        CLIENT_REQUEST_TIMEOUT_MS,
        `${cfg.name} player`,
      );

      if (res.status < 200 || res.status >= 300) {
        errors.push(`${cfg.name}: HTTP ${res.status}`);
        if (res.status === 400 || res.status === 403) {
          // Always invalidate BOTH visitorData and cached poToken together on 400/403
          cachedVisitorData = '';
          if (cipherAvailable) {
            await withTimeout(YouTubeCipher.onStreamRejected(), 4500, 'onStreamRejected').catch(
              () => {},
            );
          }
        }
        continue;
      }

      const json = parseJsonSafe<InnerTubePlayerResponse>(res.data);
      // Do NOT silently swap visitorData mid-session after a poToken was already minted for it.
      if (json.responseContext?.visitorData && !visitorData && !streamingDataPoToken) {
        visitorData = json.responseContext.visitorData;
        cachedVisitorData = visitorData;
      }

      const status = json.playabilityStatus?.status;
      if (status !== 'OK') {
        const reason = json.playabilityStatus?.reason || status || 'Not playable';
        errors.push(`${cfg.name}: ${reason}`);
        continue;
      }

      const audioOnly = (json.streamingData?.adaptiveFormats || []).filter((f) =>
        (f.mimeType || '').startsWith('audio/'),
      );
      const picked = pickBestAudioFormat(audioOnly, options.preferContainer || 'auto');
      if (!picked) {
        errors.push(`${cfg.name}: no audio-only formats returned`);
        continue;
      }

      let finalUrl = picked.url || '';
      let ciphered = Boolean(picked.signatureCipher);
      let nTransformed = false;
      let resolvedSts = sts;
      let resolvedHash = playerHash;

      if (cipherAvailable) {
        const deob = await withTimeout(
          YouTubeCipher.deobfuscateStream({
            url: picked.url,
            signatureCipher: picked.signatureCipher,
            videoId,
          }),
          CLIENT_REQUEST_TIMEOUT_MS,
          'deobfuscateStream',
        );
        if (!deob.ok || !deob.url) {
          errors.push(`${cfg.name}: cipher failed (${deob.error || 'empty URL'})`);
          continue;
        }
        finalUrl = deob.url;
        ciphered = Boolean(deob.ciphered);
        nTransformed = Boolean(deob.nTransformed);
        if (typeof deob.sts === 'number') resolvedSts = deob.sts;
        if (deob.playerHash) resolvedHash = deob.playerHash;
      } else if (!finalUrl) {
        errors.push(`${cfg.name}: signatureCipher requires YouTubeCipher plugin`);
        continue;
      }

      if (isStreamUrlExpired(finalUrl, undefined, 60_000)) {
        errors.push(`${cfg.name}: resolved stream URL already expired`);
        continue;
      }

      const withPot = appendPoToken(finalUrl, streamingDataPoToken);
      const streamHeaders: Record<string, string> = {
        Origin: cfg.origin,
        Referer: cfg.referer,
      };

      return {
        stream: {
          url: withPot.url,
          userAgent: cfg.ua,
          headers: streamHeaders,
          bitrateLabel: picked.bitrateLabel,
          mimeType: picked.mimeType,
          itag: picked.itag,
          resolver: cfg.name,
          expiresAt: extractStreamExpireMs(withPot.url),
          poTokenApplied: withPot.applied,
          poTokenError,
          ciphered,
          nTransformed,
          sts: resolvedSts,
          playerHash: resolvedHash,
          loudnessDb: extractLoudnessDb(json),
        },
        errors,
      };
    } catch (err) {
      errors.push(`${cfg.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { stream: null, errors };
}

function parsePipedInstances(customList?: string): string[] {
  const custom = (customList || '')
    .split(/[\n,]+/)
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => /^https?:\/\//i.test(s) && !s.includes('pipedapi.kavin.rocks'));
  return Array.from(new Set([...custom, ...DEFAULT_PIPED_INSTANCES]));
}

async function fetchJsonTimeout(url: string, timeoutMs = 7000): Promise<unknown> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    return JSON.parse(text);
  } finally {
    window.clearTimeout(timer);
  }
}

async function nativePipedStreamsFallback(
  videoId: string,
  customInstances?: string,
  preferContainer: YouTubeContainerPreference = 'auto',
): Promise<ResolvedYouTubeStream | null> {
  const instances = parsePipedInstances(customInstances);

  for (const base of instances) {
    try {
      const res = await withTimeout(
        CapacitorHttp.get({
          url: `${base}/streams/${encodeURIComponent(videoId)}`,
          headers: { 'User-Agent': WEB_USER_AGENT, Accept: 'application/json' },
          connectTimeout: 5500,
          readTimeout: 5500,
        }),
        6500,
        `Piped (${base})`,
      );
      if (res.status < 200 || res.status >= 300) continue;
      const data = parseJsonSafe<{ audioStreams?: AudioFormat[] }>(res.data);
      const picked = pickBestAudioFormat(
        (data?.audioStreams || []).filter((f) => Boolean(f.url)),
        preferContainer,
      );
      if (picked?.url && !isStreamUrlExpired(picked.url, undefined, 60_000)) {
        const host = (() => {
          try {
            return new URL(base).hostname;
          } catch {
            return base;
          }
        })();
        return {
          url: picked.url,
          userAgent: WEB_USER_AGENT,
          bitrateLabel: picked.bitrateLabel,
          mimeType: picked.mimeType,
          itag: picked.itag,
          resolver: `Piped fallback · ${host}`,
          expiresAt: extractStreamExpireMs(picked.url),
          poTokenApplied: false,
        };
      }
    } catch {
      continue;
    }
  }
  return null;
}

export async function searchYouTube(
  query: string,
  options: { customInstances?: string; limit?: number } = {},
): Promise<Track[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const limit = options.limit || 15;

  // 1) Native Android: Direct phone-IP InnerTube POST
  if (Capacitor.isNativePlatform()) {
    try {
      const nativeTracks = await nativeInnerTubeSearch(trimmed, limit);
      if (nativeTracks.length > 0) return nativeTracks;
    } catch {
      // fall through to Piped last-resort search
    }

    const instances = parsePipedInstances(options.customInstances);
    for (const base of instances) {
      try {
        const res = await CapacitorHttp.get({
          url: `${base}/search?q=${encodeURIComponent(trimmed)}&filter=music_songs`,
          headers: { Accept: 'application/json' },
          connectTimeout: 5500,
          readTimeout: 5500,
        });
        if (res.status < 200 || res.status >= 300) continue;
        const data = parseJsonSafe<{ items?: PipedSearchItem[] }>(res.data);
        if (Array.isArray(data?.items) && data.items.length > 0) {
          return mapPipedSearchItems(data.items, limit);
        }
      } catch {
        continue;
      }
    }
    return [];
  }

  // 2) Web preview: built-in /api/yt proxy
  const instances = parsePipedInstances(options.customInstances);
  try {
    const customBase = instances[0] || '';
    const data = (await fetchJsonTimeout(
      `/api/yt?action=search&q=${encodeURIComponent(trimmed)}${
        customBase ? `&base=${encodeURIComponent(customBase)}` : ''
      }`,
      8500,
    )) as { items?: PipedSearchItem[] };
    if (Array.isArray(data?.items)) {
      return mapPipedSearchItems(data.items, limit);
    }
  } catch {
    // ignore
  }
  return [];
}

type AuthenticatedYtmPostFn = (
  endpointPath: string,
  payload: Record<string, unknown>,
  timeoutMs?: number,
) => Promise<Record<string, unknown> | null>;

type AuthenticatedRadioFn = (videoId: string, limit: number) => Promise<Track[]>;

interface AuthenticatedYtmBridge {
  postJson: AuthenticatedYtmPostFn;
  fetchRadio: AuthenticatedRadioFn;
}

function getYtmBridge(): AuthenticatedYtmBridge | null {
  try {
    const g = globalThis as { __auralisYtmBridge?: AuthenticatedYtmBridge };
    return g.__auralisYtmBridge || null;
  } catch {
    return null;
  }
}

export function registerAuthenticatedYtmBridge(bridge: AuthenticatedYtmBridge): void {
  try {
    const g = globalThis as { __auralisYtmBridge?: AuthenticatedYtmBridge };
    g.__auralisYtmBridge = bridge;
  } catch {
    // ignore
  }
}

/**
 * Fetches YouTube Music's real algorithmic Up Next / Radio queue using
 * InnerTube `WEB_REMIX` `/youtubei/v1/next` with `playlistId: "RDAMVM" + videoId`.
 * Automatically uses the authenticated YouTube Music session when connected.
 */
export async function fetchYouTubeMusicRadio(
  videoId: string,
  limit = 25,
): Promise<Track[]> {
  const cleanId = (videoId || '').trim();
  if (!cleanId) return [];

  const bridge = getYtmBridge();
  if (bridge?.fetchRadio) {
    try {
      const authed = await bridge.fetchRadio(cleanId, limit);
      if (authed && authed.length > 0) {
        return authed;
      }
    } catch {
      // fall through to anonymous RDAMVM
    }
  }

  const body = {
    context: {
      client: {
        clientName: 'WEB_REMIX',
        clientVersion: '1.20250120.01.00',
        hl: 'en',
        gl: 'IN',
      },
    },
    videoId: cleanId,
    playlistId: `RDAMVM${cleanId}`,
    isAudioOnly: true,
    enablePersistentPlaylistPanel: true,
  };

  const headers = {
    'Content-Type': 'application/json',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Origin: 'https://music.youtube.com',
    Referer: 'https://music.youtube.com/',
  };

  let data: unknown = null;
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await CapacitorHttp.post({
        url: 'https://music.youtube.com/youtubei/v1/next?prettyPrint=false',
        headers,
        data: body,
        connectTimeout: 8000,
        readTimeout: 8000,
      });
      if (res.status >= 200 && res.status < 300) {
        data = parseJsonSafe<unknown>(res.data);
      }
    } catch {
      return [];
    }
  } else {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch('https://music.youtube.com/youtubei/v1/next?prettyPrint=false', {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (res.ok) data = await res.json();
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      return [];
    }
  }

  if (!data || typeof data !== 'object') return [];

  const tracks: Track[] = [];
  const seen = new Set<string>([cleanId]);

  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object' || tracks.length >= limit) return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.playlistPanelVideoRenderer && typeof obj.playlistPanelVideoRenderer === 'object') {
      const r = obj.playlistPanelVideoRenderer as Record<string, unknown>;
      const vid = typeof r.videoId === 'string' ? r.videoId : '';
      if (vid && !seen.has(vid)) {
        seen.add(vid);
        const titleObj = r.title as { runs?: Array<{ text?: string }>; simpleText?: string } | undefined;
        const title = decodeHtmlEntities(
          titleObj?.runs?.map((x) => x.text || '').join('') || titleObj?.simpleText || '',
        );
        const bylineObj = r.shortBylineText as { runs?: Array<{ text?: string }> } | undefined;
        const longByline = r.longBylineText as { runs?: Array<{ text?: string }> } | undefined;
        const rawArtist =
          bylineObj?.runs?.[0]?.text || longByline?.runs?.[0]?.text || 'YouTube Music';
        const artist = decodeHtmlEntities(rawArtist).replace(/\s*-\s*Topic$/i, '');
        const lenObj = r.lengthText as { simpleText?: string; runs?: Array<{ text?: string }> } | undefined;
        const durationSec = parseDurationText(
          lenObj?.simpleText || lenObj?.runs?.[0]?.text,
        );
        const thumbObj = r.thumbnail as { thumbnails?: Array<{ url?: string }> } | undefined;
        const thumbs = thumbObj?.thumbnails || [];
        const rawThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url || '' : '';
        const thumb = rawThumb.startsWith('//') ? `https:${rawThumb}` : rawThumb;

        if (title) {
          tracks.push({
            id: `yt_${vid}`,
            source: 'youtube',
            videoId: vid,
            title,
            artist,
            album: 'YouTube Music',
            durationSec,
            artworkUrl: thumb || makeFallbackArtwork(title, tracks.length),
            originalArtworkUrl: thumb || undefined,
            streamUrl: '',
            qualityLabel: 'YT',
            sourceDetail: 'YouTube · Audio',
          });
        }
      }
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };

  walk(data);
  return filterAndRankTracks(tracks);
}

function mapPipedSearchItems(items: PipedSearchItem[], limit: number): Track[] {
  const tracks: Track[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.type && item.type !== 'stream') continue;
    const videoId = extractVideoId(item.url);
    if (!videoId || seen.has(videoId)) continue;
    const title = decodeHtmlEntities(item.title);
    if (!title) continue;
    seen.add(videoId);

    const artist = decodeHtmlEntities(item.uploaderName || 'YouTube').replace(/\s*-\s*Topic$/i, '');
    const artworkUrl =
      item.thumbnail && item.thumbnail.startsWith('http')
        ? item.thumbnail
        : makeFallbackArtwork(title, tracks.length);

    tracks.push({
      id: `yt_${videoId}`,
      source: 'youtube',
      videoId,
      title,
      artist,
      album: 'YouTube',
      durationSec: typeof item.duration === 'number' && item.duration > 0 ? item.duration : 0,
      artworkUrl,
      originalArtworkUrl: item.thumbnail,
      streamUrl: '',
      qualityLabel: 'YT',
      sourceDetail: 'YouTube · Audio',
    });

    if (tracks.length >= limit) break;
  }
  return tracks;
}

/**
 * Extracts total byte length from a googlevideo.com URL's `clen` query parameter if present.
 */
export function extractContentLengthFromUrl(streamUrl?: string): number | null {
  if (!streamUrl) return null;
  try {
    const parsed = new URL(streamUrl);
    const clen = parsed.searchParams.get('clen');
    if (clen && /^\d+$/.test(clen)) {
      const n = Number(clen);
      return Number.isFinite(n) && n > 0 ? n : null;
    }
  } catch {
    const match = streamUrl.match(/[?&]clen=(\d+)/);
    if (match?.[1]) {
      const n = Number(match[1]);
      return Number.isFinite(n) && n > 0 ? n : null;
    }
  }
  return null;
}

/**
 * Multi-client native stream resolver (`VISIONOS` -> `IOS` -> `WEB_REMIX` + `zemer-cipher`).
 * - Caches the healthy client in memory (`workingStreamClient`) for instant subsequent starts.
 * - On first track of a session (or forceDeepProbe), verifies `Range: bytes=1572864-1573887` (1.5 MiB).
 * - On HTTP 403 at 1.5 MiB, marks the client degraded for 30 min, clears paired visitorData/poToken,
 *   and seamlessly falls through to the next client.
 */
async function resolveMultiClientNativeStream(
  videoId: string,
  options: {
    customInstances?: string;
    skipResolvers?: string[];
    forceRefreshPoToken?: boolean;
    forceRefreshConfig?: boolean;
    preferContainer?: YouTubeContainerPreference;
    forceDeepProbe?: boolean;
  } = {},
): Promise<{
  stream: ResolvedYouTubeStream | null;
  errors: string[];
  rangeStart?: { status?: number; label: string };
  rangeMid?: { status?: number; label: string };
}> {
  const prefer = options.preferContainer || 'auto';
  const skip = options.skipResolvers || [];
  const errors: string[] = [];

  // Put last healthy client first if not skipped or degraded, then canonical order
  const orderedClients: StreamClientId[] = [];
  if (workingStreamClient && !isClientDegraded(workingStreamClient)) {
    orderedClients.push(workingStreamClient);
  }
  for (const id of STREAM_CLIENT_ORDER) {
    if (!orderedClients.includes(id)) orderedClients.push(id);
  }

  const shouldProbeDeep = Boolean(options.forceDeepProbe) || !sessionDeepProbePassed;

  for (const clientId of orderedClients) {
    if (shouldSkipClient(skip, clientId)) continue;
    if (isClientDegraded(clientId)) continue;

    let candidate: ResolvedYouTubeStream | null = null;
    if (clientId === 'VISIONOS') {
      const res = await resolveViaVisionOS(videoId, prefer, Boolean(options.forceRefreshPoToken));
      if (res.stream) candidate = res.stream;
      else if (res.error) errors.push(res.error);
      if (res.status === 403) {
        markClientDegraded('VISIONOS');
      }
    } else if (clientId === 'IOS') {
      const res = await resolveViaIOS(videoId, prefer, Boolean(options.forceRefreshPoToken));
      if (res.stream) candidate = res.stream;
      else if (res.error) errors.push(res.error);
      if (res.status === 403) {
        markClientDegraded('IOS');
      }
    } else {
      const attempt = await nativeWebCipherStreams(videoId, {
        ...options,
        preferContainer: prefer,
      });
      if (attempt.stream) candidate = attempt.stream;
      errors.push(...attempt.errors);
    }

    if (!candidate) continue;

    if (shouldProbeDeep) {
      const [rangeStart, rangeMid] = await Promise.all([
        probeRange(
          candidate.url,
          candidate.userAgent,
          candidate.headers,
          'bytes=0-1023',
          candidate.mimeType,
        ),
        probeRange(
          candidate.url,
          candidate.userAgent,
          candidate.headers,
          DEEP_PROBE_RANGE,
          candidate.mimeType,
        ),
      ]);

      if (rangeMid.status === 403 || rangeStart.status === 403) {
        errors.push(`${candidate.resolver}: 403 at ${rangeMid.status === 403 ? '1.5 MiB' : '0-1 KiB'} probe`);
        markClientDegraded(clientId);
        // Clear paired visitorData + poToken together when any 403 hits
        if (clientId === 'VISIONOS') {
          cachedVisionOsVisitor = null;
        } else if (clientId === 'IOS') {
          cachedIosVisitor = null;
        } else {
          cachedVisitorData = '';
          if (isPluginAvailable('YouTubeCipher')) {
            await YouTubeCipher.onStreamRejected().catch(() => {});
          }
        }
        continue;
      }

      if (rangeMid.status === 200 || rangeMid.status === 206) {
        sessionDeepProbePassed = true;
        workingStreamClient = clientId;
      }
      return { stream: candidate, errors, rangeStart, rangeMid };
    }

    workingStreamClient = clientId;
    return { stream: candidate, errors };
  }

  return { stream: null, errors };
}

/**
 * Resolves a fresh YouTube audio stream URL.
 * On Android native: cascades `VISIONOS` -> `IOS` -> `WEB_REMIX` (+ `WEB` w/ `zemer-cipher` PO token)
 * and deep-probes `Range: bytes=1572864-1573887` on the first track of a session.
 * For `preferContainer === 'mp4'` (downloads / Save to Phone), NEVER falls back to Piped.
 */
export async function resolveYouTubeStream(
  videoId: string,
  options: {
    customInstances?: string;
    skipResolvers?: string[];
    forceRefreshPoToken?: boolean;
    forceRefreshConfig?: boolean;
    preferContainer?: YouTubeContainerPreference;
    bypassCache?: boolean;
  } = {},
): Promise<ResolvedYouTubeStream | null> {
  if (!videoId) return null;

  const prefer = options.preferContainer || 'auto';
  const cacheKey = `${videoId}::${prefer}`;
  const forceFresh =
    Boolean(options.bypassCache) ||
    Boolean(options.forceRefreshPoToken) ||
    Boolean(options.forceRefreshConfig) ||
    Boolean(options.skipResolvers?.length);

  // Evict any stuck in-flight promises older than 12s
  pruneStaleInFlight();

  // Reuse cached stream if fresh (< 3h old and > 10 min left before expire=)
  if (!forceFresh) {
    const cached = resolvedStreamCache.get(cacheKey);
    if (cached) {
      const ageMs = Date.now() - cached.cachedAt;
      if (
        cached.stream?.url &&
        ageMs < STREAM_CACHE_MAX_AGE_MS &&
        !isStreamUrlExpired(cached.stream.url, cached.stream.expiresAt, STREAM_EXPIRY_BUFFER_MS)
      ) {
        return cached.stream;
      }
      resolvedStreamCache.delete(cacheKey);
    }

    const existing = inFlightResolves.get(cacheKey);
    if (existing && Date.now() - existing.startedAt < IN_FLIGHT_STALE_MS) {
      return existing.promise;
    }
  }

  const runResolve = async (): Promise<ResolvedYouTubeStream | null> => {
    // 1) Native Android: multi-client cascade VISIONOS -> IOS -> WEB_REMIX (+ WEB)
    if (Capacitor.isNativePlatform()) {
      const firstAttempt = await resolveMultiClientNativeStream(videoId, {
        ...options,
        preferContainer: prefer,
      });
      if (firstAttempt.stream?.url) return firstAttempt.stream;

      // All clients failed — automatically reset stale in-memory session state and run 1 clean retry
      recordYouTubeDiagEvent(
        `All YT clients failed for ${videoId} (${firstAttempt.errors.slice(0, 2).join('; ') || 'empty'}) — resetting session & retrying once`,
      );
      await resetYouTubeSessionState({
        videoId,
        clearAllUrls: false,
        refreshVisitor: true,
        reason: 'all clients failed',
      });

      const retryAttempt = await resolveMultiClientNativeStream(videoId, {
        customInstances: options.customInstances,
        preferContainer: prefer,
        forceRefreshPoToken: true,
        forceRefreshConfig: true,
        skipResolvers: [],
      });
      if (retryAttempt.stream?.url) {
        recordYouTubeDiagEvent(`Recovered ${videoId} on fresh-session retry (${retryAttempt.stream.resolver})`);
        return retryAttempt.stream;
      }

      // Never fall back to Piped for mp4 downloads (they always 403 at 1 MiB)
      if (prefer === 'mp4') return null;
      return nativePipedStreamsFallback(videoId, options.customInstances, prefer);
    }

    // 2) Web preview: /api/yt proxy (untouched)
    const instances = parsePipedInstances(options.customInstances);
    try {
      const customBase = instances[0] || '';
      const data = (await fetchJsonTimeout(
        `/api/yt?action=streams&id=${encodeURIComponent(videoId)}${
          customBase ? `&base=${encodeURIComponent(customBase)}` : ''
        }`,
        9000,
      )) as { audioStreams?: AudioFormat[]; userAgent?: string; provider?: string };
      const picked = pickBestAudioFormat(
        (data.audioStreams || []).filter((f) => Boolean(f.url)),
        prefer,
      );
      if (!picked?.url) return null;
      return {
        url: picked.url,
        userAgent: data.userAgent || WEB_USER_AGENT,
        bitrateLabel: picked.bitrateLabel,
        mimeType: picked.mimeType,
        itag: picked.itag,
        resolver: data.provider || 'Web Proxy · InnerTube',
        expiresAt: extractStreamExpireMs(picked.url),
      };
    } catch {
      return null;
    }
  };

  const promise = runResolve()
    .then((result) => {
      // NEVER cache failed, empty, or already-expiring stream resolutions
      if (result?.url && !isStreamUrlExpired(result.url, result.expiresAt, 60_000)) {
        resolvedStreamCache.set(cacheKey, { stream: result, cachedAt: Date.now() });
      } else {
        resolvedStreamCache.delete(cacheKey);
      }
      return result;
    })
    .finally(() => {
      const cur = inFlightResolves.get(cacheKey);
      if (cur?.promise === promise) {
        inFlightResolves.delete(cacheKey);
      }
    });

  if (!forceFresh) {
    inFlightResolves.set(cacheKey, { promise, startedAt: Date.now() });
  }
  return promise;
}

export interface YouTubeDiagnosticResult {
  ok: boolean;
  nativeAudioAvailable: boolean;
  cipherAvailable: boolean;
  cipherStatus?: YouTubeCipherStatus;
  sampleTitle?: string;
  videoId?: string;
  resolver?: string;
  mimeType?: string;
  itag?: number;
  bitrateLabel?: string;
  poTokenApplied?: boolean;
  poTokenError?: string;
  ciphered?: boolean;
  nTransformed?: boolean;
  sts?: number;
  playerHash?: string;
  rangeStartStatus?: number;
  rangeStartLabel?: string;
  rangeMidStatus?: number;
  rangeMidLabel?: string;
  expiresInMin?: number;
  error?: string;
}

async function probeRange(
  url: string,
  userAgent: string,
  extraHeaders: Record<string, string> | undefined,
  rangeHeader: string,
  fallbackMime: string,
): Promise<{ status?: number; label: string }> {
  if (Capacitor.isNativePlatform()) {
    try {
      const probe = await withTimeout(
        CapacitorHttp.get({
          url,
          headers: {
            'User-Agent': userAgent,
            ...(extraHeaders || {}),
            Range: rangeHeader,
          },
          responseType: 'text',
          connectTimeout: 7000,
          readTimeout: 7000,
        }),
        7500,
        `Range probe (${rangeHeader})`,
      );
      const ct =
        probe.headers?.['content-type'] || probe.headers?.['Content-Type'] || fallbackMime;
      return {
        status: probe.status,
        label:
          probe.status === 200 || probe.status === 206
            ? `HTTP ${probe.status} OK (${ct})`
            : `HTTP ${probe.status} (${probe.status === 403 ? 'Forbidden' : ct})`,
      };
    } catch (err) {
      return {
        label: `Probe error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 7000);
    const probe = await fetch(url, {
      headers: { Range: rangeHeader },
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    return {
      status: probe.status,
      label: `HTTP ${probe.status} (${probe.headers.get('content-type') || fallbackMime})`,
    };
  } catch (err) {
    return {
      label: `Browser CORS blocked (${err instanceof Error ? err.message : 'CORS'}) — ExoPlayer bypasses this on Android`,
    };
  }
}

/**
 * Full diagnostic:
 * 1. Checks NativeAudio (ExoPlayer) & YouTubeCipher (zemer-cipher) plugin availability/status
 * 2. Searches a sample YouTube track
 * 3. Resolves via WEB_REMIX -> WEB with BotGuard PO token + cipher + n-transform
 * 4. Runs TWO CDN Range checks with exact playback headers:
 *    - bytes=0-1024 (start)
 *    - bytes=1500000-1501024 (past the 1 MiB cutoff trap)
 */
export async function runYouTubeDiagnostic(
  customInstances?: string,
): Promise<YouTubeDiagnosticResult> {
  const nativeAudioAvailable = isPluginAvailable('NativeAudio');
  const cipherAvailable = isPluginAvailable('YouTubeCipher');
  let cipherStatus: YouTubeCipherStatus | undefined;

  if (cipherAvailable) {
    try {
      cipherStatus = await YouTubeCipher.getStatus();
    } catch {
      // leave undefined
    }
  }

  try {
    const results = await searchYouTube('Arijit Singh Tum Hi Ho audio', {
      customInstances,
      limit: 3,
    });
    const sample = results[0];
    if (!sample || !sample.videoId) {
      return {
        ok: false,
        nativeAudioAvailable,
        cipherAvailable,
        cipherStatus,
        error: 'YouTube search returned 0 results',
      };
    }

    let resolved: ResolvedYouTubeStream | null = null;
    let resolveErrors: string[] = [];
    let probedStart: { status?: number; label: string } | undefined;
    let probedMid: { status?: number; label: string } | undefined;

    if (Capacitor.isNativePlatform()) {
      const attempt = await resolveMultiClientNativeStream(sample.videoId, {
        customInstances,
        forceDeepProbe: true,
      });
      resolved = attempt.stream;
      resolveErrors = attempt.errors;
      probedStart = attempt.rangeStart;
      probedMid = attempt.rangeMid;
      if (!resolved) {
        resolved = await nativePipedStreamsFallback(sample.videoId, customInstances);
      }
    } else {
      resolved = await resolveYouTubeStream(sample.videoId, { customInstances });
    }

    if (!resolved || !resolved.url) {
      return {
        ok: false,
        nativeAudioAvailable,
        cipherAvailable,
        cipherStatus,
        sampleTitle: `${sample.title} — ${sample.artist}`,
        videoId: sample.videoId,
        error:
          resolveErrors.length > 0
            ? resolveErrors.join(' | ')
            : 'Could not resolve any playable audio stream',
      };
    }

    if (cipherAvailable) {
      try {
        cipherStatus = await YouTubeCipher.getStatus();
      } catch {
        // ignore
      }
    }

    const expiresInMin = resolved.expiresAt
      ? Math.max(0, Math.round((resolved.expiresAt - Date.now()) / 60000))
      : undefined;

    const [rangeStart, rangeMid] =
      probedStart && probedMid
        ? [probedStart, probedMid]
        : await Promise.all([
            probeRange(
              resolved.url,
              resolved.userAgent,
              resolved.headers,
              'bytes=0-1023',
              resolved.mimeType,
            ),
            probeRange(
              resolved.url,
              resolved.userAgent,
              resolved.headers,
              DEEP_PROBE_RANGE,
              resolved.mimeType,
            ),
          ]);

    const startOk =
      rangeStart.status === 200 ||
      rangeStart.status === 206 ||
      (!Capacitor.isNativePlatform() && rangeStart.status === undefined);
    const midOk =
      rangeMid.status === 200 ||
      rangeMid.status === 206 ||
      (!Capacitor.isNativePlatform() && rangeMid.status === undefined);

    return {
      ok: Boolean(startOk && midOk),
      nativeAudioAvailable,
      cipherAvailable,
      cipherStatus,
      sampleTitle: `${sample.title} — ${sample.artist}`,
      videoId: sample.videoId,
      resolver: resolved.resolver,
      mimeType: resolved.mimeType,
      itag: resolved.itag,
      bitrateLabel: resolved.bitrateLabel,
      poTokenApplied: resolved.poTokenApplied,
      poTokenError: resolved.poTokenError,
      ciphered: resolved.ciphered,
      nTransformed: resolved.nTransformed,
      sts: resolved.sts,
      playerHash: resolved.playerHash,
      rangeStartStatus: rangeStart.status,
      rangeStartLabel: rangeStart.label,
      rangeMidStatus: rangeMid.status,
      rangeMidLabel: rangeMid.label,
      expiresInMin,
    };
  } catch (err) {
    return {
      ok: false,
      nativeAudioAvailable,
      cipherAvailable,
      cipherStatus,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/* ============================================================================
 * YouTube Music (`WEB_REMIX`) Category Search + Artist/Album/Playlist Browse
 * ============================================================================ */

const YTM_SEARCH_URL = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false';
const YTM_BROWSE_URL = 'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false';
const YT_WEB_BROWSE_URL = 'https://www.youtube.com/youtubei/v1/browse?prettyPrint=false';

const YTM_WEB_REMIX_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'User-Agent': WEB_USER_AGENT,
  'Accept-Language': 'en-IN,en;q=0.9',
  Origin: 'https://music.youtube.com',
  Referer: 'https://music.youtube.com/',
  'X-YouTube-Client-Name': '67',
  'X-YouTube-Client-Version': '1.20250210.01.00',
};

const YTM_FILTER_PARAMS_FALLBACK: Record<Exclude<SearchCategory, 'all'>, string> = {
  songs: 'EgWKAQIIAWoKEAkQBRAKEAMQBA==',
  videos: 'EgWKAQIQAWoKEAkQBRAKEAMQBA==',
  albums: 'EgWKAQIYAWoKEAkQBRAKEAMQBA==',
  artists: 'EgWKAQIgAWoKEAkQBRAKEAMQBA==',
  playlists: 'EgeKAQQoAEABagoQAxAEEAkQChAF',
};

function ytmContext() {
  return {
    client: {
      clientName: 'WEB_REMIX',
      clientVersion: '1.20250210.01.00',
      hl: 'en',
      gl: 'IN',
      ...(cachedVisitorData ? { visitorData: cachedVisitorData } : {}),
    },
  };
}

async function ytmPostJson(
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = YTM_WEB_REMIX_HEADERS,
  timeoutMs = 9500,
): Promise<Record<string, unknown>> {
  const bridge = getYtmBridge();
  if (
    bridge?.postJson &&
    (url.includes('/youtubei/v1/search') || url.includes('/youtubei/v1/music/get_search_suggestions'))
  ) {
    try {
      const endpointPath = url.includes('get_search_suggestions')
        ? 'music/get_search_suggestions'
        : 'search';
      const { context: _ignoredCtx, ...restPayload } = body;
      const authed = await bridge.postJson(endpointPath, restPayload, timeoutMs);
      if (authed && Object.keys(authed).length > 0) {
        return authed;
      }
    } catch {
      // fall through to anonymous
    }
  }

  const withFreshVisitor = (srcBody: Record<string, unknown>) => {
    const ctx = srcBody.context as { client?: Record<string, unknown> } | undefined;
    if (!ctx?.client) return srcBody;
    const nextClient = { ...ctx.client };
    if (cachedVisitorData) nextClient.visitorData = cachedVisitorData;
    else delete nextClient.visitorData;
    return { ...srcBody, context: { ...ctx, client: nextClient } };
  };

  if (Capacitor.isNativePlatform()) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const hdrs: Record<string, string> = { ...headers };
      if (cachedVisitorData) hdrs['X-Goog-Visitor-Id'] = cachedVisitorData;
      else delete hdrs['X-Goog-Visitor-Id'];

      const res = await CapacitorHttp.post({
        url,
        headers: hdrs,
        data: withFreshVisitor(body),
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
      });

      if (res.status === 400 || res.status === 403) {
        if (attempt === 0) {
          cachedVisitorData = '';
          await ensureVisitorData(true).catch(() => '');
          continue;
        }
        throw new Error(`YouTube Music returned HTTP ${res.status}`);
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`YouTube Music returned HTTP ${res.status}`);
      }
      const parsed = parseJsonSafe<Record<string, unknown>>(res.data) || {};
      const rc = parsed?.responseContext as { visitorData?: string } | undefined;
      if (rc?.visitorData) cachedVisitorData = rc.visitorData;

      const isEmpty = Object.keys(parsed).length === 0 || (!parsed.contents && !parsed.header && !parsed.onResponseReceivedActions && !parsed.continuationContents && !parsed.playerOverlays);
      if (isEmpty && attempt === 0) {
        cachedVisitorData = '';
        await ensureVisitorData(true).catch(() => '');
        continue;
      }
      return parsed;
    }
    return {};
  }

  const hdrs = {
    ...headers,
    ...(cachedVisitorData ? { 'X-Goog-Visitor-Id': cachedVisitorData } : {}),
  };
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`YouTube Music returned HTTP ${res.status}`);
    const parsed = (await res.json()) as Record<string, unknown>;
    const rc = parsed?.responseContext as { visitorData?: string } | undefined;
    if (rc?.visitorData) cachedVisitorData = rc.visitorData;
    return parsed || {};
  } finally {
    window.clearTimeout(timer);
  }
}

type YtmRun = {
  text?: string;
  navigationEndpoint?: {
    watchEndpoint?: { videoId?: string; playlistId?: string };
    browseEndpoint?: {
      browseId?: string;
      browseEndpointContextSupportedConfigs?: {
        browseEndpointContextMusicConfig?: { pageType?: string };
      };
    };
  };
};

type YtmTextObj = { runs?: YtmRun[]; simpleText?: string };

function ytmRunsText(obj: unknown): string {
  const t = obj as YtmTextObj | undefined;
  if (!t) return '';
  if (Array.isArray(t.runs)) {
    return decodeHtmlEntities(t.runs.map((r) => r.text || '').join(''));
  }
  return decodeHtmlEntities(t.simpleText || '');
}

function pickBestThumb(container: unknown, upgrade = true): string {
  if (!container || typeof container !== 'object') return '';
  const obj = container as {
    musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> } };
    croppedSquareThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> } };
    thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> };
    thumbnails?: Array<{ url?: string; width?: number }>;
  };
  const list =
    obj.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    obj.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
    obj.thumbnail?.thumbnails ||
    obj.thumbnails ||
    [];
  if (!Array.isArray(list) || list.length === 0) return '';
  const best = [...list].sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url || list[list.length - 1]?.url || '';
  if (!best) return '';
  let url = best.startsWith('//') ? `https:${best}` : best;
  if (upgrade && url.includes('googleusercontent.com') && /=w\d+-h\d+/.test(url)) {
    url = url.replace(/=w\d+-h\d+[^&]*/, '=w544-h544-l90-rj');
  }
  return url;
}

function getBrowseMeta(nav: unknown): { browseId: string; pageType: string } {
  const ep = (nav as { browseEndpoint?: { browseId?: string; browseEndpointContextSupportedConfigs?: { browseEndpointContextMusicConfig?: { pageType?: string } } } } | undefined)
    ?.browseEndpoint;
  return {
    browseId: ep?.browseId || '',
    pageType: ep?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '',
  };
}

function extractChipParams(data: Record<string, unknown>): Partial<Record<Exclude<SearchCategory, 'all'>, string>> {
  const chips: Partial<Record<Exclude<SearchCategory, 'all'>, string>> = {};
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.chipCloudRenderer && typeof obj.chipCloudRenderer === 'object') {
      const list = (obj.chipCloudRenderer as { chips?: unknown[] }).chips;
      if (Array.isArray(list)) {
        for (const item of list) {
          const r = (item as { chipCloudChipRenderer?: Record<string, unknown> })?.chipCloudChipRenderer;
          if (!r) continue;
          const label = ytmRunsText(r.text).toLowerCase().trim();
          const params = (
            r.navigationEndpoint as { searchEndpoint?: { params?: string } } | undefined
          )?.searchEndpoint?.params;
          if (!params) continue;
          if (label === 'songs' || label === 'song') chips.songs = params;
          else if (label === 'videos' || label === 'video') chips.videos = params;
          else if (label === 'albums' || label === 'album') chips.albums = params;
          else if (label === 'artists' || label === 'artist') chips.artists = params;
          else if (label.includes('playlist')) chips.playlists = params;
        }
      }
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
  return chips;
}

function splitSubtitleParts(raw: string): string[] {
  return raw
    .split(/\s*[•·]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractDurationFromParts(parts: string[]): number {
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(parts[i])) {
      return parseDurationText(parts[i]);
    }
  }
  return 0;
}

function cleanArtistFromSubtitle(parts: string[], fallback = 'YouTube Music'): string {
  const skip = /^(song|video|single|ep|album|playlist|artist|podcast|episode|\d{4}|\d+[\d.,]*\s*(views|plays|songs|tracks|listeners|subscribers)|.*:\d{2})$/i;
  for (const part of parts) {
    if (!skip.test(part)) {
      return part.replace(/\s*-\s*Topic$/i, '').trim();
    }
  }
  return fallback;
}

function parseResponsiveListItem(
  r: Record<string, unknown>,
  hintKind?: 'song' | 'video' | 'artist' | 'album' | 'playlist',
  idx = 0,
):
  | { kind: 'song' | 'video'; track: Track }
  | { kind: 'artist'; artist: CatalogArtist }
  | { kind: 'album'; album: CatalogAlbum }
  | { kind: 'playlist'; playlist: CatalogPlaylist }
  | null {
  const flexCols = Array.isArray(r.flexColumns)
    ? (r.flexColumns as Array<{ musicResponsiveListItemFlexColumnRenderer?: { text?: YtmTextObj } }>)
    : [];
  const fixedCols = Array.isArray(r.fixedColumns)
    ? (r.fixedColumns as Array<{ musicResponsiveListItemFixedColumnRenderer?: { text?: YtmTextObj } }>)
    : [];

  const col0Text = flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text;
  const col1Text = flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text;
  const col2Text = flexCols[2]?.musicResponsiveListItemFlexColumnRenderer?.text;
  const title = ytmRunsText(col0Text);
  if (!title) return null;

  const subRaw = [ytmRunsText(col1Text), ytmRunsText(col2Text)].filter(Boolean).join(' • ');
  const parts = splitSubtitleParts(subRaw);
  const fixedDurationText = fixedCols[0]?.musicResponsiveListItemFixedColumnRenderer?.text;
  const fixedDuration = parseDurationText(ytmRunsText(fixedDurationText));
  const durationSec = fixedDuration || extractDurationFromParts(parts);

  const thumb = pickBestThumb(r.thumbnail);
  const nav = r.navigationEndpoint as Record<string, unknown> | undefined;
  const { browseId: navBrowseId, pageType } = getBrowseMeta(nav);

  const playlistItemVid = (r.playlistItemData as { videoId?: string } | undefined)?.videoId;
  const overlayVid = (
    r.overlay as {
      musicItemThumbnailOverlayRenderer?: {
        content?: {
          musicPlayButtonRenderer?: {
            playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
          };
        };
      };
    } | undefined
  )?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint
    ?.videoId;
  const col0Vid = col0Text?.runs?.find((run) => run.navigationEndpoint?.watchEndpoint?.videoId)
    ?.navigationEndpoint?.watchEndpoint?.videoId;
  const videoId = playlistItemVid || col0Vid || overlayVid || '';

  const lowerFirstPart = (parts[0] || '').toLowerCase();
  const isArtist =
    hintKind === 'artist' ||
    pageType === 'MUSIC_PAGE_TYPE_ARTIST' ||
    (navBrowseId.startsWith('UC') && !videoId) ||
    lowerFirstPart === 'artist';
  const isAlbum =
    hintKind === 'album' ||
    pageType === 'MUSIC_PAGE_TYPE_ALBUM' ||
    (navBrowseId.startsWith('MPRE') && !videoId) ||
    ['album', 'ep', 'single'].includes(lowerFirstPart);
  const isPlaylist =
    hintKind === 'playlist' ||
    pageType === 'MUSIC_PAGE_TYPE_PLAYLIST' ||
    (navBrowseId.startsWith('VL') && !videoId) ||
    lowerFirstPart === 'playlist';

  if (isArtist && navBrowseId) {
    return {
      kind: 'artist',
      artist: {
        id: `yt_artist_${navBrowseId}`,
        provider: 'youtube',
        browseId: navBrowseId,
        name: title,
        subtitle: parts.filter((p) => p.toLowerCase() !== 'artist').join(' • ') || 'Artist',
        artworkUrl: thumb || makeFallbackArtwork(title, idx),
      },
    };
  }

  if (isAlbum && navBrowseId) {
    const yearMatch = subRaw.match(/\b(19|20)\d{2}\b/);
    const artist = cleanArtistFromSubtitle(parts, 'Artist');
    return {
      kind: 'album',
      album: {
        id: `yt_album_${navBrowseId}`,
        provider: 'youtube',
        browseId: navBrowseId,
        title,
        artist,
        year: yearMatch?.[0],
        artworkUrl: thumb || makeFallbackArtwork(title, idx),
        subtitle: parts.join(' • ') || 'Album',
      },
    };
  }

  if (isPlaylist && navBrowseId) {
    const normalizedBrowse = navBrowseId.startsWith('VL') ? navBrowseId : `VL${navBrowseId}`;
    const countMatch = subRaw.match(/(\d[\d,]*)\s*(?:songs?|tracks?|videos?)/i);
    const trackCount = countMatch ? Number(countMatch[1].replace(/,/g, '')) : undefined;
    const author = cleanArtistFromSubtitle(parts, 'YouTube Music');
    return {
      kind: 'playlist',
      playlist: {
        id: `yt_playlist_${normalizedBrowse}`,
        provider: 'youtube',
        browseId: normalizedBrowse,
        title,
        author,
        trackCount,
        artworkUrl: thumb || makeFallbackArtwork(title, idx),
        subtitle: parts.join(' • ') || 'Playlist',
      },
    };
  }

  if (videoId) {
    const artist = cleanArtistFromSubtitle(parts, 'YouTube Music');
    const isVideo = hintKind === 'video' || lowerFirstPart === 'video';
    // Try extracting album run if present
    let album = isVideo ? 'YouTube Video' : 'YouTube Music';
    if (col1Text?.runs) {
      const albumRun = col1Text.runs.find((run) =>
        run.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType ===
        'MUSIC_PAGE_TYPE_ALBUM',
      );
      if (albumRun?.text) album = decodeHtmlEntities(albumRun.text);
    }
    const playsMatch = subRaw.match(/(\d[\d.,]*\s*[KMB]?\s*(?:plays?|views?))/i);
    return {
      kind: isVideo ? 'video' : 'song',
      track: {
        id: `yt_${videoId}`,
        source: 'youtube',
        videoId,
        title,
        artist,
        album,
        durationSec,
        artworkUrl: thumb || makeFallbackArtwork(title, idx),
        originalArtworkUrl: thumb || undefined,
        streamUrl: '',
        qualityLabel: 'YT',
        sourceDetail: isVideo ? 'YouTube · Video' : 'YouTube · Audio',
        playsLabel: playsMatch ? playsMatch[1].trim() : undefined,
      },
    };
  }

  return null;
}

function parseMusicCardShelfTopResult(card: Record<string, unknown>): TopResultItem | null {
  const title = ytmRunsText(card.title);
  if (!title) return null;
  const subRaw = ytmRunsText(card.subtitle);
  const parts = splitSubtitleParts(subRaw);
  const thumb = pickBestThumb(card.thumbnail);
  const titleRuns = (card.title as YtmTextObj | undefined)?.runs || [];
  const firstRunNav = titleRuns[0]?.navigationEndpoint as Record<string, unknown> | undefined;
  const watchVid = (firstRunNav?.watchEndpoint as { videoId?: string } | undefined)?.videoId ||
    (
      card.onTap as { watchEndpoint?: { videoId?: string } } | undefined
    )?.watchEndpoint?.videoId ||
    '';
  const { browseId, pageType } = getBrowseMeta(firstRunNav || card.onTap);
  const lowerFirst = (parts[0] || '').toLowerCase();

  if (pageType === 'MUSIC_PAGE_TYPE_ARTIST' || (browseId.startsWith('UC') && !watchVid)) {
    return {
      kind: 'artist',
      artist: {
        id: `yt_artist_${browseId}`,
        provider: 'youtube',
        browseId,
        name: title,
        subtitle: subRaw || 'Artist',
        artworkUrl: thumb || makeFallbackArtwork(title),
      },
      subtitle: subRaw || 'Artist',
    };
  }

  if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' || (browseId.startsWith('MPRE') && !watchVid)) {
    const yearMatch = subRaw.match(/\b(19|20)\d{2}\b/);
    return {
      kind: 'album',
      album: {
        id: `yt_album_${browseId}`,
        provider: 'youtube',
        browseId,
        title,
        artist: cleanArtistFromSubtitle(parts, 'Artist'),
        year: yearMatch?.[0],
        artworkUrl: thumb || makeFallbackArtwork(title),
        subtitle: subRaw || 'Album',
      },
      subtitle: subRaw || 'Album',
    };
  }

  if (pageType === 'MUSIC_PAGE_TYPE_PLAYLIST' || (browseId.startsWith('VL') && !watchVid)) {
    const normalizedBrowse = browseId.startsWith('VL') ? browseId : `VL${browseId}`;
    return {
      kind: 'playlist',
      playlist: {
        id: `yt_playlist_${normalizedBrowse}`,
        provider: 'youtube',
        browseId: normalizedBrowse,
        title,
        author: cleanArtistFromSubtitle(parts, 'YouTube Music'),
        artworkUrl: thumb || makeFallbackArtwork(title),
        subtitle: subRaw || 'Playlist',
      },
      subtitle: subRaw || 'Playlist',
    };
  }

  if (watchVid) {
    const isVideo = lowerFirst === 'video';
    const artist = cleanArtistFromSubtitle(parts, 'YouTube Music');
    const durationSec = extractDurationFromParts(parts);
    return {
      kind: isVideo ? 'video' : 'song',
      track: {
        id: `yt_${watchVid}`,
        source: 'youtube',
        videoId: watchVid,
        title,
        artist,
        album: isVideo ? 'YouTube Video' : 'YouTube Music',
        durationSec,
        artworkUrl: thumb || makeFallbackArtwork(title),
        originalArtworkUrl: thumb || undefined,
        streamUrl: '',
        qualityLabel: 'YT',
        sourceDetail: isVideo ? 'YouTube · Video' : 'YouTube · Audio',
      },
      subtitle: subRaw || `${isVideo ? 'Video' : 'Song'} • ${artist}`,
    };
  }

  return null;
}

function parseTwoRowItem(r: Record<string, unknown>, idx = 0): CatalogAlbum | CatalogPlaylist | null {
  const title = ytmRunsText(r.title);
  if (!title) return null;
  const subRaw = ytmRunsText(r.subtitle);
  const parts = splitSubtitleParts(subRaw);
  const thumb = pickBestThumb(r.thumbnailRenderer || r.thumbnail);
  const { browseId, pageType } = getBrowseMeta(r.navigationEndpoint);
  if (!browseId) return null;

  if (
    pageType === 'MUSIC_PAGE_TYPE_PLAYLIST' ||
    browseId.startsWith('VL') ||
    browseId.startsWith('PL') ||
    browseId.startsWith('RDCLAK')
  ) {
    const normalizedBrowse = browseId.startsWith('VL') ? browseId : `VL${browseId}`;
    const countMatch = subRaw.match(/(\d[\d,]*)\s*(?:tracks?|songs?|videos?)/i);
    const trackCount = countMatch ? Number(countMatch[1].replace(/,/g, '')) : undefined;
    return {
      id: `yt_playlist_${normalizedBrowse}`,
      provider: 'youtube',
      browseId: normalizedBrowse,
      title,
      author: cleanArtistFromSubtitle(parts, 'YouTube Music'),
      trackCount: Number.isFinite(trackCount) ? trackCount : undefined,
      artworkUrl: thumb || makeFallbackArtwork(title, idx),
      subtitle: subRaw || 'Playlist',
    };
  }

  if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' || browseId.startsWith('MPRE') || browseId.startsWith('OLAK')) {
    const yearMatch = subRaw.match(/\b(19|20)\d{2}\b/);
    return {
      id: `yt_album_${browseId}`,
      provider: 'youtube',
      browseId,
      title,
      artist: parts.filter((p) => !/^(album|single|ep|\d{4})$/i.test(p)).join(' • ') || 'Album',
      year: yearMatch?.[0],
      artworkUrl: thumb || makeFallbackArtwork(title, idx),
      subtitle: subRaw || 'Album',
    };
  }
  return null;
}

/**
 * YouTube Music (`WEB_REMIX`) categorized search.
 * Captures `chipCloudRenderer` params from the response and uses standard fallbacks.
 */
export async function searchYouTubeMusic(
  query: string,
  category: SearchCategory = 'all',
  options: { chipParams?: string; limit?: number; customInstances?: string } = {},
): Promise<CatalogSearchResult> {
  const trimmed = query.trim();
  const empty: CatalogSearchResult = {
    topResult: null,
    songs: [],
    videos: [],
    artists: [],
    albums: [],
    playlists: [],
    chipParams: {},
  };
  if (!trimmed) return empty;

  const limit = options.limit ?? 25;
  const params =
    category === 'all'
      ? undefined
      : options.chipParams || YTM_FILTER_PARAMS_FALLBACK[category];

  try {
    const data = await ytmPostJson(YTM_SEARCH_URL, {
      context: ytmContext(),
      query: trimmed,
      ...(params ? { params } : {}),
    });

    const chipParams = extractChipParams(data);
    let topResult: TopResultItem | null = null;
    const songs: Track[] = [];
    const videos: Track[] = [];
    const artists: CatalogArtist[] = [];
    const albums: CatalogAlbum[] = [];
    const playlists: CatalogPlaylist[] = [];
    const seen = new Set<string>();

    const hintKind =
      category === 'songs'
        ? 'song'
        : category === 'videos'
          ? 'video'
          : category === 'artists'
            ? 'artist'
            : category === 'albums'
              ? 'album'
              : category === 'playlists'
                ? 'playlist'
                : undefined;

    const pushParsed = (parsed: ReturnType<typeof parseResponsiveListItem>) => {
      if (!parsed) return;
      if (parsed.kind === 'song' && songs.length < limit) {
        if (!seen.has(parsed.track.id)) {
          seen.add(parsed.track.id);
          songs.push(parsed.track);
        }
      } else if (parsed.kind === 'video' && videos.length < limit) {
        if (!seen.has(parsed.track.id)) {
          seen.add(parsed.track.id);
          videos.push(parsed.track);
        }
      } else if (parsed.kind === 'artist' && artists.length < limit) {
        if (!seen.has(parsed.artist.id)) {
          seen.add(parsed.artist.id);
          artists.push(parsed.artist);
        }
      } else if (parsed.kind === 'album' && albums.length < limit) {
        if (!seen.has(parsed.album.id)) {
          seen.add(parsed.album.id);
          albums.push(parsed.album);
        }
      } else if (parsed.kind === 'playlist' && playlists.length < limit) {
        if (!seen.has(parsed.playlist.id)) {
          seen.add(parsed.playlist.id);
          playlists.push(parsed.playlist);
        }
      }
    };

    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const child of node) walk(child);
        return;
      }
      const obj = node as Record<string, unknown>;
      if (obj.musicCardShelfRenderer && typeof obj.musicCardShelfRenderer === 'object') {
        const card = obj.musicCardShelfRenderer as Record<string, unknown>;
        if (!topResult && category === 'all') {
          topResult = parseMusicCardShelfTopResult(card);
        }
        // Also parse nested contents inside the card shelf ("more from...")
        if (Array.isArray(card.contents)) {
          for (const sub of card.contents) {
            const mrli = (sub as { musicResponsiveListItemRenderer?: Record<string, unknown> })
              ?.musicResponsiveListItemRenderer;
            if (mrli) pushParsed(parseResponsiveListItem(mrli, hintKind, songs.length + videos.length));
          }
        }
        return;
      }
      if (obj.musicResponsiveListItemRenderer && typeof obj.musicResponsiveListItemRenderer === 'object') {
        pushParsed(
          parseResponsiveListItem(
            obj.musicResponsiveListItemRenderer as Record<string, unknown>,
            hintKind,
            songs.length + videos.length + artists.length + albums.length + playlists.length,
          ),
        );
        return;
      }
      for (const val of Object.values(obj)) {
        if (val && typeof val === 'object') walk(val);
      }
    };

    walk(data);

    // Fallback topResult if YouTube didn't emit a card shelf on `all`
    if (!topResult && category === 'all') {
      if (songs[0]) {
        topResult = { kind: 'song', track: songs[0], subtitle: `Song • ${songs[0].artist}` };
      } else if (videos[0]) {
        topResult = { kind: 'video', track: videos[0], subtitle: `Video • ${videos[0].artist}` };
      } else if (artists[0]) {
        topResult = { kind: 'artist', artist: artists[0], subtitle: artists[0].subtitle || 'Artist' };
      } else if (albums[0]) {
        topResult = { kind: 'album', album: albums[0], subtitle: albums[0].subtitle || `Album • ${albums[0].artist}` };
      } else if (playlists[0]) {
        topResult = { kind: 'playlist', playlist: playlists[0], subtitle: playlists[0].subtitle || 'Playlist' };
      }
    }

    return { topResult, songs, videos, artists, albums, playlists, chipParams };
  } catch {
    // Web preview fallback when browser CORS blocks music.youtube.com
    if (!Capacitor.isNativePlatform() && (category === 'all' || category === 'songs' || category === 'videos')) {
      const tracks = await searchYouTube(trimmed, {
        customInstances: options.customInstances,
        limit,
      });
      if (category === 'videos') {
        return { ...empty, videos: tracks };
      }
      return {
        ...empty,
        topResult: tracks[0]
          ? { kind: 'song', track: tracks[0], subtitle: `Song • ${tracks[0].artist}` }
          : null,
        songs: tracks,
      };
    }
    return empty;
  }
}

function extractContinuationToken(
  data: Record<string, unknown>,
  seenTokens?: Set<string>,
): string | null {
  const accept = (tok: unknown): string | null => {
    if (typeof tok !== 'string') return null;
    const trimmed = tok.trim();
    if (!trimmed) return null;
    if (seenTokens?.has(trimmed)) return null;
    return trimmed;
  };

  // Priority 1: Check explicit YouTube Music & YouTube playlist shelf continuation shapes first
  const checkPriority = (node: unknown): string | null => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = checkPriority(child);
        if (hit) return hit;
      }
      return null;
    }
    const obj = node as Record<string, unknown>;

    // WEB_REMIX: musicPlaylistShelfRenderer.continuations[0].nextContinuationData.continuation
    if (obj.musicPlaylistShelfRenderer && typeof obj.musicPlaylistShelfRenderer === 'object') {
      const shelf = obj.musicPlaylistShelfRenderer as {
        continuations?: Array<{ nextContinuationData?: { continuation?: string } }>;
        contents?: unknown[];
      };
      const firstCont = accept(shelf.continuations?.[0]?.nextContinuationData?.continuation);
      if (firstCont) return firstCont;
      if (Array.isArray(shelf.contents)) {
        for (let i = shelf.contents.length - 1; i >= 0; i -= 1) {
          const item = shelf.contents[i] as {
            continuationItemRenderer?: {
              continuationEndpoint?: { continuationCommand?: { token?: string } };
            };
          };
          const tok = accept(item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token);
          if (tok) return tok;
        }
      }
    }

    // WEB: playlistVideoListRenderer continuations / trailing continuationItemRenderer
    if (obj.playlistVideoListRenderer && typeof obj.playlistVideoListRenderer === 'object') {
      const list = obj.playlistVideoListRenderer as {
        continuations?: Array<{ nextContinuationData?: { continuation?: string } }>;
        contents?: unknown[];
      };
      const firstCont = accept(list.continuations?.[0]?.nextContinuationData?.continuation);
      if (firstCont) return firstCont;
      if (Array.isArray(list.contents)) {
        for (let i = list.contents.length - 1; i >= 0; i -= 1) {
          const item = list.contents[i] as {
            continuationItemRenderer?: {
              continuationEndpoint?: { continuationCommand?: { token?: string } };
            };
          };
          const tok = accept(item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token);
          if (tok) return tok;
        }
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') {
        const hit = checkPriority(val);
        if (hit) return hit;
      }
    }
    return null;
  };

  const priorityHit = checkPriority(data);
  if (priorityHit) return priorityHit;

  // Priority 2: General continuationItemRenderer / nextContinuationData fallback (handles appendContinuationItemsAction responses)
  let found: string | null = null;
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object' || found) return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.continuationItemRenderer && typeof obj.continuationItemRenderer === 'object') {
      const cmd = accept(
        (
          obj.continuationItemRenderer as {
            continuationEndpoint?: { continuationCommand?: { token?: string } };
          }
        )?.continuationEndpoint?.continuationCommand?.token,
      );
      if (cmd) {
        found = cmd;
        return;
      }
    }
    if (obj.nextContinuationData && typeof obj.nextContinuationData === 'object') {
      const tok = accept((obj.nextContinuationData as { continuation?: string }).continuation);
      if (tok) {
        found = tok;
        return;
      }
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
  return found;
}

function extractCollectionHeader(
  data: Record<string, unknown>,
  fallbackTitle: string,
): { title: string; subtitle: string; artworkUrl: string; year?: string } {
  let title = fallbackTitle;
  let subtitle = '';
  let artworkUrl = '';
  let year: string | undefined;

  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object' || (title !== fallbackTitle && artworkUrl)) return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    const header =
      (obj.musicResponsiveHeaderRenderer as Record<string, unknown> | undefined) ||
      (obj.musicDetailHeaderRenderer as Record<string, unknown> | undefined) ||
      (
        obj.musicEditablePlaylistDetailHeaderRenderer as {
          header?: { musicDetailHeaderRenderer?: Record<string, unknown>; musicResponsiveHeaderRenderer?: Record<string, unknown> };
        } | undefined
      )?.header?.musicResponsiveHeaderRenderer ||
      (
        obj.musicEditablePlaylistDetailHeaderRenderer as {
          header?: { musicDetailHeaderRenderer?: Record<string, unknown>; musicResponsiveHeaderRenderer?: Record<string, unknown> };
        } | undefined
      )?.header?.musicDetailHeaderRenderer;

    if (header) {
      const t = ytmRunsText(header.title);
      if (t) title = t;
      const subParts = [ytmRunsText(header.subtitle), ytmRunsText(header.secondSubtitle)].filter(Boolean);
      if (subParts.length > 0) subtitle = subParts.join(' • ');
      const yMatch = subtitle.match(/\b(19|20)\d{2}\b/);
      if (yMatch) year = yMatch[0];
      const img = pickBestThumb(header.thumbnail);
      if (img) artworkUrl = img;
      return;
    }
    if (obj.playlistMetadataRenderer && typeof obj.playlistMetadataRenderer === 'object') {
      const meta = obj.playlistMetadataRenderer as { title?: string };
      if (meta.title) title = decodeHtmlEntities(meta.title);
    }
    if (obj.playlistHeaderRenderer && typeof obj.playlistHeaderRenderer === 'object') {
      const ph = obj.playlistHeaderRenderer as Record<string, unknown>;
      const t = ytmRunsText(ph.title);
      if (t) title = t;
      const owner = ytmRunsText(ph.ownerText);
      const numVids = ytmRunsText(ph.numVideosText);
      subtitle = [owner, numVids].filter(Boolean).join(' • ');
      const banner = pickBestThumb(
        (ph.playlistHeaderBanner as { heroPlaylistThumbnailRenderer?: { thumbnail?: unknown } } | undefined)
          ?.heroPlaylistThumbnailRenderer?.thumbnail,
      );
      if (banner) artworkUrl = banner;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };

  walk(data);
  return { title, subtitle, artworkUrl, year };
}

interface BrowseTrackCounters {
  rawCount: number;
  duplicateCount: number;
  unavailableCount: number;
}

function extractTracksFromBrowseNode(
  data: Record<string, unknown>,
  seen: Set<string>,
  out: Track[],
  maxTracks: number,
  fallbackAlbum: string,
  fallbackArtwork: string,
  counters?: BrowseTrackCounters,
) {
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object' || out.length >= maxTracks) return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.musicResponsiveListItemRenderer && typeof obj.musicResponsiveListItemRenderer === 'object') {
      const r = obj.musicResponsiveListItemRenderer as Record<string, unknown>;
      const parsed = parseResponsiveListItem(r, 'song', out.length);
      if (parsed && (parsed.kind === 'song' || parsed.kind === 'video')) {
        if (counters) counters.rawCount += 1;
        const t = parsed.track;
        const vid = t.videoId || t.id;
        if (!vid) {
          if (counters) counters.unavailableCount += 1;
        } else if (seen.has(vid)) {
          if (counters) counters.duplicateCount += 1;
        } else {
          seen.add(vid);
          out.push({
            ...t,
            album: t.album && t.album !== 'YouTube Music' ? t.album : fallbackAlbum,
            artworkUrl: t.artworkUrl || fallbackArtwork || makeFallbackArtwork(t.title, out.length),
          });
        }
      } else if (counters && r.flexColumns) {
        // Deleted/private/unplayable playlist row missing a valid videoId
        counters.rawCount += 1;
        counters.unavailableCount += 1;
      }
      return;
    }
    if (obj.playlistVideoRenderer && typeof obj.playlistVideoRenderer === 'object') {
      const vr = obj.playlistVideoRenderer as Record<string, unknown>;
      const vid = typeof vr.videoId === 'string' ? vr.videoId.trim() : '';
      const title = ytmRunsText(vr.title);
      if (counters) counters.rawCount += 1;
      if (!vid || !title) {
        if (counters) counters.unavailableCount += 1;
      } else if (seen.has(vid)) {
        if (counters) counters.duplicateCount += 1;
      } else {
        seen.add(vid);
        const artist = (ytmRunsText(vr.shortBylineText) || 'YouTube').replace(/\s*-\s*Topic$/i, '');
        const dur = Number(vr.lengthSeconds || 0) || parseDurationText(ytmRunsText(vr.lengthText));
        const thumb = pickBestThumb(vr.thumbnail) || fallbackArtwork || makeFallbackArtwork(title, out.length);
        out.push({
          id: `yt_${vid}`,
          source: 'youtube',
          videoId: vid,
          title,
          artist,
          album: fallbackAlbum,
          durationSec: dur,
          artworkUrl: thumb,
          originalArtworkUrl: thumb,
          streamUrl: '',
          qualityLabel: 'YT',
          sourceDetail: 'YouTube · Audio',
        });
      }
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
}

/**
 * Fetches a YouTube Music Album (`MPRE...`) or Playlist (`VL...` / raw `PL...`) via `WEB_REMIX` `browse`.
 * Follows `continuation` tokens up to `maxTracks` (default 2000, max 25 pages).
 * Falls back to `www.youtube.com/youtubei/v1/browse` (`WEB`) if needed for standard YT playlists.
 */
export async function browseYouTubeMusicCollection(
  rawBrowseId: string,
  maxTracks = 2000,
  options?: {
    onProgress?: (info: { loaded: number; page: number; title: string }) => void;
    signal?: AbortSignal;
  },
): Promise<CollectionDetail | null> {
  const trimmed = rawBrowseId.trim();
  if (!trimmed) return null;

  const isAlbum = trimmed.startsWith('MPRE') || trimmed.startsWith('OLAK');
  const browseId = isAlbum
    ? trimmed
    : trimmed.startsWith('VL')
      ? trimmed
      : `VL${trimmed}`;

  const seen = new Set<string>();
  const tracks: Track[] = [];
  const counters: BrowseTrackCounters = {
    rawCount: 0,
    duplicateCount: 0,
    unavailableCount: 0,
  };
  let title = isAlbum ? 'Album' : 'Playlist';
  let subtitle = isAlbum ? 'YouTube Music Album' : 'YouTube Music Playlist';
  let artworkUrl = '';
  let year: string | undefined;

  const MAX_PAGES = 25;
  const PACE_MS = 150;

  const runBrowseLoop = async (
    url: string,
    headers: Record<string, string>,
    clientCtx: Record<string, unknown>,
  ) => {
    const first = await ytmPostJson(url, { context: clientCtx, browseId }, headers, 12_000);
    const hdr = extractCollectionHeader(first, title);
    title = hdr.title || title;
    subtitle = hdr.subtitle || subtitle;
    artworkUrl = hdr.artworkUrl || artworkUrl;
    year = hdr.year || year;

    extractTracksFromBrowseNode(first, seen, tracks, maxTracks, title, artworkUrl, counters);
    options?.onProgress?.({ loaded: tracks.length, page: 1, title });

    const seenTokens = new Set<string>();
    let cont = extractContinuationToken(first, seenTokens);
    let pages = 0;
    while (cont && tracks.length < maxTracks && pages < MAX_PAGES) {
      if (options?.signal?.aborted) break;
      if (seenTokens.has(cont)) break;
      seenTokens.add(cont);
      pages += 1;

      await new Promise((resolve) => window.setTimeout(resolve, PACE_MS));
      if (options?.signal?.aborted) break;

      try {
        const next = await ytmPostJson(
          url,
          { context: clientCtx, continuation: cont },
          headers,
          12_000,
        );
        const beforeRaw = counters.rawCount;
        extractTracksFromBrowseNode(next, seen, tracks, maxTracks, title, artworkUrl, counters);
        options?.onProgress?.({ loaded: tracks.length, page: pages + 1, title });
        if (counters.rawCount === beforeRaw) break;
        cont = extractContinuationToken(next, seenTokens);
      } catch {
        break;
      }
    }
  };

  try {
    await runBrowseLoop(YTM_BROWSE_URL, YTM_WEB_REMIX_HEADERS, ytmContext());
  } catch {
    // will try WEB browse fallback below for playlists
  }

  // Fallback for regular YouTube playlists that WEB_REMIX hides/omits
  if (tracks.length === 0 && !isAlbum) {
    counters.rawCount = 0;
    counters.duplicateCount = 0;
    counters.unavailableCount = 0;
    try {
      await runBrowseLoop(
        YT_WEB_BROWSE_URL,
        {
          'Content-Type': 'application/json',
          'User-Agent': WEB_USER_AGENT,
          'Accept-Language': 'en-IN,en;q=0.9',
          Origin: 'https://www.youtube.com',
          Referer: 'https://www.youtube.com/',
          'X-YouTube-Client-Name': '1',
          'X-YouTube-Client-Version': '2.20250210.01.00',
        },
        {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20250210.01.00',
            hl: 'en',
            gl: 'IN',
            ...(cachedVisitorData ? { visitorData: cachedVisitorData } : {}),
          },
        },
      );
    } catch {
      // leave empty
    }
  }

  if (tracks.length === 0 && !artworkUrl) return null;

  return {
    id: browseId,
    provider: 'youtube',
    kind: isAlbum ? 'album' : 'playlist',
    title,
    subtitle,
    artworkUrl: artworkUrl || tracks[0]?.artworkUrl || makeFallbackArtwork(title),
    year,
    trackCount: tracks.length,
    tracks,
    rawCount: counters.rawCount || tracks.length,
    duplicateCount: counters.duplicateCount,
    unavailableCount: counters.unavailableCount,
  };
}

function normalizePlaylistBrowseId(rawId: string): string {
  const clean = rawId.trim();
  if (!clean) return '';
  if (clean.startsWith('MPRE') || clean.startsWith('OLAK')) return clean;
  return clean.startsWith('VL') ? clean : `VL${clean}`;
}

function extractBrowseIdFromShelf(shelf: Record<string, unknown>): string {
  const bottom = shelf.bottomEndpoint as { browseEndpoint?: { browseId?: string } } | undefined;
  if (bottom?.browseEndpoint?.browseId) return bottom.browseEndpoint.browseId;

  const titleRuns = (shelf.title as YtmTextObj | undefined)?.runs || [];
  for (const run of titleRuns) {
    const ep = (run.navigationEndpoint as { browseEndpoint?: { browseId?: string } } | undefined)
      ?.browseEndpoint;
    if (ep?.browseId) return ep.browseId;
  }

  const bottomBtn = (
    shelf.bottomButton as {
      buttonRenderer?: { navigationEndpoint?: { browseEndpoint?: { browseId?: string } } };
    } | undefined
  )?.buttonRenderer?.navigationEndpoint?.browseEndpoint;
  if (bottomBtn?.browseId) return bottomBtn.browseId;

  return '';
}

/**
 * Fetches a YouTube Music Artist (`UC...`) page via `WEB_REMIX` `browse`, supporting both
 * `singleColumnBrowseResultsRenderer` and `twoColumnBrowseResultsRenderer` layouts.
 * Returns preview Top Songs, full Top Songs `bottomEndpoint` browseId, Albums (for Search modal
 * compatibility), channel-created `artistPlaylists`, and official `featuredPlaylists`.
 */
export async function browseYouTubeMusicArtist(browseId: string): Promise<ArtistDetail | null> {
  const cleanId = browseId.trim();
  if (!cleanId) return null;

  const data = await ytmPostJson(
    YTM_BROWSE_URL,
    { context: ytmContext(), browseId: cleanId },
    YTM_WEB_REMIX_HEADERS,
    10_000,
  );

  let name = 'Artist';
  let subtitle = 'Artist';
  let artworkUrl = '';
  let topSongsBrowseId = '';
  const topSongs: Track[] = [];
  const albums: CatalogAlbum[] = [];
  const artistPlaylists: CatalogPlaylist[] = [];
  const featuredPlaylists: CatalogPlaylist[] = [];
  const seenSongs = new Set<string>();
  const seenAlbums = new Set<string>();
  const seenArtistPlaylists = new Set<string>();
  const seenFeaturedPlaylists = new Set<string>();
  const pendingPlaylists: CatalogPlaylist[] = [];

  const processNode = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) processNode(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.musicImmersiveHeaderRenderer && typeof obj.musicImmersiveHeaderRenderer === 'object') {
      const h = obj.musicImmersiveHeaderRenderer as Record<string, unknown>;
      const t = ytmRunsText(h.title);
      if (t) name = t;
      const sub = ytmRunsText(h.monthlyListenerCount) || ytmRunsText(h.description);
      if (sub) subtitle = sub;
      const img = pickBestThumb(h.thumbnail);
      if (img) artworkUrl = img;
      return;
    }
    if (obj.musicVisualHeaderRenderer && typeof obj.musicVisualHeaderRenderer === 'object') {
      const h = obj.musicVisualHeaderRenderer as Record<string, unknown>;
      const t = ytmRunsText(h.title);
      if (t) name = t;
      const img = pickBestThumb(h.foregroundThumbnail) || pickBestThumb(h.thumbnail);
      if (img) artworkUrl = img;
      return;
    }
    if (obj.musicHeaderRenderer && typeof obj.musicHeaderRenderer === 'object') {
      const h = obj.musicHeaderRenderer as Record<string, unknown>;
      const t = ytmRunsText(h.title);
      if (t && name === 'Artist') name = t;
      return;
    }
    if (obj.musicShelfRenderer && typeof obj.musicShelfRenderer === 'object') {
      const shelf = obj.musicShelfRenderer as Record<string, unknown>;
      const shelfTitle = ytmRunsText(shelf.title as YtmTextObj | undefined).toLowerCase();
      const contents = Array.isArray(shelf.contents) ? shelf.contents : [];
      const isSongsShelf =
        !shelfTitle || shelfTitle.includes('song') || shelfTitle.includes('top');

      if (isSongsShelf) {
        const shelfBrowseId = extractBrowseIdFromShelf(shelf);
        if (shelfBrowseId && !topSongsBrowseId) {
          topSongsBrowseId = normalizePlaylistBrowseId(shelfBrowseId);
        }
        for (const item of contents) {
          const mrli = (item as { musicResponsiveListItemRenderer?: Record<string, unknown> })
            ?.musicResponsiveListItemRenderer;
          if (!mrli) continue;
          const parsed = parseResponsiveListItem(mrli, 'song', topSongs.length);
          if (parsed && (parsed.kind === 'song' || parsed.kind === 'video')) {
            if (!seenSongs.has(parsed.track.id) && topSongs.length < 20) {
              seenSongs.add(parsed.track.id);
              topSongs.push(parsed.track);
            }
          }
        }
      }
      return;
    }
    if (obj.musicCarouselShelfRenderer && typeof obj.musicCarouselShelfRenderer === 'object') {
      const shelf = obj.musicCarouselShelfRenderer as {
        header?: {
          musicCarouselShelfBasicHeaderRenderer?: {
            title?: YtmTextObj;
            moreContentButton?: { buttonRenderer?: { navigationEndpoint?: unknown } };
          };
        };
        contents?: unknown[];
      };
      const shelfTitle = ytmRunsText(
        shelf.header?.musicCarouselShelfBasicHeaderRenderer?.title,
      ).toLowerCase();
      const contents = Array.isArray(shelf.contents) ? shelf.contents : [];

      const isArtistPlaylistShelf =
        (shelfTitle.includes('playlist') && !shelfTitle.includes('featured')) ||
        shelfTitle.includes('playlists by');
      const isFeaturedShelf =
        shelfTitle.includes('featured on') ||
        shelfTitle.includes('appears on') ||
        shelfTitle.includes('featured');
      const isAlbumShelf =
        shelfTitle.includes('album') || shelfTitle.includes('single') || shelfTitle.includes('ep');

      for (const item of contents) {
        const twoRow = (item as { musicTwoRowItemRenderer?: Record<string, unknown> })
          ?.musicTwoRowItemRenderer;
        if (!twoRow) continue;
        const parsed = parseTwoRowItem(twoRow, albums.length + artistPlaylists.length + featuredPlaylists.length);
        if (!parsed) continue;

        if ('artist' in parsed) {
          if ((isAlbumShelf || !shelfTitle) && !seenAlbums.has(parsed.id) && albums.length < 20) {
            seenAlbums.add(parsed.id);
            albums.push(parsed);
          }
          continue;
        }

        // Playlist item
        const normKey = parsed.browseId.toLowerCase();
        if (isArtistPlaylistShelf) {
          if (!seenArtistPlaylists.has(normKey) && artistPlaylists.length < 20) {
            seenArtistPlaylists.add(normKey);
            artistPlaylists.push(parsed);
          }
        } else if (isFeaturedShelf) {
          if (!seenFeaturedPlaylists.has(normKey) && featuredPlaylists.length < 20) {
            seenFeaturedPlaylists.add(normKey);
            featuredPlaylists.push(parsed);
          }
        } else {
          pendingPlaylists.push(parsed);
        }
      }
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') processNode(val);
    }
  };

  // Explicitly traverse header + both singleColumn and twoColumn layouts
  const root = data as Record<string, unknown>;
  if (root.header) processNode(root.header);
  const contents = root.contents as Record<string, unknown> | undefined;
  const twoCol = contents?.twoColumnBrowseResultsRenderer as Record<string, unknown> | undefined;
  const singleCol = contents?.singleColumnBrowseResultsRenderer as Record<string, unknown> | undefined;

  if (twoCol) {
    if (twoCol.tabs) processNode(twoCol.tabs);
    if (twoCol.secondaryContents) processNode(twoCol.secondaryContents);
  } else if (singleCol) {
    if (singleCol.tabs) processNode(singleCol.tabs);
  } else {
    processNode(data);
  }

  // Classify any untitled carousel playlists by checking whether author matches the artist name
  const artistLower = name.toLowerCase().trim();
  for (const pl of pendingPlaylists) {
    const key = pl.browseId.toLowerCase();
    const authorLower = (pl.author || '').toLowerCase();
    if (
      artistLower &&
      artistLower !== 'artist' &&
      (authorLower.includes(artistLower) || pl.subtitle?.toLowerCase().includes(artistLower))
    ) {
      if (!seenArtistPlaylists.has(key) && !seenFeaturedPlaylists.has(key)) {
        seenArtistPlaylists.add(key);
        artistPlaylists.push(pl);
      }
    } else if (!seenFeaturedPlaylists.has(key) && !seenArtistPlaylists.has(key)) {
      seenFeaturedPlaylists.add(key);
      featuredPlaylists.push(pl);
    }
  }

  return {
    id: `yt_artist_${cleanId}`,
    provider: 'youtube',
    name,
    subtitle,
    artworkUrl: artworkUrl || topSongs[0]?.artworkUrl || makeFallbackArtwork(name),
    topSongs,
    topSongsBrowseId: topSongsBrowseId || undefined,
    albums,
    artistPlaylists,
    featuredPlaylists,
  };
}

