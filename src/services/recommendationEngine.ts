import type { AlgoMode, AppSettings, Track } from '../types/music';
import { dedupeTracks, filterOutExistingTracks } from '../utils/dedupe';
import { fetchRelatedTracks } from './musicProvider';
import {
  filterAndRankTracks,
  getDismissedTracks,
  getTrackNormalizedKey,
  isArtistBlockedAsSeed,
  isTrackDismissed,
  normalizeArtistKey,
} from './notInterestedStore';
import {
  fetchReccoRecommendations,
  getPrimaryArtist,
  type ReccoTrackCandidate,
} from './reccoBeatsApi';
import { searchSaavn } from './saavnApi';
import { searchYouTube } from './youtubeApi';
import { CLOUD_SYNC_EVENT, scheduleCloudPush } from './cloudSyncService';

export const ALGO_MODE_STORAGE_KEY = 'auralis_algo_mode';

export interface RecommendationDiagnostics {
  mode: AlgoMode;
  lastStatus: 'idle' | 'ok' | 'fallback' | 'yt_only';
  lastReason: string;
  seedCount: number;
  negativeSeedCount: number;
  updatedAt: number;
}

function readInitialAlgoMode(): AlgoMode {
  try {
    const saved = localStorage.getItem(ALGO_MODE_STORAGE_KEY);
    if (saved === 'youtube' || saved === 'spotify' || saved === 'hybrid') return saved;
  } catch {
    // ignore
  }
  return 'hybrid';
}

let activeAlgoMode: AlgoMode = readInitialAlgoMode();
const algoSubscribers = new Set<(mode: AlgoMode) => void>();

let lastDiagnostics: RecommendationDiagnostics = {
  mode: activeAlgoMode,
  lastStatus: 'idle',
  lastReason: '',
  seedCount: 0,
  negativeSeedCount: 0,
  updatedAt: 0,
};
const diagSubscribers = new Set<(diag: RecommendationDiagnostics) => void>();

function emitDiagnostics(patch: Partial<RecommendationDiagnostics>): void {
  lastDiagnostics = {
    ...lastDiagnostics,
    ...patch,
    mode: activeAlgoMode,
    updatedAt: Date.now(),
  };
  for (const cb of diagSubscribers) {
    try {
      cb(lastDiagnostics);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getAlgoMode(): AlgoMode {
  return activeAlgoMode;
}

export function setAlgoMode(next: AlgoMode): void {
  if (next === activeAlgoMode) return;
  activeAlgoMode = next;
  try {
    localStorage.setItem(ALGO_MODE_STORAGE_KEY, next);
  } catch {
    // ignore
  }
  scheduleCloudPush({ prefsChanged: true });
  for (const cb of algoSubscribers) {
    try {
      cb(next);
    } catch {
      // ignore subscriber errors
    }
  }
  emitDiagnostics({ mode: next });
}

if (typeof window !== 'undefined') {
  window.addEventListener(CLOUD_SYNC_EVENT, () => {
    const synced = readInitialAlgoMode();
    if (synced !== activeAlgoMode) {
      activeAlgoMode = synced;
      for (const cb of algoSubscribers) {
        try {
          cb(synced);
        } catch {
          // ignore
        }
      }
      emitDiagnostics({ mode: synced });
    }
  });
}

export function subscribeAlgoMode(listener: (mode: AlgoMode) => void): () => void {
  algoSubscribers.add(listener);
  return () => {
    algoSubscribers.delete(listener);
  };
}

export function getRecommendationDiagnostics(): RecommendationDiagnostics {
  return lastDiagnostics;
}

export function subscribeRecommendationDiagnostics(
  listener: (diag: RecommendationDiagnostics) => void,
): () => void {
  diagSubscribers.add(listener);
  listener(lastDiagnostics);
  return () => {
    diagSubscribers.delete(listener);
  };
}

/**
 * Enforces Spotify-style artist spacing so two tracks by the same primary artist
 * are never placed back-to-back whenever an alternative is available.
 */
export function enforceArtistSpacing(tracks: Track[]): Track[] {
  if (tracks.length <= 2) return tracks;
  const remaining = [...tracks];
  const result: Track[] = [];
  let lastArtist = '';

  while (remaining.length > 0) {
    let pickIdx = remaining.findIndex(
      (t) => normalizeArtistKey(t.artist) !== lastArtist,
    );
    if (pickIdx < 0) pickIdx = 0;
    const [picked] = remaining.splice(pickIdx, 1);
    result.push(picked);
    lastArtist = normalizeArtistKey(picked.artist);
  }

  return result;
}

/**
 * Applies Spotify-style variance blending (~30% anchor, ~40% adjacent, ~30% discovery)
 * across ReccoBeats candidates.
 */
function blendVarianceCandidates(
  candidates: ReccoTrackCandidate[],
  targetCount = 20,
): ReccoTrackCandidate[] {
  const anchors = candidates.filter((c) => c.bucket === 'anchor');
  const adjacent = candidates.filter((c) => c.bucket === 'adjacent');
  const discovery = candidates.filter((c) => c.bucket === 'discovery');

  const out: ReccoTrackCandidate[] = [];
  const used = new Set<string>();
  const take = (arr: ReccoTrackCandidate[], max: number) => {
    let taken = 0;
    while (arr.length > 0 && taken < max && out.length < targetCount) {
      const item = arr.shift()!;
      if (used.has(item.reccoId)) continue;
      used.add(item.reccoId);
      out.push(item);
      taken += 1;
    }
  };

  // Pattern repeats 3 anchor / 4 adjacent / 3 discovery (~30/40/30)
  while (
    out.length < targetCount &&
    (anchors.length > 0 || adjacent.length > 0 || discovery.length > 0)
  ) {
    take(anchors, 1);
    take(adjacent, 2);
    take(discovery, 1);
    if (anchors.length === 0 && adjacent.length === 0 && discovery.length === 0) break;
  }

  return out;
}

async function resolveCandidateToTrack(
  candidate: ReccoTrackCandidate,
  settings: AppSettings,
): Promise<Track | null> {
  const sourceMode = settings.sourceMode || 'both';
  const primaryArtist = getPrimaryArtist(candidate.artist);
  const query = `${candidate.title} ${primaryArtist}`.trim();
  if (!query) return null;

  try {
    if (sourceMode === 'jiosaavn') {
      const hits = await searchSaavn(query, {
        preferredQuality: settings.preferredQuality,
        apiOverride: settings.saavnApiOverride,
        limit: 3,
      });
      return hits[0] || null;
    }

    if (sourceMode === 'youtube') {
      const hits = await searchYouTube(query, {
        customInstances: settings.pipedInstances,
        limit: 3,
      });
      return hits[0] || null;
    }

    // In 'both' mode, prefer JioSaavn instant 320k/160k match when duration aligns, else YouTube
    const saavnHits = await searchSaavn(query, {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
      limit: 2,
    }).catch(() => [] as Track[]);
    if (saavnHits[0]) return saavnHits[0];

    const ytHits = await searchYouTube(query, {
      customInstances: settings.pipedInstances,
      limit: 2,
    }).catch(() => [] as Track[]);
    return ytHits[0] || null;
  } catch {
    return null;
  }
}

async function fetchSpotifyStyleTracks(
  currentTrack: Track,
  recentTracks: Track[],
  settings: AppSettings,
  onBackgroundBatch?: (extraTracks: Track[]) => void,
): Promise<{ tracks: Track[]; status: 'ok' | 'fallback'; reason: string; seedCount: number; negativeSeedCount: number }> {
  const excludeList = [currentTrack, ...recentTracks.slice(0, 15)];
  const excludeKeys = new Set(excludeList.map((t) => getTrackNormalizedKey(t)));
  const dismissed = getDismissedTracks().slice(0, 5);

  const positiveSeeds = [currentTrack, ...recentTracks]
    .filter((t) => t.source !== 'local' && !isTrackDismissed(t) && !isArtistBlockedAsSeed(t.artist))
    .slice(0, 5);

  const recco = await fetchReccoRecommendations(positiveSeeds, dismissed, 20);
  if (recco.status !== 'ok' || recco.candidates.length === 0) {
    return {
      tracks: [],
      status: 'fallback',
      reason: recco.reason || 'ReccoBeats unavailable -> YT Radio',
      seedCount: recco.seedIds.length,
      negativeSeedCount: recco.negativeSeedIds.length,
    };
  }

  // Filter out current / last-15 played / dismissed before resolving
  const freshCandidates = blendVarianceCandidates(
    recco.candidates.filter((c) => {
      const k = getTrackNormalizedKey({ title: c.title, artist: c.artist });
      if (excludeKeys.has(k)) return false;
      if (isTrackDismissed({ id: c.reccoId, title: c.title, artist: c.artist })) return false;
      return true;
    }),
    16,
  );

  // Resolve the first 4 immediately in parallel so UP NEXT appears crisp & instant
  const immediateSlice = freshCandidates.slice(0, 4);
  const backgroundSlice = freshCandidates.slice(4, 14);

  const settledFirst = await Promise.all(
    immediateSlice.map((cand) => resolveCandidateToTrack(cand, settings)),
  );
  const immediateTracks = enforceArtistSpacing(
    filterAndRankTracks(
      filterOutExistingTracks(
        dedupeTracks(settledFirst.filter((t): t is Track => Boolean(t))),
        excludeList,
      ),
    ),
  );

  // Lazily resolve remaining candidates in small batches of 3 in background
  if (backgroundSlice.length > 0 && onBackgroundBatch) {
    (async () => {
      for (let i = 0; i < backgroundSlice.length; i += 3) {
        const chunk = backgroundSlice.slice(i, i + 3);
        const res = await Promise.all(chunk.map((c) => resolveCandidateToTrack(c, settings)));
        const valid = filterAndRankTracks(
          filterOutExistingTracks(
            dedupeTracks(res.filter((t): t is Track => Boolean(t))),
            excludeList,
          ),
        );
        if (valid.length > 0) {
          onBackgroundBatch(valid);
        }
      }
    })().catch(() => {});
  }

  if (immediateTracks.length === 0) {
    return {
      tracks: [],
      status: 'fallback',
      reason: 'No playable match found -> YT Radio',
      seedCount: recco.seedIds.length,
      negativeSeedCount: recco.negativeSeedIds.length,
    };
  }

  return {
    tracks: immediateTracks,
    status: 'ok',
    reason: `OK (${recco.seedIds.length} seeds, ${recco.negativeSeedIds.length} neg)`,
    seedCount: recco.seedIds.length,
    negativeSeedCount: recco.negativeSeedIds.length,
  };
}

function interleaveFiftyFifty(a: Track[], b: Track[]): Track[] {
  const out: Track[] = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i += 1) {
    if (i < a.length) out.push(a[i]);
    if (i < b.length) out.push(b[i]);
  }
  return out;
}

/**
 * Unified 3-mode recommendation router (`youtube` | `spotify` | `hybrid`).
 * Preserves existing `RDAMVM` radio, `notInterestedStore` filtering, artist spacing,
 * and automatic silent fallback to YouTube Radio whenever ReccoBeats misses or rate-limits.
 */
export async function buildRecommendations(
  currentTrack: Track,
  recentTracks: Track[],
  settings: AppSettings,
  options: {
    mode?: AlgoMode;
    onBackgroundBatch?: (extraTracks: Track[]) => void;
  } = {},
): Promise<Track[]> {
  if (currentTrack.source === 'local') return [];
  const mode = options.mode || activeAlgoMode;
  const excludeList = [currentTrack, ...recentTracks.slice(0, 15)];

  // 1) Pure YouTube RDAMVM Radio
  if (mode === 'youtube') {
    const yt = await fetchRelatedTracks(currentTrack, settings);
    const spaced = enforceArtistSpacing(filterAndRankTracks(yt));
    emitDiagnostics({
      mode,
      lastStatus: 'yt_only',
      lastReason: `YouTube RDAMVM (${spaced.length} tracks)`,
      seedCount: isArtistBlockedAsSeed(currentTrack.artist) ? 0 : 1,
      negativeSeedCount: 0,
    });
    return spaced;
  }

  // 2) Pure Spotify-Style ReccoBeats (with silent YT fallback)
  if (mode === 'spotify') {
    const sp = await fetchSpotifyStyleTracks(
      currentTrack,
      recentTracks,
      settings,
      options.onBackgroundBatch,
    );
    if (sp.status === 'ok' && sp.tracks.length > 0) {
      emitDiagnostics({
        mode,
        lastStatus: 'ok',
        lastReason: sp.reason,
        seedCount: sp.seedCount,
        negativeSeedCount: sp.negativeSeedCount,
      });
      return sp.tracks;
    }

    const fallbackYt = await fetchRelatedTracks(currentTrack, settings);
    const spaced = enforceArtistSpacing(filterAndRankTracks(fallbackYt));
    emitDiagnostics({
      mode,
      lastStatus: 'fallback',
      lastReason: `Fallback -> YT Radio (${sp.reason})`,
      seedCount: sp.seedCount,
      negativeSeedCount: sp.negativeSeedCount,
    });
    return spaced;
  }

  // 3) Hybrid (Default): YouTube RDAMVM + Spotify-Style ReccoBeats in parallel, ~50/50 interleaved
  const [ytSettled, spSettled] = await Promise.allSettled([
    fetchRelatedTracks(currentTrack, settings),
    fetchSpotifyStyleTracks(currentTrack, recentTracks, settings, options.onBackgroundBatch),
  ]);

  const ytTracks = ytSettled.status === 'fulfilled' ? filterAndRankTracks(ytSettled.value) : [];
  const spResult = spSettled.status === 'fulfilled' ? spSettled.value : null;
  const spTracks = spResult?.tracks || [];

  const merged = enforceArtistSpacing(
    filterAndRankTracks(
      filterOutExistingTracks(
        dedupeTracks(interleaveFiftyFifty(spTracks, ytTracks)),
        excludeList,
      ),
    ),
  );

  if (spResult && spResult.status === 'ok') {
    emitDiagnostics({
      mode,
      lastStatus: 'ok',
      lastReason: `Hybrid OK (Recco ${spTracks.length} + YT ${ytTracks.length})`,
      seedCount: spResult.seedCount,
      negativeSeedCount: spResult.negativeSeedCount,
    });
  } else {
    emitDiagnostics({
      mode,
      lastStatus: 'fallback',
      lastReason: `Fallback -> YT Radio (${spResult?.reason || 'ReccoBeats skipped'})`,
      seedCount: spResult?.seedCount || 0,
      negativeSeedCount: spResult?.negativeSeedCount || 0,
    });
  }

  return merged;
}
