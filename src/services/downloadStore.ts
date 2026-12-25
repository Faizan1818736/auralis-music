import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { LyricsData, Track } from '../types/music';
import { generateId, makeFallbackArtwork } from '../utils/format';
import { LocalDownload } from './nativePlugins';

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

function base64ToBlob(base64: string, mimeType: string): Blob {
  const cleaned = base64.includes(',') ? base64.split(',')[1] : base64;
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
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
  const lowerMime = (rawMimeType || '').toLowerCase();
  const lowerUrl = (streamUrl || '').toLowerCase();
  const isWebm =
    (track.source === 'youtube' && (lowerMime.includes('webm') || lowerUrl.includes('webm'))) ||
    lowerMime.includes('audio/webm');

  const ext = isWebm ? 'webm' : 'm4a';
  const mimeType = isWebm ? 'audio/webm' : 'audio/mp4';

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

async function fetchAudioBlob(url: string): Promise<{ blob: Blob; mimeType: string }> {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const mimeType = blob.type || res.headers.get('content-type') || 'audio/mp4';
    return { blob, mimeType };
  } catch (err) {
    if (Capacitor.isNativePlatform()) {
      const res = await CapacitorHttp.get({
        url,
        responseType: 'blob',
        connectTimeout: 20_000,
        readTimeout: 60_000,
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Download failed with HTTP ${res.status}`);
      }
      const headerType =
        res.headers?.['content-type'] || res.headers?.['Content-Type'] || 'audio/mp4';
      const blob =
        typeof res.data === 'string'
          ? base64ToBlob(res.data, headerType)
          : (res.data as Blob);
      return { blob, mimeType: headerType };
    }
    throw err;
  }
}

export async function saveAudioToPhoneStorage(
  track: Track,
  options: { url?: string; blob?: Blob; mimeType?: string },
): Promise<{ path: string; fileName: string }> {
  const { fileName, mimeType } = buildAudioFileMeta(track, options.mimeType, options.url);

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

  // Try direct native URL streaming into MediaStore first (lowest memory)
  if (options.url && /^https?:\/\//i.test(options.url)) {
    try {
      const res = await LocalDownload.saveUrlToMusic({
        url: options.url,
        fileName,
        title: track.title,
        artist: track.artist,
        mimeType,
      });
      return { path: res.path, fileName: res.fileName };
    } catch {
      // Fall through to base64 blob fallback below
    }
  }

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

  throw new Error('Could not save track to Music/Auralis');
}

export async function downloadTrackOffline(
  track: Track,
  streamUrl: string,
  lyrics?: LyricsData,
  saveToPhone = true,
): Promise<{ record: StoredDownload; phonePath?: string; phoneError?: string }> {
  if (!streamUrl) throw new Error('No playable stream URL to download');

  const { blob, mimeType: fetchedMime } = await fetchAudioBlob(streamUrl);
  const { fileName, mimeType } = buildAudioFileMeta(track, fetchedMime, streamUrl);

  let phonePath: string | undefined;
  let phoneError: string | undefined;

  if (saveToPhone && Capacitor.isNativePlatform()) {
    try {
      const saved = await saveAudioToPhoneStorage(track, {
        url: streamUrl,
        blob,
        mimeType,
      });
      phonePath = saved.path;
    } catch (err) {
      phoneError = err instanceof Error ? err.message : String(err);
    }
  }

  const record: StoredDownload = {
    trackId: track.id,
    track: {
      ...track,
      streamUrl: '',
    },
    blob,
    mimeType,
    lyrics,
    downloadedAt: Date.now(),
    savedToPhonePath: phonePath,
    fileName,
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
): Promise<{ blob: Blob; mimeType: string; lyrics?: LyricsData } | null> {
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
    return {
      blob: record.blob,
      mimeType: record.mimeType,
      lyrics: 'lyrics' in record ? record.lyrics : undefined,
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
    return items.sort((a, b) => b.downloadedAt - a.downloadedAt);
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

export async function importLocalAudioFile(file: File): Promise<StoredLocalTrack> {
  const cleanTitle = file.name.replace(/\.[^/.]+$/, '').replace(/[_]+/g, ' ').trim() || 'Local Track';
  const id = generateId('local');
  const mimeType = file.type || 'audio/mpeg';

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
    title: cleanTitle,
    artist: 'Local Device Audio',
    album: 'On This Device',
    durationSec,
    artworkUrl: makeFallbackArtwork(cleanTitle),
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
    return items.sort((a, b) => b.importedAt - a.importedAt);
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
