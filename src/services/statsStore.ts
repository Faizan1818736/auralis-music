import type { AppSettings, MusicSource, Track } from '../types/music';
import { dedupeTracks } from '../utils/dedupe';
import { safeStorageGet, safeStorageSet } from '../utils/format';
import { searchSaavn } from './saavnApi';
import { searchYouTube } from './youtubeApi';
import {
  filterAndRankTracks,
  isArtistBlockedAsSeed,
  isTrackDismissed,
} from './notInterestedStore';
import {
  applyLanguageSafetyGate,
  buildRecommendations,
  detectTrackContext,
  enforceArtistSpacing,
  getAlgoMode,
} from './recommendationEngine';
import { scheduleCloudPush } from './cloudSyncService';

const STATS_KEY = 'auralis_play_stats';
const HISTORY_KEY = 'auralis_play_history';
const MIX_CACHE_KEY = 'auralis_made_for_you';
const MAX_STAT_ENTRIES = 120;
const MAX_HISTORY_ENTRIES = 2500;

export interface TrackPlayStat {
  track: Track;
  playCount: number;
  totalListenSec: number;
  lastPlayedAt: number;
}

export interface PlayHistoryEntry {
  trackId: string;
  title: string;
  artist: string;
  artwork: string;
  durationSec: number;
  listenedSec: number;
  source: MusicSource;
  timestamp: number;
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

export type WrappedMode = 'monthly' | 'yearly';

export interface WrappedPeriodOption {
  key: string;
  label: string;
  year: number;
  month?: number; // 0-11
}

export interface WrappedSummary {
  mode: WrappedMode;
  periodLabel: string;
  totalPlays: number;
  totalMinutes: number;
  activeDays: number;
  topTrack: {
    trackId: string;
    title: string;
    artist: string;
    artwork: string;
    playCount: number;
    minutes: number;
  } | null;
  topSongs: Array<{
    trackId: string;
    title: string;
    artist: string;
    artwork: string;
    playCount: number;
    minutes: number;
  }>;
  topArtists: Array<{
    artist: string;
    playCount: number;
    minutes: number;
    artwork: string;
  }>;
  peakTimeLabel: 'Morning' | 'Afternoon' | 'Evening' | 'Late Night';
  peakTimeDesc: string;
  sourceSplit: {
    saavnPlays: number;
    ytPlays: number;
    localPlays: number;
    saavnPct: number;
    ytPct: number;
  };
  personaTitle: string;
}

type StatsMap = Record<string, TrackPlayStat>;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function readStatsMap(): StatsMap {
  return safeStorageGet<StatsMap>(STATS_KEY, {});
}

function writeStatsMap(map: StatsMap): void {
  const entries = Object.entries(map);
  if (entries.length > MAX_STAT_ENTRIES) {
    entries.sort((a, b) => b[1].lastPlayedAt - a[1].lastPlayedAt);
    const trimmed: StatsMap = {};
    for (const [k, v] of entries.slice(0, MAX_STAT_ENTRIES)) {
      trimmed[k] = v;
    }
    safeStorageSet(STATS_KEY, trimmed);
    scheduleCloudPush();
    return;
  }
  safeStorageSet(STATS_KEY, map);
  scheduleCloudPush();
}

/**
 * Silently updates a track's stored artworkUrl inside play stats when ResilientArtwork
 * heals a broken cover to a working fallback URL.
 */
export function updateStoredTrackArtwork(trackId: string, artworkUrl: string): void {
  if (!trackId || !artworkUrl || artworkUrl.startsWith('data:')) return;
  try {
    const map = readStatsMap();
    const entry = map[trackId];
    if (!entry || entry.track.artworkUrl === artworkUrl) return;
    map[trackId] = {
      ...entry,
      track: {
        ...entry.track,
        artworkUrl,
      },
    };
    safeStorageSet(STATS_KEY, map);
  } catch {
    // ignore storage errors
  }
}

function readPlayHistory(): PlayHistoryEntry[] {
  const existing = safeStorageGet<PlayHistoryEntry[]>(HISTORY_KEY, []);
  if (Array.isArray(existing) && existing.length > 0) return existing;

  // Clean one-time migration from existing all-time stats if history is empty
  const stats = readStatsMap();
  const migrated: PlayHistoryEntry[] = [];
  for (const st of Object.values(stats)) {
    const count = Math.min(st.playCount || 1, 15);
    const perPlaySec = Math.max(25, Math.round((st.totalListenSec || 30) / count));
    for (let i = 0; i < count; i += 1) {
      migrated.push({
        trackId: st.track.id,
        title: st.track.title,
        artist: st.track.artist,
        artwork: st.track.artworkUrl,
        durationSec: st.track.durationSec || perPlaySec,
        listenedSec: perPlaySec,
        source: st.track.source || 'saavn',
        timestamp: Math.max(0, (st.lastPlayedAt || Date.now()) - i * 3600 * 1000),
      });
    }
  }
  if (migrated.length > 0) {
    migrated.sort((a, b) => a.timestamp - b.timestamp);
    safeStorageSet(HISTORY_KEY, migrated);
  }
  return migrated;
}

function writePlayHistory(entries: PlayHistoryEntry[]): void {
  const trimmed =
    entries.length > MAX_HISTORY_ENTRIES
      ? entries.slice(entries.length - MAX_HISTORY_ENTRIES)
      : entries;
  safeStorageSet(HISTORY_KEY, trimmed);
  scheduleCloudPush();
}

/**
 * Records a valid play once a track plays >= 25 seconds (or >= 50% for short tracks).
 * Updates both all-time stats map AND timestamped Wrapped play history.
 */
export function recordValidPlay(track: Track, listenedSec: number): TrackPlayStat | null {
  if (!track?.id) return null;
  const minRequired =
    track.durationSec > 0 && track.durationSec < 50 ? Math.max(8, track.durationSec * 0.5) : 25;
  if (listenedSec < minRequired) return null;

  const now = Date.now();
  const roundedSec = Math.round(listenedSec);

  const map = readStatsMap();
  const existing = map[track.id];
  const { localArtwork: _dropArt, ...statTrack } = track;
  const safeArt =
    statTrack.artworkUrl?.startsWith('data:image/jpeg')
      ? statTrack.originalArtworkUrl || ''
      : statTrack.artworkUrl;
  const updated: TrackPlayStat = {
    track: {
      ...statTrack,
      artworkUrl: safeArt,
      streamUrl: track.source === 'local' ? '' : track.streamUrl,
    },
    playCount: (existing?.playCount || 0) + 1,
    totalListenSec: (existing?.totalListenSec || 0) + roundedSec,
    lastPlayedAt: now,
  };
  map[track.id] = updated;
  writeStatsMap(map);

  const history = readPlayHistory();
  history.push({
    trackId: track.id,
    title: track.title,
    artist: track.artist,
    artwork: safeArt,
    durationSec: track.durationSec || roundedSec,
    listenedSec: roundedSec,
    source: track.source || 'saavn',
    timestamp: now,
  });
  writePlayHistory(history);

  return updated;
}

/**
 * Adds incremental listening seconds to an already-counted play (and latest matching history entry).
 */
export function addListenSeconds(trackId: string, extraSec: number): void {
  if (!trackId || extraSec <= 0) return;
  const rounded = Math.round(extraSec);
  const map = readStatsMap();
  if (!map[trackId]) return;
  map[trackId].totalListenSec += rounded;
  map[trackId].lastPlayedAt = Date.now();
  writeStatsMap(map);

  const history = readPlayHistory();
  for (let i = history.length - 1; i >= Math.max(0, history.length - 12); i -= 1) {
    if (history[i].trackId === trackId) {
      history[i].listenedSec += rounded;
      writePlayHistory(history);
      break;
    }
  }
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

/**
 * Builds up to `limit` (default 27 = 3×3×3 pages) deduplicated Speed Dial tracks:
 * 1) Pinned tracks always appear first (in pinned order).
 * 2) Unpinned tracks are ranked by frequency + recency (plays in the last 14 days
 *    weighted 3× higher than older plays, plus a small boost for Liked songs).
 * 3) Remaining slots are filled from recentlyPlayed / likedSongs / fallbackTracks
 *    (e.g. YouTube recommendations), deduplicated via shared dedupeTracks.
 */
export function buildSmartSpeedDialTracks(options: {
  pinnedTracks: Track[];
  likedSongs: Track[];
  recentlyPlayed: Track[];
  fallbackTracks: Track[];
  limit?: number;
}): Track[] {
  const limit = options.limit ?? 27;

  // 1) Score unpinned tracks from statsStore using 14-day 3× recency weighting + Liked boost
  const now = Date.now();
  const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
  const cutoff = now - fourteenDaysMs;
  const likedIds = new Set(options.likedSongs.map((t) => t.id));
  const pinnedIds = new Set(options.pinnedTracks.map((t) => t.id));

  const recentCounts = new Map<string, number>();
  const olderCounts = new Map<string, number>();
  const history = readPlayHistory();
  for (const h of history) {
    if (h.timestamp >= cutoff) {
      recentCounts.set(h.trackId, (recentCounts.get(h.trackId) || 0) + 1);
    } else {
      olderCounts.set(h.trackId, (olderCounts.get(h.trackId) || 0) + 1);
    }
  }

  const statsMap = readStatsMap();
  const scored: Array<{ track: Track; score: number; lastPlayedAt: number }> = [];

  for (const entry of Object.values(statsMap)) {
    const t = entry.track;
    if (!t?.id || pinnedIds.has(t.id)) continue;
    const recent = recentCounts.get(t.id) || 0;
    const older = olderCounts.get(t.id) || 0;
    // Fallback to entry.playCount if history wasn't migrated yet
    const baseScore =
      recent + older > 0
        ? recent * 3 + older * 1
        : entry.lastPlayedAt >= cutoff
          ? entry.playCount * 3
          : entry.playCount * 1;
    const likeBoost = likedIds.has(t.id) ? 2 : 0;
    const recencyBonus = entry.lastPlayedAt >= cutoff ? 1.5 : 0;
    scored.push({
      track: t,
      score: baseScore + likeBoost + recencyBonus,
      lastPlayedAt: entry.lastPlayedAt || 0,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.lastPlayedAt - a.lastPlayedAt;
  });

  const combined: Track[] = [
    ...options.pinnedTracks,
    ...scored.map((item) => item.track),
    ...options.recentlyPlayed,
    ...options.likedSongs,
    ...options.fallbackTracks,
  ].filter((t) => Boolean(t?.id && t.title) && !isTrackDismissed(t));

  return filterAndRankTracks(dedupeTracks(combined)).slice(0, limit);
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

export function getAvailableWrappedPeriods(mode: WrappedMode): WrappedPeriodOption[] {
  const history = readPlayHistory();
  const now = new Date();
  const found = new Map<string, WrappedPeriodOption>();

  if (mode === 'monthly') {
    const curKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    found.set(curKey, {
      key: curKey,
      label: `${MONTH_NAMES[now.getMonth()]} ${now.getFullYear()}`,
      year: now.getFullYear(),
      month: now.getMonth(),
    });
    for (const h of history) {
      const d = new Date(h.timestamp);
      const y = d.getFullYear();
      const m = d.getMonth();
      const key = `${y}-${String(m + 1).padStart(2, '0')}`;
      if (!found.has(key)) {
        found.set(key, {
          key,
          label: `${MONTH_NAMES[m]} ${y}`,
          year: y,
          month: m,
        });
      }
    }
  } else {
    const curYear = now.getFullYear();
    found.set(String(curYear), { key: String(curYear), label: String(curYear), year: curYear });
    for (const h of history) {
      const y = new Date(h.timestamp).getFullYear();
      const key = String(y);
      if (!found.has(key)) {
        found.set(key, { key, label: key, year: y });
      }
    }
  }

  return [...found.values()].sort((a, b) => b.key.localeCompare(a.key));
}

export function computeWrappedSummary(period: WrappedPeriodOption, mode: WrappedMode): WrappedSummary {
  const history = readPlayHistory();
  const filtered = history.filter((h) => {
    const d = new Date(h.timestamp);
    if (d.getFullYear() !== period.year) return false;
    if (mode === 'monthly' && typeof period.month === 'number') {
      return d.getMonth() === period.month;
    }
    return true;
  });

  const daySet = new Set<string>();
  const trackMap = new Map<
    string,
    { trackId: string; title: string; artist: string; artwork: string; playCount: number; listenSec: number }
  >();
  const artistMap = new Map<
    string,
    { artist: string; playCount: number; listenSec: number; artwork: string }
  >();

  let totalSec = 0;
  let saavnPlays = 0;
  let ytPlays = 0;
  let localPlays = 0;
  const buckets = { Morning: 0, Afternoon: 0, Evening: 0, 'Late Night': 0 };

  for (const h of filtered) {
    const sec = Math.max(0, h.listenedSec || 0);
    totalSec += sec;
    const d = new Date(h.timestamp);
    daySet.add(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);

    const hr = d.getHours();
    if (hr >= 5 && hr < 12) buckets.Morning += 1;
    else if (hr >= 12 && hr < 17) buckets.Afternoon += 1;
    else if (hr >= 17 && hr < 22) buckets.Evening += 1;
    else buckets['Late Night'] += 1;

    if (h.source === 'youtube') ytPlays += 1;
    else if (h.source === 'local') localPlays += 1;
    else saavnPlays += 1;

    const existingT = trackMap.get(h.trackId);
    if (existingT) {
      existingT.playCount += 1;
      existingT.listenSec += sec;
      if (!existingT.artwork && h.artwork) existingT.artwork = h.artwork;
    } else {
      trackMap.set(h.trackId, {
        trackId: h.trackId,
        title: h.title,
        artist: h.artist,
        artwork: h.artwork,
        playCount: 1,
        listenSec: sec,
      });
    }

    const primaryArtist = (h.artist.split(',')[0] || h.artist).trim();
    if (primaryArtist && primaryArtist !== 'Local Device Audio') {
      const aKey = primaryArtist.toLowerCase();
      const existingA = artistMap.get(aKey);
      if (existingA) {
        existingA.playCount += 1;
        existingA.listenSec += sec;
        if (!existingA.artwork && h.artwork) existingA.artwork = h.artwork;
      } else {
        artistMap.set(aKey, {
          artist: primaryArtist,
          playCount: 1,
          listenSec: sec,
          artwork: h.artwork,
        });
      }
    }
  }

  const topSongs = [...trackMap.values()]
    .sort((a, b) => (b.playCount !== a.playCount ? b.playCount - a.playCount : b.listenSec - a.listenSec))
    .slice(0, 5)
    .map((s) => ({
      trackId: s.trackId,
      title: s.title,
      artist: s.artist,
      artwork: s.artwork,
      playCount: s.playCount,
      minutes: Math.max(1, Math.round(s.listenSec / 60)),
    }));

  const topArtists = [...artistMap.values()]
    .sort((a, b) => (b.playCount !== a.playCount ? b.playCount - a.playCount : b.listenSec - a.listenSec))
    .slice(0, 5)
    .map((a) => ({
      artist: a.artist,
      playCount: a.playCount,
      minutes: Math.max(1, Math.round(a.listenSec / 60)),
      artwork: a.artwork,
    }));

  const peakEntry = (Object.entries(buckets) as Array<[WrappedSummary['peakTimeLabel'], number]>).sort(
    (a, b) => b[1] - a[1],
  )[0];
  const peakTimeLabel: WrappedSummary['peakTimeLabel'] = peakEntry?.[0] || 'Evening';
  const peakDescMap: Record<WrappedSummary['peakTimeLabel'], string> = {
    Morning: 'Early riser — you set the tone right after sunrise.',
    Afternoon: 'Daytime groove — music fuels your peak hours.',
    Evening: 'Golden hour listener — unwinding when the sun drops.',
    'Late Night': 'Midnight audiophile — your best tracks hit after dark.',
  };
  const personaMap: Record<WrappedSummary['peakTimeLabel'], string> = {
    Morning: 'Sunrise Selector',
    Afternoon: 'Daylight Curated',
    Evening: 'Twilight Dreamer',
    'Late Night': 'Midnight Audiophile',
  };

  const streamTotal = Math.max(1, saavnPlays + ytPlays);
  return {
    mode,
    periodLabel: period.label,
    totalPlays: filtered.length,
    totalMinutes: Math.round(totalSec / 60),
    activeDays: daySet.size,
    topTrack: topSongs[0] || null,
    topSongs,
    topArtists,
    peakTimeLabel,
    peakTimeDesc: peakDescMap[peakTimeLabel],
    sourceSplit: {
      saavnPlays,
      ytPlays,
      localPlays,
      saavnPct: saavnPlays + ytPlays > 0 ? Math.round((saavnPlays / streamTotal) * 100) : 0,
      ytPct: saavnPlays + ytPlays > 0 ? Math.round((ytPlays / streamTotal) * 100) : 0,
    },
    personaTitle: filtered.length === 0 ? 'Fresh Canvas' : personaMap[peakTimeLabel],
  };
}

export function getCachedMadeForYou(): MadeForYouMix | null {
  const cached = safeStorageGet<MadeForYouMix | null>(MIX_CACHE_KEY, null);
  if (!cached || !Array.isArray(cached.tracks) || cached.tracks.length === 0) return null;
  return cached;
}

export async function buildMadeForYouMix(
  settings: AppSettings,
  options: { forceRefresh?: boolean; fallbackTracks?: Track[] } = {},
): Promise<MadeForYouMix> {
  const sourceMode = settings.sourceMode || 'both';
  if (!options.forceRefresh) {
    const cached = getCachedMadeForYou();
    if (cached && Date.now() - cached.updatedAt < 6 * 60 * 60 * 1000) {
      const compatible =
        sourceMode === 'both' ||
        cached.tracks.some((t) =>
          sourceMode === 'youtube' ? t.source === 'youtube' : t.source === 'saavn',
        );
      if (compatible) {
        return { ...cached, tracks: dedupeTracks(cached.tracks) };
      }
    }
  }

  const topStats = getTopTracks(12).filter((s) => !isTrackDismissed(s.track));
  const topTracks = topStats
    .map((s) => s.track)
    .filter((t) =>
      sourceMode === 'both'
        ? true
        : sourceMode === 'youtube'
          ? t.source !== 'saavn'
          : t.source !== 'youtube',
    );
  const seedArtists = Array.from(
    new Set(
      topStats
        .slice(0, 8)
        .map((s) => (s.track.artist.split(',')[0] || '').trim())
        .filter((a) => a && a !== 'Local Device Audio' && !isArtistBlockedAsSeed(a)),
    ),
  ).slice(0, 4);

  const fallbackSeeds = ['Arijit Singh', 'Darshan Raval', 'Bollywood Acoustic'].filter(
    (a) => !isArtistBlockedAsSeed(a),
  );
  const queries = seedArtists.length > 0 ? seedArtists : fallbackSeeds.length > 0 ? fallbackSeeds : ['Trending Songs'];

  const algoMode = getAlgoMode();
  const useEngineRecs = topTracks.length > 0 && algoMode !== 'youtube';

  const [settled, engineRecs] = await Promise.all([
    Promise.allSettled(
      queries.map((artist) =>
        sourceMode === 'youtube'
          ? searchYouTube(`${artist} songs`, {
              customInstances: settings.pipedInstances,
              limit: 8,
            })
          : searchSaavn(`${artist} songs`, {
              preferredQuality: settings.preferredQuality,
              apiOverride: settings.saavnApiOverride,
              limit: 8,
            }),
      ),
    ),
    useEngineRecs
      ? buildRecommendations(topTracks[0], topTracks.slice(1, 5), settings, {
          mode: algoMode,
        }).catch(() => [] as Track[])
      : Promise.resolve([] as Track[]),
  ]);

  const listenContext = detectTrackContext(topTracks[0] || null, topTracks);
  const recs: Track[] = [
    ...applyLanguageSafetyGate(filterAndRankTracks(engineRecs), listenContext, topTracks),
  ];
  for (const res of settled) {
    if (res.status === 'fulfilled') {
      recs.push(
        ...applyLanguageSafetyGate(filterAndRankTracks(res.value), listenContext, topTracks),
      );
    }
  }

  if (recs.length === 0 && options.fallbackTracks?.length) {
    recs.push(
      ...applyLanguageSafetyGate(
        filterAndRankTracks(options.fallbackTracks),
        listenContext,
        topTracks,
      ),
    );
  }

  const blendedRaw: Track[] = [];
  let ti = 0;
  let ri = 0;
  while (blendedRaw.length < 40 && (ti < topTracks.length || ri < recs.length)) {
    if (ti < topTracks.length) blendedRaw.push(topTracks[ti++]);
    if (ri < recs.length) blendedRaw.push(recs[ri++]);
    if (ri < recs.length) blendedRaw.push(recs[ri++]);
  }

  const safeBlended = applyLanguageSafetyGate(
    filterAndRankTracks(dedupeTracks(blendedRaw)),
    listenContext,
    topTracks,
  );

  const mix: MadeForYouMix = {
    tracks: enforceArtistSpacing(safeBlended).slice(0, 20),
    updatedAt: Date.now(),
    seedArtists: queries,
  };

  if (mix.tracks.length > 0) {
    safeStorageSet(MIX_CACHE_KEY, mix);
  }
  return mix;
}
