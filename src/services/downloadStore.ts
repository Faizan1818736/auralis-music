import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { LyricsData, Track } from '../types/music';
import {
  coverBytesToDataUrl,
  embedAudioMetadata,
  extractEmbeddedAudioMetadata,
  fetchSquareCoverJpeg,
} from '../utils/audioTagger';
import { generateId, makeFallbackArtwork, normalizeCompare } from '../utils/format';
import { isPluginAvailable, LocalDownload, YouTubeCipher } from './nativePlugins';
import { extractContentLengthFromUrl } from './youtubeApi';

const DB_NAME = 'auralis_downloads';
const DB_VERSION = 1;
const DOWNLOADS_STORE = 'downloads';
const LOCAL_STORE = 'local_tracks';

export interface StoredDownload {
  trackId: string;
  track: Track;
  blob: Blob;
  mimeType: string;
  lyrics?: LyricsData;
  downloadedAt: number;
  savedToPhonePath?: string;
  fileName?: string;
  /** Cached 600x600 JPEG cover art data URL for instant offline thumbnails. */
  localArtwork?: string;
  /** Whether cover/metadata were successfully embedded in the stored audio blob. */
  tagsEmbedded?: boolean;
}

export interface StoredLocalTrack {
  trackId: string;
  track: Track;
  blob: Blob;
  mimeType: string;
  importedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DOWNLOADS_STORE)) {
        db.createObjectStore(DOWNLOADS_STORE, { keyPath: 'trackId' });
      }
      if (!db.objectStoreNames.contains(LOCAL_STORE)) {
        db.createObjectStore(LOCAL_STORE, { keyPath: 'trackId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB failed to open'));
  });
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const withoutPrefix = base64.includes(',') ? base64.split(',')[1] : base64;
  // CapacitorHttp returns base64 with embedded line breaks/whitespace on Android
  const cleaned = withoutPrefix.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  return new Blob([base64ToBytes(base64)], { type: mimeType });
}

function concatUint8Arrays(chunks: Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const merged = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function getHeaderCI(headers: Record<string, string> | undefined, name: string): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && typeof v === 'string') return v;
  }
  return '';
}

function parseContentRangeTotal(contentRange: string): number | null {
  const match = contentRange.match(/bytes\s+\d+-\d+\/(\d+)/i);
  if (!match?.[1]) return null;
  const total = Number(match[1]);
  return Number.isFinite(total) && total > 0 ? total : null;
}

/**
 * Strips codec/charset parameters from a MIME header so Android MediaStore.Audio
 * receives clean types like "audio/mp4" or "audio/mpeg".
 */
export function stripMimeParams(rawMime?: string): string {
  if (!rawMime) return '';
  return rawMime.split(';')[0].trim().toLowerCase();
}

export function isMediaStoreSupportedMime(rawMime?: string): boolean {
  const clean = stripMimeParams(rawMime);
  return clean === 'audio/mp4' || clean === 'audio/mpeg';
}

function normalizeAudioMime(rawMime: string | undefined, track: Track, streamUrl?: string): string {
  const cleanRaw = stripMimeParams(rawMime);
  const cleanTrack = stripMimeParams(track.streamMimeType);
  const lowerUrl = (streamUrl || '').toLowerCase();

  if (cleanRaw === 'audio/mpeg' || cleanRaw === 'audio/mp3' || cleanTrack === 'audio/mpeg') {
    return 'audio/mpeg';
  }
  if (cleanRaw === 'audio/mp4' || cleanRaw === 'audio/m4a' || cleanRaw === 'audio/x-m4a') {
    return 'audio/mp4';
  }
  if (
    cleanRaw === 'audio/webm' ||
    (rawMime || '').toLowerCase().includes('opus') ||
    cleanTrack === 'audio/webm' ||
    track.streamItag === 251 ||
    lowerUrl.includes('mime=audio%2fwebm') ||
    lowerUrl.includes('mime=audio/webm')
  ) {
    return 'audio/webm';
  }
  return 'audio/mp4';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to encode audio blob'));
    reader.readAsDataURL(blob);
  });
}

export function buildAudioFileMeta(
  track: Track,
  rawMimeType?: string,
  streamUrl?: string,
): { fileName: string; mimeType: string } {
  const mimeType = stripMimeParams(normalizeAudioMime(rawMimeType, track, streamUrl));
  const ext = mimeType === 'audio/webm' ? 'webm' : mimeType === 'audio/mpeg' ? 'mp3' : 'm4a';

  const cleanPart = (s: string) =>
    s
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const title = cleanPart(track.title || 'Track').slice(0, 64);
  const artist = cleanPart((track.artist || 'Unknown').split(',')[0] || 'Unknown').slice(0, 40);
  const fileName = `${title} - ${artist}.${ext}`;
  return { fileName, mimeType };
}

const YT_CHUNK_BYTES = 512 * 1024; // 512 KB strictly bounded Range chunks
const YT_MAX_CHUNKS = 128; // 64 MiB safety cap
const YT_PREFLIGHT_OFFSET = 1_500_000; // Past the 1 MiB YouTube cutoff trap

export type RefreshYouTubeStreamFn = (options?: {
  skipResolvers?: string[];
  forceRefreshPoToken?: boolean;
  forceRefreshConfig?: boolean;
}) => Promise<Track | null>;

function formatYtDiag(track: Track): string {
  const resolver = track.streamResolver || 'unknown';
  const pot = track.streamPoTokenApplied ? 'pot=yes' : 'pot=no';
  return `${resolver} · ${pot}`;
}

function buildYouTubeHeaders(track: Track): Record<string, string> {
  const headers: Record<string, string> = {
    ...(track.streamHeaders || {}),
  };
  if (track.streamUserAgent) {
    headers['User-Agent'] = track.streamUserAgent;
  }
  return headers;
}

async function responseDataToBytes(data: unknown): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof data === 'string') {
    return base64ToBytes(data);
  }
  if (data instanceof Blob) {
    const buf = await data.arrayBuffer();
    return new Uint8Array(buf);
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  throw new Error('Unexpected empty or invalid binary response from CapacitorHttp');
}

async function preflightProbePastOneMib(
  url: string,
  headers: Record<string, string>,
  totalSizeHint: number | null,
): Promise<{ status: number; totalBytes: number | null }> {
  const start =
    totalSizeHint && totalSizeHint <= YT_PREFLIGHT_OFFSET + 1024
      ? Math.max(0, totalSizeHint - 1024)
      : YT_PREFLIGHT_OFFSET;
  const end =
    totalSizeHint && totalSizeHint > 0
      ? Math.min(start + 1024, totalSizeHint - 1)
      : start + 1024;

  const probeRes = await CapacitorHttp.get({
    url,
    headers: {
      ...headers,
      Range: `bytes=${start}-${end}`,
    },
    responseType: 'blob',
    connectTimeout: 15_000,
    readTimeout: 20_000,
  });

  const contentRangeTotal = parseContentRangeTotal(getHeaderCI(probeRes.headers, 'content-range'));
  const contentLengthHeader = Number(getHeaderCI(probeRes.headers, 'content-length'));
  const totalBytes =
    contentRangeTotal ||
    totalSizeHint ||
    (probeRes.status === 200 && Number.isFinite(contentLengthHeader) && contentLengthHeader > 0
      ? contentLengthHeader
      : null);

  return { status: probeRes.status, totalBytes };
}

async function fetchYouTubeNativeBlob(
  initialUrl: string,
  initialTrack: Track,
  refreshStream?: RefreshYouTubeStreamFn,
): Promise<{ blob: Blob; mimeType: string; track: Track }> {
  let activeUrl = initialUrl;
  let activeTrack = initialTrack;
  let headers = buildYouTubeHeaders(activeTrack);
  const fallbackMime = normalizeAudioMime(activeTrack.streamMimeType, activeTrack, activeUrl);

  // 1) Past-1-MiB pre-flight probe (catches stale PO tokens / bad n-transform BEFORE chunking)
  let knownTotal = extractContentLengthFromUrl(activeUrl);
  let preflightTriedAlt = false;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const probe = await preflightProbePastOneMib(activeUrl, headers, knownTotal);
      if (probe.totalBytes) knownTotal = probe.totalBytes;

      if (probe.status >= 200 && probe.status < 300) {
        break;
      }

      if (probe.status === 403 && !preflightTriedAlt && refreshStream) {
        preflightTriedAlt = true;
        if (isPluginAvailable('YouTubeCipher')) {
          await YouTubeCipher.onStreamRejected().catch(() => {});
        }
        const skip = activeTrack.streamResolver ? [activeTrack.streamResolver] : undefined;
        const refreshed = await refreshStream({
          skipResolvers: skip,
          forceRefreshPoToken: true,
          forceRefreshConfig: true,
        });
        if (refreshed?.streamUrl) {
          activeTrack = refreshed;
          activeUrl = refreshed.streamUrl;
          headers = buildYouTubeHeaders(activeTrack);
          knownTotal = extractContentLengthFromUrl(activeUrl);
          continue;
        }
      }

      if (probe.status === 403 || probe.status === 404 || probe.status === 410) {
        throw new Error(
          `YouTube 1.5 MiB pre-flight failed (HTTP ${probe.status} · ${formatYtDiag(activeTrack)})`,
        );
      }
      // Non-fatal unexpected status (e.g. 416 range not satisfiable on tiny clip) -> proceed to chunk 0
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('pre-flight failed')) throw err;
      // Network/timeout on probe -> let chunked download try once and report exact error
      break;
    }
  }

  // 2) Strictly bounded 512 KB chunked Range download with mid-stream 403 refresh & resume
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  let totalBytes = knownTotal;
  let realMime = fallbackMime;
  let midDownloadRefreshed = false;
  let chunkCount = 0;

  while (chunkCount < YT_MAX_CHUNKS) {
    if (totalBytes !== null && offset >= totalBytes) break;

    const end =
      totalBytes !== null
        ? Math.min(offset + YT_CHUNK_BYTES - 1, totalBytes - 1)
        : offset + YT_CHUNK_BYTES - 1;

    const chunkRes = await CapacitorHttp.get({
      url: activeUrl,
      headers: {
        ...headers,
        Range: `bytes=${offset}-${end}`,
      },
      responseType: 'blob',
      connectTimeout: 20_000,
      readTimeout: 45_000,
    });

    if (chunkRes.status === 403 && !midDownloadRefreshed && refreshStream) {
      midDownloadRefreshed = true;
      if (isPluginAvailable('YouTubeCipher')) {
        await YouTubeCipher.onStreamRejected().catch(() => {});
      }
      const refreshed = await refreshStream({
        forceRefreshPoToken: true,
        forceRefreshConfig: true,
      });
      if (refreshed?.streamUrl) {
        activeTrack = refreshed;
        activeUrl = refreshed.streamUrl;
        headers = buildYouTubeHeaders(activeTrack);
        const refreshedClen = extractContentLengthFromUrl(activeUrl);
        if (refreshedClen && !totalBytes) totalBytes = refreshedClen;
        continue; // Resume cleanly from the exact failed byte offset
      }
    }

    if (chunkRes.status < 200 || chunkRes.status >= 300) {
      throw new Error(
        `YouTube chunk failed at ${Math.round(offset / 1024)} KB (HTTP ${chunkRes.status} · ${formatYtDiag(activeTrack)})`,
      );
    }

    const contentType = getHeaderCI(chunkRes.headers, 'content-type') || fallbackMime;
    realMime = normalizeAudioMime(contentType, activeTrack, activeUrl);

    const chunkBytes = await responseDataToBytes(chunkRes.data);
    if (chunkBytes.byteLength === 0) {
      if (offset === 0) {
        throw new Error(`YouTube returned 0 bytes (${formatYtDiag(activeTrack)})`);
      }
      break;
    }

    chunks.push(chunkBytes);
    offset += chunkBytes.byteLength;
    chunkCount += 1;

    // Server returned full body in one shot (HTTP 200)
    if (chunkRes.status === 200) {
      break;
    }

    const rangeTotal = parseContentRangeTotal(getHeaderCI(chunkRes.headers, 'content-range'));
    if (rangeTotal) {
      totalBytes = rangeTotal;
    } else if (totalBytes === null) {
      // No Content-Range total and no clen -> stop if short chunk received
      if (chunkBytes.byteLength < end - (offset - chunkBytes.byteLength) + 1) break;
    }
  }

  const merged = concatUint8Arrays(chunks);
  if (merged.byteLength === 0) {
    throw new Error(`YouTube downloaded 0 bytes (${formatYtDiag(activeTrack)})`);
  }
  return { blob: new Blob([merged], { type: realMime }), mimeType: realMime, track: activeTrack };
}

async function fetchAudioBlob(
  url: string,
  track: Track,
  refreshStream?: RefreshYouTubeStreamFn,
): Promise<{ blob: Blob; mimeType: string; track: Track }> {
  // YouTube on Android native MUST use CapacitorHttp with streamHeaders + User-Agent (never WebView fetch)
  if (Capacitor.isNativePlatform() && track.source === 'youtube') {
    return fetchYouTubeNativeBlob(url, track, refreshStream);
  }

  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    if (blob.size === 0) throw new Error('Downloaded audio file was empty (0 bytes)');
    const mimeType = normalizeAudioMime(blob.type || res.headers.get('content-type') || '', track, url);
    const typedBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
    return { blob: typedBlob, mimeType, track };
  } catch (err) {
    if (Capacitor.isNativePlatform()) {
      const headers = buildYouTubeHeaders(track);
      const res = await CapacitorHttp.get({
        url,
        headers,
        responseType: 'blob',
        connectTimeout: 20_000,
        readTimeout: 60_000,
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Download failed with HTTP ${res.status}`);
      }
      const headerType = getHeaderCI(res.headers, 'content-type') || 'audio/mp4';
      const realMime = normalizeAudioMime(headerType, track, url);
      const blob =
        typeof res.data === 'string'
          ? base64ToBlob(res.data, realMime)
          : new Blob([await responseDataToBytes(res.data)], { type: realMime });
      if (blob.size === 0) throw new Error('Downloaded audio file was empty (0 bytes)');
      return { blob, mimeType: realMime, track };
    }
    throw err;
  }
}

export async function saveAudioToPhoneStorage(
  track: Track,
  options: { url?: string; blob?: Blob; mimeType?: string },
): Promise<{ path: string; fileName: string }> {
  const { fileName, mimeType: rawMetaMime } = buildAudioFileMeta(track, options.mimeType, options.url);
  const mimeType = stripMimeParams(rawMetaMime);

  if (!Capacitor.isNativePlatform()) {
    // Graceful web fallback: trigger standard browser download if blob present
    if (options.blob) {
      const objUrl = URL.createObjectURL(options.blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
      return { path: `Downloads/${fileName}`, fileName };
    }
    throw new Error('Phone storage saving is available inside the Android app');
  }

  if (!isMediaStoreSupportedMime(mimeType)) {
    throw new Error(`Unsupported MIME type ${mimeType || 'unknown'} for Music/Auralis`);
  }

  // Prefer writing the already-tagged blob so embedded cover art + Title/Artist/Album
  // are preserved inside Music/Auralis for Android Files, MediaStore & car head units.
  if (options.blob) {
    const base64Data = await blobToBase64(options.blob);
    const res = await LocalDownload.saveBase64ToMusic({
      base64Data,
      fileName,
      title: track.title,
      artist: track.artist,
      mimeType,
    });
    return { path: res.path, fileName: res.fileName };
  }

  // Fallback for untagged direct JioSaavn URL save when no blob is available
  if (track.source !== 'youtube' && options.url && /^https?:\/\//i.test(options.url)) {
    const res = await LocalDownload.saveUrlToMusic({
      url: options.url,
      fileName,
      title: track.title,
      artist: track.artist,
      mimeType,
    });
    return { path: res.path, fileName: res.fileName };
  }

  throw new Error('Could not save track to Music/Auralis');
}

async function applyMetadataAndCover(
  track: Track,
  rawBlob: Blob,
  mimeType: string,
): Promise<{ blob: Blob; localArtwork?: string; tagsEmbedded: boolean }> {
  let coverResult = null;
  try {
    coverResult = await fetchSquareCoverJpeg(track);
  } catch {
    coverResult = null;
  }

  const localArtwork = coverResult?.dataUrl || track.localArtwork;
  let finalBlob = rawBlob;
  let tagsEmbedded = false;

  try {
    const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
    const result = embedAudioMetadata(rawBytes, mimeType, {
      title: track.title || 'Unknown Title',
      artist: track.artist || 'Unknown Artist',
      album: track.album || 'Auralis Music',
      coverJpeg: coverResult?.jpegBytes,
    });
    if (result.tagged && result.bytes.byteLength > 0) {
      finalBlob = new Blob([result.bytes], { type: mimeType });
      tagsEmbedded = true;
    }
  } catch {
    finalBlob = rawBlob;
    tagsEmbedded = false;
  }

  return { blob: finalBlob, localArtwork, tagsEmbedded };
}

export async function downloadTrackOffline(
  track: Track,
  streamUrl: string,
  lyrics?: LyricsData,
  saveToPhone = true,
  refreshStream?: RefreshYouTubeStreamFn,
): Promise<{ record: StoredDownload; phonePath?: string; phoneError?: string }> {
  if (!streamUrl) throw new Error('No playable stream URL to download');

  const { blob: rawBlob, mimeType: fetchedMime, track: finalTrack } = await fetchAudioBlob(
    streamUrl,
    track,
    refreshStream,
  );
  const { fileName, mimeType: rawMetaMime } = buildAudioFileMeta(
    finalTrack,
    fetchedMime,
    finalTrack.streamUrl || streamUrl,
  );
  const mimeType = stripMimeParams(rawMetaMime);

  // Fetch & convert cover art to 600x600 square JPEG and embed Title/Artist/Album + artwork
  const { blob, localArtwork, tagsEmbedded } = await applyMetadataAndCover(
    finalTrack,
    rawBlob,
    mimeType,
  );

  let phonePath: string | undefined;
  let phoneError: string | undefined;

  if (saveToPhone && Capacitor.isNativePlatform()) {
    try {
      const saved = await saveAudioToPhoneStorage(finalTrack, {
        url: finalTrack.streamUrl || streamUrl,
        blob,
        mimeType,
      });
      phonePath = saved.path;
    } catch (err) {
      phoneError = err instanceof Error ? err.message : String(err);
    }
  }

  const record: StoredDownload = {
    trackId: finalTrack.id,
    track: {
      ...finalTrack,
      streamUrl: '',
      streamMimeType: mimeType,
      localArtwork,
    },
    blob,
    mimeType,
    lyrics,
    downloadedAt: Date.now(),
    savedToPhonePath: phonePath,
    fileName,
    localArtwork,
    tagsEmbedded,
  };

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DOWNLOADS_STORE, 'readwrite');
    tx.objectStore(DOWNLOADS_STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to save download'));
  });
  db.close();

  return { record, phonePath, phoneError };
}

export async function tagAndSaveExistingDownload(
  existing: StoredDownload,
): Promise<{ path: string; fileName: string; record: StoredDownload }> {
  const cleanMime = stripMimeParams(existing.mimeType || existing.blob?.type);
  let targetBlob = existing.blob;
  let localArtwork = existing.localArtwork || existing.track.localArtwork;
  let tagsEmbedded = Boolean(existing.tagsEmbedded);

  if (!tagsEmbedded || !localArtwork) {
    const tagged = await applyMetadataAndCover(existing.track, existing.blob, cleanMime);
    targetBlob = tagged.blob;
    localArtwork = tagged.localArtwork;
    tagsEmbedded = tagged.tagsEmbedded || tagsEmbedded;
  }

  const saved = await saveAudioToPhoneStorage(existing.track, {
    blob: targetBlob,
    mimeType: cleanMime || existing.mimeType,
  });

  const updated: StoredDownload = {
    ...existing,
    blob: targetBlob,
    localArtwork,
    tagsEmbedded,
    savedToPhonePath: saved.path,
    fileName: saved.fileName || existing.fileName,
    track: {
      ...existing.track,
      localArtwork,
    },
  };

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DOWNLOADS_STORE, 'readwrite');
    tx.objectStore(DOWNLOADS_STORE).put(updated);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();

  return { path: saved.path, fileName: saved.fileName, record: updated };
}

export async function updateDownloadPhonePath(trackId: string, phonePath: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DOWNLOADS_STORE, 'readwrite');
    const store = tx.objectStore(DOWNLOADS_STORE);
    const getReq = store.get(trackId);
    getReq.onsuccess = () => {
      const existing = getReq.result as StoredDownload | undefined;
      if (existing) {
        existing.savedToPhonePath = phonePath;
        store.put(existing);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function getOfflineBlobRecord(
  trackId: string,
): Promise<{ blob: Blob; mimeType: string; lyrics?: LyricsData; localArtwork?: string } | null> {
  try {
    const db = await openDb();
    const storeName = trackId.startsWith('local_') ? LOCAL_STORE : DOWNLOADS_STORE;
    const record = await new Promise<StoredDownload | StoredLocalTrack | undefined>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(trackId);
      req.onsuccess = () => resolve(req.result as StoredDownload | StoredLocalTrack | undefined);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!record?.blob) return null;
    const localArtwork =
      ('localArtwork' in record ? record.localArtwork : undefined) || record.track?.localArtwork;
    return {
      blob: record.blob,
      mimeType: record.mimeType,
      lyrics: 'lyrics' in record ? record.lyrics : undefined,
      localArtwork,
    };
  } catch {
    return null;
  }
}

export async function listDownloads(): Promise<StoredDownload[]> {
  try {
    const db = await openDb();
    const items = await new Promise<StoredDownload[]>((resolve, reject) => {
      const tx = db.transaction(DOWNLOADS_STORE, 'readonly');
      const req = tx.objectStore(DOWNLOADS_STORE).getAll();
      req.onsuccess = () => resolve((req.result as StoredDownload[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return items
      .map((item) => {
        const localArt = item.localArtwork || item.track?.localArtwork;
        return localArt
          ? {
              ...item,
              localArtwork: localArt,
              track: {
                ...item.track,
                localArtwork: localArt,
              },
            }
          : item;
      })
      .sort((a, b) => b.downloadedAt - a.downloadedAt);
  } catch {
    return [];
  }
}

export async function deleteDownload(trackId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DOWNLOADS_STORE, 'readwrite');
    tx.objectStore(DOWNLOADS_STORE).delete(trackId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function findCachedArtworkForLocalFile(
  fileName: string,
  title: string,
  artist: string,
): Promise<string | undefined> {
  try {
    const cachedDownloads = await listDownloads();
    const lowerFile = fileName.toLowerCase();
    const normTitle = normalizeCompare(title);
    const normArtist = normalizeCompare(artist.split(',')[0] || '');

    for (const d of cachedDownloads) {
      const art = d.localArtwork || d.track.localArtwork;
      if (!art) continue;
      if (d.fileName && d.fileName.toLowerCase() === lowerFile) return art;
      if (d.savedToPhonePath && d.savedToPhonePath.toLowerCase().endsWith(lowerFile)) return art;
      if (normTitle && normalizeCompare(d.track.title) === normTitle) {
        const dArtist = normalizeCompare((d.track.artist || '').split(',')[0] || '');
        if (!normArtist || normArtist === 'local device audio' || normArtist === dArtist) {
          return art;
        }
      }
    }
  } catch {
    // ignore
  }
  return undefined;
}

export async function importLocalAudioFile(file: File): Promise<StoredLocalTrack> {
  const fallbackTitle = file.name.replace(/\.[^/.]+$/, '').replace(/[_]+/g, ' ').trim() || 'Local Track';
  const id = generateId('local');
  const mimeType = file.type || (file.name.toLowerCase().endsWith('.m4a') ? 'audio/mp4' : 'audio/mpeg');

  let title = fallbackTitle;
  let artist = 'Local Device Audio';
  let album = 'On This Device';
  let localArtwork: string | undefined;

  // Read embedded ID3v2 / MP4 covr artwork & metadata cleanly
  try {
    const fileBytes = new Uint8Array(await file.arrayBuffer());
    const embedded = extractEmbeddedAudioMetadata(fileBytes, mimeType || file.name);
    if (embedded) {
      if (embedded.title) title = embedded.title;
      if (embedded.artist) artist = embedded.artist;
      if (embedded.album) album = embedded.album;
      if (embedded.coverBytes && embedded.coverBytes.byteLength > 0) {
        localArtwork = coverBytesToDataUrl(embedded.coverBytes, embedded.coverMimeType || 'image/jpeg');
      }
    }
  } catch {
    // Fall back to filename / cached Music/Auralis download thumbnail
  }

  // Fallback: match cached thumbnail for files originally saved into Music/Auralis
  if (!localArtwork) {
    localArtwork = await findCachedArtworkForLocalFile(file.name, title, artist);
  }

  let durationSec = 0;
  try {
    const tmpUrl = URL.createObjectURL(file);
    durationSec = await new Promise<number>((resolve) => {
      const probe = new Audio();
      const timer = window.setTimeout(() => {
        URL.revokeObjectURL(tmpUrl);
        resolve(0);
      }, 2500);
      probe.onloadedmetadata = () => {
        window.clearTimeout(timer);
        const d = Number.isFinite(probe.duration) ? probe.duration : 0;
        URL.revokeObjectURL(tmpUrl);
        resolve(d);
      };
      probe.onerror = () => {
        window.clearTimeout(timer);
        URL.revokeObjectURL(tmpUrl);
        resolve(0);
      };
      probe.src = tmpUrl;
    });
  } catch {
    durationSec = 0;
  }

  const ext = (file.name.split('.').pop() || 'AUDIO').toUpperCase();
  const track: Track = {
    id,
    source: 'local',
    title,
    artist,
    album,
    durationSec,
    artworkUrl: localArtwork || makeFallbackArtwork(title),
    localArtwork,
    streamUrl: '',
    qualityLabel: ext.slice(0, 4),
    sourceDetail: `Local · ${ext}`,
  };

  const record: StoredLocalTrack = {
    trackId: id,
    track,
    blob: file,
    mimeType,
    importedAt: Date.now(),
  };

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(LOCAL_STORE, 'readwrite');
    tx.objectStore(LOCAL_STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to import local audio'));
  });
  db.close();
  return record;
}

export async function listLocalTracks(): Promise<StoredLocalTrack[]> {
  try {
    const db = await openDb();
    const items = await new Promise<StoredLocalTrack[]>((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE, 'readonly');
      const req = tx.objectStore(LOCAL_STORE).getAll();
      req.onsuccess = () => resolve((req.result as StoredLocalTrack[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return items
      .map((item) => {
        const localArt = item.track?.localArtwork;
        return localArt
          ? {
              ...item,
              track: {
                ...item.track,
                localArtwork: localArt,
                artworkUrl: localArt,
              },
            }
          : item;
      })
      .sort((a, b) => b.importedAt - a.importedAt);
  } catch {
    return [];
  }
}

export async function deleteLocalTrack(trackId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(LOCAL_STORE, 'readwrite');
    tx.objectStore(LOCAL_STORE).delete(trackId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}
