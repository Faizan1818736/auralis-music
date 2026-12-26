import type { Track } from '../types/music';
import { decodeHtmlEntities } from '../utils/format';
import { CLOUD_SYNC_EVENT, scheduleCloudPush } from './cloudSyncService';

export const NOT_INTERESTED_STORAGE_KEY = 'auralis_not_interested_v1';

export interface DismissedTrack {
  id: string;
  videoId?: string;
  title: string;
  artist: string;
  normalizedKey: string;
  dismissedAt: number;
}

interface NotInterestedState {
  dismissedTracks: DismissedTrack[];
  artistPenalties: Record<string, number>;
}

const NOISE_RE =
  /\b(official\s*(music\s*)?video|official\s*audio|lyric(al)?\s*video|lyrical|lyrics|full\s*song|full\s*video|audio\s*song|music\s*video|video\s*song|4k|uhd|8k|hd|hq|1080p|720p|remastered|visualizer|feat\.?|ft\.?)\b/gi;

function normalizeText(raw: string): string {
  return decodeHtmlEntities(raw || '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(NOISE_RE, ' ')
    .replace(/[|•–—_:;/\\]+/g, ' ')
    .replace(/[^a-z0-9\u0900-\u097f\u0600-\u06ff\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeArtistKey(rawArtist: string): string {
  const first = decodeHtmlEntities(rawArtist || '')
    .replace(/\s*-\s*topic$/i, '')
    .split(/[,&/]/)[0] || '';
  return first
    .toLowerCase()
    .replace(/\b(vevo|official|music|records|record|studios|studio|films|entertainment|topic|channel|india|tv)\b/gi, ' ')
    .replace(/[^a-z0-9\u0900-\u097f\u0600-\u06ff\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getTrackNormalizedKey(track: Pick<Track, 'title' | 'artist'>): string {
  const title = normalizeText(track.title);
  const artist = normalizeArtistKey(track.artist);
  return `${title}::${artist}`;
}

function readInitialState(): NotInterestedState {
  try {
    const raw = localStorage.getItem(NOT_INTERESTED_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NotInterestedState>;
      return {
        dismissedTracks: Array.isArray(parsed.dismissedTracks) ? parsed.dismissedTracks : [],
        artistPenalties:
          parsed.artistPenalties && typeof parsed.artistPenalties === 'object'
            ? parsed.artistPenalties
            : {},
      };
    }
  } catch {
    // ignore storage parse issues
  }
  return { dismissedTracks: [], artistPenalties: {} };
}

let state: NotInterestedState = readInitialState();
let revision = 0;
const subscribers = new Set<(rev: number) => void>();

function persistAndEmit(): void {
  try {
    localStorage.setItem(NOT_INTERESTED_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore quota errors
  }
  scheduleCloudPush();
  revision += 1;
  for (const cb of subscribers) {
    try {
      cb(revision);
    } catch {
      // ignore subscriber errors
    }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener(CLOUD_SYNC_EVENT, () => {
    state = readInitialState();
    revision += 1;
    for (const cb of subscribers) {
      try {
        cb(revision);
      } catch {
        // ignore subscriber errors
      }
    }
  });
}

export function getNotInterestedRevision(): number {
  return revision;
}

export function subscribeNotInterested(listener: (rev: number) => void): () => void {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

export function getDismissedTracks(): DismissedTrack[] {
  return state.dismissedTracks;
}

export function getArtistPenalty(artist: string): number {
  const key = normalizeArtistKey(artist);
  if (!key) return 0;
  return state.artistPenalties[key] || 0;
}

export function isArtistBlockedAsSeed(artist: string): boolean {
  return getArtistPenalty(artist) >= 3;
}

export function isTrackDismissed(
  track: Pick<Track, 'id' | 'videoId' | 'title' | 'artist'> | null | undefined,
): boolean {
  if (!track || state.dismissedTracks.length === 0) return false;
  const videoId = track.videoId || (track.id.startsWith('yt_') ? track.id.slice(3) : '');
  const normKey = getTrackNormalizedKey(track);

  for (const entry of state.dismissedTracks) {
    if (entry.id && track.id && entry.id === track.id) return true;
    if (entry.videoId && videoId && entry.videoId === videoId) return true;
    if (normKey && normKey !== '::' && entry.normalizedKey === normKey) return true;
  }
  return false;
}

/**
 * Dismisses a track immediately, increments its primary artist penalty,
 * persists to localStorage, and notifies all mounted subscribers with zero reload.
 */
export function dismissTrack(track: Track): { entry: DismissedTrack; alreadyExisted: boolean } {
  const videoId = track.videoId || (track.id.startsWith('yt_') ? track.id.slice(3) : undefined);
  const normalizedKey = getTrackNormalizedKey(track);
  const existing = state.dismissedTracks.find(
    (d) =>
      d.id === track.id ||
      (videoId && d.videoId === videoId) ||
      (normalizedKey !== '::' && d.normalizedKey === normalizedKey),
  );
  if (existing) {
    return { entry: existing, alreadyExisted: true };
  }

  const entry: DismissedTrack = {
    id: track.id,
    videoId: videoId || undefined,
    title: track.title,
    artist: track.artist,
    normalizedKey,
    dismissedAt: Date.now(),
  };

  const artistKey = normalizeArtistKey(track.artist);
  const nextPenalties = { ...state.artistPenalties };
  if (artistKey) {
    nextPenalties[artistKey] = (nextPenalties[artistKey] || 0) + 1;
  }

  state = {
    dismissedTracks: [entry, ...state.dismissedTracks],
    artistPenalties: nextPenalties,
  };
  persistAndEmit();
  return { entry, alreadyExisted: false };
}

/**
 * Restores a previously dismissed track (used by Undo toast and Settings unhide).
 */
export function unhideTrack(idOrKey: string): boolean {
  const target = state.dismissedTracks.find(
    (d) => d.id === idOrKey || d.normalizedKey === idOrKey,
  );
  if (!target) return false;

  const artistKey = normalizeArtistKey(target.artist);
  const nextPenalties = { ...state.artistPenalties };
  if (artistKey && nextPenalties[artistKey]) {
    const nextVal = Math.max(0, nextPenalties[artistKey] - 1);
    if (nextVal === 0) delete nextPenalties[artistKey];
    else nextPenalties[artistKey] = nextVal;
  }

  state = {
    dismissedTracks: state.dismissedTracks.filter((d) => d.id !== target.id),
    artistPenalties: nextPenalties,
  };
  persistAndEmit();
  return true;
}

export function undoDismissTrack(id: string): boolean {
  return unhideTrack(id);
}

export function clearNotInterested(): void {
  if (state.dismissedTracks.length === 0 && Object.keys(state.artistPenalties).length === 0) {
    return;
  }
  state = { dismissedTracks: [], artistPenalties: {} };
  persistAndEmit();
}

const EARLY_SKIP_STORAGE_KEY = 'auralis_early_skips_v1';

interface EarlySkipMap {
  [normalizedKey: string]: number;
}

function readEarlySkips(): EarlySkipMap {
  try {
    const raw = localStorage.getItem(EARLY_SKIP_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as EarlySkipMap;
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore
  }
  return {};
}

let earlySkips: EarlySkipMap = readEarlySkips();

function persistEarlySkips(): void {
  try {
    localStorage.setItem(EARLY_SKIP_STORAGE_KEY, JSON.stringify(earlySkips));
  } catch {
    // ignore
  }
}

export function recordEarlySkip(
  track: Pick<Track, 'title' | 'artist'> | null | undefined,
): number {
  if (!track) return 0;
  const key = getTrackNormalizedKey(track);
  if (!key || key === '::') return 0;
  const nextCount = (earlySkips[key] || 0) + 1;
  earlySkips = { ...earlySkips, [key]: nextCount };
  persistEarlySkips();
  return nextCount;
}

export function clearEarlySkip(
  track: Pick<Track, 'title' | 'artist'> | null | undefined,
): void {
  if (!track) return;
  const key = getTrackNormalizedKey(track);
  if (!key || !earlySkips[key]) return;
  const next = { ...earlySkips };
  delete next[key];
  earlySkips = next;
  persistEarlySkips();
}

export function isTrackEarlySkippedTwice(
  track: Pick<Track, 'title' | 'artist'> | null | undefined,
): boolean {
  if (!track) return false;
  const key = getTrackNormalizedKey(track);
  if (!key || key === '::') return false;
  return (earlySkips[key] || 0) >= 2;
}

/**
 * Removes all dismissed tracks and tracks skipped within 15s twice in a row,
 * and smoothly downranks artists with dismissal penalties > 0
 * (preserving relative order within the same penalty tier).
 */
export function filterAndRankTracks(tracks: Track[]): Track[] {
  if (tracks.length === 0) return tracks;
  const hasDismissed = state.dismissedTracks.length > 0;
  const hasEarlySkips = Object.keys(earlySkips).length > 0;
  const hasPenalties = Object.keys(state.artistPenalties).length > 0;
  if (!hasDismissed && !hasEarlySkips && !hasPenalties) return tracks;

  const kept = tracks.filter((t) => {
    if (hasDismissed && isTrackDismissed(t)) return false;
    if (hasEarlySkips && isTrackEarlySkippedTwice(t)) return false;
    return true;
  });
  if (!hasPenalties || kept.length <= 1) return kept;

  return kept
    .map((track, idx) => ({ track, idx, penalty: getArtistPenalty(track.artist) }))
    .sort((a, b) => {
      if (a.penalty !== b.penalty) return a.penalty - b.penalty;
      return a.idx - b.idx;
    })
    .map((item) => item.track);
}
