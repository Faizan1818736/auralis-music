import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { AppSettings, Track } from '../types/music';
import { dedupeTracks } from '../utils/dedupe';
import { decodeHtmlEntities } from '../utils/format';
import { matchTrackForImport } from './musicProvider';
import { fetchSaavnByLink } from './saavnApi';
import { browseYouTubeMusicCollection } from './youtubeApi';

export type ImportSourceKind = 'youtube' | 'spotify' | 'jiosaavn' | 'text';

export interface ImportProgress {
  phase: 'fetching' | 'matching' | 'done';
  message: string;
  current: number;
  total: number;
  detectedTitle?: string;
}

export interface ImportResult {
  source: ImportSourceKind;
  title: string;
  artworkUrl?: string;
  tracks: Track[];
  totalFound: number;
  matchedCount: number;
  savedCount: number;
  duplicateCount: number;
  unavailableCount: number;
  unmatched: string[];
}

interface PendingSong {
  title: string;
  artist: string;
  rawLabel: string;
}

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MATCH_CONCURRENCY = 3;

async function fetchHtmlViaCapacitor(url: string, timeoutMs = 12_000): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({
      url,
      headers: {
        'User-Agent': DESKTOP_CHROME_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      responseType: 'text',
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data || '');
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'text/html,*/*' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    window.clearTimeout(timer);
  }
}

export function detectImportSource(rawInput: string): ImportSourceKind | null {
  const input = rawInput.trim();
  if (!input) return null;

  if (/^spotify:(playlist|album):[a-zA-Z0-9]+/i.test(input)) {
    return 'spotify';
  }

  try {
    const parsed = new URL(input.startsWith('http') ? input : `https://${input}`);
    const host = parsed.hostname.toLowerCase();
    if (
      host.includes('youtube.com') ||
      host.includes('youtu.be') ||
      host.includes('music.youtube.com')
    ) {
      if (parsed.searchParams.get('list')) return 'youtube';
    }
    if (host.includes('open.spotify.com') || host.endsWith('spotify.com')) {
      if (/\/(playlist|album)\/[a-zA-Z0-9]+/i.test(parsed.pathname)) return 'spotify';
    }
    if (host.includes('jiosaavn.com') || host.includes('saavn.com')) {
      return 'jiosaavn';
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

function extractYouTubeListId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim().startsWith('http') ? rawUrl.trim() : `https://${rawUrl.trim()}`);
    const listId = parsed.searchParams.get('list')?.trim();
    return listId || null;
  } catch {
    const match = rawUrl.match(/[?&]list=([a-zA-Z0-9_-]+)/);
    return match?.[1] || null;
  }
}

function normalizeSpotifyEmbedUrl(rawInput: string): { embedUrl: string; kind: 'playlist' | 'album' } | null {
  const trimmed = rawInput.trim();
  const uriMatch = trimmed.match(/^spotify:(playlist|album):([a-zA-Z0-9]+)/i);
  if (uriMatch) {
    const kind = uriMatch[1].toLowerCase() as 'playlist' | 'album';
    return {
      kind,
      embedUrl: `https://open.spotify.com/embed/${kind}/${uriMatch[2]}`,
    };
  }

  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const match = parsed.pathname.match(/\/(?:intl-[a-z-]+\/)?(?:embed\/)?(playlist|album)\/([a-zA-Z0-9]+)/i);
    if (!match) return null;
    const kind = match[1].toLowerCase() as 'playlist' | 'album';
    return {
      kind,
      embedUrl: `https://open.spotify.com/embed/${kind}/${match[2]}`,
    };
  } catch {
    return null;
  }
}

interface SpotifyEmbedEntity {
  name?: string;
  title?: string;
  subtitle?: string;
  visualIdentity?: {
    image?: Array<{ url?: string; maxWidth?: number; maxHeight?: number }>;
  };
  coverArt?: {
    sources?: Array<{ url?: string; width?: number }>;
  };
  trackList?: Array<{
    title?: string;
    subtitle?: string;
    duration?: number;
    artists?: Array<{ name?: string }>;
  }>;
}

function parseSpotifyEmbedHtml(html: string): {
  title: string;
  artworkUrl?: string;
  songs: PendingSong[];
} {
  const nextDataMatch = html.match(
    /<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!nextDataMatch?.[1]) {
    throw new Error(
      'Could not read Spotify playlist data. Make sure the playlist is set to Public and the link is valid.',
    );
  }

  let parsed: {
    props?: {
      pageProps?: {
        state?: {
          data?: {
            entity?: SpotifyEmbedEntity;
          };
        };
      };
    };
  };
  try {
    parsed = JSON.parse(nextDataMatch[1]);
  } catch {
    throw new Error(
      'Spotify returned an unreadable response. Please verify the playlist is Public and try again.',
    );
  }

  const entity = parsed?.props?.pageProps?.state?.data?.entity;
  if (!entity || !Array.isArray(entity.trackList) || entity.trackList.length === 0) {
    throw new Error(
      'No tracks found in this Spotify link. Please make sure the playlist is set to Public (not Private/Editorial-only) or use the Paste Songs tab.',
    );
  }

  const title = decodeHtmlEntities(entity.name || entity.title || 'Spotify Import');
  const visualImgs = entity.visualIdentity?.image || [];
  const coverSources = entity.coverArt?.sources || [];
  const artworkUrl =
    visualImgs.sort((a, b) => (b.maxWidth || 0) - (a.maxWidth || 0))[0]?.url ||
    coverSources.sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url;

  const songs: PendingSong[] = entity.trackList
    .map((entry) => {
      const songTitle = decodeHtmlEntities(entry.title || '').trim();
      if (!songTitle) return null;
      const artistFromList = Array.isArray(entry.artists)
        ? entry.artists.map((a) => decodeHtmlEntities(a.name || '')).filter(Boolean).join(', ')
        : '';
      const rawArtist = decodeHtmlEntities(artistFromList || entry.subtitle || '')
        .replace(/\u00a0/g, ' ')
        .trim();
      // Keep primary artist for cleaner search matching
      const primaryArtist = rawArtist.split(/[,&•·]/)[0]?.trim() || '';
      return {
        title: songTitle,
        artist: primaryArtist,
        rawLabel: primaryArtist ? `${songTitle} - ${primaryArtist}` : songTitle,
      };
    })
    .filter((x): x is PendingSong => Boolean(x));

  return { title, artworkUrl, songs };
}

/**
 * Matches a list of songs in controlled parallel batches (3 at a time)
 * against Auralis's active search engine (`WEB_REMIX` Songs filter or JioSaavn).
 */
async function batchMatchSongs(
  songs: PendingSong[],
  settings: AppSettings,
  detectedTitle: string,
  onProgress?: (p: ImportProgress) => void,
  signal?: AbortSignal,
): Promise<{ tracks: Track[]; unmatched: string[] }> {
  const total = songs.length;
  const matched: Track[] = [];
  const unmatched: string[] = [];
  let completed = 0;

  onProgress?.({
    phase: 'matching',
    message: `Matching 0 / ${total} tracks…`,
    current: 0,
    total,
    detectedTitle,
  });

  for (let i = 0; i < total; i += MATCH_CONCURRENCY) {
    if (signal?.aborted) break;
    const batch = songs.slice(i, i + MATCH_CONCURRENCY);
    const settled = await Promise.allSettled(
      batch.map((song) => matchTrackForImport(song.title, song.artist, settings)),
    );

    settled.forEach((res, idx) => {
      completed += 1;
      if (res.status === 'fulfilled' && res.value) {
        matched.push(res.value);
      } else {
        unmatched.push(batch[idx].rawLabel);
      }
    });

    onProgress?.({
      phase: 'matching',
      message: `Matching ${completed} / ${total} tracks…`,
      current: completed,
      total,
      detectedTitle,
    });
  }

  return {
    tracks: dedupeTracks(matched),
    unmatched,
  };
}

/**
 * Parses pasted plain-text lines (e.g. `Song Name - Artist` or `1. Song — Artist`).
 */
function stripImportedTrack(t: Track): Track {
  const out: Track = {
    id: t.id,
    title: t.title,
    artist: t.artist,
    album: t.album || '',
    durationSec: Number.isFinite(t.durationSec) ? Math.round(t.durationSec) : 0,
    artworkUrl: t.artworkUrl || '',
    streamUrl: '',
    qualityLabel: t.qualityLabel || '',
    source: t.source,
  };
  if (t.videoId) out.videoId = t.videoId;
  if (t.originalArtworkUrl && t.originalArtworkUrl !== t.artworkUrl) {
    out.originalArtworkUrl = t.originalArtworkUrl;
  }
  return out;
}

const MAX_IMPORT_TRACKS = 2000;

export function parseSongTextList(rawText: string): PendingSong[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const songs: PendingSong[] = [];
  for (const rawLine of lines) {
    // Strip leading numbering like "1. " or "12) " or "- "
    const cleaned = rawLine.replace(/^\s*(?:\d+[.)]\s*|[-*•]\s+)/, '').trim();
    if (!cleaned) continue;

    // Split on common separators: " - ", " – ", " — ", " | ", " by "
    const parts = cleaned.split(/\s+(?:[-–—|]|by)\s+/i).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const title = parts[0];
      const artist = parts.slice(1).join(' ').split(/[,&]/)[0]?.trim() || '';
      songs.push({ title, artist, rawLabel: cleaned });
    } else {
      songs.push({ title: cleaned, artist: '', rawLabel: cleaned });
    }
  }
  return songs.slice(0, MAX_IMPORT_TRACKS);
}

/**
 * Universal playlist importer supporting YouTube / YouTube Music, Spotify (public embed),
 * and JioSaavn playlist/album links.
 */
export async function importPlaylistFromUrl(
  rawUrl: string,
  settings: AppSettings,
  options: {
    customName?: string;
    onProgress?: (progress: ImportProgress) => void;
    signal?: AbortSignal;
  } = {},
): Promise<ImportResult> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Please paste a YouTube, YouTube Music, Spotify, or JioSaavn playlist/album link.');
  }

  const source = detectImportSource(trimmed);
  if (!source) {
    throw new Error(
      'Unsupported link. Paste a YouTube / YouTube Music playlist URL, a public Spotify playlist/album link, or a JioSaavn playlist/album URL.',
    );
  }

  const { onProgress, signal } = options;

  // 1) YouTube / YouTube Music (`WEB_REMIX` browse + continuations up to 2000 tracks)
  if (source === 'youtube') {
    const listId = extractYouTubeListId(trimmed);
    if (!listId) {
      throw new Error('Could not find a playlist ID (list=...) in that YouTube URL.');
    }

    onProgress?.({
      phase: 'fetching',
      message: 'Fetching playlist…',
      current: 0,
      total: 0,
    });

    const browseId = listId.startsWith('VL') ? listId : `VL${listId}`;
    const detail = await browseYouTubeMusicCollection(browseId, MAX_IMPORT_TRACKS, {
      signal,
      onProgress: ({ loaded, title: detected }) => {
        onProgress?.({
          phase: 'fetching',
          message:
            loaded > 0
              ? `Fetching playlist… ${loaded}+ songs loaded`
              : 'Fetching playlist…',
          current: loaded,
          total: 0,
          detectedTitle: detected && detected !== 'Playlist' ? detected : undefined,
        });
      },
    });
    if (!detail || detail.tracks.length === 0) {
      throw new Error(
        'Could not load tracks from this YouTube playlist. Make sure it is Public or Unlisted (not Private).',
      );
    }

    const title = options.customName?.trim() || detail.title || 'YouTube Playlist';
    const deduped = dedupeTracks(detail.tracks).map(stripImportedTrack);
    const dedupeDropped = Math.max(0, detail.tracks.length - deduped.length);
    const duplicateCount = (detail.duplicateCount || 0) + dedupeDropped;
    const unavailableCount = detail.unavailableCount || 0;
    const totalFound =
      detail.rawCount && detail.rawCount >= deduped.length
        ? detail.rawCount
        : deduped.length + duplicateCount + unavailableCount;

    onProgress?.({
      phase: 'done',
      message: `Saved ${deduped.length}/${totalFound} songs`,
      current: deduped.length,
      total: totalFound,
      detectedTitle: detail.title,
    });

    return {
      source: 'youtube',
      title,
      artworkUrl: detail.artworkUrl,
      tracks: deduped,
      totalFound,
      matchedCount: deduped.length,
      savedCount: deduped.length,
      duplicateCount,
      unavailableCount,
      unmatched: [],
    };
  }

  // 2) Spotify Public Playlist / Album (embed HTML `__NEXT_DATA__` + batch matching)
  if (source === 'spotify') {
    const normalized = normalizeSpotifyEmbedUrl(trimmed);
    if (!normalized) {
      throw new Error('Invalid Spotify URL. Expected open.spotify.com/playlist/... or /album/...');
    }

    onProgress?.({
      phase: 'fetching',
      message: 'Fetching Spotify playlist…',
      current: 0,
      total: 1,
    });

    let html = '';
    try {
      html = await fetchHtmlViaCapacitor(normalized.embedUrl, 12_000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Could not reach Spotify (${msg}). Make sure the ${normalized.kind} is Public, or use the Paste Songs tab.`,
      );
    }

    const parsed = parseSpotifyEmbedHtml(html);
    const finalTitle = options.customName?.trim() || parsed.title;

    onProgress?.({
      phase: 'matching',
      message: `Found ${parsed.songs.length} tracks — starting match…`,
      current: 0,
      total: parsed.songs.length,
      detectedTitle: parsed.title,
    });

    const { tracks, unmatched } = await batchMatchSongs(
      parsed.songs,
      settings,
      parsed.title,
      onProgress,
      signal,
    );

    if (tracks.length === 0) {
      throw new Error('Could not match any songs from that Spotify link in your active source mode.');
    }

    const leanTracks = tracks.map(stripImportedTrack);
    const duplicateCount = Math.max(0, parsed.songs.length - unmatched.length - leanTracks.length);

    onProgress?.({
      phase: 'done',
      message: `Saved ${leanTracks.length}/${parsed.songs.length} songs`,
      current: parsed.songs.length,
      total: parsed.songs.length,
      detectedTitle: parsed.title,
    });

    return {
      source: 'spotify',
      title: finalTitle,
      artworkUrl: parsed.artworkUrl || leanTracks[0]?.artworkUrl,
      tracks: leanTracks,
      totalFound: parsed.songs.length,
      matchedCount: leanTracks.length,
      savedCount: leanTracks.length,
      duplicateCount,
      unavailableCount: unmatched.length,
      unmatched,
    };
  }

  // 3) JioSaavn Playlist / Album link lookup
  onProgress?.({
    phase: 'fetching',
    message: 'Fetching JioSaavn playlist…',
    current: 0,
    total: 1,
  });

  const saavnDetail = await fetchSaavnByLink(trimmed, {
    preferredQuality: settings.preferredQuality,
    apiOverride: settings.saavnApiOverride,
  });
  if (!saavnDetail || saavnDetail.tracks.length === 0) {
    throw new Error('Could not load songs from that JioSaavn link. Check that the URL is a valid album or playlist.');
  }

  const dedupedSaavn = dedupeTracks(saavnDetail.tracks).map(stripImportedTrack);
  const duplicateCount = Math.max(0, saavnDetail.tracks.length - dedupedSaavn.length);
  const finalSaavnTitle = options.customName?.trim() || saavnDetail.title || 'JioSaavn Playlist';

  onProgress?.({
    phase: 'done',
    message: `Saved ${dedupedSaavn.length}/${saavnDetail.tracks.length} songs`,
    current: dedupedSaavn.length,
    total: saavnDetail.tracks.length,
    detectedTitle: saavnDetail.title,
  });

  return {
    source: 'jiosaavn',
    title: finalSaavnTitle,
    artworkUrl: saavnDetail.artworkUrl,
    tracks: dedupedSaavn,
    totalFound: saavnDetail.tracks.length,
    matchedCount: dedupedSaavn.length,
    savedCount: dedupedSaavn.length,
    duplicateCount,
    unavailableCount: 0,
    unmatched: [],
  };
}

/**
 * Fallback importer: matches pasted `Song Name - Artist` lines in batches of 3.
 */
export async function importPlaylistFromText(
  rawText: string,
  settings: AppSettings,
  options: {
    customName?: string;
    onProgress?: (progress: ImportProgress) => void;
    signal?: AbortSignal;
  } = {},
): Promise<ImportResult> {
  const songs = parseSongTextList(rawText);
  if (songs.length === 0) {
    throw new Error('Paste at least one song line (e.g. "Kesariya - Arijit Singh").');
  }

  const title = options.customName?.trim() || `Imported Mix (${new Date().toLocaleDateString()})`;
  const { tracks, unmatched } = await batchMatchSongs(
    songs,
    settings,
    title,
    options.onProgress,
    options.signal,
  );

  if (tracks.length === 0) {
    throw new Error('Could not match any of the pasted songs. Try including artist names.');
  }

  const leanTracks = tracks.map(stripImportedTrack);
  const duplicateCount = Math.max(0, songs.length - unmatched.length - leanTracks.length);

  options.onProgress?.({
    phase: 'done',
    message: `Saved ${leanTracks.length}/${songs.length} songs`,
    current: songs.length,
    total: songs.length,
    detectedTitle: title,
  });

  return {
    source: 'text',
    title,
    artworkUrl: leanTracks[0]?.artworkUrl,
    tracks: leanTracks,
    totalFound: songs.length,
    matchedCount: leanTracks.length,
    savedCount: leanTracks.length,
    duplicateCount,
    unavailableCount: unmatched.length,
    unmatched,
  };
}
