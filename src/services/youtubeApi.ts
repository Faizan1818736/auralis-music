import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { Track } from '../types/music';
import { decodeHtmlEntities, makeFallbackArtwork } from '../utils/format';

// Last-resort fallback only (pipedapi.kavin.rocks intentionally removed)
export const DEFAULT_PIPED_INSTANCES = [
  'https://api.piped.private.coffee',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.in.projectsegfau.lt',
  'https://pipedapi.tokhmi.xyz',
];

const INNERTUBE_SEARCH_URL = 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false';
const INNERTUBE_PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

const INNERTUBE_CLIENTS = [
  {
    name: 'ANDROID_VR',
    ua: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
    client: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.65.10',
      androidSdkVersion: 32,
      hl: 'en',
      gl: 'IN',
    },
  },
  {
    name: 'IOS',
    ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3 like Mac OS X)',
    client: {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      deviceModel: 'iPhone16,2',
      hl: 'en',
      gl: 'IN',
    },
  },
  {
    name: 'ANDROID',
    ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
    client: {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      androidSdkVersion: 34,
      hl: 'en',
      gl: 'IN',
    },
  },
] as const;

export interface ResolvedYouTubeStream {
  url: string;
  userAgent: string;
  bitrateLabel: string;
  mimeType: string;
  itag?: number;
  resolver: string;
  expiresAt?: number;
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
  itag?: number;
  mimeType?: string;
  bitrate?: number;
  averageBitrate?: number;
  format?: string;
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

export function isStreamUrlExpired(streamUrl?: string, explicitExpireMs?: number, bufferMs = 30_000): boolean {
  if (!streamUrl) return true;
  const expiresAt = explicitExpireMs || extractStreamExpireMs(streamUrl);
  if (!expiresAt) return false;
  return Date.now() + bufferMs >= expiresAt;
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

/**
 * Selects the best adaptive audio stream:
 * 1. Strictly prefers audio/mp4 (M4A/AAC), giving top priority to itag 140.
 * 2. Only falls back to audio/webm (Opus) if no audio/mp4 stream exists.
 */
function pickBestAudioFormat(
  formats: AudioFormat[] = [],
): { url: string; bitrateLabel: string; mimeType: string; itag?: number } | null {
  const valid = formats.filter((f) => Boolean(f.url && f.url.startsWith('http')));
  if (valid.length === 0) return null;

  const isMp4Audio = (f: AudioFormat) => {
    const mime = (f.mimeType || '').toLowerCase();
    return mime.includes('audio/mp4') || mime.includes('mp4a') || (f.format || '').toUpperCase() === 'M4A';
  };
  const isWebmAudio = (f: AudioFormat) => {
    const mime = (f.mimeType || '').toLowerCase();
    return mime.includes('audio/webm') || mime.includes('opus') || (f.format || '').toUpperCase() === 'WEBM';
  };

  const score = (f: AudioFormat) => {
    const itag140Bonus = f.itag === 140 ? 50_000_000 : 0;
    const mp4Bonus = isMp4Audio(f) ? 20_000_000 : 0;
    const webmBonus = isWebmAudio(f) ? 5_000_000 : 0;
    const rate = f.averageBitrate || f.bitrate || 0;
    // Slight preference for normal 128-160k AAC over tiny 48k HE-AAC (itag 139)
    return itag140Bonus + mp4Bonus + webmBonus + rate;
  };

  const best = [...valid].sort((a, b) => score(b) - score(a))[0];
  const rawRate = best.averageBitrate || best.bitrate || 0;
  const kbps = rawRate > 0 ? Math.round(rawRate / 1000) : 0;
  const cleanMime = (best.mimeType || (isMp4Audio(best) ? 'audio/mp4' : 'audio/webm')).trim();

  return {
    url: best.url!,
    bitrateLabel: kbps > 0 ? `${kbps}k` : isMp4Audio(best) ? 'M4A' : 'Audio',
    mimeType: cleanMime,
    itag: best.itag,
  };
}

function parseInnerTubeSearchItems(data: Record<string, unknown>, limit: number): Track[] {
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
        const titleObj = vr.title as { runs?: Array<{ text?: string }>; simpleText?: string } | undefined;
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
 * Direct phone-IP YouTube InnerTube search via CapacitorHttp on Android.
 */
async function nativeInnerTubeSearch(query: string, limit: number): Promise<Track[]> {
  const res = await CapacitorHttp.post({
    url: INNERTUBE_SEARCH_URL,
    headers: {
      'Content-Type': 'application/json',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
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
 * Direct phone-IP YouTube InnerTube audio stream resolver via CapacitorHttp on Android.
 * Tries ANDROID_VR -> IOS -> ANDROID sequentially (retried with X-Goog-Visitor-Id on LOGIN_REQUIRED),
 * selecting audio/mp4 (preferring itag 140) and returning BOTH the resolved URL and the exact User-Agent.
 */
async function nativeInnerTubeStreams(
  videoId: string,
  skipResolvers: string[] = [],
): Promise<ResolvedYouTubeStream | null> {
  let visitorData = '';

  const callPlayer = async (cfg: (typeof INNERTUBE_CLIENTS)[number], visitorId?: string) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': cfg.ua,
      'Accept-Language': 'en-IN,en;q=0.9',
    };
    if (visitorId) headers['X-Goog-Visitor-Id'] = visitorId;

    const res = await CapacitorHttp.post({
      url: INNERTUBE_PLAYER_URL,
      headers,
      data: {
        context: { client: cfg.client },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      },
      connectTimeout: 8000,
      readTimeout: 8000,
    });
    if (res.status < 200 || res.status >= 300) return null;
    return parseJsonSafe<InnerTubePlayerResponse>(res.data);
  };

  for (const cfg of INNERTUBE_CLIENTS) {
    const resolverTag = `InnerTube · ${cfg.name}`;
    if (skipResolvers.includes(resolverTag)) continue;

    try {
      const json = await callPlayer(cfg, visitorData || undefined);
      if (!json) continue;

      if (json.responseContext?.visitorData && !visitorData) {
        visitorData = json.responseContext.visitorData;
      }

      const status = json.playabilityStatus?.status;
      if (status === 'OK') {
        const audioOnly = (json.streamingData?.adaptiveFormats || []).filter((f) =>
          (f.mimeType || '').startsWith('audio/'),
        );
        const picked = pickBestAudioFormat(audioOnly);
        if (picked && !isStreamUrlExpired(picked.url)) {
          return {
            ...picked,
            userAgent: cfg.ua,
            resolver: resolverTag,
            expiresAt: extractStreamExpireMs(picked.url),
          };
        }
      }

      // Retry same client with X-Goog-Visitor-Id if LOGIN_REQUIRED
      if (status === 'LOGIN_REQUIRED' && visitorData) {
        const retryJson = await callPlayer(cfg, visitorData);
        if (retryJson?.playabilityStatus?.status === 'OK') {
          const audioOnly = (retryJson.streamingData?.adaptiveFormats || []).filter((f) =>
            (f.mimeType || '').startsWith('audio/'),
          );
          const picked = pickBestAudioFormat(audioOnly);
          if (picked && !isStreamUrlExpired(picked.url)) {
            return {
              ...picked,
              userAgent: cfg.ua,
              resolver: resolverTag,
              expiresAt: extractStreamExpireMs(picked.url),
            };
          }
        }
      }
    } catch {
      continue;
    }
  }

  return null;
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
): Promise<ResolvedYouTubeStream | null> {
  const instances = parsePipedInstances(customInstances);
  const ua =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36';

  for (const base of instances) {
    try {
      const res = await CapacitorHttp.get({
        url: `${base}/streams/${encodeURIComponent(videoId)}`,
        headers: { 'User-Agent': ua, Accept: 'application/json' },
        connectTimeout: 5500,
        readTimeout: 5500,
      });
      if (res.status < 200 || res.status >= 300) continue;
      const data = parseJsonSafe<{ audioStreams?: AudioFormat[] }>(res.data);
      const picked = pickBestAudioFormat(data?.audioStreams);
      if (picked && !isStreamUrlExpired(picked.url)) {
        const host = (() => {
          try {
            return new URL(base).hostname;
          } catch {
            return base;
          }
        })();
        return {
          ...picked,
          userAgent: ua,
          resolver: `Piped fallback · ${host}`,
          expiresAt: extractStreamExpireMs(picked.url),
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

    // Last-resort Piped search fallback on native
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

  // 2) Web preview: built-in /api/yt proxy (InnerTube first, Piped last-resort fallback)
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
 * Always resolves YouTube streams fresh (never caches expired googlevideo.com URLs).
 * Returns BOTH the resolved URL and the exact User-Agent required for playback.
 */
export async function resolveYouTubeStream(
  videoId: string,
  options: { customInstances?: string; skipResolvers?: string[] } = {},
): Promise<ResolvedYouTubeStream | null> {
  if (!videoId) return null;

  // 1) Native Android: Direct phone-IP InnerTube first, Piped only as last resort
  if (Capacitor.isNativePlatform()) {
    const nativeResolved = await nativeInnerTubeStreams(videoId, options.skipResolvers);
    if (nativeResolved) return nativeResolved;
    return nativePipedStreamsFallback(videoId, options.customInstances);
  }

  // 2) Web preview: /api/yt proxy
  const instances = parsePipedInstances(options.customInstances);
  try {
    const customBase = instances[0] || '';
    const data = (await fetchJsonTimeout(
      `/api/yt?action=streams&id=${encodeURIComponent(videoId)}${
        customBase ? `&base=${encodeURIComponent(customBase)}` : ''
      }`,
      9000,
    )) as { audioStreams?: AudioFormat[]; userAgent?: string; provider?: string };
    const picked = pickBestAudioFormat(data.audioStreams);
    if (!picked) return null;
    return {
      ...picked,
      userAgent:
        data.userAgent ||
        'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
      resolver: data.provider || 'Web Proxy · InnerTube',
      expiresAt: extractStreamExpireMs(picked.url),
    };
  } catch {
    return null;
  }
}

export interface YouTubeDiagnosticResult {
  ok: boolean;
  sampleTitle?: string;
  videoId?: string;
  resolver?: string;
  mimeType?: string;
  itag?: number;
  bitrateLabel?: string;
  rangeHttpStatus?: number;
  rangeStatusLabel?: string;
  expiresInMin?: number;
  error?: string;
}

/**
 * Tests YouTube search -> stream resolution (itag 140 / audio/mp4) -> Range: bytes=0-1024 probe
 * using the exact playback User-Agent header (zero WebView CORS interference on Android).
 */
export async function runYouTubeDiagnostic(customInstances?: string): Promise<YouTubeDiagnosticResult> {
  try {
    const results = await searchYouTube('Arijit Singh Tum Hi Ho audio', {
      customInstances,
      limit: 3,
    });
    const sample = results[0];
    if (!sample || !sample.videoId) {
      return { ok: false, error: 'YouTube search returned 0 results' };
    }

    const resolved = await resolveYouTubeStream(sample.videoId, { customInstances });
    if (!resolved || !resolved.url) {
      return {
        ok: false,
        sampleTitle: `${sample.title} — ${sample.artist}`,
        videoId: sample.videoId,
        error: 'Could not resolve any playable audio stream (InnerTube + Piped failed)',
      };
    }

    const expiresInMin = resolved.expiresAt
      ? Math.max(0, Math.round((resolved.expiresAt - Date.now()) / 60000))
      : undefined;

    let rangeHttpStatus: number | undefined;
    let rangeStatusLabel = 'Range probe skipped';

    if (Capacitor.isNativePlatform()) {
      try {
        const probe = await CapacitorHttp.get({
          url: resolved.url,
          headers: {
            'User-Agent': resolved.userAgent,
            Range: 'bytes=0-1024',
          },
          responseType: 'text',
          connectTimeout: 8000,
          readTimeout: 8000,
        });
        rangeHttpStatus = probe.status;
        const ct = probe.headers?.['content-type'] || probe.headers?.['Content-Type'] || resolved.mimeType;
        rangeStatusLabel =
          probe.status === 200 || probe.status === 206
            ? `HTTP ${probe.status} OK (${ct})`
            : `HTTP ${probe.status} (${probe.status === 403 ? 'Forbidden' : ct})`;
      } catch (err) {
        rangeStatusLabel = `Range probe error: ${err instanceof Error ? err.message : String(err)}`;
      }
    } else {
      try {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 7000);
        const probe = await fetch(resolved.url, {
          headers: { Range: 'bytes=0-1024' },
          signal: controller.signal,
        });
        window.clearTimeout(timer);
        rangeHttpStatus = probe.status;
        rangeStatusLabel = `HTTP ${probe.status} (${probe.headers.get('content-type') || resolved.mimeType})`;
      } catch (err) {
        rangeStatusLabel = `Browser probe blocked by CORS (${err instanceof Error ? err.message : 'CORS'}) — ExoPlayer bypasses this on Android`;
      }
    }

    const rangeOk =
      rangeHttpStatus === 200 ||
      rangeHttpStatus === 206 ||
      (!Capacitor.isNativePlatform() && rangeHttpStatus === undefined);

    return {
      ok: Boolean(rangeOk),
      sampleTitle: `${sample.title} — ${sample.artist}`,
      videoId: sample.videoId,
      resolver: resolved.resolver,
      mimeType: resolved.mimeType,
      itag: resolved.itag,
      bitrateLabel: resolved.bitrateLabel,
      rangeHttpStatus,
      rangeStatusLabel,
      expiresInMin,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
