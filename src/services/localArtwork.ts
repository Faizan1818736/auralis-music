import { Capacitor } from '@capacitor/core';

/**
 * 3-Tier Lazy Local Artwork Resolver (pure TypeScript, zero external deps):
 * - Tier 1: Capacitor.convertFileSrc(albumArtUri) (handled first in ResilientArtwork)
 * - Tier 2: Instant metadata match against Auralis's liked/pinned/recent/playlist/stats caches
 * - Tier 3: Header-only Range read (<= 512 KB) parsing MP3 ID3v2 APIC/PIC or MP4/M4A covr atoms
 */

const MAX_CACHE_ENTRIES = 160;
const MAX_CONCURRENT_TASKS = 3;
const HEADER_READ_BYTES = 524_288; // 512 KB
const METADATA_INDEX_TTL_MS = 30_000;

const resultCache = new Map<string, string | null>();
const inFlightMap = new Map<string, Promise<string | null>>();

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

function normalizeText(value?: string): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .replace(/\.(mp3|m4a|flac|wav|ogg|opus|aac|webm)$/i, '')
    .replace(/\(from\s+["'“”]?[^)"'“”]+["'“”]?\)/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((official|lyrical|audio|video|full song|film version|hd|4k)[^)]*\)/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function primaryArtistToken(artist?: string): string {
  if (!artist) return '';
  const first = artist.split(/[,&•/]/)[0] || '';
  const norm = normalizeText(first);
  if (!norm || norm === 'local audio' || norm === 'unknown') return '';
  return norm;
}

function isUsableRemoteOrCachedArt(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^(content|file):\/\//i.test(trimmed)) return false;
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('blob:')
  );
}

function indexTrackRecord(t: { title?: string; artist?: string; artworkUrl?: string; localArtwork?: string } | null | undefined): void {
  if (!t) return;
  const art = isUsableRemoteOrCachedArt(t.localArtwork)
    ? t.localArtwork!.trim()
    : isUsableRemoteOrCachedArt(t.artworkUrl)
      ? t.artworkUrl!.trim()
      : '';
  if (!art) return;

  const titleNorm = normalizeText(t.title);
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
      const stats = JSON.parse(statsRaw) as Record<string, { track?: { title?: string; artist?: string; artworkUrl?: string; localArtwork?: string } }>;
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
  const titleNorm = normalizeText(title);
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

function detectImageMime(bytes: Uint8Array, hint?: string): string {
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
  // Skip extended header if present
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
        // Skip 1-byte picture type, then description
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
  const ftyp = readAscii(bytes, 4, 4);
  if (ftyp !== 'ftyp') return null;

  const moov = findMp4Box(bytes, 0, bytes.length, 'moov');
  if (!moov) return null;
  const udta = findMp4Box(bytes, moov.dataStart, moov.end, 'udta');
  if (!udta) return null;
  const meta = findMp4Box(bytes, udta.dataStart, udta.end, 'meta');
  if (!meta || meta.dataStart + 4 > meta.end) return null;
  // meta is a FullBox (skip 4-byte version/flags)
  const ilst = findMp4Box(bytes, meta.dataStart + 4, meta.end, 'ilst');
  if (!ilst) return null;
  const covr = findMp4Box(bytes, ilst.dataStart, ilst.end, 'covr');
  if (!covr) return null;
  const dataBox = findMp4Box(bytes, covr.dataStart, covr.end, 'data');
  if (!dataBox || dataBox.dataStart + 8 > dataBox.end) return null;

  const typeIndicator = readUint32BE(bytes, dataBox.dataStart);
  const imgData = bytes.subarray(dataBox.dataStart + 8, dataBox.end);
  if (imgData.length < 64) return null;
  const hint = typeIndicator === 14 ? 'image/png' : 'image/jpeg';
  return new Blob([new Uint8Array(imgData)], { type: detectImageMime(imgData, hint) });
}

async function readHeaderBytes(url: string): Promise<Uint8Array | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(url, {
      headers: { Range: `bytes=0-${HEADER_READ_BYTES - 1}` },
      signal: controller.signal,
    });
    if (!res.ok && res.status !== 206) return null;

    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < HEADER_READ_BYTES) {
        const { value, done } = await reader.read();
        if (done || !value) break;
        const remaining = HEADER_READ_BYTES - total;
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
      return out;
    }

    const buf = await res.arrayBuffer();
    if (!buf.byteLength) return null;
    return new Uint8Array(buf.byteLength > HEADER_READ_BYTES ? buf.slice(0, HEADER_READ_BYTES) : buf);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function extractEmbeddedCoverUrl(rawUri: string): Promise<string | null> {
  if (!rawUri || rawUri.startsWith('blob:') || rawUri.startsWith('data:')) return null;
  const fetchUrl = toWebViewImageSrc(rawUri);
  if (!fetchUrl) return null;
  const bytes = await readHeaderBytes(fetchUrl);
  if (!bytes) return null;
  const blob = parseId3EmbeddedCover(bytes) || parseMp4EmbeddedCover(bytes);
  if (!blob) return null;
  return URL.createObjectURL(blob);
}

/**
 * Resolves fallback artwork for a local phone track using:
 *  - Tier 2: Instant metadata match against Auralis local caches
 *  - Tier 3: Header-only embedded ID3v2 / MP4 cover art extraction
 * Cached in memory by `uri` with concurrency capped at 3.
 */
export async function resolveLocalArtworkFallback(options: {
  uri?: string;
  title?: string;
  artist?: string;
}): Promise<string | null> {
  const rawUri = (options.uri || '').trim();
  const cacheKey = rawUri || `${options.title || ''}::${options.artist || ''}`;
  if (!cacheKey) return null;

  const cached = getCached(cacheKey);
  if (cached !== undefined) return cached;

  // Tier 2: Instant local metadata match (zero I/O)
  const metaArt = findLocalMetadataArtwork(options.title, options.artist);
  if (metaArt) {
    setCached(cacheKey, metaArt);
    return metaArt;
  }

  if (!rawUri) {
    setCached(cacheKey, null);
    return null;
  }

  const existing = inFlightMap.get(cacheKey);
  if (existing) return existing;

  const promise = runWithConcurrency(async () => {
    try {
      const embeddedUrl = await extractEmbeddedCoverUrl(rawUri);
      setCached(cacheKey, embeddedUrl);
      return embeddedUrl;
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
