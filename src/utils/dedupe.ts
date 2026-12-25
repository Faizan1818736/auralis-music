import type { Track } from '../types/music';
import { decodeHtmlEntities } from './format';

const VARIANT_PATTERNS: { key: string; re: RegExp }[] = [
  { key: 'lofi', re: /\b(?:lo\s*-?\s*fi|chillhop)\b/gi },
  { key: 'unplugged', re: /\bunplugged\b/gi },
  { key: 'reprise', re: /\breprise\b/gi },
  { key: 'acoustic', re: /\bacoustic\b/gi },
  { key: 'remix', re: /\b(?:remix|rework|flip|bootleg|club\s*mix|dj\s*mix)\b/gi },
  { key: 'slowed', re: /\bslowed\b/gi },
  { key: 'reverb', re: /\breverb\b/gi },
  { key: 'female', re: /\bfemale(?:\s+version)?\b/gi },
  { key: 'sad', re: /\bsad(?:\s+version)?\b/gi },
];

const FROM_NOISE_RE =
  /(?:\(\s*from\s+[^)]*\)|\[\s*from\s+[^\]]*\]|(?:[-–—|]\s*)?\bfrom\s+["'“”][^"'“”]+["'“”]|(?:[-–—|]\s*)?\bfrom\s+[^()[\]|]+$)/gi;

const HAS_FROM_RE =
  /(?:\(\s*from\s+[^)]*\)|\[\s*from\s+[^\]]*\]|[-–—|]\s*from\s+|\bfrom\s+["'“”][^"'“”]+["'“”]|\boriginal\s+motion\s+picture\s+soundtrack\b)/i;

const COMPILATION_ALBUM_RE =
  /\b(best\s+of|greatest\s+hits|top\s+\d+|hits\s+of|collection|essentials|evergreen|anthology|superhits|non\s*-?\s*stop|mashup|compilation|playlist|party\s+hits|love\s+songs|sad\s+songs|romantic\s+hits|jukebox|back\s+to\s+back|ultimate)\b/i;

const TITLE_NOISE_RE =
  /\b(film\s*version|original\s*motion\s*picture\s*soundtrack|official\s*(?:music\s*)?video|official\s*audio|lyric(?:al)?\s*(?:video|audio)?|lyrics|full\s*(?:song|audio|video)|audio\s*song|video\s*song|music\s*video|hd\s*video|4k\s*video|4k|uhd|8k|hd|hq|1080p|720p|remastered|visualizer|motion\s*poster|version)\b/gi;

const FEAT_TAIL_RE = /(?:\s*\(|\s*\[|\s+)(?:feat\.?|ft\.?|featuring)\b[^)\]]*(?:\)|\])?/gi;

const GENERIC_ARTIST_TOKENS = new Set([
  'the',
  'and',
  'of',
  'in',
  'on',
  'by',
  'official',
  'music',
  'audio',
  'video',
  'records',
  'record',
  'studios',
  'studio',
  'series',
  'entertainment',
  'films',
  'film',
  'channel',
  'topic',
  'vevo',
  'india',
  'tv',
  'yt',
  'songs',
  'song',
  'label',
  'presents',
  'prod',
  'feat',
  'ft',
  'featuring',
]);

export interface NormalizedTrackSignature {
  baseTitle: string;
  variantKey: string;
  artistTokens: Set<string>;
  durationSec: number;
  hasFromTag: boolean;
  isCompilationAlbum: boolean;
}

function cleanBaseTitle(raw: string): { baseTitle: string; variantKey: string } {
  const decoded = decodeHtmlEntities(raw).toLowerCase();

  // Extract alternate version tags BEFORE stripping parenthetical/noise segments
  const variants: string[] = [];
  for (const { key, re } of VARIANT_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(decoded)) {
      variants.push(key);
    }
  }
  const variantKey = variants.sort().join('+');

  let title = decoded;

  // Strip (From "..."), [From ...], - From "...", (Original Motion Picture Soundtrack), etc.
  title = title.replace(FROM_NOISE_RE, ' ');
  title = title.replace(FEAT_TAIL_RE, ' ');

  // Remove parenthetical / bracketed noise blocks (keeping track base clean)
  title = title.replace(/\([^)]*\)/g, ' ');
  title = title.replace(/\[[^\]]*\]/g, ' ');

  // Strip remaining noise words & variant labels (already encoded in variantKey)
  title = title.replace(TITLE_NOISE_RE, ' ');
  for (const { re } of VARIANT_PATTERNS) {
    re.lastIndex = 0;
    title = title.replace(re, ' ');
  }

  // If formatted like "Song Title | Artist / Label", prefer the first segment as base title
  const segments = title
    .split(/[|]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length > 1 && segments[0].length >= 2) {
    title = segments[0];
  }

  // Strip trailing " - Single" / " - Audio" remnants and extra punctuation
  title = title
    .replace(/[-–—_:;/\\'".,!?@#$%^&*+=~`<>]+/g, ' ')
    .replace(/[^a-z0-9\u0900-\u097f\u0600-\u06ff\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return { baseTitle: title, variantKey };
}

function extractArtistTokens(rawArtist: string, rawTitle: string): Set<string> {
  const tokens = new Set<string>();

  const addFromText = (text: string) => {
    const cleaned = decodeHtmlEntities(text)
      .toLowerCase()
      .replace(/\s*-\s*topic$/i, '')
      .replace(/\b(?:feat\.?|ft\.?|featuring)\b/gi, ',');
    const parts = cleaned.split(/[,&/]|(?:\s+x\s+)/gi);
    for (const part of parts) {
      const words = part
        .replace(/[^a-z0-9\u0900-\u097f\u0600-\u06ff\s]/g, ' ')
        .split(/\s+/)
        .map((w) => w.trim());
      for (const w of words) {
        if (w.length >= 2 && !GENERIC_ARTIST_TOKENS.has(w)) {
          tokens.add(w);
        }
      }
    }
  };

  addFromText(rawArtist || '');

  // If a YouTube upload puts the artist after "|" (e.g. "TASAWUR | Aly Muhabbat"), add those tokens
  const decodedTitle = decodeHtmlEntities(rawTitle || '');
  if (decodedTitle.includes('|')) {
    const segments = decodedTitle.split('|').slice(1);
    for (const seg of segments) {
      addFromText(seg.replace(/\([^)]*\)|\[[^\]]*\]/g, ' '));
    }
  }

  return tokens;
}

export function normalizeTrackSignature(track: Track): NormalizedTrackSignature {
  const rawTitle = track.title || '';
  const rawAlbum = track.album || '';
  const { baseTitle, variantKey } = cleanBaseTitle(rawTitle);
  const artistTokens = extractArtistTokens(track.artist || '', rawTitle);
  return {
    baseTitle,
    variantKey,
    artistTokens,
    durationSec: Number.isFinite(track.durationSec) && track.durationSec > 0 ? track.durationSec : 0,
    hasFromTag: HAS_FROM_RE.test(decodeHtmlEntities(rawTitle)),
    isCompilationAlbum: COMPILATION_ALBUM_RE.test(decodeHtmlEntities(rawAlbum)),
  };
}

function hasSharedArtistToken(a: Set<string>, b: Set<string>): boolean {
  for (const token of a) {
    if (b.has(token)) return true;
  }
  return false;
}

export function areSignaturesDuplicate(
  a: NormalizedTrackSignature,
  b: NormalizedTrackSignature,
): boolean {
  if (!a.baseTitle || !b.baseTitle) return false;
  if (a.baseTitle !== b.baseTitle) return false;
  if (a.variantKey !== b.variantKey) return false;

  if (hasSharedArtistToken(a.artistTokens, b.artistTokens)) return true;
  if (a.durationSec > 0 && b.durationSec > 0 && Math.abs(a.durationSec - b.durationSec) <= 15) {
    return true;
  }
  return false;
}

export function areTracksDuplicate(a: Track, b: Track): boolean {
  if (!a || !b) return false;
  if (a.id && b.id && a.id === b.id) return true;
  return areSignaturesDuplicate(normalizeTrackSignature(a), normalizeTrackSignature(b));
}

function trackQualityScore(track: Track, sig: NormalizedTrackSignature): number {
  let score = 0;
  // Prefer cleaner titles without (From "...") / soundtrack noise
  if (!sig.hasFromTag) score += 40;
  // Prefer original movie / single release over compilation albums
  if (!sig.isCompilationAlbum) score += 20;
  // Slight preference for JioSaavn metadata/stream quality on equal cleanliness
  if (track.source === 'saavn') score += 5;
  // Prefer tracks that have artwork and duration populated
  if (track.artworkUrl) score += 2;
  if (sig.durationSec > 0) score += 1;
  return score;
}

/**
 * Shared deduplication utility used across Search, Home shelves, Speed Dial,
 * Radio results, and Up Next Queue.
 * Keeps real alternate versions separate (lofi, unplugged, reprise, acoustic,
 * remix, slowed, reverb, female, sad) and keeps the cleaner title/release.
 */
export function dedupeTracks(tracks: Track[]): Track[] {
  const out: Track[] = [];
  const sigs: NormalizedTrackSignature[] = [];
  const scores: number[] = [];
  const seenIds = new Set<string>();

  for (const track of tracks) {
    if (!track || !track.id) continue;
    const sig = normalizeTrackSignature(track);
    const score = trackQualityScore(track, sig);

    if (seenIds.has(track.id)) {
      continue;
    }

    let dupIdx = -1;
    for (let i = 0; i < out.length; i += 1) {
      if (areSignaturesDuplicate(sigs[i], sig)) {
        dupIdx = i;
        break;
      }
    }

    if (dupIdx === -1) {
      seenIds.add(track.id);
      out.push(track);
      sigs.push(sig);
      scores.push(score);
    } else if (score > scores[dupIdx]) {
      seenIds.delete(out[dupIdx].id);
      seenIds.add(track.id);
      out[dupIdx] = track;
      sigs[dupIdx] = sig;
      scores[dupIdx] = score;
    }
  }

  return out;
}

/**
 * Filters incoming tracks (e.g. radio / Up Next) against existing queue tracks
 * (including the currently playing track) and deduplicates the incoming batch itself.
 */
export function filterOutExistingTracks(incoming: Track[], existing: Track[]): Track[] {
  const existingIds = new Set<string>();
  const existingSigs: NormalizedTrackSignature[] = [];
  for (const t of existing) {
    if (!t) continue;
    if (t.id) existingIds.add(t.id);
    existingSigs.push(normalizeTrackSignature(t));
  }

  const dedupedIncoming = dedupeTracks(incoming);
  return dedupedIncoming.filter((track) => {
    if (existingIds.has(track.id)) return false;
    const sig = normalizeTrackSignature(track);
    for (const exSig of existingSigs) {
      if (areSignaturesDuplicate(exSig, sig)) return false;
    }
    return true;
  });
}
