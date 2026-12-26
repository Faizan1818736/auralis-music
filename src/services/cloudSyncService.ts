import { doc, getDoc, setDoc } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import type { Playlist, Track } from '../types/music';
import type { DismissedTrack } from './notInterestedStore';
import type { PlayHistoryEntry, TrackPlayStat } from './statsStore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
} from './firebaseConfig';

export const CLOUD_SYNC_EVENT = 'auralis:cloud-sync-applied';
const LAST_SYNCED_KEY = 'auralis_cloud_last_synced_at';
const LOCAL_PREFS_MODIFIED_KEY = 'auralis_cloud_prefs_modified_at';
const MAX_PAYLOAD_CHARS = 200_000;
const DEBOUNCE_MS = 5_000;
const FIRESTORE_TIMEOUT_MS = 15_000;

export type CloudSyncPhase = 'idle' | 'syncing' | 'synced' | 'error' | 'offline';

export interface CloudSyncStatus {
  user: User | null;
  status: CloudSyncPhase;
  syncing: boolean;
  lastSyncedAt: number | null;
  lastError: string | null;
  errorMessage: string | null;
  payloadBytes: number;
}

interface NotInterestedSnapshot {
  dismissedTracks: DismissedTrack[];
  artistPenalties: Record<string, number>;
}

interface SyncPrefs {
  algoMode?: string;
  sourceMode?: string;
  theme?: string;
  appStyle?: string;
  glass?: string;
  glassBlur?: string;
  reactiveLights?: string;
  lightsIntensity?: string;
  lightsStyle?: string;
  eqState?: string;
  settings?: Record<string, unknown>;
}

interface SyncPayload {
  v: 1;
  likedSongs: Track[];
  pinnedTracks: Track[];
  playlists: Playlist[];
  recentlyPlayed: Track[];
  recentSearches: string[];
  notInterested: NotInterestedSnapshot;
  playStats: Record<string, TrackPlayStat>;
  playHistory: PlayHistoryEntry[];
  prefs: SyncPrefs;
  prefsUpdatedAt: number;
}

const SYNC_DATA_KEYS = [
  'auralis_liked_songs',
  'auralis_pinned_tracks',
  'auralis_playlists',
  'auralis_recently_played',
  'auralis_recent_searches',
  'auralis_not_interested_v1',
  'auralis_play_stats',
  'auralis_play_history',
  'auralis_algo_mode',
  'auralis_source_mode',
  'auralis_settings',
  'auralis_theme',
  'auralis_app_style',
  'auralis_glass',
  'auralis_glass_blur',
  'auralis_reactive_lights',
  'auralis_lights_intensity',
  'auralis_lights_style',
  'auralis_eq_state',
] as const;

const initialLastSynced = readNumber(LAST_SYNCED_KEY);
let currentStatus: CloudSyncStatus = {
  user: null,
  status: initialLastSynced ? 'synced' : 'idle',
  syncing: false,
  lastSyncedAt: initialLastSynced,
  lastError: null,
  errorMessage: null,
  payloadBytes: 0,
};

const listeners = new Set<(status: CloudSyncStatus) => void>();
let debounceTimer: number | null = null;
let activeSyncPromise: Promise<void> | null = null;
let suppressPushUntil = 0;
let isApplyingRemoteData = false;

function withTimeout<T>(promise: Promise<T>, ms = FIRESTORE_TIMEOUT_MS, label = 'Cloud sync timed out'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(label));
    }, ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

function readNumber(key: string): number | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 ? num : null;
  } catch {
    return null;
  }
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function readString(key: string): string | undefined {
  try {
    const v = localStorage.getItem(key);
    return v !== null ? v : undefined;
  } catch {
    return undefined;
  }
}

function emitStatus(patch: Partial<CloudSyncStatus>): void {
  const next = { ...currentStatus, ...patch };
  // Keep legacy syncing / lastError and unified status / errorMessage strictly aligned
  if (patch.status !== undefined) {
    next.syncing = patch.status === 'syncing';
    if (patch.status === 'synced' || patch.status === 'idle') {
      next.lastError = null;
      next.errorMessage = null;
    }
  } else if (patch.syncing !== undefined) {
    next.status = patch.syncing
      ? 'syncing'
      : next.lastError
        ? 'error'
        : next.lastSyncedAt
          ? 'synced'
          : 'idle';
  }
  if (patch.errorMessage !== undefined) {
    next.lastError = patch.errorMessage;
  } else if (patch.lastError !== undefined) {
    next.errorMessage = patch.lastError;
  }
  currentStatus = next;
  for (const cb of listeners) {
    try {
      cb(currentStatus);
    } catch {
      // ignore listener error
    }
  }
}

export function getCloudSyncStatus(): CloudSyncStatus {
  return currentStatus;
}

export function subscribeCloudSync(listener: (status: CloudSyncStatus) => void): () => void {
  listeners.add(listener);
  listener(currentStatus);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Strip heavy or transient fields from tracks before storing in cloud JSON
 * while preserving compatibility with existing auralis-db schema.
 */
function compactTrack(t: Track): Track {
  const { id, title, artist, durationSec, artworkUrl, source, videoId } = t;
  const out: Track = {
    id,
    title: (title || '').slice(0, 140),
    artist: (artist || '').slice(0, 140),
    album: '',
    durationSec: Number.isFinite(durationSec) ? Math.round(durationSec) : 0,
    artworkUrl: (artworkUrl || '').slice(0, 320),
    streamUrl: '',
    qualityLabel: '',
    source,
  };
  if (videoId) out.videoId = videoId;
  return out;
}

function buildLocalSnapshot(): SyncPayload {
  const rawSettings = readJson<Record<string, unknown>>('auralis_settings', {});
  const syncableSettings: Record<string, unknown> = {};
  for (const key of ['preferredQuality', 'hapticsEnabled', 'reduceBlur', 'autoFallback']) {
    if (key in rawSettings) syncableSettings[key] = rawSettings[key];
  }

  const rawStats = readJson<Record<string, TrackPlayStat>>('auralis_play_stats', {});
  const topStatsEntries = Object.entries(rawStats || {})
    .filter(([, s]) => s && s.track && s.track.id && s.track.source !== 'local')
    .sort((a, b) => (b[1].playCount || 0) - (a[1].playCount || 0) || (b[1].lastPlayedAt || 0) - (a[1].lastPlayedAt || 0))
    .slice(0, 200);
  const compactStats: Record<string, TrackPlayStat> = {};
  for (const [k, s] of topStatsEntries) {
    compactStats[k] = {
      track: compactTrack(s.track),
      playCount: s.playCount || 0,
      totalListenSec: Math.round(s.totalListenSec || 0),
      lastPlayedAt: s.lastPlayedAt || 0,
    };
  }

  const rawHistory = readJson<PlayHistoryEntry[]>('auralis_play_history', []);
  const compactHistory = (Array.isArray(rawHistory) ? rawHistory : [])
    .filter((h) => h && h.trackId && h.source !== 'local')
    .slice(-300)
    .map((h) => ({
      ...h,
      title: (h.title || '').slice(0, 140),
      artist: (h.artist || '').slice(0, 140),
      artwork: (h.artwork || '').slice(0, 320),
    }));

  const rawNi = readJson<Partial<NotInterestedSnapshot>>('auralis_not_interested_v1', {});

  return {
    v: 1,
    likedSongs: readJson<Track[]>('auralis_liked_songs', [])
      .filter((t) => t && t.id && t.source !== 'local')
      .map(compactTrack),
    pinnedTracks: readJson<Track[]>('auralis_pinned_tracks', [])
      .filter((t) => t && t.id && t.source !== 'local')
      .map(compactTrack),
    playlists: readJson<Playlist[]>('auralis_playlists', [])
      .filter((p) => p && p.id)
      .map((p) => ({
        ...p,
        name: (p.name || '').slice(0, 100),
        description: p.description ? p.description.slice(0, 240) : undefined,
        tracks: (Array.isArray(p.tracks) ? p.tracks : [])
          .filter((t) => t && t.id && t.source !== 'local')
          .map(compactTrack),
      })),
    recentlyPlayed: readJson<Track[]>('auralis_recently_played', [])
      .filter((t) => t && t.id && t.source !== 'local')
      .slice(0, 80)
      .map(compactTrack),
    recentSearches: readJson<string[]>('auralis_recent_searches', [])
      .filter((s) => typeof s === 'string' && s.trim())
      .slice(0, 50),
    notInterested: {
      dismissedTracks: Array.isArray(rawNi.dismissedTracks) ? rawNi.dismissedTracks.slice(0, 300) : [],
      artistPenalties:
        rawNi.artistPenalties && typeof rawNi.artistPenalties === 'object'
          ? rawNi.artistPenalties
          : {},
    },
    playStats: compactStats,
    playHistory: compactHistory,
    prefs: {
      algoMode: readString('auralis_algo_mode'),
      sourceMode: readString('auralis_source_mode'),
      theme: readString('auralis_theme'),
      appStyle: readString('auralis_app_style'),
      glass: readString('auralis_glass'),
      glassBlur: readString('auralis_glass_blur'),
      reactiveLights: readString('auralis_reactive_lights'),
      lightsIntensity: readString('auralis_lights_intensity'),
      lightsStyle: readString('auralis_lights_style'),
      eqState: readString('auralis_eq_state'),
      settings: syncableSettings,
    },
    prefsUpdatedAt: readNumber(LOCAL_PREFS_MODIFIED_KEY) || 0,
  };
}

function serializeCompactSnapshot(snap: SyncPayload): string {
  let clone: SyncPayload = snap;
  let json = JSON.stringify(clone);
  if (json.length <= MAX_PAYLOAD_CHARS) return json;

  // Trim history first, then stats, then recents to guarantee < 200 KB
  clone = { ...clone, playHistory: clone.playHistory.slice(-150) };
  json = JSON.stringify(clone);
  if (json.length <= MAX_PAYLOAD_CHARS) return json;

  clone = { ...clone, playHistory: clone.playHistory.slice(-60), recentlyPlayed: clone.recentlyPlayed.slice(0, 30) };
  json = JSON.stringify(clone);
  if (json.length <= MAX_PAYLOAD_CHARS) return json;

  const trimmedStats = Object.fromEntries(Object.entries(clone.playStats).slice(0, 80));
  clone = { ...clone, playStats: trimmedStats, playHistory: [] };
  json = JSON.stringify(clone);
  if (json.length <= MAX_PAYLOAD_CHARS) return json;

  return json.slice(0, MAX_PAYLOAD_CHARS);
}

function dedupeTrackList(list: Track[]): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const t of list) {
    if (!t || !t.id || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

function mergeSnapshots(local: SyncPayload, cloud: SyncPayload): SyncPayload {
  const playlistMap = new Map<string, Playlist>();
  for (const p of [...(local.playlists || []), ...(cloud.playlists || [])]) {
    if (!p || !p.id) continue;
    const existing = playlistMap.get(p.id);
    if (!existing) {
      playlistMap.set(p.id, { ...p, tracks: dedupeTrackList(p.tracks || []) });
    } else {
      const mergedTracks = dedupeTrackList([...(existing.tracks || []), ...(p.tracks || [])]);
      const newer = (p.updatedAt || p.createdAt || 0) >= (existing.updatedAt || existing.createdAt || 0);
      playlistMap.set(p.id, {
        ...(newer ? p : existing),
        tracks: mergedTracks,
      });
    }
  }

  const seenSearches = new Set<string>();
  const mergedSearches: string[] = [];
  for (const q of [...(local.recentSearches || []), ...(cloud.recentSearches || [])]) {
    if (typeof q !== 'string') continue;
    const norm = q.trim().toLowerCase();
    if (!norm || seenSearches.has(norm)) continue;
    seenSearches.add(norm);
    mergedSearches.push(q.trim());
    if (mergedSearches.length >= 50) break;
  }

  const dismissedMap = new Map<string, DismissedTrack>();
  for (const d of [
    ...(local.notInterested?.dismissedTracks || []),
    ...(cloud.notInterested?.dismissedTracks || []),
  ]) {
    if (!d || !d.id) continue;
    const key = d.normalizedKey && d.normalizedKey !== '::' ? d.normalizedKey : d.id;
    const prev = dismissedMap.get(key);
    if (!prev || (d.dismissedAt || 0) > (prev.dismissedAt || 0)) {
      dismissedMap.set(key, d);
    }
  }

  const penalties: Record<string, number> = { ...(local.notInterested?.artistPenalties || {}) };
  for (const [artist, count] of Object.entries(cloud.notInterested?.artistPenalties || {})) {
    penalties[artist] = Math.max(penalties[artist] || 0, count || 0);
  }

  const mergedStats: Record<string, TrackPlayStat> = { ...(local.playStats || {}) };
  for (const [id, cs] of Object.entries(cloud.playStats || {})) {
    if (!cs || !cs.track?.id) continue;
    const ls = mergedStats[id];
    if (!ls) {
      mergedStats[id] = cs;
    } else {
      mergedStats[id] = {
        track: (cs.lastPlayedAt || 0) > (ls.lastPlayedAt || 0) ? cs.track : ls.track,
        playCount: Math.max(ls.playCount || 0, cs.playCount || 0),
        totalListenSec: Math.max(ls.totalListenSec || 0, cs.totalListenSec || 0),
        lastPlayedAt: Math.max(ls.lastPlayedAt || 0, cs.lastPlayedAt || 0),
      };
    }
  }

  const historyMap = new Map<string, PlayHistoryEntry>();
  for (const h of [...(local.playHistory || []), ...(cloud.playHistory || [])]) {
    if (!h || !h.trackId) continue;
    const key = `${h.trackId}::${h.timestamp}`;
    if (!historyMap.has(key)) historyMap.set(key, h);
  }
  const mergedHistory = Array.from(historyMap.values())
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
    .slice(-300);

  const cloudPrefsNewer = (cloud.prefsUpdatedAt || 0) >= (local.prefsUpdatedAt || 0);
  const prefs: SyncPrefs = cloudPrefsNewer
    ? { ...local.prefs, ...cloud.prefs, settings: { ...(local.prefs.settings || {}), ...(cloud.prefs?.settings || {}) } }
    : { ...cloud.prefs, ...local.prefs, settings: { ...(cloud.prefs?.settings || {}), ...(local.prefs.settings || {}) } };

  return {
    v: 1,
    likedSongs: dedupeTrackList([...(local.likedSongs || []), ...(cloud.likedSongs || [])]),
    pinnedTracks: dedupeTrackList([...(local.pinnedTracks || []), ...(cloud.pinnedTracks || [])]),
    playlists: Array.from(playlistMap.values()),
    recentlyPlayed: dedupeTrackList([...(local.recentlyPlayed || []), ...(cloud.recentlyPlayed || [])]).slice(0, 80),
    recentSearches: mergedSearches,
    notInterested: {
      dismissedTracks: Array.from(dismissedMap.values()).slice(0, 300),
      artistPenalties: penalties,
    },
    playStats: mergedStats,
    playHistory: mergedHistory,
    prefs,
    prefsUpdatedAt: Math.max(local.prefsUpdatedAt || 0, cloud.prefsUpdatedAt || 0),
  };
}

function applySnapshotToLocalStorage(snap: SyncPayload): void {
  isApplyingRemoteData = true;
  suppressPushUntil = Date.now() + 2_500;
  try {
    try {
      localStorage.setItem('auralis_liked_songs', JSON.stringify(snap.likedSongs || []));
      localStorage.setItem('auralis_pinned_tracks', JSON.stringify(snap.pinnedTracks || []));
      localStorage.setItem('auralis_playlists', JSON.stringify(snap.playlists || []));
      localStorage.setItem('auralis_recently_played', JSON.stringify(snap.recentlyPlayed || []));
      localStorage.setItem('auralis_recent_searches', JSON.stringify(snap.recentSearches || []));
      localStorage.setItem(
        'auralis_not_interested_v1',
        JSON.stringify(snap.notInterested || { dismissedTracks: [], artistPenalties: {} }),
      );
      localStorage.setItem('auralis_play_stats', JSON.stringify(snap.playStats || {}));
      localStorage.setItem('auralis_play_history', JSON.stringify(snap.playHistory || []));

      const p = snap.prefs || {};
      if (p.algoMode) localStorage.setItem('auralis_algo_mode', p.algoMode);
      if (p.sourceMode) localStorage.setItem('auralis_source_mode', p.sourceMode);
      if (p.theme) localStorage.setItem('auralis_theme', p.theme);
      if (p.appStyle) localStorage.setItem('auralis_app_style', p.appStyle);
      if (p.glass) localStorage.setItem('auralis_glass', p.glass);
      if (p.glassBlur !== undefined) localStorage.setItem('auralis_glass_blur', p.glassBlur);
      if (p.reactiveLights) localStorage.setItem('auralis_reactive_lights', p.reactiveLights);
      if (p.lightsIntensity !== undefined)
        localStorage.setItem('auralis_lights_intensity', p.lightsIntensity);
      if (p.lightsStyle) localStorage.setItem('auralis_lights_style', p.lightsStyle);
      if (p.eqState) localStorage.setItem('auralis_eq_state', p.eqState);

      if (p.settings && typeof p.settings === 'object') {
        const existing = readJson<Record<string, unknown>>('auralis_settings', {});
        localStorage.setItem('auralis_settings', JSON.stringify({ ...existing, ...p.settings }));
      }
      if (snap.prefsUpdatedAt) {
        localStorage.setItem(LOCAL_PREFS_MODIFIED_KEY, String(snap.prefsUpdatedAt));
      }
    } catch {
      // ignore storage errors
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(CLOUD_SYNC_EVENT));
    }
  } finally {
    isApplyingRemoteData = false;
  }
}

async function writeUserAccountDoc(user: User, nowMs: number): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const payload: Record<string, unknown> = {
    uid: user.uid,
    updatedAtMs: nowMs,
  };
  if (user.email && user.email.includes('@')) payload.email = user.email.slice(0, 254);
  if (user.displayName) payload.displayName = user.displayName.slice(0, 100);
  if (user.photoURL && user.photoURL.startsWith('https://')) {
    payload.photoURL = user.photoURL.slice(0, 2048);
  }
  try {
    await withTimeout(
      setDoc(ref, stripUndefinedDeep(payload), { merge: true }),
      FIRESTORE_TIMEOUT_MS,
      'Cloud sync timed out',
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function syncWithCloud(options: { mergeCloud?: boolean } = {}): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  if (activeSyncPromise) return activeSyncPromise;

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    emitStatus({
      status: 'offline',
      errorMessage: 'Offline · Tap Sync Now when back online',
      user,
    });
    return;
  }

  activeSyncPromise = (async () => {
    emitStatus({ status: 'syncing', errorMessage: null, user });
    const profilePath = `users/${user.uid}/profile/main`;
    let succeeded = false;
    try {
      const nowMs = Date.now();
      const profileRef = doc(db, 'users', user.uid, 'profile', 'main');
      let finalSnap = buildLocalSnapshot();

      if (options.mergeCloud) {
        let cloudRaw: string | null = null;
        try {
          const snapDoc = await withTimeout(
            getDoc(profileRef),
            FIRESTORE_TIMEOUT_MS,
            'Cloud sync timed out',
          );
          if (snapDoc.exists()) {
            const data = snapDoc.data() as { payloadJson?: unknown };
            if (typeof data.payloadJson === 'string') {
              cloudRaw = data.payloadJson;
            }
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, profilePath);
        }

        if (cloudRaw) {
          try {
            const cloudParsed = JSON.parse(cloudRaw) as SyncPayload;
            if (cloudParsed && cloudParsed.v === 1) {
              finalSnap = mergeSnapshots(finalSnap, cloudParsed);
              applySnapshotToLocalStorage(finalSnap);
            }
          } catch {
            // ignore corrupted cloud payload and overwrite with clean local
          }
        }
      }

      const payloadJson = serializeCompactSnapshot(stripUndefinedDeep(finalSnap));
      await writeUserAccountDoc(user, nowMs);
      try {
        await withTimeout(
          setDoc(
            profileRef,
            stripUndefinedDeep({
              uid: user.uid,
              schemaVersion: 1,
              updatedAtMs: nowMs,
              payloadJson,
            }),
          ),
          FIRESTORE_TIMEOUT_MS,
          'Cloud sync timed out',
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, profilePath);
      }

      try {
        localStorage.setItem(LAST_SYNCED_KEY, String(nowMs));
      } catch {
        // ignore
      }
      succeeded = true;
      emitStatus({
        status: 'synced',
        lastSyncedAt: nowMs,
        errorMessage: null,
        payloadBytes: payloadJson.length,
        user,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let shortErr = msg;
      try {
        const parsed = JSON.parse(msg) as { error?: string };
        if (parsed.error) shortErr = parsed.error;
      } catch {
        // not JSON
      }
      const isOffline =
        (typeof navigator !== 'undefined' && navigator.onLine === false) ||
        /offline|network/i.test(shortErr);
      emitStatus({
        status: isOffline ? 'offline' : 'error',
        errorMessage: isOffline
          ? 'Offline · Tap Sync Now when back online'
          : /timed out/i.test(shortErr)
            ? 'Timed out • Tap Sync Now to retry'
            : shortErr.slice(0, 120),
        user,
      });
    } finally {
      activeSyncPromise = null;
      // Guarantee spinner never remains stuck under any unexpected branch
      if (!succeeded && currentStatus.status === 'syncing') {
        emitStatus({
          status: 'error',
          errorMessage: 'Sync interrupted • Tap Sync Now to retry',
          user,
        });
      }
    }
  })();

  return activeSyncPromise;
}

export function scheduleCloudPush(opts?: { prefsChanged?: boolean }): void {
  if (!auth.currentUser) return;
  if (isApplyingRemoteData || Date.now() < suppressPushUntil) return;
  if (opts?.prefsChanged) {
    try {
      localStorage.setItem(LOCAL_PREFS_MODIFIED_KEY, String(Date.now()));
    } catch {
      // ignore
    }
  }
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
  }
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    void syncWithCloud({ mergeCloud: false });
  }, DEBOUNCE_MS);
}

export function flushPendingCloudPush(): void {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
    if (auth.currentUser && !isApplyingRemoteData) {
      void syncWithCloud({ mergeCloud: false });
    }
  }
}

export function setCloudSyncUser(user: User | null): void {
  const prevUid = currentStatus.user?.uid ?? null;
  const nextUid = user?.uid ?? null;
  emitStatus({
    user,
    status: user ? (currentStatus.lastSyncedAt ? 'synced' : 'idle') : 'idle',
    errorMessage: null,
  });
  if (user && prevUid !== nextUid) {
    void syncWithCloud({ mergeCloud: true });
  }
  if (!user && debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

export function clearLocalUserData(): void {
  isApplyingRemoteData = true;
  suppressPushUntil = Date.now() + 3_000;
  try {
    for (const key of SYNC_DATA_KEYS) {
      try {
        localStorage.removeItem(key);
      } catch {
        // ignore
      }
    }
    try {
      localStorage.removeItem(LAST_SYNCED_KEY);
      localStorage.removeItem(LOCAL_PREFS_MODIFIED_KEY);
      localStorage.removeItem('auralis_made_for_you');
    } catch {
      // ignore
    }
    emitStatus({ status: 'idle', lastSyncedAt: null, payloadBytes: 0, errorMessage: null });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(CLOUD_SYNC_EVENT));
    }
  } finally {
    isApplyingRemoteData = false;
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      flushPendingCloudPush();
    }
  });
}
