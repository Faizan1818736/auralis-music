import type { LyricsData, LyricsLine, Track } from '../types/music';
import { decodeHtmlEntities } from '../utils/format';

interface LrcLibResponse {
  id?: number;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string;
  syncedLyrics?: string;
}

const lyricsCache = new Map<string, LyricsData>();

export function parseLrc(lrc: string): LyricsLine[] {
  const lines: LyricsLine[] = [];
  const rawLines = lrc.split(/\r?\n/);
  const timestampRegex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const raw of rawLines) {
    const matches = [...raw.matchAll(timestampRegex)];
    if (matches.length === 0) continue;
    const text = raw.replace(timestampRegex, '').trim();
    if (!text) continue;

    for (const match of matches) {
      const mins = Number(match[1]) || 0;
      const secs = Number(match[2]) || 0;
      const fracRaw = match[3] || '0';
      const frac = fracRaw.length === 1 ? Number(fracRaw) / 10 : fracRaw.length === 2 ? Number(fracRaw) / 100 : Number(fracRaw) / 1000;
      const timeSec = mins * 60 + secs + frac;
      lines.push({ timeSec, text });
    }
  }

  return lines.sort((a, b) => a.timeSec - b.timeSec);
}

function cleanQueryPart(value: string): string {
  return decodeHtmlEntities(value)
    .replace(/\(from\s+["']?[^)]+["']?\)/gi, '')
    .replace(/\([^)]*(official|video|audio|lyric|remix|slowed|reverb|lofi|lo-fi|hd|4k)[^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\|.*$/, '')
    .trim();
}

export async function fetchSyncedLyrics(track: Track): Promise<LyricsData> {
  const cached = lyricsCache.get(track.id);
  if (cached) return cached;

  const cleanTitle = cleanQueryPart(track.title);
  const cleanArtist = cleanQueryPart(track.artist.split(',')[0] || track.artist);
  const duration = track.durationSec > 0 ? Math.round(track.durationSec) : 0;

  const fetchJson = async (url: string): Promise<unknown> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  };

  // 1) Exact /get lookup
  const getParams = new URLSearchParams({
    track_name: cleanTitle,
    artist_name: cleanArtist,
  });
  if (track.album && track.album !== 'YouTube' && track.album !== track.title) {
    getParams.set('album_name', cleanQueryPart(track.album));
  }
  if (duration > 0) {
    getParams.set('duration', String(duration));
  }

  const exact = (await fetchJson(`https://lrclib.net/api/get?${getParams.toString()}`)) as LrcLibResponse | null;
  if (exact && exact.syncedLyrics) {
    const parsed = parseLrc(exact.syncedLyrics);
    if (parsed.length > 0) {
      const data: LyricsData = {
        synced: true,
        lines: parsed,
        plainText: exact.plainLyrics,
        source: 'lrclib',
        trackName: exact.trackName,
        artistName: exact.artistName,
      };
      lyricsCache.set(track.id, data);
      return data;
    }
  }

  // 2) Fallback to /api/search
  const searchQuery = `${cleanTitle} ${cleanArtist}`.trim();
  const candidates = (await fetchJson(
    `https://lrclib.net/api/search?q=${encodeURIComponent(searchQuery)}`,
  )) as LrcLibResponse[] | null;

  if (Array.isArray(candidates) && candidates.length > 0) {
    // Prefer synced lyrics closest to duration
    const withSynced = candidates
      .filter((c) => Boolean(c.syncedLyrics))
      .sort((a, b) => {
        if (!duration) return 0;
        return Math.abs((a.duration || duration) - duration) - Math.abs((b.duration || duration) - duration);
      });

    if (withSynced.length > 0) {
      const best = withSynced[0];
      const parsed = parseLrc(best.syncedLyrics || '');
      if (parsed.length > 0) {
        const data: LyricsData = {
          synced: true,
          lines: parsed,
          plainText: best.plainLyrics,
          source: 'lrclib',
          trackName: best.trackName,
          artistName: best.artistName,
        };
        lyricsCache.set(track.id, data);
        return data;
      }
    }

    const plainCandidate = candidates.find((c) => Boolean(c.plainLyrics));
    if (plainCandidate?.plainLyrics) {
      const data: LyricsData = {
        synced: false,
        lines: [],
        plainText: plainCandidate.plainLyrics,
        source: 'lrclib',
        trackName: plainCandidate.trackName,
        artistName: plainCandidate.artistName,
      };
      lyricsCache.set(track.id, data);
      return data;
    }
  }

  // 3) Exact plain lyrics fallback
  if (exact?.plainLyrics) {
    const data: LyricsData = {
      synced: false,
      lines: [],
      plainText: exact.plainLyrics,
      source: 'lrclib',
      trackName: exact.trackName,
      artistName: exact.artistName,
    };
    lyricsCache.set(track.id, data);
    return data;
  }

  const empty: LyricsData = { synced: false, lines: [], source: 'none' };
  lyricsCache.set(track.id, empty);
  return empty;
}
