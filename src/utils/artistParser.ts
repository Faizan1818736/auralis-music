import type { CatalogProvider, Track } from '../types/music';

export interface ParsedArtist {
  name: string;
  browseId?: string;
  provider?: CatalogProvider;
}

const IGNORED_NAMES = new Set(['unknown', 'unknown artist', 'various artists', 'offline', 'local file']);

const MULTI_ARTIST_SPLIT_RE =
  /\s*(?:,\s*|\s+&\s+|\s+•\s+|\s+·\s+|\s+(?:feat\.?|ft\.?|featuring)\s+|\s+[x×]\s+)\s*/i;

/**
 * Splits a track's artist metadata into clean, deduplicated artist entries.
 * Prefers structured `track.artists[]` when present; otherwise parses the display string.
 */
export function parseTrackArtists(track: Track): ParsedArtist[] {
  const defaultProvider: CatalogProvider | undefined =
    track.source === 'saavn' ? 'saavn' : track.source === 'youtube' ? 'youtube' : undefined;

  if (Array.isArray(track.artists) && track.artists.length > 0) {
    const out: ParsedArtist[] = [];
    const seen = new Set<string>();
    for (const a of track.artists) {
      const name = String(a?.name || '').trim();
      const key = name.toLowerCase();
      if (!name || seen.has(key) || IGNORED_NAMES.has(key)) continue;
      seen.add(key);
      out.push({
        name,
        browseId: a.browseId?.trim() || undefined,
        provider: a.provider || defaultProvider,
      });
    }
    if (out.length > 0) return out;
  }

  const raw = String(track.artist || '').trim();
  if (!raw) return [];

  const parts = raw
    .split(MULTI_ARTIST_SPLIT_RE)
    .map((p) => p.replace(/^[\s"'([{•·]+|[\s"')\]}•·]+$/g, '').trim())
    .filter((p) => p.length > 0);

  const out: ParsedArtist[] = [];
  const seen = new Set<string>();
  for (const name of parts) {
    const key = name.toLowerCase();
    if (seen.has(key) || IGNORED_NAMES.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      provider: defaultProvider,
    });
  }

  if (out.length === 0 && !IGNORED_NAMES.has(raw.toLowerCase())) {
    out.push({ name: raw, provider: defaultProvider });
  }

  return out;
}
