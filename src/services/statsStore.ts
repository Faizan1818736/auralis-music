import type { AppSettings, Track } from '../types/music';
import { safeStorageGet, safeStorageSet } from '../utils/format';
import { searchSaavn } from './saavnApi';

const STATS_KEY = 'auralis_play_stats';
const MIX_CACHE_KEY = 'auralis_made_for_you';
const MAX_STAT_ENTRIES = 120;

export interface TrackPlayStat {
  track: Track;
  playCount: number;
  totalListenSec: number;
  lastPlayedAt: number;
}

export interface ArtistStat {
  artist: string;
  playCount: number;
  totalListenSec: number;
  artworkUrl: string;
  originalArtworkUrl?: string;
}

export interface MadeForYouMix {
  tracks: Track[];
  updatedAt: number;
  seedArtists: string[];
}

type StatsMap = Record<string, TrackPlayStat>;

function readStatsMap(): StatsMap {
  return safeStorageGet<StatsMap>(STATS_KEY, {});
}

function writeStatsMap(map: StatsMap): void {
  // Trim oldest low-count entries if growing too large
  const entries = Object.entries(map);
  if (entries.length > MAX_STAT_ENTRIES) {
    entries.sort((a, b) => b[1].lastPlayedAt - a[1].lastPlayedAt);
    const trimmed: StatsMap = {};
    for (const [k, v] of entries.slice(0, MAX_STAT_ENTRIES)) {
      trimmed[k] = v;
    }
    safeStorageSet(STATS_KEY, trimmed);
    return;
  }
  safeStorageSet(STATS_KEY, map);
}

/**
 * Records a valid play once a track plays >= 25 seconds (or >= 50% for short tracks).
 */
export function recordValidPlay(track: Track, listenedSec: number): TrackPlayStat | null {
  if (!track?.id) return null;
  const minRequired =
    track.durationSec > 0 && track.durationSec < 50 ? Math.max(8, track.durationSec * 0.5) : 25;
  if (listenedSec < minRequired) return null;

  const map = readStatsMap();
  const existing = map[track.id];
  const updated: TrackPlayStat = {
    track: {
      ...track,
      // Avoid storing stale blob URLs
      streamUrl: track.source === 'local' ? '' : track.streamUrl,
    },
    playCount: (existing?.playCount || 0) + 1,
    totalListenSec: (existing?.totalListenSec || 0) + Math.round(listenedSec),
    lastPlayedAt: Date.now(),
  };
  map[track.id] = updated;
  writeStatsMap(map);
  return updated;
}

/**
 * Adds incremental listening seconds to an already-counted play.
 */
export function addListenSeconds(trackId: string, extraSec: number): void {
  if (!trackId || extraSec <= 0) return;
  const map = readStatsMap();
  if (!map[trackId]) return;
  map[trackId].totalListenSec += Math.round(extraSec);
  map[trackId].lastPlayedAt = Date.now();
  writeStatsMap(map);
}

export function getTopTracks(limit = 25): TrackPlayStat[] {
  const map = readStatsMap();
  return Object.values(map)
    .sort((a, b) => {
      if (b.playCount !== a.playCount) return b.playCount - a.playCount;
      if (b.totalListenSec !== a.totalListenSec) return b.totalListenSec - a.totalListenSec;
      return b.lastPlayedAt - a.lastPlayedAt;
    })
    .slice(0, limit);
}

export function getFavoriteSong(): TrackPlayStat | null {
  return getTopTracks(1)[0] || null;
}

export function getFavoriteArtists(limit = 6): ArtistStat[] {
  const map = readStatsMap();
  const artistBuckets = new Map<string, ArtistStat>();

  for (const entry of Object.values(map)) {
    const primaryArtist = (entry.track.artist.split(',')[0] || entry.track.artist).trim();
    if (!primaryArtist || primaryArtist === 'Local Device Audio') continue;
    const key = primaryArtist.toLowerCase();
    const cur = artistBuckets.get(key);
    if (cur) {
      cur.playCount += entry.playCount;
      cur.totalListenSec += entry.totalListenSec;
      if (!cur.artworkUrl && entry.track.artworkUrl) {
        cur.artworkUrl = entry.track.artworkUrl;
        cur.originalArtworkUrl = entry.track.originalArtworkUrl;
      }
    } else {
      artistBuckets.set(key, {
        artist: primaryArtist,
        playCount: entry.playCount,
        totalListenSec: entry.totalListenSec,
        artworkUrl: entry.track.artworkUrl,
        originalArtworkUrl: entry.track.originalArtworkUrl,
      });
    }
  }

  return [...artistBuckets.values()]
    .sort((a, b) => {
      if (b.playCount !== a.playCount) return b.playCount - a.playCount;
      return b.totalListenSec - a.totalListenSec;
    })
    .slice(0, limit);
}

export function getCachedMadeForYou(): MadeForYouMix | null {
  const cached = safeStorageGet<MadeForYouMix | null>(MIX_CACHE_KEY, null);
  if (!cached || !Array.isArray(cached.tracks) || cached.tracks.length === 0) return null;
  return cached;
}

/**
 * Builds a 20-track "Made For You" auto-playlist blending top most-listened songs
 * with fresh recommendations fetched from JioSaavn based on the user's top 3-5 tracks.
 */
export async function buildMadeForYouMix(
  settings: AppSettings,
  options: { forceRefresh?: boolean; fallbackTracks?: Track[] } = {},
): Promise<MadeForYouMix> {
  if (!options.forceRefresh) {
    const cached = getCachedMadeForYou();
    if (cached && Date.now() - cached.updatedAt < 6 * 60 * 60 * 1000) {
      return cached;
    }
  }

  const topStats = getTopTracks(8);
  const topTracks = topStats.map((s) => s.track);
  const seedArtists = Array.from(
    new Set(
      topStats
        .slice(0, 5)
        .map((s) => (s.track.artist.split(',')[0] || '').trim())
        .filter((a) => a && a !== 'Local Device Audio'),
    ),
  ).slice(0, 4);

  const queries = seedArtists.length > 0 ? seedArtists : ['Arijit Singh', 'Darshan Raval', 'Bollywood Acoustic'];

  const settled = await Promise.allSettled(
    queries.map((artist) =>
      searchSaavn(`${artist} songs`, {
        preferredQuality: settings.preferredQuality,
        apiOverride: settings.saavnApiOverride,
        limit: 8,
      }),
    ),
  );

  const recs: Track[] = [];
  for (const res of settled) {
    if (res.status === 'fulfilled') {
      recs.push(...res.value);
    }
  }

  if (recs.length === 0 && options.fallbackTracks?.length) {
    recs.push(...options.fallbackTracks);
  }

  // Blend top listened tracks + fresh recommendations interleaved up to 20 tracks
  const blended: Track[] = [];
  const seen = new Set<string>();
  const addUnique = (t: Track) => {
    if (!seen.has(t.id)) {
      seen.add(t.id);
      blended.push(t);
    }
  };

  let ti = 0;
  let ri = 0;
  while (blended.length < 20 && (ti < topTracks.length || ri < recs.length)) {
    if (ti < topTracks.length) addUnique(topTracks[ti++]);
    if (blended.length >= 20) break;
    if (ri < recs.length) addUnique(recs[ri++]);
    if (blended.length >= 20) break;
    if (ri < recs.length) addUnique(recs[ri++]);
  }

  const mix: MadeForYouMix = {
    tracks: blended.slice(0, 20),
    updatedAt: Date.now(),
    seedArtists: queries,
  };

  if (mix.tracks.length > 0) {
    safeStorageSet(MIX_CACHE_KEY, mix);
  }
  return mix;
}
