import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { Track } from '../types/music';
import { decodeHtmlEntities, makeFallbackArtwork } from '../utils/format';

export const DEFAULT_PIPED_INSTANCES = [
  'https://pipedapi.kavin.rocks',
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
];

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

function pickBestAudioFormat(formats: AudioFormat[] = []): { url: string; bitrateLabel: string } | null {
  const valid = formats.filter((f) => Boolean(f.url && f.url.startsWith('http')));
  if (valid.length === 0) return null;

  // Prefer audio/mp4 (m4a) for universal mobile compatibility, falling back to audio/webm (opus)
  const score = (f: AudioFormat) => {
    const mime = (f.mimeType || '').toLowerCase();
    const isMp4 = mime.includes('audio/mp4') || mime.includes('m4a') || (f.format || '').toUpperCase() === 'M4A';
    const isWebm = mime.includes('audio/webm') || mime.includes('opus') || (f.format || '').toUpperCase() === 'WEBM';
    const codecBonus = isMp4 ? 10_000_000 : isWebm ? 5_000_000 : 0;
    return codecBonus + (f.averageBitrate || f.bitrate || 0);
  };

  const best = [...valid].sort((a, b) => score(b) - score(a))[0];
  const rawRate = best.averageBitrate || best.bitrate || 0;
  const kbps = rawRate > 0 ? Math.round(rawRate / 1000) : 0;
  return {
    url: best.url!,
    bitrateLabel: kbps > 0 ? `${kbps}k` : 'Audio',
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
 * Tries ANDROID_VR -> IOS -> ANDROID sequentially, retrying with X-Goog-Visitor-Id
 * from responseContext.visitorData if the first client returns LOGIN_REQUIRED.
 */
async function nativeInnerTubeStreams(
  videoId: string,
): Promise<{ url: string; bitrateLabel: string } | null> {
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

  for (let i = 0; i < INNERTUBE_CLIENTS.length; i += 1) {
    const cfg = INNERTUBE_CLIENTS[i];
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
        if (picked) return picked;
      }

      // Retry with X-Goog-Visitor-Id if client hit LOGIN_REQUIRED
      if (status === 'LOGIN_REQUIRED' && visitorData) {
        const retryJson = await callPlayer(cfg, visitorData);
        if (retryJson?.playabilityStatus?.status === 'OK') {
          const audioOnly = (retryJson.streamingData?.adaptiveFormats || []).filter((f) =>
            (f.mimeType || '').startsWith('audio/'),
          );
          const picked = pickBestAudioFormat(audioOnly);
          if (picked) return picked;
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
    .filter((s) => /^https?:\/\//i.test(s));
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

export async function searchYouTube(
  query: string,
  options: { customInstances?: string; limit?: number } = {},
): Promise<Track[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const limit = options.limit || 15;

  // 1) Native Android: Direct phone-IP InnerTube POST (zero Piped/cloud proxies)
  if (Capacitor.isNativePlatform()) {
    const nativeTracks = await nativeInnerTubeSearch(trimmed, limit);
    if (nativeTracks.length > 0) return nativeTracks;
  }

  // 2) Web preview: use built-in /api/yt proxy (InnerTube first, Piped fallback)
  const instances = parsePipedInstances(options.customInstances);
  let items: PipedSearchItem[] = [];
  try {
    const customBase = instances[0] || '';
    const data = (await fetchJsonTimeout(
      `/api/yt?action=search&q=${encodeURIComponent(trimmed)}${
        customBase ? `&base=${encodeURIComponent(customBase)}` : ''
      }`,
      8500,
    )) as { items?: PipedSearchItem[] };
    if (Array.isArray(data?.items)) items = data.items;
  } catch {
    // ignore
  }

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
 * Always resolves YouTube streams fresh right before playback (no stale signed URL cache).
 */
export async function resolveYouTubeStream(
  videoId: string,
  options: { customInstances?: string } = {},
): Promise<{ url: string; bitrateLabel: string } | null> {
  if (!videoId) return null;

  // 1) Native Android: direct phone-IP InnerTube player clients
  if (Capacitor.isNativePlatform()) {
    const picked = await nativeInnerTubeStreams(videoId);
    if (picked) return picked;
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
    )) as { audioStreams?: AudioFormat[] };
    return pickBestAudioFormat(data.audioStreams);
  } catch {
    return null;
  }
}
