import type {
  AppSettings,
  ArtistDetail,
  CatalogArtist,
  CatalogPlaylist,
  CatalogProvider,
  Track,
} from '../types/music';
import { fetchArtistDetail } from './musicProvider';
import { browseYouTubeMusicCollection, searchYouTubeMusic } from './youtubeApi';
import { searchSaavn, searchSaavnArtists, searchSaavnPlaylists } from './saavnApi';

export interface ArtistProfileTarget {
  name: string;
  browseId?: string;
  provider?: CatalogProvider;
  artworkUrl?: string;
}

export interface ResolvedArtistProfile extends ArtistDetail {
  artistPlaylists: CatalogPlaylist[];
  allPlaylists: CatalogPlaylist[];
  topSongsLoadingMore?: boolean;
}

const MAX_CACHE_ENTRIES = 50;
const MAX_TOP_SONGS = 60;
const profileCache = new Map<string, ResolvedArtistProfile>();

function normalizeKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/g, ' ')
    .trim();
}

function playlistDedupKey(pl: CatalogPlaylist): string {
  const id = (pl.browseId || pl.id || '').toLowerCase().replace(/^vl/, '');
  return `${pl.provider}:${id}`;
}

function getCached(key: string): ResolvedArtistProfile | undefined {
  const val = profileCache.get(key);
  if (!val) return undefined;
  profileCache.delete(key);
  profileCache.set(key, val);
  return val;
}

function setCached(key: string, detail: ResolvedArtistProfile): void {
  if (!key) return;
  if (profileCache.has(key)) {
    profileCache.delete(key);
  } else if (profileCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = profileCache.keys().next().value;
    if (oldest) profileCache.delete(oldest);
  }
  profileCache.set(key, detail);
}

function pickBestArtistMatch(targetName: string, candidates: CatalogArtist[]): CatalogArtist | null {
  if (candidates.length === 0) return null;
  const target = normalizeKey(targetName);
  let best = candidates[0];
  let bestScore = -1;

  for (const c of candidates) {
    const name = normalizeKey(c.name);
    let score = 0;
    if (name === target) score += 100;
    else if (name.includes(target) || target.includes(name)) score += 55;
    if (c.browseId?.startsWith('UC')) score += 15;
    if (c.artworkUrl && !c.artworkUrl.startsWith('data:')) score += 5;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

function mergeDedupTracks(primary: Track[], extra: Track[], maxCount = MAX_TOP_SONGS): Track[] {
  const out: Track[] = [];
  const seenIds = new Set<string>();
  const seenVids = new Set<string>();

  for (const t of [...primary, ...extra]) {
    if (!t || !t.id) continue;
    const vid = t.videoId?.trim() || '';
    if (seenIds.has(t.id) || (vid && seenVids.has(vid))) continue;
    seenIds.add(t.id);
    if (vid) seenVids.add(vid);
    out.push(t);
    if (out.length >= maxCount) break;
  }
  return out;
}

function scorePlaylistRelevance(pl: CatalogPlaylist, artistNorm: string): number {
  const titleNorm = normalizeKey(pl.title);
  let score = 0;
  if (artistNorm && titleNorm.includes(artistNorm)) score += 50;
  if (/\b(best of|greatest|hits|top|essentials|mix|radio|special|romantic|lo[- ]?fi|classics)\b/i.test(pl.title)) {
    score += 20;
  }
  if (/youtube music/i.test(pl.author || '')) score += 15;
  if (pl.provider === 'youtube') score += 5;
  return score;
}

function dedupeAndRankPlaylists(
  primary: CatalogPlaylist[],
  extra: CatalogPlaylist[],
  excludeKeys: Set<string>,
  artistName: string,
  maxCount = 24,
): CatalogPlaylist[] {
  const artistNorm = normalizeKey(artistName);
  const seen = new Set<string>(excludeKeys);
  const deduped: CatalogPlaylist[] = [];

  for (const pl of primary) {
    const k = playlistDedupKey(pl);
    if (!pl.browseId || seen.has(k)) continue;
    seen.add(k);
    deduped.push(pl);
  }

  const rankedExtra: CatalogPlaylist[] = [];
  for (const pl of extra) {
    const k = playlistDedupKey(pl);
    if (!pl.browseId || seen.has(k)) continue;
    seen.add(k);
    rankedExtra.push(pl);
  }
  rankedExtra.sort((a, b) => scorePlaylistRelevance(b, artistNorm) - scorePlaylistRelevance(a, artistNorm));

  return [...deduped, ...rankedExtra].slice(0, maxCount);
}

async function fetchFallbackSongsByArtist(
  artistName: string,
  settings: AppSettings,
  limit = 40,
): Promise<Track[]> {
  const target = normalizeKey(artistName);
  const filterByArtist = (tracks: Track[]): Track[] => {
    const matched = tracks.filter((t) => {
      const a = normalizeKey(t.artist);
      return a.includes(target) || target.includes(a);
    });
    return matched.length >= 6 ? matched : tracks;
  };

  if (settings.sourceMode === 'jiosaavn') {
    const saavn = await searchSaavn(artistName, {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
      limit,
    }).catch(() => []);
    return filterByArtist(saavn);
  }

  const ytRes = await searchYouTubeMusic(artistName, 'songs', {
    limit,
    customInstances: settings.pipedInstances,
  }).catch(() => null);
  const ytSongs = ytRes?.songs || [];
  if (ytSongs.length > 0) return filterByArtist(ytSongs);

  if (settings.sourceMode !== 'youtube') {
    const saavn = await searchSaavn(artistName, {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
      limit,
    }).catch(() => []);
    return filterByArtist(saavn);
  }

  return [];
}

/**
 * Resolves an Artist Profile progressively:
 * 1. Emits initial preview (5 Top Songs + hero metadata + browse playlists) immediately via `onProgress`.
 * 2. Expands Top Songs in background via `bottomEndpoint` `VL...` /browse (up to 60 songs, with search fallback).
 * 3. Combines `"Playlists by {Artist}"` + `"Featured on"` + YT/JioSaavn playlist searches (deduped).
 */
export async function resolveArtistProfile(
  target: ArtistProfileTarget,
  settings: AppSettings,
  options?: { onProgress?: (partial: ResolvedArtistProfile) => void; isCancelled?: () => boolean },
): Promise<ResolvedArtistProfile> {
  const cleanName = target.name.trim();
  const idKey = target.browseId ? `${target.provider || 'youtube'}:${target.browseId}` : '';
  const nameKey = `name:${settings.sourceMode}:${normalizeKey(cleanName)}`;

  if (idKey) {
    const hit = getCached(idKey);
    if (hit) return hit;
  }
  const nameHit = getCached(nameKey);
  if (nameHit && !target.browseId) return nameHit;

  let detail: ArtistDetail | null = null;

  // Stage 1A: Direct browseId lookup when known
  if (target.browseId && target.provider) {
    detail = await fetchArtistDetail(target.provider, target.browseId, settings).catch(() => null);
  }

  // Stage 1B: Resolve via YouTube Music artist search (UC...) when not strictly JioSaavn-only
  if ((!detail || detail.topSongs.length === 0) && settings.sourceMode !== 'jiosaavn') {
    const ytSearch = await searchYouTubeMusic(cleanName, 'artists', {
      limit: 6,
      customInstances: settings.pipedInstances,
    }).catch(() => null);
    const bestYt = ytSearch ? pickBestArtistMatch(cleanName, ytSearch.artists) : null;
    if (bestYt?.browseId) {
      const ytDetail = await fetchArtistDetail('youtube', bestYt.browseId, settings).catch(() => null);
      if (ytDetail) {
        detail = {
          ...ytDetail,
          name: ytDetail.name && ytDetail.name !== 'Artist' ? ytDetail.name : bestYt.name || cleanName,
          artworkUrl: ytDetail.artworkUrl || bestYt.artworkUrl || target.artworkUrl || '',
          subtitle: ytDetail.subtitle || bestYt.subtitle,
        };
      } else if (!detail) {
        detail = {
          id: bestYt.id,
          provider: 'youtube',
          name: bestYt.name || cleanName,
          subtitle: bestYt.subtitle || 'Artist',
          artworkUrl: bestYt.artworkUrl || target.artworkUrl || '',
          topSongs: [],
          albums: [],
          artistPlaylists: [],
          featuredPlaylists: [],
        };
      }
    }
  }

  // Stage 1C: JioSaavn artist fallback when YT is unavailable/sparse (or JioSaavn-only mode)
  if ((!detail || detail.topSongs.length === 0) && settings.sourceMode !== 'youtube') {
    const saavnArtists = await searchSaavnArtists(cleanName, {
      apiOverride: settings.saavnApiOverride,
      limit: 6,
    }).catch(() => []);
    const bestSaavn = pickBestArtistMatch(cleanName, saavnArtists);
    if (bestSaavn?.browseId) {
      const saavnDetail = await fetchArtistDetail('saavn', bestSaavn.browseId, settings).catch(() => null);
      if (saavnDetail) {
        detail = {
          ...saavnDetail,
          name: saavnDetail.name || bestSaavn.name || cleanName,
          artworkUrl: saavnDetail.artworkUrl || bestSaavn.artworkUrl || target.artworkUrl || '',
        };
      }
    }
  }

  const resolvedName = detail?.name && detail.name !== 'Artist' ? detail.name : cleanName;
  const initialArtistPlaylists = detail?.artistPlaylists || [];
  const initialFeaturedPlaylists = detail?.featuredPlaylists || [];
  const artistPlKeys = new Set(initialArtistPlaylists.map(playlistDedupKey));
  const initialAllPlaylists = dedupeAndRankPlaylists(
    initialFeaturedPlaylists,
    [],
    artistPlKeys,
    resolvedName,
  );

  const partial: ResolvedArtistProfile = detail
    ? {
        ...detail,
        name: resolvedName,
        artworkUrl: detail.artworkUrl || target.artworkUrl || detail.topSongs[0]?.artworkUrl || '',
        artistPlaylists: initialArtistPlaylists,
        allPlaylists: initialAllPlaylists,
        topSongsLoadingMore: true,
      }
    : {
        id: `artist_fallback_${normalizeKey(cleanName)}`,
        provider: settings.sourceMode === 'jiosaavn' ? 'saavn' : 'youtube',
        name: cleanName,
        subtitle: 'Artist',
        artworkUrl: target.artworkUrl || '',
        topSongs: [],
        albums: [],
        artistPlaylists: [],
        allPlaylists: [],
        topSongsLoadingMore: true,
      };

  // Immediately render Stage 1 preview (5 Top Songs + Hero + browse playlists)
  if (!options?.isCancelled?.()) {
    options?.onProgress?.(partial);
  }

  // Stage 2: Parallel full Top Songs expansion + Featured/Community Playlists search
  const expandTopSongs = async (): Promise<Track[]> => {
    let expanded: Track[] = partial.topSongs;
    if (partial.topSongsBrowseId) {
      const fullCol = await browseYouTubeMusicCollection(
        partial.topSongsBrowseId,
        MAX_TOP_SONGS,
      ).catch(() => null);
      if (fullCol?.tracks?.length) {
        expanded = mergeDedupTracks(expanded, fullCol.tracks, MAX_TOP_SONGS);
      }
    }
    // Fallback / supplement if no bottomEndpoint or fewer than 12 songs returned
    if (expanded.length < 12) {
      const fallbackSongs = await fetchFallbackSongsByArtist(resolvedName, settings, 40);
      expanded = mergeDedupTracks(expanded, fallbackSongs, MAX_TOP_SONGS);
    }
    return expanded;
  };

  const fetchAllPlaylists = async (): Promise<CatalogPlaylist[]> => {
    const found: CatalogPlaylist[] = [];
    if (settings.sourceMode !== 'jiosaavn') {
      const ytPlRes = await searchYouTubeMusic(resolvedName, 'playlists', {
        limit: 20,
        customInstances: settings.pipedInstances,
      }).catch(() => null);
      if (ytPlRes?.playlists?.length) {
        found.push(...ytPlRes.playlists);
      }
    }
    if (found.length < 4 && settings.sourceMode !== 'youtube') {
      const saavnPls = await searchSaavnPlaylists(resolvedName, {
        apiOverride: settings.saavnApiOverride,
        limit: 15,
      }).catch(() => []);
      if (saavnPls.length > 0) found.push(...saavnPls);
    }
    return found;
  };

  const [songsRes, playlistsRes] = await Promise.allSettled([
    expandTopSongs(),
    fetchAllPlaylists(),
  ]);

  const fullTopSongs = songsRes.status === 'fulfilled' ? songsRes.value : partial.topSongs;
  const searchedPlaylists = playlistsRes.status === 'fulfilled' ? playlistsRes.value : [];

  // If /browse omitted channel playlists, pull any search playlists whose author clearly matches the artist
  const finalArtistPlaylists = [...initialArtistPlaylists];
  const seenArtistKeys = new Set(finalArtistPlaylists.map(playlistDedupKey));
  const artistNorm = normalizeKey(resolvedName);
  if (finalArtistPlaylists.length === 0 && artistNorm) {
    for (const pl of searchedPlaylists) {
      const authorNorm = normalizeKey(pl.author || '');
      const k = playlistDedupKey(pl);
      if (
        authorNorm &&
        (authorNorm === artistNorm || authorNorm.includes(artistNorm)) &&
        !seenArtistKeys.has(k) &&
        !/youtube music|jiosaavn|saavn/i.test(pl.author || '')
      ) {
        seenArtistKeys.add(k);
        finalArtistPlaylists.push(pl);
        if (finalArtistPlaylists.length >= 16) break;
      }
    }
  }

  const finalAllPlaylists = dedupeAndRankPlaylists(
    initialFeaturedPlaylists,
    searchedPlaylists,
    seenArtistKeys,
    resolvedName,
    24,
  );

  const enriched: ResolvedArtistProfile = {
    ...partial,
    topSongs: fullTopSongs,
    artworkUrl: partial.artworkUrl || fullTopSongs[0]?.artworkUrl || '',
    artistPlaylists: finalArtistPlaylists,
    allPlaylists: finalAllPlaylists,
    topSongsLoadingMore: false,
  };

  if (enriched.topSongs.length > 0 || enriched.allPlaylists.length > 0 || enriched.artistPlaylists.length > 0) {
    if (idKey) setCached(idKey, enriched);
    setCached(nameKey, enriched);
  }

  return enriched;
}
