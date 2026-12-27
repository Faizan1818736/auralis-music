import { Capacitor } from '@capacitor/core';
import type { Track } from '../types/music';

/**
 * 4-Tier Per-File Local Artwork Resolver (pure TypeScript, zero external deps):
 * - Collision guard: flags MediaStore albumArtUri as untrusted when 2+ tracks with
 *   different normalized artists share the same URI, OR when album is blank / <unknown> /
 *   matches a generic folder name (audio, download, downloads, music, auralis, whatsapp audio,
 *   recordings, sound, or track.folder).
 * - Tier 1: Embedded cover art directly from the audio file via Capacitor.convertFileSrc(uri)
 *           (header 0..524287 bytes for ID3v2 APIC/PIC or MP4 covr, plus tail 524287 bytes
 *            for .m4a/.mp4 files with tail moov/covr atoms).
 * - Tier 2: Normalized title (+ artist when valid) match against Auralis's local caches.
 * - Tier 3: Capacitor.convertFileSrc(albumArtUri) ONLY if NOT flagged colliding/generic.
 * - Tier 4: Returns null so UI renders a clean themed music-note placeholder.
 *
 * Cached strictly by `track.uri` with concurrency capped at 3.
 */

const MAX_CACHE_ENTRIES = 200;
const MAX_CONCURRENT_TASKS = 3;
const HEADER_READ_BYTES = 524_288; // 512 KB (bytes 0..524287)
const TAIL_READ_BYTES = 524_288;   // final 512 KB
const METADATA_INDEX_TTL_MS = 30_000;

const GENERIC_ALBUM_NAMES = new Set([
  'audio',
  'download',
  'downloads',
  'music',
  'auralis',
  'whatsapp audio',
  'recordings',
  'sound',
  'sounds',
  'voice notes',
  'voicenotes',
  'unknown',
  'phone',
  'internal storage',
]);

const resultCache = new Map<string, string | null>();
const inFlightMap = new Map<string, Promise<string | null>>();
const collidingAlbumArtUris = new Set<string>();

let activeTasks = 0;
const taskQueue: Array<() => void> = [];

let metaIndexBuiltAt = 0;
let exactMetaIndex = new Map<string, string>();
let titleMetaIndex = new Map<string, string>();

export function isWebViewLocalOrInlineUrl(url: string): boolean {
  if (!url) return false;
  return (
    url.startsWith('data:') ||
    url.startsWith('blob:') ||
    url.includes('/_capacitor_content_/') ||
    url.includes('/_capacitor_file_/')
  );
}

/**
 * Rewrites raw Android content:// and file:// URIs via Capacitor.convertFileSrc()
 * so <img src> and fetch() work cleanly inside Capacitor Android WebView.
 */
export function toWebViewImageSrc(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (isWebViewLocalOrInlineUrl(trimmed)) return trimmed;
  if (/^(content|file):\/\//i.test(trimmed)) {
    return Capacitor.isNativePlatform() ? Capacitor.convertFileSrc(trimmed) : trimmed;
  }
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (/^http:\/\/localhost\b/i.test(trimmed)) return trimmed;
  return trimmed.replace(/^http:\/\//i, 'https://');
}

export function normalizeMediaText(value?: string): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .replace(/\.(mp3|m4a|flac|wav|ogg|opus|aac|webm|mp4)$/i, '')
    .replace(/\(from\s+["'“”]?[^)"'“”]+["'“”]?\)/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((official|lyrical|audio|video|full song|film version|hd|4k)[^)]*\)/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function primaryArtistToken(artist?: string): string {
  if (!artist) return '';
  const first = artist.split(/[,&•/]/)[0] || '';
  const norm = normalizeMediaText(first);
  if (!norm || norm === 'local audio' || norm === 'unknown') return '';
  return norm;
}

/**
 * Detects shared/colliding MediaStore albumArtUris across a scanned list of local tracks.
 * Any URI shared by 2+ tracks with different normalized artists is flagged untrusted so
 * unrelated songs in folders like `Audio` or `Download` never borrow another song's cover.
 */
export function registerLocalAlbumArtCollisions(tracks: Track[]): void {
  const uriToArtists = new Map<string, Set<string>>();
  for (const t of tracks) {
    if (!t || t.source !== 'local') continue;
    const rawArt = toWebViewImageSrc(t.artworkUrl);
    if (!rawArt) continue;
    let artists = uriToArtists.get(rawArt);
    if (!artists) {
      artists = new Set();
      uriToArtists.set(rawArt, artists);
    }
    // Use artist token when valid; otherwise distinct track title marker to catch unknown collisions
    const artistTok = primaryArtistToken(t.artist) || `__anon__:${normalizeMediaText(t.title)}`;
    artists.add(artistTok);
  }

  collidingAlbumArtUris.clear();
  for (const [uri, artists] of uriToArtists.entries()) {
    if (artists.size >= 2) {
      collidingAlbumArtUris.add(uri);
    }
  }
}

export function isUntrustedLocalAlbumArt(
  albumArtUri?: string,
  album?: string,
  folder?: string,
): boolean {
  const normalizedUri = toWebViewImageSrc(albumArtUri);
  if (!normalizedUri) return true;
  if (collidingAlbumArtUris.has(normalizedUri)) return true;

  const rawAlbum = (album || '').trim().toLowerCase();
  if (!rawAlbum || rawAlbum === '<unknown>' || rawAlbum === 'unknown') return true;

  const normAlbum = normalizeMediaText(album);
  if (!normAlbum || GENERIC_ALBUM_NAMES.has(normAlbum)) return true;

  const normFolder = normalizeMediaText(folder);
  if (normFolder && normAlbum === normFolder) return true;

  return false;
}

function isUsableRemoteOrCachedArt(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^(content|file):\/\//i.test(trimmed)) return false;
  if (trimmed.includes('/_capacitor_content_/') || trimmed.includes('/_capacitor_file_/')) {
    return false;
  }
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('blob:')
  );
}

function indexTrackRecord(
  t: { title?: string; artist?: string; artworkUrl?: string; localArtwork?: string } | null | undefined,
): void {
  if (!t) return;
  const art = isUsableRemoteOrCachedArt(t.localArtwork)
    ? t.localArtwork!.trim()
    : isUsableRemoteOrCachedArt(t.artworkUrl)
      ? t.artworkUrl!.trim()
      : '';
  if (!art) return;

  const titleNorm = normalizeMediaText(t.title);
  if (!titleNorm || titleNorm.length < 2) return;
  const artistNorm = primaryArtistToken(t.artist);

  if (artistNorm) {
    const exactKey = `${titleNorm}::${artistNorm}`;
    if (!exactMetaIndex.has(exactKey)) exactMetaIndex.set(exactKey, art);
  }
  if (titleNorm.length >= 4 && !titleMetaIndex.has(titleNorm)) {
    titleMetaIndex.set(titleNorm, art);
  }
}

function ensureMetadataIndex(): void {
  const now = Date.now();
  if (metaIndexBuiltAt > 0 && now - metaIndexBuiltAt < METADATA_INDEX_TTL_MS) return;
  metaIndexBuiltAt = now;
  exactMetaIndex = new Map();
  titleMetaIndex = new Map();

  try {
    const listKeys = [
      'auralis_liked_songs',
      'auralis_pinned_tracks',
      'auralis_recently_played',
    ];
    for (const key of listKeys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const item of arr) indexTrackRecord(item);
      }
    }

    const playlistsRaw = localStorage.getItem('auralis_playlists');
    if (playlistsRaw) {
      const playlists = JSON.parse(playlistsRaw);
      if (Array.isArray(playlists)) {
        for (const pl of playlists) {
          if (Array.isArray(pl?.tracks)) {
            for (const item of pl.tracks) indexTrackRecord(item);
          }
        }
      }
    }

    const statsRaw = localStorage.getItem('auralis_play_stats');
    if (statsRaw) {
      const stats = JSON.parse(statsRaw) as Record<
        string,
        { track?: { title?: string; artist?: string; artworkUrl?: string; localArtwork?: string } }
      >;
      if (stats && typeof stats === 'object') {
        for (const entry of Object.values(stats)) {
          indexTrackRecord(entry?.track);
        }
      }
    }

    const historyRaw = localStorage.getItem('auralis_play_history');
    if (historyRaw) {
      const hist = JSON.parse(historyRaw);
      if (Array.isArray(hist)) {
        for (const h of hist) {
          indexTrackRecord({ title: h?.title, artist: h?.artist, artworkUrl: h?.artwork });
        }
      }
    }
  } catch {
    // ignore storage parse errors
  }
}

/**
 * Tier 2: Instant lookup against Auralis's local downloads/history/liked/Speed Dial cache.
 */
export function findLocalMetadataArtwork(title?: string, artist?: string): string | null {
  if (!title) return null;
  ensureMetadataIndex();
  const titleNorm = normalizeMediaText(title);
  if (!titleNorm) return null;
  const artistNorm = primaryArtistToken(artist);
  if (artistNorm) {
    const exact = exactMetaIndex.get(`${titleNorm}::${artistNorm}`);
    if (exact) return exact;
  }
  if (titleNorm.length >= 4) {
    const byTitle = titleMetaIndex.get(titleNorm);
    if (byTitle) return byTitle;
  }
  return null;
}

function getCached(key: string): string | null | undefined {
  if (!resultCache.has(key)) return undefined;
  const val = resultCache.get(key);
  resultCache.delete(key);
  resultCache.set(key, val ?? null);
  return val;
}

function setCached(key: string, value: string | null): void {
  if (resultCache.has(key)) {
    resultCache.delete(key);
  } else if (resultCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = resultCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestVal = resultCache.get(oldestKey);
      if (oldestVal && oldestVal.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(oldestVal);
        } catch {
          // ignore
        }
      }
      resultCache.delete(oldestKey);
    }
  }
  resultCache.set(key, value);
}

function runWithConcurrency<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const execute = () => {
      activeTasks += 1;
      fn()
        .then(resolve, reject)
        .finally(() => {
          activeTasks = Math.max(0, activeTasks - 1);
          const next = taskQueue.shift();
          if (next) next();
        });
    };

    if (activeTasks < MAX_CONCURRENT_TASKS) {
      execute();
    } else {
      taskQueue.push(execute);
    }
  });
}

function readSynchsafeInt(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] & 0x7f) << 21) |
    ((bytes[offset + 1] & 0x7f) << 14) |
    ((bytes[offset + 2] & 0x7f) << 7) |
    (bytes[offset + 3] & 0x7f)
  );
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    ((bytes[offset + 1] << 16) >>> 0) +
    ((bytes[offset + 2] << 8) >>> 0) +
    (bytes[offset + 3] >>> 0)
  );
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let s = '';
  const end = Math.min(bytes.length, start + len);
  for (let i = start; i < end; i += 1) {
    s += String.fromCharCode(bytes[i]);
  }
  return s;
}

function findTerminator(bytes: Uint8Array, start: number, end: number, isUtf16: boolean): number {
  if (isUtf16) {
    for (let i = start; i + 1 < end; i += 2) {
      if (bytes[i] === 0 && bytes[i + 1] === 0) return i + 2;
    }
    return -1;
  }
  for (let i = start; i < end; i += 1) {
    if (bytes[i] === 0) return i + 1;
  }
  return -1;
}

function detectStrictImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.length >= 12 && readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

function detectImageMime(bytes: Uint8Array, hint?: string): string {
  const magic = detectStrictImageMime(bytes);
  if (magic) return magic;
  if (hint && hint.startsWith('image/')) return hint;
  return 'image/jpeg';
}

function parseId3EmbeddedCover(bytes: Uint8Array): Blob | null {
  if (bytes.length < 10) return null;
  if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return null; // "ID3"

  const version = bytes[3];
  const flags = bytes[5];
  const tagSize = readSynchsafeInt(bytes, 6);
  const tagEnd = Math.min(bytes.length, 10 + tagSize);

  let pos = 10;
  if ((flags & 0x40) !== 0 && pos + 4 <= tagEnd) {
    const extSize = version === 4 ? readSynchsafeInt(bytes, pos) : readUint32BE(bytes, pos);
    pos += Math.max(4, extSize);
  }

  while (pos < tagEnd) {
    if (version === 2) {
      if (pos + 6 > tagEnd) break;
      const frameId = readAscii(bytes, pos, 3);
      if (frameId === '\0\0\0') break;
      const frameSize =
        ((bytes[pos + 3] << 16) >>> 0) + ((bytes[pos + 4] << 8) >>> 0) + bytes[pos + 5];
      if (frameSize <= 0 || pos + 6 + frameSize > bytes.length) break;
      if (frameId === 'PIC') {
        const start = pos + 6;
        const end = start + frameSize;
        const encoding = bytes[start];
        const isUtf16 = encoding === 1 || encoding === 2;
        const fmt = readAscii(bytes, start + 1, 3).toUpperCase();
        const descEnd = findTerminator(bytes, start + 5, end, isUtf16);
        if (descEnd > 0 && descEnd < end) {
          const imgData = bytes.subarray(descEnd, end);
          if (imgData.length > 64) {
            const mime = detectImageMime(imgData, fmt === 'PNG' ? 'image/png' : 'image/jpeg');
            return new Blob([new Uint8Array(imgData)], { type: mime });
          }
        }
      }
      pos += 6 + frameSize;
      continue;
    }

    if (pos + 10 > tagEnd) break;
    const frameId = readAscii(bytes, pos, 4);
    if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
    const frameSize = version === 4 ? readSynchsafeInt(bytes, pos + 4) : readUint32BE(bytes, pos + 4);
    if (frameSize <= 0) break;
    const frameStart = pos + 10;
    const frameEnd = frameStart + frameSize;
    if (frameEnd > bytes.length) break;

    if (frameId === 'APIC') {
      const encoding = bytes[frameStart];
      const isUtf16 = encoding === 1 || encoding === 2;
      const mimeEnd = findTerminator(bytes, frameStart + 1, frameEnd, false);
      if (mimeEnd > 0 && mimeEnd + 1 < frameEnd) {
        const mimeStr = readAscii(bytes, frameStart + 1, mimeEnd - frameStart - 2).toLowerCase();
        const descEnd = findTerminator(bytes, mimeEnd + 1, frameEnd, isUtf16);
        if (descEnd > 0 && descEnd < frameEnd) {
          const imgData = bytes.subarray(descEnd, frameEnd);
          if (imgData.length > 64) {
            const mime = detectImageMime(
              imgData,
              mimeStr === 'image/jpg' ? 'image/jpeg' : mimeStr,
            );
            return new Blob([new Uint8Array(imgData)], { type: mime });
          }
        }
      }
    }

    pos = frameEnd;
  }

  return null;
}

function findMp4Box(
  bytes: Uint8Array,
  start: number,
  end: number,
  targetType: string,
): { start: number; end: number; dataStart: number } | null {
  let pos = start;
  while (pos + 8 <= end) {
    let size = readUint32BE(bytes, pos);
    const type = readAscii(bytes, pos + 4, 4);
    let headerSize = 8;
    if (size === 0) {
      size = end - pos;
    } else if (size === 1) {
      if (pos + 16 > end) break;
      const hi = readUint32BE(bytes, pos + 8);
      const lo = readUint32BE(bytes, pos + 12);
      if (hi > 0) break;
      size = lo;
      headerSize = 16;
    }
    if (size < headerSize || pos + size > end) break;
    if (type === targetType) {
      return { start: pos, end: pos + size, dataStart: pos + headerSize };
    }
    pos += size;
  }
  return null;
}

function parseMp4EmbeddedCover(bytes: Uint8Array): Blob | null {
  if (bytes.length < 16) return null;
  if (readAscii(bytes, 4, 4) !== 'ftyp') return null;

  const moov = findMp4Box(bytes, 0, bytes.length, 'moov');
  if (!moov) return null;
  const udta = findMp4Box(bytes, moov.dataStart, moov.end, 'udta');
  if (!udta) return null;
  const meta = findMp4Box(bytes, udta.dataStart, udta.end, 'meta');
  if (!meta || meta.dataStart + 4 > meta.end) return null;
  const ilst = findMp4Box(bytes, meta.dataStart + 4, meta.end, 'ilst');
  if (!ilst) return null;
  const covr = findMp4Box(bytes, ilst.dataStart, ilst.end, 'covr');
  if (!covr) return null;
  const dataBox = findMp4Box(bytes, covr.dataStart, covr.end, 'data');
  if (!dataBox || dataBox.dataStart + 8 > dataBox.end) return null;

  const imgData = bytes.subarray(dataBox.dataStart + 8, dataBox.end);
  if (imgData.length < 64) return null;
  const mime = detectStrictImageMime(imgData);
  if (!mime) return null;
  return new Blob([new Uint8Array(imgData)], { type: mime });
}

/**
 * Scans an arbitrary tail chunk of an MP4/M4A file for `covr` -> `data` atoms,
 * strictly validating real JPEG/PNG/WebP magic bytes to eliminate false positives.
 */
function parseMp4TailCover(bytes: Uint8Array): Blob | null {
  const len = bytes.length;
  if (len < 32) return null;

  for (let i = 4; i + 20 <= len; i += 1) {
    // Match ASCII 'covr' (0x63 0x6f 0x76 0x72)
    if (
      bytes[i] !== 0x63 ||
      bytes[i + 1] !== 0x6f ||
      bytes[i + 2] !== 0x76 ||
      bytes[i + 3] !== 0x72
    ) {
      continue;
    }
    const covrStart = i - 4;
    const covrSize = readUint32BE(bytes, covrStart);
    if (covrSize < 24 || covrStart + covrSize > len) continue;

    const dataBox = findMp4Box(bytes, i + 4, covrStart + covrSize, 'data');
    if (!dataBox || dataBox.dataStart + 8 > dataBox.end) continue;

    const imgData = bytes.subarray(dataBox.dataStart + 8, dataBox.end);
    if (imgData.length < 64) continue;

    const mime = detectStrictImageMime(imgData);
    if (mime) {
      return new Blob([new Uint8Array(imgData)], { type: mime });
    }
  }
  return null;
}

interface RangeReadResult {
  bytes: Uint8Array;
  totalSize: number | null;
}

function parseTotalSize(res: Response): number | null {
  const contentRange = res.headers.get('content-range') || res.headers.get('Content-Range');
  if (contentRange) {
    const match = contentRange.match(/\/(\d+)\s*$/);
    if (match?.[1]) {
      const num = Number(match[1]);
      if (Number.isFinite(num) && num > 0) return num;
    }
  }
  if (res.status === 200) {
    const cl = res.headers.get('content-length') || res.headers.get('Content-Length');
    if (cl) {
      const num = Number(cl);
      if (Number.isFinite(num) && num > 0) return num;
    }
  }
  return null;
}

async function readRangeBytes(url: string, rangeHeader: string, maxBytes: number): Promise<RangeReadResult | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(url, {
      headers: { Range: rangeHeader },
      signal: controller.signal,
    });
    if (!res.ok && res.status !== 206) return null;
    const totalSize = parseTotalSize(res);

    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < maxBytes) {
        const { value, done } = await reader.read();
        if (done || !value) break;
        const remaining = maxBytes - total;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        chunks.push(slice);
        total += slice.byteLength;
        if (value.byteLength >= remaining) {
          void reader.cancel().catch(() => {});
          break;
        }
      }
      if (total === 0) return null;
      const out = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.byteLength;
      }
      return { bytes: out, totalSize };
    }

    const buf = await res.arrayBuffer();
    if (!buf.byteLength) return null;
    const slice = buf.byteLength > maxBytes ? buf.slice(0, maxBytes) : buf;
    return { bytes: new Uint8Array(slice), totalSize };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function extractEmbeddedCoverUrl(rawUri: string, titleHint?: string): Promise<string | null> {
  if (!rawUri || rawUri.startsWith('blob:') || rawUri.startsWith('data:')) return null;
  const fetchUrl = toWebViewImageSrc(rawUri);
  if (!fetchUrl) return null;

  const headerRes = await readRangeBytes(fetchUrl, `bytes=0-${HEADER_READ_BYTES - 1}`, HEADER_READ_BYTES);
  if (!headerRes) return null;

  const headerBlob = parseId3EmbeddedCover(headerRes.bytes) || parseMp4EmbeddedCover(headerRes.bytes);
  if (headerBlob) return URL.createObjectURL(headerBlob);

  // Check tail 512 KB for MP4/M4A files whose `moov`/`covr` atom sits after `mdat`
  const isMp4 =
    (headerRes.bytes.length >= 12 && readAscii(headerRes.bytes, 4, 4) === 'ftyp') ||
    /\.(m4a|mp4|aac)(\?|$)/i.test(rawUri) ||
    /\.(m4a|mp4|aac)$/i.test(titleHint || '');

  if (isMp4 && (headerRes.totalSize === null || headerRes.totalSize > HEADER_READ_BYTES)) {
    const tailRange =
      headerRes.totalSize !== null
        ? `bytes=${Math.max(HEADER_READ_BYTES, headerRes.totalSize - TAIL_READ_BYTES)}-${headerRes.totalSize - 1}`
        : `bytes=-${TAIL_READ_BYTES}`;
    const tailRes = await readRangeBytes(fetchUrl, tailRange, TAIL_READ_BYTES);
    if (tailRes?.bytes) {
      const tailBlob = parseMp4TailCover(tailRes.bytes);
      if (tailBlob) return URL.createObjectURL(tailBlob);
    }
  }

  return null;
}

/**
 * Resolves per-file artwork for a local phone track strictly in order:
 *  - Tier 1: Embedded ID3v2 APIC/PIC or MP4 covr cover art from the file (head + tail 512 KB)
 *  - Tier 2: Normalized title (+ artist when valid) match in Auralis local caches
 *  - Tier 3: Capacitor.convertFileSrc(albumArtUri) ONLY if NOT colliding / generic
 *  - Tier 4: null (themed music-note icon fallback)
 *
 * Cached strictly by `track.uri` with concurrency capped at 3.
 */
export async function resolveLocalTrackArtwork(options: {
  uri?: string;
  albumArtUri?: string;
  title?: string;
  artist?: string;
  album?: string;
  folder?: string;
}): Promise<string | null> {
  const rawUri = (options.uri || '').trim();
  const cacheKey = rawUri || `${options.title || ''}::${options.artist || ''}`;
  if (!cacheKey) return null;

  const cached = getCached(cacheKey);
  if (cached !== undefined) return cached;

  const existing = inFlightMap.get(cacheKey);
  if (existing) return existing;

  const promise = runWithConcurrency(async () => {
    try {
      // Tier 1: Embedded cover art inside this exact file (head + MP4 tail)
      if (rawUri) {
        const embeddedUrl = await extractEmbeddedCoverUrl(rawUri, options.title);
        if (embeddedUrl) {
          setCached(cacheKey, embeddedUrl);
          return embeddedUrl;
        }
      }

      // Tier 2: Instant match against Auralis's local downloads/history/liked/Speed Dial cache
      const metaArt = findLocalMetadataArtwork(options.title, options.artist);
      if (metaArt) {
        setCached(cacheKey, metaArt);
        return metaArt;
      }

      // Tier 3: MediaStore albumArtUri ONLY if NOT flagged colliding or generic
      const artUri = options.albumArtUri || '';
      if (artUri && !isUntrustedLocalAlbumArt(artUri, options.album, options.folder)) {
        const converted = toWebViewImageSrc(artUri);
        if (converted) {
          setCached(cacheKey, converted);
          return converted;
        }
      }

      // Tier 4: No reliable cover — return null so UI shows themed music-note placeholder
      setCached(cacheKey, null);
      return null;
    } catch {
      setCached(cacheKey, null);
      return null;
    } finally {
      inFlightMap.delete(cacheKey);
    }
  });

  inFlightMap.set(cacheKey, promise);
  return promise;
}
