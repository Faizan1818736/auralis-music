import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { User } from 'firebase/auth';
import type { Playlist, Track } from '../types/music';
import type { DismissedTrack } from './notInterestedStore';
import type { PlayHistoryEntry, TrackPlayStat } from './statsStore';
import {
  auth,
  FIREBASE_PROJECT_ID,
  FIRESTORE_DATABASE_ID,
} from './firebaseConfig';
import { isYouTubeConnected } from './youtubeAuth';

export const CLOUD_SYNC_EVENT = 'auralis:cloud-sync-applied';
const LAST_SYNCED_KEY = 'auralis_cloud_last_synced_at';
const LOCAL_PREFS_MODIFIED_KEY = 'auralis_cloud_prefs_modified_at';
const LAST_PAYLOAD_HASH_KEY = 'auralis_cloud_last_payload_hash';
const LAST_ACCOUNT_SIG_KEY = 'auralis_cloud_last_account_sig';
const QUOTA_PAUSED_UNTIL_KEY = 'auralis_cloud_quota_paused_until';

const MAX_PAYLOAD_CHARS = 200_000;
const DEBOUNCE_MS = 45_000;
const MIN_AUTO_PUSH_INTERVAL_MS = 60_000;
const QUOTA_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour auto-push pause after HTTP 429
const FIRESTORE_TIMEOUT_MS = 12_000;
const AUTH_TOKEN_TIMEOUT_MS = 10_000;

const FIRESTORE_DOCS_ROOT = `projects/${FIREBASE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents`;
const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/${FIRESTORE_DOCS_ROOT}`;

export type CloudSyncPhase = 'idle' | 'syncing' | 'synced' | 'error' | 'offline' | 'quota';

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
  'auralis_eq_state',
] as const;

const QUOTA_MESSAGE = 'Daily cloud write limit reached · Local library safe (resets daily)';

const initialLastSynced = readNumber(LAST_SYNCED_KEY);
const initialQuotaPausedUntil = readNumber(QUOTA_PAUSED_UNTIL_KEY) || 0;
const initialIsQuotaPaused = initialQuotaPausedUntil > Date.now();

let currentStatus: CloudSyncStatus = {
  user: null,
  status: initialIsQuotaPaused ? 'quota' : initialLastSynced ? 'synced' : 'idle',
  syncing: false,
  lastSyncedAt: initialLastSynced,
  lastError: initialIsQuotaPaused ? QUOTA_MESSAGE : null,
  errorMessage: initialIsQuotaPaused ? QUOTA_MESSAGE : null,
  payloadBytes: 0,
};

const listeners = new Set<(status: CloudSyncStatus) => void>();
let debounceTimer: number | null = null;
let activeSyncPromise: Promise<void> | null = null;
let suppressPushUntil = 0;
let isApplyingRemoteData = false;
let lastAutoPushAttemptAt = 0;

class FirestoreHttpError extends Error {
  status: number;
  apiStatus: string;
  constructor(status: number, apiStatus: string, message: string) {
    super(message);
    this.name = 'FirestoreHttpError';
    this.status = status;
    this.apiStatus = apiStatus;
  }
}

function isQuotaError(err: unknown): boolean {
  if (err instanceof FirestoreHttpError) {
    return err.status === 429 || err.apiStatus === 'RESOURCE_EXHAUSTED';
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /429|RESOURCE_EXHAUSTED|quota/i.test(msg);
}

function hashString(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${input.length}:${(h >>> 0).toString(16)}`;
}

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

function writeStringSafe(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

function getQuotaPausedUntil(): number {
  return readNumber(QUOTA_PAUSED_UNTIL_KEY) || 0;
}

function setQuotaPaused(untilMs: number | null): void {
  writeStringSafe(QUOTA_PAUSED_UNTIL_KEY, untilMs ? String(untilMs) : null);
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

interface RestResponse {
  status: number;
  data: unknown;
}

function parseJsonSafe(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function extractRestError(status: number, rawData: unknown): FirestoreHttpError {
  const parsed = parseJsonSafe(rawData) as
    | { error?: { status?: string; message?: string } }
    | string
    | null
    | undefined;
  const apiStatus =
    typeof parsed === 'object' && parsed?.error?.status ? String(parsed.error.status) : '';
  const apiMessage =
    typeof parsed === 'object' && parsed?.error?.message
      ? String(parsed.error.message)
      : typeof parsed === 'string' && parsed.trim()
        ? parsed.trim().slice(0, 180)
        : `Firestore HTTP ${status}`;
  return new FirestoreHttpError(status, apiStatus, apiMessage);
}

async function firestoreHttpRequest(
  method: 'GET' | 'POST',
  url: string,
  token: string,
  body?: unknown,
): Promise<RestResponse> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  };
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json';
  }

  if (Capacitor.isNativePlatform()) {
    const promise =
      method === 'GET'
        ? CapacitorHttp.get({
            url,
            headers,
            connectTimeout: 10_000,
            readTimeout: 10_000,
          })
        : CapacitorHttp.post({
            url,
            headers,
            data: body,
            connectTimeout: 10_000,
            readTimeout: 10_000,
          });
    const res = await withTimeout(promise, FIRESTORE_TIMEOUT_MS, 'Cloud sync timed out');
    return { status: res.status, data: parseJsonSafe(res.data) };
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), FIRESTORE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    return { status: res.status, data: parseJsonSafe(text) };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Cloud sync timed out');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

async function getFreshIdToken(user: User, forceRefresh = false): Promise<string> {
  return withTimeout(user.getIdToken(forceRefresh), AUTH_TOKEN_TIMEOUT_MS, 'Auth token timed out');
}

async function fetchCloudProfileJson(user: User): Promise<string | null> {
  const url = `${FIRESTORE_REST_BASE}/users/${encodeURIComponent(user.uid)}/profile/main`;
  let token = await getFreshIdToken(user, false);
  let res = await firestoreHttpRequest('GET', url, token);

  if (res.status === 401) {
    token = await getFreshIdToken(user, true);
    res = await firestoreHttpRequest('GET', url, token);
  }

  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) {
    throw extractRestError(res.status, res.data);
  }

  const docData = res.data as { fields?: { payloadJson?: { stringValue?: unknown } } } | null;
  const raw = docData?.fields?.payloadJson?.stringValue;
  return typeof raw === 'string' ? raw : null;
}

function buildAccountSig(user: User): string {
  const email = user.email && user.email.includes('@') ? user.email.slice(0, 254) : '';
  const displayName = user.displayName ? user.displayName.slice(0, 100) : '';
  const photoURL = user.photoURL && user.photoURL.startsWith('https://') ? user.photoURL.slice(0, 2048) : '';
  return `${user.uid}|${email}|${displayName}|${photoURL}`;
}

async function commitCloudSyncWrites(
  user: User,
  nowMs: number,
  payloadJson: string,
  includeUserAccountDoc: boolean,
): Promise<void> {
  const url = `${FIRESTORE_REST_BASE}:commit`;
  const nowInt = String(Math.floor(nowMs));
  const writes: unknown[] = [];

  if (includeUserAccountDoc) {
    const userFields: Record<string, { stringValue?: string; integerValue?: string }> = {
      uid: { stringValue: user.uid },
      updatedAtMs: { integerValue: nowInt },
    };
    if (user.email && user.email.includes('@')) {
      userFields.email = { stringValue: user.email.slice(0, 254) };
    }
    if (user.displayName) {
      userFields.displayName = { stringValue: user.displayName.slice(0, 100) };
    }
    if (user.photoURL && user.photoURL.startsWith('https://')) {
      userFields.photoURL = { stringValue: user.photoURL.slice(0, 2048) };
    }
    writes.push({
      update: {
        name: `${FIRESTORE_DOCS_ROOT}/users/${user.uid}`,
        fields: userFields,
      },
      updateMask: {
        fieldPaths: Object.keys(userFields),
      },
    });
  }

  writes.push({
    update: {
      name: `${FIRESTORE_DOCS_ROOT}/users/${user.uid}/profile/main`,
      fields: {
        uid: { stringValue: user.uid },
        schemaVersion: { integerValue: '1' },
        updatedAtMs: { integerValue: nowInt },
        payloadJson: { stringValue: payloadJson },
      },
    },
  });

  const body = { writes };
  let token = await getFreshIdToken(user, false);
  let res = await firestoreHttpRequest('POST', url, token, body);

  if (res.status === 401) {
    token = await getFreshIdToken(user, true);
    res = await firestoreHttpRequest('POST', url, token, body);
  }

  if (res.status < 200 || res.status >= 300) {
    throw extractRestError(res.status, res.data);
  }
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

  // Trim history first, then recents, then stats, then searches — always keeping valid JSON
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

  clone = {
    ...clone,
    playStats: Object.fromEntries(Object.entries(clone.playStats).slice(0, 30)),
    recentlyPlayed: clone.recentlyPlayed.slice(0, 15),
    recentSearches: clone.recentSearches.slice(0, 20),
    notInterested: {
      dismissedTracks: clone.notInterested.dismissedTracks.slice(0, 100),
      artistPenalties: clone.notInterested.artistPenalties,
    },
  };
  json = JSON.stringify(clone);
  if (json.length <= MAX_PAYLOAD_CHARS) return json;

  // Last-resort valid slim snapshot preserving user library + prefs
  const slim: SyncPayload = {
    ...clone,
    playStats: {},
    playHistory: [],
    recentlyPlayed: [],
    recentSearches: [],
    notInterested: { dismissedTracks: [], artistPenalties: {} },
  };
  return JSON.stringify(slim);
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
  suppressPushUntil = Date.now() + 5_000;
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

export async function syncWithCloud(
  options: { mergeCloud?: boolean; manual?: boolean } = {},
): Promise<void> {
  if (isYouTubeConnected()) return;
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

  // Respect quota cooldown for automatic background pushes; manual Sync Now re-checks once.
  const isManual = Boolean(options.manual);
  if (!isManual && !options.mergeCloud) {
    const pausedUntil = getQuotaPausedUntil();
    if (pausedUntil > Date.now()) {
      emitStatus({
        status: 'quota',
        errorMessage: QUOTA_MESSAGE,
        user,
      });
      return;
    }
  }

  activeSyncPromise = (async () => {
    emitStatus({ status: 'syncing', errorMessage: null, user });
    let succeeded = false;
    try {
      const nowMs = Date.now();
      let finalSnap = buildLocalSnapshot();
      let cloudPayloadHash: string | null = null;

      if (options.mergeCloud) {
        const cloudRaw = await fetchCloudProfileJson(user);
        if (cloudRaw) {
          cloudPayloadHash = hashString(cloudRaw);
          try {
            const cloudParsed = JSON.parse(cloudRaw) as SyncPayload;
            if (cloudParsed && cloudParsed.v === 1) {
              finalSnap = mergeSnapshots(finalSnap, cloudParsed);
              applySnapshotToLocalStorage(finalSnap);
            }
          } catch {
            // ignore corrupted cloud payload and overwrite with clean local
            cloudPayloadHash = null;
          }
        }
      }

      const payloadJson = serializeCompactSnapshot(stripUndefinedDeep(finalSnap));
      const payloadHash = hashString(payloadJson);
      const lastStoredHash = readString(`${LAST_PAYLOAD_HASH_KEY}:${user.uid}`) || null;
      const accountSig = buildAccountSig(user);
      const lastAccountSig = readString(`${LAST_ACCOUNT_SIG_KEY}:${user.uid}`) || null;
      const needsAccountWrite = accountSig !== lastAccountSig;
      const needsProfileWrite = payloadHash !== cloudPayloadHash && payloadHash !== lastStoredHash;

      // Skip unnecessary Firestore writes when local & cloud snapshots already match
      if (!needsProfileWrite && !needsAccountWrite) {
        setQuotaPaused(null);
        writeStringSafe(LAST_SYNCED_KEY, String(nowMs));
        writeStringSafe(`${LAST_PAYLOAD_HASH_KEY}:${user.uid}`, payloadHash);
        succeeded = true;
        emitStatus({
          status: 'synced',
          lastSyncedAt: nowMs,
          errorMessage: null,
          payloadBytes: payloadJson.length,
          user,
        });
        return;
      }

      // If quota pause is active during an auto mergeCloud on app boot, we already pulled
      // cloud data above — avoid burning a failing write request.
      if (!isManual && getQuotaPausedUntil() > Date.now()) {
        emitStatus({
          status: 'quota',
          errorMessage: QUOTA_MESSAGE,
          payloadBytes: payloadJson.length,
          user,
        });
        succeeded = true;
        return;
      }

      await commitCloudSyncWrites(user, nowMs, payloadJson, needsAccountWrite);

      // Success — clear any previous quota pause and cache hashes to prevent duplicate writes
      setQuotaPaused(null);
      writeStringSafe(LAST_SYNCED_KEY, String(nowMs));
      writeStringSafe(`${LAST_PAYLOAD_HASH_KEY}:${user.uid}`, payloadHash);
      if (needsAccountWrite) {
        writeStringSafe(`${LAST_ACCOUNT_SIG_KEY}:${user.uid}`, accountSig);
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
      if (isQuotaError(err)) {
        setQuotaPaused(Date.now() + QUOTA_COOLDOWN_MS);
        emitStatus({
          status: 'quota',
          errorMessage: QUOTA_MESSAGE,
          user,
        });
        return;
      }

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
        /offline|network|failed to fetch/i.test(shortErr);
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
  if (isYouTubeConnected()) return;
  if (!auth.currentUser) return;
  if (isApplyingRemoteData || Date.now() < suppressPushUntil) return;
  if (opts?.prefsChanged) {
    try {
      localStorage.setItem(LOCAL_PREFS_MODIFIED_KEY, String(Date.now()));
    } catch {
      // ignore
    }
  }
  if (getQuotaPausedUntil() > Date.now()) {
    return;
  }
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
  }
  const elapsed = Date.now() - lastAutoPushAttemptAt;
  const waitMs = Math.max(DEBOUNCE_MS, MIN_AUTO_PUSH_INTERVAL_MS - elapsed);
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    if (isYouTubeConnected()) return;
    if (getQuotaPausedUntil() > Date.now()) return;
    lastAutoPushAttemptAt = Date.now();
    void syncWithCloud({ mergeCloud: false, manual: false });
  }, waitMs);
}

export function flushPendingCloudPush(): void {
  if (isYouTubeConnected()) {
    if (debounceTimer !== null) {
      window.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    return;
  }
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
    if (!auth.currentUser || isApplyingRemoteData) return;
    if (getQuotaPausedUntil() > Date.now()) return;
    if (Date.now() - lastAutoPushAttemptAt < MIN_AUTO_PUSH_INTERVAL_MS) return;
    lastAutoPushAttemptAt = Date.now();
    void syncWithCloud({ mergeCloud: false, manual: false });
  }
}

export function setCloudSyncUser(user: User | null): void {
  const prevUid = currentStatus.user?.uid ?? null;
  const nextUid = user?.uid ?? null;
  const quotaPaused = getQuotaPausedUntil() > Date.now();
  emitStatus({
    user,
    status: user
      ? quotaPaused
        ? 'quota'
        : currentStatus.lastSyncedAt
          ? 'synced'
          : 'idle'
      : 'idle',
    errorMessage: user && quotaPaused ? QUOTA_MESSAGE : null,
  });
  if (user && prevUid !== nextUid && !isYouTubeConnected()) {
    void syncWithCloud({ mergeCloud: true, manual: false });
  }
  if (!user && debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

export function clearLocalUserData(): void {
  const prevUid = currentStatus.user?.uid ?? auth.currentUser?.uid ?? null;
  isApplyingRemoteData = true;
  suppressPushUntil = Date.now() + 5_000;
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
      if (prevUid) {
        localStorage.removeItem(`${LAST_PAYLOAD_HASH_KEY}:${prevUid}`);
        localStorage.removeItem(`${LAST_ACCOUNT_SIG_KEY}:${prevUid}`);
      }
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
