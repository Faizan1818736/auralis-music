import type { AppSettings, HomeSection, SearchFilter, Track } from '../types/music';
import { dedupeTracks, filterOutExistingTracks } from '../utils/dedupe';
import { fetchSaavnSongDetails, searchSaavn } from './saavnApi';
import {
  fetchYouTubeMusicRadio,
  isStreamUrlExpired,
  resolveYouTubeStream,
  searchYouTube,
} from './youtubeApi';

export function toStreamProxyUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('/api/stream?')) return rawUrl;
  return `/api/stream?url=${encodeURIComponent(rawUrl)}`;
}

const NOISE_TITLE_RE =
  /\b(official\s*(music\s*)?video|official\s*audio|lyric(al)?\s*video|lyrical|lyrics|full\s*song|full\s*video|audio\s*song|music\s*video|video\s*song|4k|uhd|8k|hd|hq|1080p|720p|remastered|visualizer|from\s+["'][^"']+["']|feat\.?|ft\.?|prod\.?\s+by)\b/gi;

const GENERIC_ARTIST_TOKENS = new Set([
  'the',
  'and',
  'official',
  'music',
  'audio',
  'video',
  'records',
  'record',
  'studios',
  'studio',
  'series',
  'entertainment',
  'films',
  'film',
  'channel',
  'topic',
  'vevo',
  'india',
  'tv',
  'yt',
  'songs',
  'song',
  'label',
]);

function normalizeTitleText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/&amp;|&quot;|&#039;|&apos;/g, ' ')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(NOISE_TITLE_RE, ' ')
    .replace(/[|•–—_:;/\\]+/g, ' ')
    .replace(/[^a-z0-9\u0900-\u097f\u0600-\u06ff\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeArtistText(raw: string): string {
  const primary = raw
    .toLowerCase()
    .replace(/\s*-\s*topic$/i, '')
    .split(/[,&/]/)[0] || raw.toLowerCase();
  return primary
    .replace(/\b(vevo|official|music|records|record|studios|studio|films|entertainment|topic|channel|india|tv)\b/gi, ' ')
    .replace(/[^a-z0-9\u0900-\u097f\u0600-\u06ff\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function significantTokens(text: string, stopWords: Set<string>): string[] {
  return text
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !stopWords.has(t));
}

function splitYouTubeSegments(rawTitle: string): string[] {
  // Handle common YouTube formats like "TASAWUR | Aly Muhabbat" or "Song - Artist (Official)"
  return rawTitle
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .split(/[|–—-]+/)
    .map((seg) => normalizeTitleText(seg))
    .filter(Boolean);
}

function artistsOverlap(saavnArtistRaw: string, ytArtistRaw: string, ytTitleRaw: string): boolean {
  const sArtist = normalizeArtistText(saavnArtistRaw);
  const yArtist = normalizeArtistText(ytArtistRaw);
  if (!sArtist) return false;

  // 1) Direct normalized comparison against YouTube channel/artist
  if (yArtist) {
    if (sArtist === yArtist) return true;
    if (sArtist.length >= 4 && yArtist.includes(sArtist)) return true;
    if (yArtist.length >= 4 && sArtist.includes(yArtist)) return true;

    const sTokens = significantTokens(sArtist, GENERIC_ARTIST_TOKENS);
    const yTokens = new Set(significantTokens(yArtist, GENERIC_ARTIST_TOKENS));
    if (sTokens.length > 0 && yTokens.size > 0) {
      const shared = sTokens.filter((t) => yTokens.has(t));
      if (shared.length >= 1 && (shared.some((t) => t.length >= 4) || shared.length >= sTokens.length)) {
        return true;
      }
    }
  }

  // 2) Some YouTube uploads list artist inside the title ("Song | Artist") on a label channel
  const titleSegments = splitYouTubeSegments(ytTitleRaw);
  if (titleSegments.length > 1) {
    for (const seg of titleSegments.slice(1)) {
      if (seg === sArtist) return true;
      if (sArtist.length >= 4 && seg.includes(sArtist)) return true;
      const sTokens = significantTokens(sArtist, GENERIC_ARTIST_TOKENS);
      const segTokens = new Set(significantTokens(seg, GENERIC_ARTIST_TOKENS));
      if (
        sTokens.length > 0 &&
        sTokens.every((t) => segTokens.has(t))
      ) {
        return true;
      }
    }
  }

  return false;
}

function titlesMatch(saavnTitleRaw: string, ytTitleRaw: string): boolean {
  const sTitle = normalizeTitleText(saavnTitleRaw);
  const yTitleFull = normalizeTitleText(ytTitleRaw);
  if (!sTitle || !yTitleFull) return false;

  if (sTitle === yTitleFull) return true;

  // Check primary segment of YouTube titles like "TASAWUR | Aly Muhabbat (Official Video)"
  const segments = splitYouTubeSegments(ytTitleRaw);
  const primarySeg = segments[0] || yTitleFull;
  if (sTitle === primarySeg) return true;

  // Only allow containment when the shorter string is substantial and shares exact word boundary
  const shorter = sTitle.length <= primarySeg.length ? sTitle : primarySeg;
  const longer = sTitle.length <= primarySeg.length ? primarySeg : sTitle;
  if (shorter.length >= 4) {
    const escaped = shorter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|\\s)${escaped}(\\s|$)`).test(longer)) {
      return true;
    }
  }

  return false;
}

function interleaveSmartMix(saavnTracks: Track[], uniqueYtTracks: Track[]): Track[] {
  const mixed: Track[] = [];
  const maxLen = Math.max(saavnTracks.length, uniqueYtTracks.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i < saavnTracks.length) mixed.push(saavnTracks[i]);
    if (i < uniqueYtTracks.length) mixed.push(uniqueYtTracks[i]);
  }
  return mixed;
}

/**
 * Unified Search:
 * - Obeys settings.sourceMode ('both' | 'youtube' | 'jiosaavn').
 * - In 'both' + 'all' mode, runs JioSaavn and YouTube in parallel, interleaves,
 *   and runs shared dedupeTracks (keeps cleaner title/release & alternate versions).
 */
export async function unifiedSearch(
  query: string,
  filter: SearchFilter,
  settings: AppSettings,
): Promise<Track[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const sourceMode = settings.sourceMode || 'both';
  const effectiveFilter: SearchFilter =
    sourceMode === 'youtube' ? 'youtube' : sourceMode === 'jiosaavn' ? 'saavn' : filter;

  if (effectiveFilter === 'youtube') {
    const ytResults = await searchYouTube(trimmed, {
      customInstances: settings.pipedInstances,
      limit: 18,
    });
    return dedupeTracks(ytResults);
  }

  if (effectiveFilter === 'saavn') {
    const saavnResults = await searchSaavn(trimmed, {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
      limit: 25,
    });
    return dedupeTracks(saavnResults);
  }

  // All (Smart Mix): always run JioSaavn and YouTube in parallel
  const [saavnSettled, ytSettled] = await Promise.allSettled([
    searchSaavn(trimmed, {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
      limit: 18,
    }),
    searchYouTube(trimmed, {
      customInstances: settings.pipedInstances,
      limit: 18,
    }),
  ]);

  const saavnTracks = saavnSettled.status === 'fulfilled' ? dedupeTracks(saavnSettled.value) : [];
  const ytTracks = ytSettled.status === 'fulfilled' ? dedupeTracks(ytSettled.value) : [];

  if (saavnTracks.length === 0 && ytTracks.length === 0) {
    if (saavnSettled.status === 'rejected' && ytSettled.status === 'rejected') {
      throw saavnSettled.reason || ytSettled.reason;
    }
    return [];
  }

  // Shared cross-API & compilation deduplication (keeps cleaner title & alternate versions)
  return dedupeTracks(interleaveSmartMix(saavnTracks, ytTracks));
}

let homeFeedCache: { key: string; sections: HomeSection[]; fetchedAt: number } | null = null;
const HOME_CACHE_TTL_MS = 5 * 60 * 1000;

export interface HomeFeedResult {
  sections: HomeSection[];
  error?: string;
}

const HOME_QUERIES: { id: string; title: string; subtitle: string; query: string }[] = [
  { id: 'arijit', title: 'Trending · Arijit Singh', subtitle: 'Popular picks', query: 'Arijit Singh' },
  { id: 'darshan', title: 'Darshan Raval', subtitle: 'Latest romantic picks', query: 'Darshan Raval' },
  { id: 'acoustic', title: 'Bollywood Acoustic', subtitle: 'Warm chill sessions', query: 'Bollywood Acoustic' },
  { id: 'english', title: 'Top English Hits', subtitle: 'Global favorites', query: 'Top English Hits' },
];

export async function loadHomeFeed(
  settings: AppSettings,
  options: { forceRefresh?: boolean } = {},
): Promise<HomeFeedResult> {
  const sourceMode = settings.sourceMode || 'both';
  const cacheKey = `${sourceMode}|${settings.preferredQuality}|${settings.saavnApiOverride.trim()}|${settings.pipedInstances.trim()}`;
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
      sourceMode === 'youtube'
        ? searchYouTube(cfg.query, {
            customInstances: settings.pipedInstances,
            limit: 12,
          })
        : searchSaavn(cfg.query, {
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
      const cleaned = dedupeTracks(result.value);
      if (cleaned.length > 0) {
        const cfg = HOME_QUERIES[idx];
        sections.push({
          id: cfg.id,
          title: cfg.title,
          subtitle: cfg.subtitle,
          tracks: cleaned,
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

  if (homeFeedCache && homeFeedCache.key === cacheKey && homeFeedCache.sections.length > 0) {
    return { sections: homeFeedCache.sections, error: firstError || 'Refresh failed' };
  }

  return {
    sections: [],
    error: firstError || (sourceMode === 'youtube' ? 'Unable to reach YouTube' : 'Unable to reach JioSaavn'),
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
    preferContainer?: 'mp4' | 'auto';
  } = {},
): Promise<Track> {
  if (track.source === 'local') {
    return track;
  }

  const sourceMode = settings.sourceMode || 'both';
  if (sourceMode === 'youtube' && track.source === 'saavn') {
    return { ...track, streamUrl: '' };
  }
  if (sourceMode === 'jiosaavn' && track.source === 'youtube') {
    return { ...track, streamUrl: '' };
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

  // YouTube: never reuse expired googlevideo.com URLs; re-resolve if caller requests mp4 and track isn't mp4
  const wantsMp4Upgrade =
    options.preferContainer === 'mp4' &&
    !(track.streamMimeType || '').toLowerCase().includes('audio/mp4');

  const shouldResolveFresh =
    Boolean(options.forceFreshYouTube) ||
    Boolean(options.forceRefreshPoToken) ||
    Boolean(options.forceRefreshConfig) ||
    Boolean(options.skipResolvers?.length) ||
    wantsMp4Upgrade ||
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
    preferContainer: options.preferContainer,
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

const SPECIAL_VARIANT_PATTERNS: { key: string; re: RegExp }[] = [
  { key: 'cover', re: /\b(cover|tribute|rendition)\b/i },
  { key: 'remix', re: /\b(remix|rework|flip|bootleg|club\s*mix|dj\s*mix)\b/i },
  { key: 'lofi', re: /\b(lo-?fi|chillhop)\b/i },
  { key: 'slowed', re: /\b(slowed|reverb|sped\s*up|nightcore)\b/i },
  { key: 'mashup', re: /\b(mashup|medley|non-?stop)\b/i },
  { key: 'live', re: /\b(live|concert|stage|tour)\b/i },
  { key: 'unplugged', re: /\b(unplugged|acoustic\s*cover|piano\s*cover|guitar\s*cover)\b/i },
];

function detectVariantTags(title: string): string[] {
  const tags: string[] = [];
  for (const { key, re } of SPECIAL_VARIANT_PATTERNS) {
    if (re.test(title)) tags.push(key);
  }
  return tags;
}

function isStrictCrossSourceMatch(source: Track, candidate: Track): boolean {
  // 1) Never replace a YouTube cover/remix/lo-fi/slowed/mashup/live/unplugged track
  //    unless the candidate explicitly carries the same variant tag(s).
  const sourceVariants = detectVariantTags(source.title);
  if (sourceVariants.length > 0) {
    const candidateVariants = new Set(detectVariantTags(candidate.title));
    if (!sourceVariants.every((tag) => candidateVariants.has(tag))) {
      return false;
    }
  }

  // 2) Normalized title must closely match.
  if (!titlesMatch(source.title, candidate.title)) return false;

  // 3) Primary artist / channel must overlap.
  const artistMatches =
    source.source === 'youtube'
      ? artistsOverlap(candidate.artist, source.artist, source.title)
      : artistsOverlap(source.artist, candidate.artist, candidate.title);
  if (!artistMatches) return false;

  // 4) Duration must be within ~10s when both durations are known.
  if (source.durationSec > 0 && candidate.durationSec > 0) {
    if (Math.abs(source.durationSec - candidate.durationSec) > 10) {
      return false;
    }
  } else {
    // Without both durations, require exact normalized primary title match
    const sNorm = normalizeTitleText(
      source.source === 'youtube' ? splitYouTubeSegments(source.title)[0] || source.title : source.title,
    );
    const cNorm = normalizeTitleText(
      candidate.source === 'youtube'
        ? splitYouTubeSegments(candidate.title)[0] || candidate.title
        : candidate.title,
    );
    if (!sNorm || sNorm !== cNorm) return false;
  }

  return true;
}

/**
 * Cross-source matcher (JioSaavn <-> YouTube):
 * Strictly checks normalized title + primary artist overlap + duration within ~10s
 * and refuses to replace YouTube covers/remixes/lo-fi/slowed/mashups/live/unplugged
 * with unrelated studio tracks.
 */
export async function findAlternateProviderTrack(
  track: Track,
  settings: AppSettings,
): Promise<Track | null> {
  if (track.source === 'local') return null;
  if ((settings.sourceMode || 'both') !== 'both') return null;

  const cleanTitle = normalizeTitleText(
    track.source === 'youtube' ? splitYouTubeSegments(track.title)[0] || track.title : track.title,
  );
  const primaryArtist = track.artist.replace(/\s*-\s*topic$/i, '').split(',')[0]?.trim() || '';
  const query = `${cleanTitle || track.title} ${primaryArtist}`.trim();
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
        limit: 8,
      });
      const strict = sortByDuration(
        ytMatches.filter((candidate) => isStrictCrossSourceMatch(track, candidate)),
      );
      for (const candidate of strict) {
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
      // Never replace special YouTube variants (cover/remix/lo-fi/etc.) unless strictly matched
      const saavnMatches = await searchSaavn(query, {
        preferredQuality: settings.preferredQuality,
        apiOverride: settings.saavnApiOverride,
        limit: 8,
      });
      const strict = sortByDuration(
        saavnMatches.filter(
          (candidate) => Boolean(candidate.streamUrl) && isStrictCrossSourceMatch(track, candidate),
        ),
      );
      if (strict[0]) return strict[0];
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Single Radio Source Rule:
 * - When sourceMode === 'jiosaavn': uses JioSaavn recommendations only (zero YouTube calls).
 * - When sourceMode === 'both' or 'youtube': uses YouTube Music WEB_REMIX RDAMVM radio only
 *   (never merges JioSaavn recommendations into the same UP NEXT batch).
 * All results are deduplicated and filtered against the currently playing track.
 */
export async function fetchRelatedTracks(track: Track, settings: AppSettings): Promise<Track[]> {
  if (track.source === 'local') return [];
  const sourceMode = settings.sourceMode || 'both';

  try {
    if (sourceMode === 'jiosaavn') {
      const primaryArtist = track.artist.split(',')[0]?.trim() || track.title;
      const saavnRadio = await searchSaavn(primaryArtist, {
        preferredQuality: settings.preferredQuality,
        apiOverride: settings.saavnApiOverride,
        limit: 25,
      });
      return filterOutExistingTracks(saavnRadio, [track]).slice(0, 20);
    }

    let videoId =
      track.source === 'youtube' ? track.videoId || track.id.replace(/^yt_/, '') : '';

    if (!videoId) {
      const cleanTitle = normalizeTitleText(track.title) || track.title;
      const primaryArtist = track.artist.split(',')[0]?.trim() || '';
      const q = `${cleanTitle} ${primaryArtist}`.trim();
      const ytHits = await searchYouTube(q, {
        customInstances: settings.pipedInstances,
        limit: 3,
      });
      videoId = ytHits[0]?.videoId || ytHits[0]?.id.replace(/^yt_/, '') || '';
    }

    if (!videoId) return [];

    const radio = await fetchYouTubeMusicRadio(videoId, 25);
    const exclude: Track[] = [
      track,
      { ...track, id: `yt_${videoId}`, videoId },
    ];
    return filterOutExistingTracks(radio, exclude);
  } catch {
    return [];
  }
}
