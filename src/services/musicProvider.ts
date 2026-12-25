import type { AppSettings, HomeSection, SearchFilter, Track } from '../types/music';
import { fetchSaavnSongDetails, searchSaavn } from './saavnApi';
import { isStreamUrlExpired, resolveYouTubeStream, searchYouTube } from './youtubeApi';

export function toStreamProxyUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('/api/stream?')) return rawUrl;
  return `/api/stream?url=${encodeURIComponent(rawUrl)}`;
}

/**
 * Unified Search:
 * - "All" & "JioSaavn 320k" query JioSaavn directly so slow YouTube calls never block search.
 * - "YouTube" queries YouTube InnerTube directly from device IP on Android (or /api/yt on web).
 */
export async function unifiedSearch(
  query: string,
  filter: SearchFilter,
  settings: AppSettings,
): Promise<Track[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  if (filter === 'youtube') {
    return searchYouTube(trimmed, {
      customInstances: settings.pipedInstances,
      limit: 18,
    });
  }

  return searchSaavn(trimmed, {
    preferredQuality: settings.preferredQuality,
    apiOverride: settings.saavnApiOverride,
    limit: 25,
  });
}

let homeFeedCache: { key: string; sections: HomeSection[]; fetchedAt: number } | null = null;
const HOME_CACHE_TTL_MS = 5 * 60 * 1000;

export interface HomeFeedResult {
  sections: HomeSection[];
  error?: string;
}

const HOME_QUERIES: { id: string; title: string; subtitle: string; query: string }[] = [
  { id: 'arijit', title: 'Trending · Arijit Singh', subtitle: '320 kbps studio masters', query: 'Arijit Singh' },
  { id: 'darshan', title: 'Darshan Raval', subtitle: 'Latest romantic picks', query: 'Darshan Raval' },
  { id: 'acoustic', title: 'Bollywood Acoustic', subtitle: 'Warm chill sessions', query: 'Bollywood Acoustic' },
  { id: 'english', title: 'Top English Hits', subtitle: 'Global favorites', query: 'Top English Hits' },
];

export async function loadHomeFeed(
  settings: AppSettings,
  options: { forceRefresh?: boolean } = {},
): Promise<HomeFeedResult> {
  const cacheKey = `${settings.preferredQuality}|${settings.saavnApiOverride.trim()}`;
  if (
    !options.forceRefresh &&
    homeFeedCache &&
    homeFeedCache.key === cacheKey &&
    homeFeedCache.sections.length > 0 &&
    Date.now() - homeFeedCache.fetchedAt < HOME_CACHE_TTL_MS
  ) {
    return { sections: homeFeedCache.sections };
  }

  const settled = await Promise.allSettled(
    HOME_QUERIES.map((cfg) =>
      searchSaavn(cfg.query, {
        preferredQuality: settings.preferredQuality,
        apiOverride: settings.saavnApiOverride,
        limit: 12,
      }),
    ),
  );

  const sections: HomeSection[] = [];
  let firstError = '';

  settled.forEach((result, idx) => {
    if (result.status === 'fulfilled') {
      if (result.value.length > 0) {
        const cfg = HOME_QUERIES[idx];
        sections.push({
          id: cfg.id,
          title: cfg.title,
          subtitle: cfg.subtitle,
          tracks: result.value,
        });
      }
    } else if (!firstError) {
      firstError = result.reason instanceof Error ? result.reason.message : String(result.reason);
    }
  });

  if (sections.length > 0) {
    homeFeedCache = { key: cacheKey, sections, fetchedAt: Date.now() };
    return { sections };
  }

  if (homeFeedCache && homeFeedCache.sections.length > 0) {
    return { sections: homeFeedCache.sections, error: firstError || 'Refresh failed' };
  }

  return {
    sections: [],
    error: firstError || 'Unable to reach JioSaavn',
  };
}

/**
 * Resolves a fresh playable audio URL right before playback.
 * Always resolves YouTube streams fresh (signed URLs expire quickly).
 */
export async function ensurePlayableTrack(
  track: Track,
  settings: AppSettings,
  options: {
    skipResolvers?: string[];
    forceFreshYouTube?: boolean;
    forceRefreshPoToken?: boolean;
    forceRefreshConfig?: boolean;
  } = {},
): Promise<Track> {
  if (track.source === 'local') {
    return track;
  }

  if (track.source === 'saavn') {
    if (track.streamUrl) return track;
    if (track.fallbackUrls && track.fallbackUrls.length > 0) {
      const first = track.fallbackUrls[0];
      return {
        ...track,
        streamUrl: first.url,
        qualityLabel: first.quality,
        sourceDetail: `JioSaavn · ${first.quality.replace('k', ' kbps')}`,
      };
    }

    const details = await fetchSaavnSongDetails(track.saavnId || track.id, {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
    });
    if (details?.streamUrl) {
      return {
        ...track,
        streamUrl: details.streamUrl,
        fallbackUrls: details.fallbackUrls,
        qualityLabel: details.qualityLabel,
        sourceDetail: details.sourceDetail,
        artworkUrl: track.artworkUrl || details.artworkUrl,
        originalArtworkUrl: track.originalArtworkUrl || details.originalArtworkUrl,
      };
    }
    return track;
  }

  // YouTube: never reuse expired googlevideo.com URLs; always preserve exact User-Agent, headers & cipher metadata
  const shouldResolveFresh =
    Boolean(options.forceFreshYouTube) ||
    Boolean(options.forceRefreshPoToken) ||
    Boolean(options.forceRefreshConfig) ||
    Boolean(options.skipResolvers?.length) ||
    !track.streamUrl ||
    !track.streamUserAgent ||
    isStreamUrlExpired(track.streamUrl, track.streamExpiresAt);

  if (!shouldResolveFresh) {
    return track;
  }

  const videoId = track.videoId || track.id.replace(/^yt_/, '');
  const resolved = await resolveYouTubeStream(videoId, {
    customInstances: settings.pipedInstances,
    skipResolvers: options.skipResolvers,
    forceRefreshPoToken: options.forceRefreshPoToken,
    forceRefreshConfig: options.forceRefreshConfig,
  });
  if (resolved) {
    return {
      ...track,
      streamUrl: resolved.url,
      streamUserAgent: resolved.userAgent,
      streamHeaders: resolved.headers,
      streamMimeType: resolved.mimeType,
      streamItag: resolved.itag,
      streamExpiresAt: resolved.expiresAt,
      streamResolver: resolved.resolver,
      streamPoTokenApplied: resolved.poTokenApplied,
      streamCiphered: resolved.ciphered,
      streamNTransformed: resolved.nTransformed,
      streamSts: resolved.sts,
      qualityLabel: 'YT',
      sourceDetail: `YouTube · ${resolved.bitrateLabel}`,
    };
  }
  return {
    ...track,
    streamUrl: '',
    streamExpiresAt: undefined,
  };
}

/**
 * Bloomee-style "Smart Replace": searches alternate source (JioSaavn <-> YouTube)
 * by "${title} ${artist}", picks closest duration match, and resolves playable stream.
 */
export async function findAlternateProviderTrack(
  track: Track,
  settings: AppSettings,
): Promise<Track | null> {
  if (track.source === 'local') return null;

  const primaryArtist = track.artist.split(',')[0]?.trim() || '';
  const query = `${track.title} ${primaryArtist}`.trim();
  if (!query) return null;

  const sortByDuration = (candidates: Track[]): Track[] => {
    if (!track.durationSec) return candidates;
    return [...candidates].sort((a, b) => {
      const da = a.durationSec ? Math.abs(a.durationSec - track.durationSec) : 9999;
      const db = b.durationSec ? Math.abs(b.durationSec - track.durationSec) : 9999;
      return da - db;
    });
  };

  try {
    if (track.source === 'saavn') {
      const ytMatches = await searchYouTube(query, {
        customInstances: settings.pipedInstances,
        limit: 5,
      });
      for (const candidate of sortByDuration(ytMatches)) {
        const playable = await ensurePlayableTrack(candidate, settings);
        if (playable.streamUrl) {
          return {
            ...playable,
            artworkUrl: track.artworkUrl || playable.artworkUrl,
            originalArtworkUrl: track.originalArtworkUrl || playable.originalArtworkUrl,
          };
        }
      }
    } else {
      const saavnMatches = await searchSaavn(query, {
        preferredQuality: settings.preferredQuality,
        apiOverride: settings.saavnApiOverride,
        limit: 5,
      });
      const ranked = sortByDuration(saavnMatches.filter((t) => Boolean(t.streamUrl)));
      if (ranked[0]) return ranked[0];
    }
  } catch {
    return null;
  }
  return null;
}

export async function fetchRelatedTracks(track: Track, settings: AppSettings): Promise<Track[]> {
  if (track.source === 'local') return [];
  const primaryArtist = track.artist.split(',')[0]?.trim() || track.title;
  try {
    const related = await searchSaavn(primaryArtist, {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
      limit: 12,
    });
    return related.filter((t) => t.id !== track.id).slice(0, 8);
  } catch {
    return [];
  }
}
