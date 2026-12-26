import type {
  AppSettings,
  ArtistDetail,
  CatalogAlbum,
  CatalogArtist,
  CatalogPlaylist,
  CatalogProvider,
  CatalogSearchResult,
  CollectionDetail,
  HomeSection,
  SearchCategory,
  SearchFilter,
  TopResultItem,
  Track,
} from '../types/music';
import { dedupeTracks, filterOutExistingTracks } from '../utils/dedupe';
import {
  fetchSaavnAlbumDetails,
  fetchSaavnArtistDetails,
  fetchSaavnPlaylistDetails,
  fetchSaavnSongDetails,
  searchSaavn,
  searchSaavnAlbums,
  searchSaavnArtists,
  searchSaavnPlaylists,
} from './saavnApi';
import {
  browseYouTubeMusicArtist,
  browseYouTubeMusicCollection,
  fetchYouTubeMusicRadio,
  isStreamUrlExpired,
  recordYouTubeDiagEvent,
  resolveYouTubeStream,
  searchYouTube,
  searchYouTubeMusic,
} from './youtubeApi';
import {
  filterAndRankTracks,
  isArtistBlockedAsSeed,
  isTrackDismissed,
} from './notInterestedStore';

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

const HOME_FEED_CACHE_KEY = 'auralis_home_feed_cache_v1';
const ENGLISH_PICKS_CACHE_KEY = 'auralis_english_picks_v1';
const HOME_CACHE_TTL_MS = 10 * 60 * 1000;

interface CachedHomeFeed {
  key: string;
  sections: HomeSection[];
  fetchedAt: number;
}

let homeFeedCache: CachedHomeFeed | null = null;

function readHomeFeedCache(): CachedHomeFeed | null {
  if (homeFeedCache) return homeFeedCache;
  try {
    const raw = localStorage.getItem(HOME_FEED_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedHomeFeed;
    if (parsed && typeof parsed.key === 'string' && Array.isArray(parsed.sections)) {
      homeFeedCache = parsed;
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

function writeHomeFeedCache(entry: CachedHomeFeed): void {
  homeFeedCache = entry;
  try {
    const compact: CachedHomeFeed = {
      ...entry,
      sections: entry.sections.map((s) => ({
        ...s,
        tracks: s.tracks.map((t) => ({ ...t, streamUrl: '' })),
      })),
    };
    localStorage.setItem(HOME_FEED_CACHE_KEY, JSON.stringify(compact));
  } catch {
    // ignore quota errors
  }
}

export function clearHomeFeedCache(): void {
  homeFeedCache = null;
  try {
    localStorage.removeItem(HOME_FEED_CACHE_KEY);
    localStorage.removeItem(ENGLISH_PICKS_CACHE_KEY);
  } catch {
    // ignore
  }
}

export interface HomeFeedResult {
  sections: HomeSection[];
  error?: string;
}

const HOME_QUERIES: { id: string; title: string; subtitle: string; query: string }[] = [
  { id: 'trending', title: 'Trending Now', subtitle: 'Popular tracks right now', query: 'Top Trending Songs India' },
  { id: 'fresh', title: 'Fresh Releases', subtitle: 'Latest drops to discover', query: 'New Music Releases 2026' },
  { id: 'acoustic', title: 'Acoustic & Chill', subtitle: 'Easy listening sessions', query: 'Acoustic Chill Songs' },
  { id: 'global', title: 'Global Charts', subtitle: 'Worldwide favorites', query: 'Global Top Pop Hits' },
];

function homeCacheKey(settings: AppSettings): string {
  const sourceMode = settings.sourceMode || 'both';
  return `${sourceMode}|${settings.preferredQuality}|${settings.saavnApiOverride.trim()}|${settings.pipedInstances.trim()}`;
}

export function getCachedHomeFeed(settings: AppSettings): HomeSection[] {
  const cached = readHomeFeedCache();
  if (!cached || cached.key !== homeCacheKey(settings) || cached.sections.length === 0) {
    return [];
  }
  return cached.sections
    .map((sec) => ({ ...sec, tracks: filterAndRankTracks(sec.tracks) }))
    .filter((sec) => sec.tracks.length > 0);
}

export async function loadHomeFeed(
  settings: AppSettings,
  options: { forceRefresh?: boolean } = {},
): Promise<HomeFeedResult> {
  const sourceMode = settings.sourceMode || 'both';
  const cacheKey = homeCacheKey(settings);
  const filterSections = (secs: HomeSection[]): HomeSection[] =>
    secs
      .map((sec) => ({ ...sec, tracks: filterAndRankTracks(sec.tracks) }))
      .filter((sec) => sec.tracks.length > 0);

  const cached = readHomeFeedCache();
  if (
    !options.forceRefresh &&
    cached &&
    cached.key === cacheKey &&
    cached.sections.length > 0 &&
    Date.now() - cached.fetchedAt < HOME_CACHE_TTL_MS
  ) {
    return { sections: filterSections(cached.sections) };
  }

  const eligibleQueries = HOME_QUERIES.filter((cfg) => !isArtistBlockedAsSeed(cfg.query));
  const activeQueries = eligibleQueries.length > 0 ? eligibleQueries : HOME_QUERIES;

  const settled = await Promise.allSettled(
    activeQueries.map((cfg) =>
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
        const cfg = activeQueries[idx];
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
    writeHomeFeedCache({ key: cacheKey, sections, fetchedAt: Date.now() });
    return { sections: filterSections(sections) };
  }

  if (cached && cached.key === cacheKey && cached.sections.length > 0) {
    return { sections: filterSections(cached.sections), error: firstError || 'Refresh failed' };
  }

  return {
    sections: [],
    error: firstError || (sourceMode === 'youtube' ? 'Unable to reach YouTube' : 'Unable to reach JioSaavn'),
  };
}

interface CachedEnglishPicks {
  key: string;
  section: HomeSection;
  fetchedAt: number;
}

const ASCII_ENGLISH_RE = /^[A-Za-z0-9\s'".,!?()\-&/]+$/;
const HINDI_HINT_RE =
  /\b(bollywood|hindi|punjabi|haryanvi|bhojpuri|tamil|telugu|arijit|darshan|shreya|pritam|jubin|atif|vishal|badshah|diljit|ap dhillon|karan aujla)\b/i;

function isLikelyEnglishTrack(t: Track): boolean {
  if (!t?.title || !t?.artist) return false;
  if (!ASCII_ENGLISH_RE.test(t.title)) return false;
  if (HINDI_HINT_RE.test(`${t.title} ${t.artist} ${t.album || ''}`)) return false;
  return true;
}

export function getCachedEnglishPicks(settings: AppSettings): HomeSection | null {
  try {
    const raw = localStorage.getItem(ENGLISH_PICKS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedEnglishPicks;
    if (parsed && parsed.key === (settings.sourceMode || 'both') && parsed.section?.tracks?.length) {
      return {
        ...parsed.section,
        tracks: filterAndRankTracks(parsed.section.tracks),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

export async function loadEnglishPicksShelf(
  settings: AppSettings,
  seedTracks: Track[] = [],
  options: { forceRefresh?: boolean } = {},
): Promise<HomeSection | null> {
  const sourceMode = settings.sourceMode || 'both';
  if (!options.forceRefresh) {
    try {
      const raw = localStorage.getItem(ENGLISH_PICKS_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as CachedEnglishPicks;
        if (
          parsed &&
          parsed.key === sourceMode &&
          parsed.section?.tracks?.length > 0 &&
          Date.now() - parsed.fetchedAt < HOME_CACHE_TTL_MS
        ) {
          return {
            ...parsed.section,
            tracks: filterAndRankTracks(parsed.section.tracks),
          };
        }
      }
    } catch {
      // ignore
    }
  }

  const englishArtists = Array.from(
    new Set(
      seedTracks
        .filter(isLikelyEnglishTrack)
        .map((t) => (t.artist.split(',')[0] || '').trim())
        .filter((a) => a && a.length > 2 && !isArtistBlockedAsSeed(a)),
    ),
  ).slice(0, 2);

  const queries =
    englishArtists.length > 0
      ? [`${englishArtists[0]} best songs`, 'Top English Hits']
      : ['Top English Pop Hits', 'English Indie Chill Songs'];

  const settled = await Promise.allSettled(
    queries.map((q) =>
      sourceMode === 'youtube'
        ? searchYouTube(q, { customInstances: settings.pipedInstances, limit: 10 })
        : searchSaavn(q, {
            preferredQuality: settings.preferredQuality,
            apiOverride: settings.saavnApiOverride,
            limit: 10,
          }),
    ),
  );

  const collected: Track[] = [];
  for (const res of settled) {
    if (res.status === 'fulfilled') collected.push(...res.value);
  }
  const tracks = filterAndRankTracks(dedupeTracks(collected)).slice(0, 14);
  if (tracks.length === 0) return null;

  const section: HomeSection = {
    id: 'english-picks',
    title: 'English Picks',
    subtitle:
      englishArtists.length > 0
        ? `Inspired by ${englishArtists.join(' & ')}`
        : 'Pop, indie & global favorites',
    tracks,
  };

  try {
    const payload: CachedEnglishPicks = {
      key: sourceMode,
      section: { ...section, tracks: tracks.map((t) => ({ ...t, streamUrl: '' })) },
      fetchedAt: Date.now(),
    };
    localStorage.setItem(ENGLISH_PICKS_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // ignore
  }

  return section;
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
      loudnessDb: resolved.loudnessDb,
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
 * Automatic recovery fallback invoked ONLY when a YouTube track still fails to resolve
 * after the fresh-session retry (and Piped fallback). Searches JioSaavn with cleaned
 * title + primary artist, requires a high-confidence title & artist match, and logs
 * `Auto-recovered via JioSaavn` in Diagnostics.
 */
export async function findJioSaavnFallbackForYouTube(
  track: Track,
  settings: AppSettings,
): Promise<Track | null> {
  if (track.source !== 'youtube') return null;
  if ((settings.sourceMode || 'both') === 'youtube') return null;

  const cleanTitle = normalizeTitleText(
    splitYouTubeSegments(track.title)[0] || track.title,
  );
  const primaryArtist = track.artist.replace(/\s*-\s*topic$/i, '').split(',')[0]?.trim() || '';
  const query = `${cleanTitle || track.title} ${primaryArtist}`.trim();
  if (!query) return null;

  try {
    const candidates = await searchSaavn(query, {
      preferredQuality: '320k',
      apiOverride: settings.saavnApiOverride,
      limit: 10,
    });

    const sourceVariants = detectVariantTags(track.title);
    const matching = candidates
      .filter((candidate) => {
        if (!candidate.streamUrl) return false;
        if (sourceVariants.length > 0) {
          const candVariants = new Set(detectVariantTags(candidate.title));
          if (!sourceVariants.every((tag) => candVariants.has(tag))) return false;
        }
        if (!titlesMatch(candidate.title, track.title)) return false;
        if (!artistsOverlap(candidate.artist, track.artist, track.title)) return false;
        if (track.durationSec > 0 && candidate.durationSec > 0) {
          if (Math.abs(track.durationSec - candidate.durationSec) > 25) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (!track.durationSec) return 0;
        const da = a.durationSec ? Math.abs(a.durationSec - track.durationSec) : 9999;
        const db = b.durationSec ? Math.abs(b.durationSec - track.durationSec) : 9999;
        return da - db;
      });

    const picked = matching[0];
    if (!picked) return null;

    recordYouTubeDiagEvent(
      `Auto-recovered via JioSaavn: "${track.title}" -> "${picked.title}" (${picked.artist})`,
    );
    return {
      ...picked,
      artworkUrl: picked.artworkUrl || track.artworkUrl,
      originalArtworkUrl: picked.originalArtworkUrl || track.originalArtworkUrl,
      sourceDetail: 'Auto-recovered via JioSaavn',
    };
  } catch {
    return null;
  }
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
  // Never seed radio from a dismissed track or heavily penalized artist (penalty >= 3)
  if (isTrackDismissed(track) || isArtistBlockedAsSeed(track.artist)) return [];
  const sourceMode = settings.sourceMode || 'both';

  try {
    if (sourceMode === 'jiosaavn') {
      const primaryArtist = track.artist.split(',')[0]?.trim() || track.title;
      const saavnRadio = await searchSaavn(primaryArtist, {
        preferredQuality: settings.preferredQuality,
        apiOverride: settings.saavnApiOverride,
        limit: 25,
      });
      return filterAndRankTracks(filterOutExistingTracks(saavnRadio, [track])).slice(0, 20);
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
    return filterAndRankTracks(filterOutExistingTracks(radio, exclude));
  } catch {
    return [];
  }
}

function dedupeCatalogByName<T extends { id: string }>(
  items: T[],
  keyFn: (item: T) => string,
): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const k = keyFn(item);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

function pickSaavnTopResult(
  query: string,
  songs: Track[],
  artists: CatalogArtist[],
  albums: CatalogAlbum[],
  playlists: CatalogPlaylist[],
): TopResultItem | null {
  const qNorm = normalizeTitleText(query);
  if (qNorm) {
    const exactArtist = artists.find((a) => normalizeTitleText(a.name) === qNorm);
    if (exactArtist) {
      return { kind: 'artist', artist: exactArtist, subtitle: exactArtist.subtitle || 'Artist' };
    }
    const exactAlbum = albums.find((a) => normalizeTitleText(a.title) === qNorm);
    if (exactAlbum) {
      return { kind: 'album', album: exactAlbum, subtitle: exactAlbum.subtitle || `Album • ${exactAlbum.artist}` };
    }
  }
  if (songs[0]) {
    return { kind: 'song', track: songs[0], subtitle: `Song • ${songs[0].artist}` };
  }
  if (artists[0]) {
    return { kind: 'artist', artist: artists[0], subtitle: artists[0].subtitle || 'Artist' };
  }
  if (albums[0]) {
    return { kind: 'album', album: albums[0], subtitle: albums[0].subtitle || `Album • ${albums[0].artist}` };
  }
  if (playlists[0]) {
    return { kind: 'playlist', playlist: playlists[0], subtitle: playlists[0].subtitle || 'Playlist' };
  }
  return null;
}

/**
 * Categorized YouTube Music-style search respecting `settings.sourceMode`.
 * Captures `chipCloudRenderer` params from `WEB_REMIX` for accurate sub-tab filtering.
 */
export async function unifiedCatalogSearch(
  query: string,
  category: SearchCategory,
  settings: AppSettings,
  chipParams?: Partial<Record<Exclude<SearchCategory, 'all'>, string>>,
): Promise<CatalogSearchResult> {
  const trimmed = query.trim();
  const empty: CatalogSearchResult = {
    topResult: null,
    songs: [],
    videos: [],
    artists: [],
    albums: [],
    playlists: [],
    chipParams: chipParams || {},
  };
  if (!trimmed) return empty;

  const sourceMode = settings.sourceMode || 'both';
  const activeChip = category !== 'all' ? chipParams?.[category] : undefined;

  // 1) JioSaavn-only mode
  if (sourceMode === 'jiosaavn') {
    const saavnOpts = { apiOverride: settings.saavnApiOverride, limit: 24 };
    if (category === 'songs' || category === 'videos') {
      const songs = dedupeTracks(
        await searchSaavn(trimmed, {
          preferredQuality: settings.preferredQuality,
          apiOverride: settings.saavnApiOverride,
          limit: 25,
        }),
      );
      return { ...empty, songs };
    }
    if (category === 'artists') {
      return { ...empty, artists: await searchSaavnArtists(trimmed, saavnOpts) };
    }
    if (category === 'albums') {
      return { ...empty, albums: await searchSaavnAlbums(trimmed, saavnOpts) };
    }
    if (category === 'playlists') {
      return { ...empty, playlists: await searchSaavnPlaylists(trimmed, saavnOpts) };
    }

    const [songsRes, artistsRes, albumsRes, playlistsRes] = await Promise.allSettled([
      searchSaavn(trimmed, {
        preferredQuality: settings.preferredQuality,
        apiOverride: settings.saavnApiOverride,
        limit: 20,
      }),
      searchSaavnArtists(trimmed, { apiOverride: settings.saavnApiOverride, limit: 6 }),
      searchSaavnAlbums(trimmed, { apiOverride: settings.saavnApiOverride, limit: 8 }),
      searchSaavnPlaylists(trimmed, { apiOverride: settings.saavnApiOverride, limit: 8 }),
    ]);

    const songs = songsRes.status === 'fulfilled' ? dedupeTracks(songsRes.value) : [];
    const artists = artistsRes.status === 'fulfilled' ? artistsRes.value : [];
    const albums = albumsRes.status === 'fulfilled' ? albumsRes.value : [];
    const playlists = playlistsRes.status === 'fulfilled' ? playlistsRes.value : [];

    if (songs.length === 0 && artists.length === 0 && albums.length === 0 && playlists.length === 0) {
      if (songsRes.status === 'rejected') throw songsRes.reason;
    }

    return {
      topResult: pickSaavnTopResult(trimmed, songs, artists, albums, playlists),
      songs,
      videos: [],
      artists,
      albums,
      playlists,
      chipParams: {},
    };
  }

  // 2) YouTube-only mode (`WEB_REMIX`)
  if (sourceMode === 'youtube') {
    const yt = await searchYouTubeMusic(trimmed, category, {
      chipParams: activeChip,
      limit: 25,
      customInstances: settings.pipedInstances,
    });
    return {
      ...yt,
      songs: dedupeTracks(yt.songs),
      videos: dedupeTracks(yt.videos),
      chipParams: { ...chipParams, ...yt.chipParams },
    };
  }

  // 3) Both mode: combine JioSaavn + YouTube Music WEB_REMIX seamlessly
  if (category === 'videos') {
    const yt = await searchYouTubeMusic(trimmed, 'videos', {
      chipParams: activeChip,
      limit: 25,
      customInstances: settings.pipedInstances,
    });
    return {
      ...empty,
      videos: dedupeTracks(yt.videos),
      chipParams: { ...chipParams, ...yt.chipParams },
    };
  }

  if (category === 'songs') {
    const [saavnRes, ytRes] = await Promise.allSettled([
      searchSaavn(trimmed, {
        preferredQuality: settings.preferredQuality,
        apiOverride: settings.saavnApiOverride,
        limit: 18,
      }),
      searchYouTubeMusic(trimmed, 'songs', {
        chipParams: activeChip,
        limit: 18,
        customInstances: settings.pipedInstances,
      }),
    ]);
    const saavnTracks = saavnRes.status === 'fulfilled' ? dedupeTracks(saavnRes.value) : [];
    const ytTracks = ytRes.status === 'fulfilled' ? dedupeTracks(ytRes.value.songs) : [];
    const mergedChips = {
      ...chipParams,
      ...(ytRes.status === 'fulfilled' ? ytRes.value.chipParams : {}),
    };
    return {
      ...empty,
      songs: dedupeTracks(interleaveSmartMix(saavnTracks, ytTracks)),
      chipParams: mergedChips,
    };
  }

  if (category === 'artists') {
    const [ytRes, saavnRes] = await Promise.allSettled([
      searchYouTubeMusic(trimmed, 'artists', {
        chipParams: activeChip,
        limit: 15,
        customInstances: settings.pipedInstances,
      }),
      searchSaavnArtists(trimmed, { apiOverride: settings.saavnApiOverride, limit: 15 }),
    ]);
    const ytArtists = ytRes.status === 'fulfilled' ? ytRes.value.artists : [];
    const saavnArtists = saavnRes.status === 'fulfilled' ? saavnRes.value : [];
    return {
      ...empty,
      artists: dedupeCatalogByName([...saavnArtists, ...ytArtists], (a) => normalizeArtistText(a.name) || a.name.toLowerCase()),
      chipParams: {
        ...chipParams,
        ...(ytRes.status === 'fulfilled' ? ytRes.value.chipParams : {}),
      },
    };
  }

  if (category === 'albums') {
    const [saavnRes, ytRes] = await Promise.allSettled([
      searchSaavnAlbums(trimmed, { apiOverride: settings.saavnApiOverride, limit: 15 }),
      searchYouTubeMusic(trimmed, 'albums', {
        chipParams: activeChip,
        limit: 15,
        customInstances: settings.pipedInstances,
      }),
    ]);
    const saavnAlbums = saavnRes.status === 'fulfilled' ? saavnRes.value : [];
    const ytAlbums = ytRes.status === 'fulfilled' ? ytRes.value.albums : [];
    return {
      ...empty,
      albums: dedupeCatalogByName(
        [...saavnAlbums, ...ytAlbums],
        (a) => `${normalizeTitleText(a.title)}::${normalizeArtistText(a.artist)}`,
      ),
      chipParams: {
        ...chipParams,
        ...(ytRes.status === 'fulfilled' ? ytRes.value.chipParams : {}),
      },
    };
  }

  if (category === 'playlists') {
    const [ytRes, saavnRes] = await Promise.allSettled([
      searchYouTubeMusic(trimmed, 'playlists', {
        chipParams: activeChip,
        limit: 15,
        customInstances: settings.pipedInstances,
      }),
      searchSaavnPlaylists(trimmed, { apiOverride: settings.saavnApiOverride, limit: 15 }),
    ]);
    const ytPlaylists = ytRes.status === 'fulfilled' ? ytRes.value.playlists : [];
    const saavnPlaylists = saavnRes.status === 'fulfilled' ? saavnRes.value : [];
    return {
      ...empty,
      playlists: dedupeCatalogByName(
        [...ytPlaylists, ...saavnPlaylists],
        (p) => `${normalizeTitleText(p.title)}::${normalizeArtistText(p.author || '')}`,
      ),
      chipParams: {
        ...chipParams,
        ...(ytRes.status === 'fulfilled' ? ytRes.value.chipParams : {}),
      },
    };
  }

  // `all` tab in `both` mode
  const [saavnSongsRes, ytAllRes, saavnAlbumsRes, saavnArtistsRes] = await Promise.allSettled([
    searchSaavn(trimmed, {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
      limit: 16,
    }),
    searchYouTubeMusic(trimmed, 'all', {
      limit: 18,
      customInstances: settings.pipedInstances,
    }),
    searchSaavnAlbums(trimmed, { apiOverride: settings.saavnApiOverride, limit: 6 }),
    searchSaavnArtists(trimmed, { apiOverride: settings.saavnApiOverride, limit: 4 }),
  ]);

  const saavnSongs = saavnSongsRes.status === 'fulfilled' ? dedupeTracks(saavnSongsRes.value) : [];
  const ytAll = ytAllRes.status === 'fulfilled' ? ytAllRes.value : empty;
  const saavnAlbums = saavnAlbumsRes.status === 'fulfilled' ? saavnAlbumsRes.value : [];
  const saavnArtists = saavnArtistsRes.status === 'fulfilled' ? saavnArtistsRes.value : [];

  const mergedSongs = dedupeTracks(interleaveSmartMix(saavnSongs, ytAll.songs));
  const mergedArtists = dedupeCatalogByName(
    [...ytAll.artists, ...saavnArtists],
    (a) => normalizeArtistText(a.name) || a.name.toLowerCase(),
  );
  const mergedAlbums = dedupeCatalogByName(
    [...saavnAlbums, ...ytAll.albums],
    (a) => `${normalizeTitleText(a.title)}::${normalizeArtistText(a.artist)}`,
  );

  if (
    mergedSongs.length === 0 &&
    ytAll.videos.length === 0 &&
    mergedArtists.length === 0 &&
    mergedAlbums.length === 0 &&
    ytAll.playlists.length === 0
  ) {
    if (saavnSongsRes.status === 'rejected' && ytAllRes.status === 'rejected') {
      throw saavnSongsRes.reason || ytAllRes.reason;
    }
  }

  // Prefer Top Result from YouTube Music card shelf or first JioSaavn song/exact match
  const topResult: TopResultItem | null =
    ytAll.topResult ||
    pickSaavnTopResult(trimmed, mergedSongs, mergedArtists, mergedAlbums, ytAll.playlists);

  return {
    topResult,
    songs: mergedSongs,
    videos: dedupeTracks(ytAll.videos),
    artists: mergedArtists,
    albums: mergedAlbums,
    playlists: ytAll.playlists,
    chipParams: { ...chipParams, ...ytAll.chipParams },
  };
}

export async function fetchCollectionDetail(
  provider: CatalogProvider,
  kind: 'album' | 'playlist',
  browseId: string,
  settings: AppSettings,
): Promise<CollectionDetail | null> {
  if (provider === 'youtube') {
    return browseYouTubeMusicCollection(browseId, 300);
  }
  const opts = {
    preferredQuality: settings.preferredQuality,
    apiOverride: settings.saavnApiOverride,
  };
  return kind === 'album'
    ? fetchSaavnAlbumDetails(browseId, opts)
    : fetchSaavnPlaylistDetails(browseId, opts);
}

export async function fetchArtistDetail(
  provider: CatalogProvider,
  browseId: string,
  settings: AppSettings,
): Promise<ArtistDetail | null> {
  if (provider === 'youtube') {
    return browseYouTubeMusicArtist(browseId);
  }
  return fetchSaavnArtistDetails(browseId, {
    preferredQuality: settings.preferredQuality,
    apiOverride: settings.saavnApiOverride,
  });
}

function scoreImportMatch(targetTitle: string, targetArtist: string, candidate: Track): number {
  const tTitle = normalizeTitleText(targetTitle);
  const cTitle = normalizeTitleText(candidate.title);
  let score = 0;
  if (tTitle && cTitle) {
    if (tTitle === cTitle) score += 100;
    else if (cTitle.includes(tTitle) || tTitle.includes(cTitle)) score += 60;
    else {
      const tToks = tTitle.split(/\s+/).filter((w) => w.length >= 2);
      const cSet = new Set(cTitle.split(/\s+/));
      const overlap = tToks.filter((w) => cSet.has(w)).length;
      if (tToks.length > 0) score += Math.round((overlap / tToks.length) * 45);
    }
  }
  if (targetArtist) {
    if (artistsOverlap(targetArtist, candidate.artist, candidate.title)) score += 50;
  }
  if (candidate.durationSec > 0) score += 3;
  if (candidate.artworkUrl) score += 2;
  return score;
}

/**
 * Matches a single imported song (from Spotify or pasted text) against Auralis's
 * active search engine (`WEB_REMIX` Songs filter or JioSaavn based on `sourceMode`).
 */
export async function matchTrackForImport(
  title: string,
  artist: string,
  settings: AppSettings,
): Promise<Track | null> {
  const cleanTitle = title.trim();
  const cleanArtist = artist.trim();
  const query = `${cleanTitle} ${cleanArtist}`.trim();
  if (!query) return null;

  const sourceMode = settings.sourceMode || 'both';
  let candidates: Track[] = [];

  try {
    if (sourceMode === 'jiosaavn') {
      candidates = await searchSaavn(query, {
        preferredQuality: settings.preferredQuality,
        apiOverride: settings.saavnApiOverride,
        limit: 8,
      });
    } else if (sourceMode === 'youtube') {
      const yt = await searchYouTubeMusic(query, 'songs', {
        limit: 8,
        customInstances: settings.pipedInstances,
      });
      candidates = yt.songs.length > 0 ? yt.songs : yt.videos;
    } else {
      // 'both': prefer JioSaavn instant stream or WEB_REMIX Songs
      const [saavnRes, ytRes] = await Promise.allSettled([
        searchSaavn(query, {
          preferredQuality: settings.preferredQuality,
          apiOverride: settings.saavnApiOverride,
          limit: 5,
        }),
        searchYouTubeMusic(query, 'songs', {
          limit: 5,
          customInstances: settings.pipedInstances,
        }),
      ]);
      const s = saavnRes.status === 'fulfilled' ? saavnRes.value : [];
      const y = ytRes.status === 'fulfilled' ? ytRes.value.songs : [];
      candidates = [...s, ...y];
    }
  } catch {
    return null;
  }

  if (candidates.length === 0) return null;
  const ranked = [...candidates]
    .map((c) => ({ track: c, score: scoreImportMatch(cleanTitle, cleanArtist, c) }))
    .sort((a, b) => b.score - a.score);

  return ranked[0]?.track || candidates[0] || null;
}

