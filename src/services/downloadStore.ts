import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { LyricsData, Track } from '../types/music';
import { generateId, makeFallbackArtwork } from '../utils/format';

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

export async function downloadTrackOffline(
  track: Track,
  streamUrl: string,
  lyrics?: LyricsData,
): Promise<StoredDownload> {
  if (!streamUrl) throw new Error('No playable stream URL to download');
  const { blob, mimeType } = await fetchAudioBlob(streamUrl);
  const record: StoredDownload = {
    trackId: track.id,
    track: {
      ...track,
      streamUrl: '', // played from local IndexedDB blob URL when offline
    },
    blob,
    mimeType,
    lyrics,
    downloadedAt: Date.now(),
  };

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DOWNLOADS_STORE, 'readwrite');
    tx.objectStore(DOWNLOADS_STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to save download'));
  });
  db.close();
  return record;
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

  // Read audio duration safely without blocking import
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
