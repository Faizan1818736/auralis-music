import type { AppSettings, ArtistDetail, CatalogArtist, CatalogProvider, Track } from '../types/music';
import { fetchArtistDetail } from './musicProvider';
import { searchYouTubeMusic } from './youtubeApi';
import { searchSaavn, searchSaavnArtists } from './saavnApi';

export interface ArtistProfileTarget {
  name: string;
  browseId?: string;
  provider?: CatalogProvider;
  artworkUrl?: string;
}

const MAX_CACHE_ENTRIES = 50;
const profileCache = new Map<string, ArtistDetail>();

function normalizeKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/g, ' ')
    .trim();
}

function getCached(key: string): ArtistDetail | undefined {
  const val = profileCache.get(key);
  if (!val) return undefined;
  // Refresh LRU recency
  profileCache.delete(key);
  profileCache.set(key, val);
  return val;
}

function setCached(key: string, detail: ArtistDetail): void {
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

async function fetchFallbackSongsByArtist(
  artistName: string,
  settings: AppSettings,
): Promise<Track[]> {
  const target = normalizeKey(artistName);
  const scoreAndFilter = (tracks: Track[]): Track[] => {
    const matched = tracks.filter((t) => {
      const a = normalizeKey(t.artist);
      return a.includes(target) || target.includes(a);
    });
    return matched.length >= 3 ? matched : tracks;
  };

  if (settings.sourceMode === 'jiosaavn') {
    const saavn = await searchSaavn(artistName, {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
      limit: 20,
    }).catch(() => []);
    return scoreAndFilter(saavn);
  }

  const ytRes = await searchYouTubeMusic(artistName, 'songs', {
    limit: 20,
    customInstances: settings.pipedInstances,
  }).catch(() => null);
  const ytSongs = ytRes?.songs || [];
  if (ytSongs.length > 0) return scoreAndFilter(ytSongs);

  if (settings.sourceMode !== 'youtube') {
    const saavn = await searchSaavn(artistName, {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
      limit: 20,
    }).catch(() => []);
    return scoreAndFilter(saavn);
  }

  return [];
}

/**
 * Resolves a full ArtistDetail from either a direct browseId (`UC...` or JioSaavn artistId)
 * or an artist name string, with LRU caching (max 50 entries) and sparse-metadata fallback.
 */
export async function resolveArtistProfile(
  target: ArtistProfileTarget,
  settings: AppSettings,
): Promise<ArtistDetail> {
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

  // 1) Direct browseId lookup when already known
  if (target.browseId && target.provider) {
    detail = await fetchArtistDetail(target.provider, target.browseId, settings).catch(() => null);
  }

  // 2) Resolve via YouTube Music artist search (UC...) when not strictly JioSaavn-only
  if ((!detail || detail.topSongs.length === 0) && settings.sourceMode !== 'jiosaavn') {
    const ytSearch = await searchYouTubeMusic(cleanName, 'artists', {
      limit: 6,
      customInstances: settings.pipedInstances,
    }).catch(() => null);
    const bestYt = ytSearch ? pickBestArtistMatch(cleanName, ytSearch.artists) : null;
    if (bestYt?.browseId) {
      const ytDetail = await fetchArtistDetail('youtube', bestYt.browseId, settings).catch(() => null);
      if (ytDetail && (ytDetail.topSongs.length > 0 || ytDetail.albums.length > 0)) {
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
        };
      }
    }
  }

  // 3) JioSaavn artist fallback when YT is unavailable/sparse (or JioSaavn-only mode)
  if ((!detail || detail.topSongs.length === 0) && settings.sourceMode !== 'youtube') {
    const saavnArtists = await searchSaavnArtists(cleanName, {
      apiOverride: settings.saavnApiOverride,
      limit: 6,
    }).catch(() => []);
    const bestSaavn = pickBestArtistMatch(cleanName, saavnArtists);
    if (bestSaavn?.browseId) {
      const saavnDetail = await fetchArtistDetail('saavn', bestSaavn.browseId, settings).catch(() => null);
      if (saavnDetail && (saavnDetail.topSongs.length > 0 || saavnDetail.albums.length > 0)) {
        detail = {
          ...saavnDetail,
          name: saavnDetail.name || bestSaavn.name || cleanName,
          artworkUrl: saavnDetail.artworkUrl || bestSaavn.artworkUrl || target.artworkUrl || '',
        };
      }
    }
  }

  // 4) Graceful song-search fallback if channel browse returned sparse metadata
  if (!detail) {
    const fallbackSongs = await fetchFallbackSongsByArtist(cleanName, settings);
    detail = {
      id: `artist_fallback_${normalizeKey(cleanName)}`,
      provider: settings.sourceMode === 'jiosaavn' ? 'saavn' : 'youtube',
      name: cleanName,
      subtitle: fallbackSongs.length > 0 ? `${fallbackSongs.length} top songs` : 'Artist',
      artworkUrl: target.artworkUrl || fallbackSongs[0]?.artworkUrl || '',
      topSongs: fallbackSongs,
      albums: [],
    };
  } else if (detail.topSongs.length === 0) {
    const fallbackSongs = await fetchFallbackSongsByArtist(detail.name || cleanName, settings);
    detail = {
      ...detail,
      topSongs: fallbackSongs,
      artworkUrl: detail.artworkUrl || fallbackSongs[0]?.artworkUrl || '',
    };
  }

  // Cache under both direct id key and name key (LRU max 50)
  if (detail.topSongs.length > 0 || detail.albums.length > 0) {
    if (idKey) setCached(idKey, detail);
    setCached(nameKey, detail);
  }

  return detail;
}
