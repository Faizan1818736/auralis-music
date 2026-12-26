import type { AppSettings, Track } from '../types/music';
import { unifiedCatalogSearch } from '../services/musicProvider';
import { dedupeTracks } from '../utils/dedupe';

export interface MoodChipConfig {
  id: string;
  label: string;
  query: string;
}

/**
 * Exact Taste & Mood chips config (no guessed personalized chip — statsStore does not store genres).
 */
export const MOOD_CHIPS: readonly MoodChipConfig[] = [
  { id: 'romance', label: 'Romance', query: 'Hindi romantic songs' },
  { id: 'haryanvi', label: 'Haryanvi', query: 'Haryanvi top hits songs' },
  { id: 'indie', label: 'Indie', query: 'Indian indie pop hits' },
  { id: 'pop', label: 'Pop', query: 'top pop hits songs' },
  { id: 'punjabi', label: 'Punjabi', query: 'Punjabi hit songs' },
  { id: 'bollywood', label: 'Bollywood', query: 'Bollywood top hits songs' },
  { id: 'feel-good', label: 'Feel Good', query: 'Hindi feel good songs' },
  { id: 'chill', label: 'Chill', query: 'Hindi chill songs' },
  { id: 'sad', label: 'Sad', query: 'Hindi sad songs' },
  { id: 'workout', label: 'Workout', query: 'workout motivation songs Hindi Punjabi' },
  { id: 'party', label: 'Party', query: 'Hindi party dance songs' },
  { id: 'hip-hop', label: 'Hip-Hop', query: 'Indian hip hop hits' },
];

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_SONG_DURATION_SEC = 600; // Filter out jukeboxes / mixes > 10 min

interface CacheEntry {
  tracks: Track[];
  cachedAt: number;
}

// Module-level in-memory cache per chip + active sourceMode (never caches errors or empty results)
const chipCache = new Map<string, CacheEntry>();

function makeCacheKey(chipId: string, sourceMode: string): string {
  return `${chipId}::${sourceMode}`;
}

export function getCachedMoodChipTracks(chipId: string, sourceMode: string): Track[] | null {
  const entry = chipCache.get(makeCacheKey(chipId, sourceMode));
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > CACHE_TTL_MS) {
    chipCache.delete(makeCacheKey(chipId, sourceMode));
    return null;
  }
  return entry.tracks;
}

/**
 * Fetches songs-only tracks for a mood chip using the active provider.
 * Filters out >10 min mixes/jukeboxes and deduplicates. Never caches empty or failed responses.
 */
export async function fetchMoodChipTracks(
  chip: MoodChipConfig,
  settings: AppSettings,
  options: { forceRefresh?: boolean } = {},
): Promise<Track[]> {
  const sourceMode = settings.sourceMode || 'both';
  const key = makeCacheKey(chip.id, sourceMode);
  if (!options.forceRefresh) {
    const cached = getCachedMoodChipTracks(chip.id, sourceMode);
    if (cached) return cached;
  }

  const result = await unifiedCatalogSearch(chip.query, 'songs', settings);
  const filtered = dedupeTracks(
    (result.songs || []).filter((t) => !t.durationSec || t.durationSec <= MAX_SONG_DURATION_SEC),
  );

  if (filtered.length > 0) {
    chipCache.set(key, { tracks: filtered, cachedAt: Date.now() });
  }
  return filtered;
}
