import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { Track } from '../types/music';
import { decodeHtmlEntities, makeFallbackArtwork } from '../utils/format';
import {
  isPluginAvailable,
  YouTubeCipher,
  type YouTubeCipherStatus,
} from './nativePlugins';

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

const INNERTUBE_SEARCH_URL = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';
const VISITOR_ID_URL = 'https://music.youtube.com/youtubei/v1/visitor_id?prettyPrint=false';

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

// In-memory session visitorData cache (shared with PoTokenGenerator sessionId)
let cachedVisitorData = '';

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
  streamingData?: {
    adaptiveFormats?: AudioFormat[];
  };
  videoDetails?: {
    title?: string;
    author?: string;
    lengthSeconds?: string;
  };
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
  bufferMs = 30_000,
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

export type YouTubeContainerPreference = 'mp4' | 'auto';

/**
 * Selects the best adaptive audio format (accepts direct url OR signatureCipher):
 * - Filters out DRC-compressed variants (isDrc / xtags / audioTrack) whenever non-DRC formats exist.
 * - When preferContainer === 'mp4' (downloads / MediaStore export): strictly prefers non-DRC audio/mp4 (itag 140).
 * - When preferContainer === 'auto' (live playback):
 *   - On Android native (ExoPlayer): prefers non-DRC Opus (itag 251, audio/webm), falling back to non-DRC AAC (itag 140, audio/mp4).
 *   - On Web preview: prefers non-DRC AAC (itag 140, audio/mp4), falling back to Opus (itag 251, audio/webm).
 */
function pickBestAudioFormat(
  formats: AudioFormat[] = [],
  preferContainer: YouTubeContainerPreference = 'auto',
): {
  url?: string;
  signatureCipher?: string;
  bitrateLabel: string;
  mimeType: string;
  itag?: number;
} | null {
  const valid = formats.filter((f) => {
    const hasUrl = Boolean(f.url && f.url.startsWith('http'));
    const hasCipher = Boolean(
      (f.signatureCipher && f.signatureCipher.trim()) || (f.cipher && f.cipher.trim()),
    );
    return hasUrl || hasCipher;
  });
  if (valid.length === 0) return null;

  const nonDrc = valid.filter((f) => !isDrcFormat(f));
  const pool = nonDrc.length > 0 ? nonDrc : valid;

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
    const res = await CapacitorHttp.post({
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
    });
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
    const res = await CapacitorHttp.get({
      url: 'https://www.youtube.com/sw.js_data',
      headers: { 'User-Agent': WEB_USER_AGENT },
      responseType: 'text',
      connectTimeout: 6000,
      readTimeout: 6000,
    });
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

/**
 * Direct phone-IP YouTube InnerTube search via CapacitorHttp on Android.
 */
async function nativeInnerTubeSearch(query: string, limit: number): Promise<Track[]> {
  const res = await CapacitorHttp.post({
    url: INNERTUBE_SEARCH_URL,
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': WEB_USER_AGENT,
      'Accept-Language': 'en-IN,en;q=0.9',
      Origin: 'https://www.youtube.com',
      Referer: 'https://www.youtube.com/',
    },
    data: {
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20250210.01.00',
          hl: 'en',
          gl: 'IN',
        },
      },
      query,
    },
    connectTimeout: 8000,
    readTimeout: 8000,
  });

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`YouTube InnerTube search returned HTTP ${res.status}`);
  }
  const parsed = parseJsonSafe<Record<string, unknown>>(res.data);
  return parseInnerTubeSearchItems(parsed, limit);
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
    await YouTubeCipher.onStreamRejected().catch(() => {});
  }

  let visitorData = await ensureVisitorData(Boolean(options.forceRefreshPoToken));

  // Fetch active signatureTimestamp (sts) matching the JS that will decipher the response
  let sts: number | undefined;
  let playerHash: string | undefined;
  if (cipherAvailable) {
    try {
      const stsRes = await YouTubeCipher.getSignatureTimestamp();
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
      const potRes = await YouTubeCipher.getPoToken({
        visitorData,
        videoId,
        forceRefresh: Boolean(options.forceRefreshPoToken),
      });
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
    if (skip.includes(cfg.name)) continue;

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

      const res = await CapacitorHttp.post({
        url: cfg.playerUrl,
        headers,
        data: requestBody,
        connectTimeout: 9000,
        readTimeout: 9000,
      });

      if (res.status < 200 || res.status >= 300) {
        errors.push(`${cfg.name}: HTTP ${res.status}`);
        continue;
      }

      const json = parseJsonSafe<InnerTubePlayerResponse>(res.data);
      if (json.responseContext?.visitorData && !visitorData) {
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
        const deob = await YouTubeCipher.deobfuscateStream({
          url: picked.url,
          signatureCipher: picked.signatureCipher,
          videoId,
        });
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

      if (isStreamUrlExpired(finalUrl)) {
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
      const res = await CapacitorHttp.get({
        url: `${base}/streams/${encodeURIComponent(videoId)}`,
        headers: { 'User-Agent': WEB_USER_AGENT, Accept: 'application/json' },
        connectTimeout: 5500,
        readTimeout: 5500,
      });
      if (res.status < 200 || res.status >= 300) continue;
      const data = parseJsonSafe<{ audioStreams?: AudioFormat[] }>(res.data);
      const picked = pickBestAudioFormat(
        (data?.audioStreams || []).filter((f) => Boolean(f.url)),
        preferContainer,
      );
      if (picked?.url && !isStreamUrlExpired(picked.url)) {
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

/**
 * Fetches YouTube Music's real algorithmic Up Next / Radio queue using
 * InnerTube `WEB_REMIX` `/youtubei/v1/next` with `playlistId: "RDAMVM" + videoId`.
 */
export async function fetchYouTubeMusicRadio(
  videoId: string,
  limit = 25,
): Promise<Track[]> {
  const cleanId = (videoId || '').trim();
  if (!cleanId) return [];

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
  return tracks;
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
 * Resolves a fresh YouTube audio stream URL.
 * On Android native: uses `WEB_REMIX` -> `WEB` with `zemer-cipher` PO tokens,
 * signature cipher deobfuscation, and `n`-parameter transformation.
 * For `preferContainer === 'mp4'` (downloads / Save to Phone), NEVER falls back to
 * non-WEB/Piped clients because they return HTTP 403 at the 1 MiB cutoff.
 */
export async function resolveYouTubeStream(
  videoId: string,
  options: {
    customInstances?: string;
    skipResolvers?: string[];
    forceRefreshPoToken?: boolean;
    forceRefreshConfig?: boolean;
    preferContainer?: YouTubeContainerPreference;
  } = {},
): Promise<ResolvedYouTubeStream | null> {
  if (!videoId) return null;

  const prefer = options.preferContainer || 'auto';

  // 1) Native Android: Direct phone-IP WEB_REMIX -> WEB with zemer-cipher
  if (Capacitor.isNativePlatform()) {
    const { stream } = await nativeWebCipherStreams(videoId, { ...options, preferContainer: prefer });
    if (stream) return stream;
    // Never fall back to Piped / non-WEB clients for mp4 downloads (they always 403 at 1 MiB)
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
      const probe = await CapacitorHttp.get({
        url,
        headers: {
          'User-Agent': userAgent,
          ...(extraHeaders || {}),
          Range: rangeHeader,
        },
        responseType: 'text',
        connectTimeout: 8000,
        readTimeout: 8000,
      });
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

    if (Capacitor.isNativePlatform()) {
      const attempt = await nativeWebCipherStreams(sample.videoId);
      resolved = attempt.stream;
      resolveErrors = attempt.errors;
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

    const [rangeStart, rangeMid] = await Promise.all([
      probeRange(resolved.url, resolved.userAgent, resolved.headers, 'bytes=0-1024', resolved.mimeType),
      probeRange(
        resolved.url,
        resolved.userAgent,
        resolved.headers,
        'bytes=1500000-1501024',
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
