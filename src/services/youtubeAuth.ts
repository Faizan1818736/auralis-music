import { Capacitor } from '@capacitor/core';
import type { Track } from '../types/music';
import type { BrowseCard } from './ytMusicBrowse';
import { dedupeTracks } from '../utils/dedupe';
import { decodeHtmlEntities, makeFallbackArtwork } from '../utils/format';
import { YouTubeAuth } from './nativePlugins';

// Strictly device-local keys — NEVER synced to Firebase/Firestore, NEVER exported in JSON backups, NEVER logged.
const YT_SESSION_KEY = 'auralis_yt_auth_session_v1';
const YT_PREFS_KEY = 'auralis_yt_auth_prefs_v1';
const YT_LIB_CACHE_KEY = 'auralis_yt_auth_lib_cache_v1';

const YTM_ORIGIN = 'https://music.youtube.com';
const YTM_API_BASE = 'https://music.youtube.com/youtubei/v1/';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface StoredYouTubeSession {
  cookie: string;
  visitorData?: string;
  dataSyncId?: string;
  accountName?: string;
  accountAvatar?: string;
  connectedAt: number;
  lastSyncedAt?: number;
}

interface StoredYouTubePrefs {
  twoWayLikeSync: boolean;
}

export interface YouTubeLibraryCache {
  likedTracks: Track[];
  likedContinuation?: string;
  playlists: BrowseCard[];
  fetchedAt: number;
}

export interface YouTubeAuthSnapshot {
  isNative: boolean;
  pluginAvailable: boolean;
  connected: boolean;
  expired: boolean;
  syncing: boolean;
  statusMessage: string | null;
  accountName: string;
  accountAvatar: string;
  twoWayLikeSync: boolean;
  lastSyncedAt: number | null;
}

type AuthListener = (snap: YouTubeAuthSnapshot) => void;
const listeners = new Set<AuthListener>();

let expiredFlag = false;
let syncingFlag = false;
let statusMessage: string | null = null;
let memLibCache: YouTubeLibraryCache | null = null;

function readSession(): StoredYouTubeSession | null {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const raw = localStorage.getItem(YT_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredYouTubeSession;
    if (!parsed || typeof parsed.cookie !== 'string' || !parsed.cookie.trim()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeSession(session: StoredYouTubeSession | null): void {
  try {
    if (!session) {
      localStorage.removeItem(YT_SESSION_KEY);
    } else {
      localStorage.setItem(YT_SESSION_KEY, JSON.stringify(session));
    }
  } catch {
    // ignore storage errors
  }
}

function readPrefs(): StoredYouTubePrefs {
  try {
    const raw = localStorage.getItem(YT_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredYouTubePrefs>;
      if (typeof parsed.twoWayLikeSync === 'boolean') {
        return { twoWayLikeSync: parsed.twoWayLikeSync };
      }
    }
  } catch {
    // ignore
  }
  return { twoWayLikeSync: true };
}

function writePrefs(prefs: StoredYouTubePrefs): void {
  try {
    localStorage.setItem(YT_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

function readLibCache(): YouTubeLibraryCache | null {
  if (memLibCache) return memLibCache;
  try {
    const raw = localStorage.getItem(YT_LIB_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as YouTubeLibraryCache;
    if (parsed && Array.isArray(parsed.likedTracks) && Array.isArray(parsed.playlists)) {
      memLibCache = parsed;
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

function writeLibCache(cache: YouTubeLibraryCache | null): void {
  memLibCache = cache;
  try {
    if (!cache) {
      localStorage.removeItem(YT_LIB_CACHE_KEY);
    } else {
      localStorage.setItem(YT_LIB_CACHE_KEY, JSON.stringify(cache));
    }
  } catch {
    // keep in-memory cache if storage quota is full
  }
}

export function getCachedYouTubeLibrary(): YouTubeLibraryCache | null {
  if (!isYouTubeConnected()) return null;
  return readLibCache();
}

export function isYouTubeAuthPluginAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('YouTubeAuth');
}

export function isYouTubeConnected(): boolean {
  if (!Capacitor.isNativePlatform() || expiredFlag) return false;
  return Boolean(readSession()?.cookie);
}

export function getYouTubeAuthSnapshot(): YouTubeAuthSnapshot {
  const isNative = Capacitor.isNativePlatform();
  const pluginAvailable = isYouTubeAuthPluginAvailable();
  const session = isNative ? readSession() : null;
  const prefs = readPrefs();
  const connected = Boolean(session?.cookie) && !expiredFlag;
  return {
    isNative,
    pluginAvailable,
    connected,
    expired: expiredFlag,
    syncing: syncingFlag,
    statusMessage,
    accountName: connected ? session?.accountName || 'YouTube Music' : '',
    accountAvatar: connected ? session?.accountAvatar || '' : '',
    twoWayLikeSync: prefs.twoWayLikeSync,
    lastSyncedAt: connected && session?.lastSyncedAt ? session.lastSyncedAt : null,
  };
}

function emitChange(): void {
  const snap = getYouTubeAuthSnapshot();
  for (const listener of listeners) {
    try {
      listener(snap);
    } catch {
      // ignore subscriber failures
    }
  }
}

export function subscribeYouTubeAuth(listener: AuthListener): () => void {
  listeners.add(listener);
  listener(getYouTubeAuthSnapshot());
  return () => {
    listeners.delete(listener);
  };
}

export function setTwoWayLikeSync(enabled: boolean): void {
  writePrefs({ twoWayLikeSync: Boolean(enabled) });
  emitChange();
}

// ============================================================================
// SAPISIDHASH & Native Authenticated InnerTube POST
// ============================================================================

function getDynamicClientVersion(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `1.${y}${m}${d}.01.00`;
}

function extractCookieValue(cookieStr: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = cookieStr.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]+)`));
  return match ? match[1].trim() : '';
}

function extractSapisid(cookieStr: string): string {
  return (
    extractCookieValue(cookieStr, 'SAPISID') ||
    extractCookieValue(cookieStr, '__Secure-3PAPISID') ||
    extractCookieValue(cookieStr, '__Secure-1PAPISID')
  );
}

function derivePageId(dataSyncId?: string): string {
  if (!dataSyncId) return '';
  const first = dataSyncId.split('||')[0]?.trim() || '';
  return first;
}

async function sha1Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < arr.length; i += 1) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function computeSapisidHash(cookieStr: string): Promise<string> {
  const sapisid = extractSapisid(cookieStr);
  if (!sapisid) return '';
  const ts = Math.floor(Date.now() / 1000);
  const digest = await sha1Hex(`${ts} ${sapisid} ${YTM_ORIGIN}`);
  return `SAPISIDHASH ${ts}_${digest}`;
}

function markSessionExpired(): void {
  writeSession(null);
  writeLibCache(null);
  expiredFlag = true;
  syncingFlag = false;
  statusMessage = 'Session expired — reconnect';
  emitChange();
}

async function authenticatedInnerTubePost(
  endpointPath: string,
  payload: Record<string, unknown>,
  timeoutMs = 12_000,
): Promise<Record<string, unknown> | null> {
  if (!isYouTubeAuthPluginAvailable()) return null;
  const session = readSession();
  if (!session?.cookie || expiredFlag) return null;

  const authHeader = await computeSapisidHash(session.cookie);
  if (!authHeader) {
    markSessionExpired();
    return null;
  }

  const clientVersion = getDynamicClientVersion();
  const pageId = derivePageId(session.dataSyncId);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': DESKTOP_UA,
    'Accept-Language': 'en-IN,en;q=0.9',
    Origin: YTM_ORIGIN,
    Referer: `${YTM_ORIGIN}/`,
    'X-Origin': YTM_ORIGIN,
    'X-Goog-AuthUser': '0',
    'X-YouTube-Client-Name': '67',
    'X-YouTube-Client-Version': clientVersion,
    Cookie: session.cookie,
    Authorization: authHeader,
  };
  if (pageId) {
    headers['X-Goog-PageId'] = pageId;
  }
  if (session.visitorData) {
    headers['X-Goog-Visitor-Id'] = session.visitorData;
  }

  const client: Record<string, unknown> = {
    clientName: 'WEB_REMIX',
    clientVersion,
    hl: 'en',
    gl: 'IN',
  };
  if (session.visitorData) {
    client.visitorData = session.visitorData;
  }

  const body: Record<string, unknown> = {
    context: {
      client,
      user: {
        lockedSafetyMode: false,
      },
    },
    ...payload,
  };

  try {
    const res = await YouTubeAuth.innerTubePost({
      url: `${YTM_API_BASE}${endpointPath}?prettyPrint=false`,
      body,
      headers,
      timeoutMs,
    });

    if (res.status === 401 || res.status === 403) {
      markSessionExpired();
      return null;
    }
    if (res.status < 200 || res.status >= 300 || !res.data) {
      return null;
    }

    const json = JSON.parse(res.data) as Record<string, unknown>;
    const errStatus = (json.error as { status?: string } | undefined)?.status;
    if (errStatus === 'UNAUTHENTICATED' || errStatus === 'PERMISSION_DENIED') {
      markSessionExpired();
      return null;
    }
    return json;
  } catch {
    return null;
  }
}

// ============================================================================
// InnerTube JSON Parsers (Account Menu, Liked Music, Playlists, Home)
// ============================================================================

function runsText(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const rec = obj as { runs?: Array<{ text?: string }>; simpleText?: string };
  if (typeof rec.simpleText === 'string') return decodeHtmlEntities(rec.simpleText);
  if (Array.isArray(rec.runs)) {
    return decodeHtmlEntities(rec.runs.map((r) => r.text || '').join('')).trim();
  }
  return '';
}

function upgradeThumbUrl(raw: string): string {
  if (!raw) return '';
  let out = raw.startsWith('//') ? `https:${raw}` : raw;
  if (out.includes('googleusercontent.com') && /=w\d+-h\d+/.test(out)) {
    out = out.replace(/=w\d+-h\d+[^&]*/, '=w544-h544-l90-rj');
  } else if (out.includes('googleusercontent.com') && /=s\d+-/.test(out)) {
    out = out.replace(/=s\d+-/, '=s256-');
  }
  return out;
}

function pickBestThumb(thumbObj: unknown): string {
  if (!thumbObj || typeof thumbObj !== 'object') return '';
  const obj = thumbObj as {
    musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> } };
    croppedSquareThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> } };
    thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> };
    thumbnails?: Array<{ url?: string; width?: number }>;
  };
  const list =
    obj.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    obj.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
    obj.thumbnail?.thumbnails ||
    obj.thumbnails ||
    [];
  if (!Array.isArray(list) || list.length === 0) return '';
  const sorted = [...list].sort((a, b) => (b.width || 0) - (a.width || 0));
  return upgradeThumbUrl(sorted[0]?.url || '');
}

function parseDurationText(txt: string): number {
  const parts = txt.trim().split(':').map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function parseResponsiveItemToTrack(
  node: Record<string, unknown>,
  fallbackAlbum: string,
  index: number,
): Track | null {
  const playlistItemData = node.playlistItemData as { videoId?: string } | undefined;
  const overlayNav = (
    node.overlay as {
      musicItemThumbnailOverlayRenderer?: {
        content?: {
          musicPlayButtonRenderer?: {
            playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
          };
        };
      };
    }
  )?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint
    ?.watchEndpoint;

  const flexCols =
    (node.flexColumns as Array<{
      musicResponsiveListItemFlexColumnRenderer?: { text?: unknown };
    }>) || [];
  const titleCol = flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text as
    | { runs?: Array<{ text?: string; navigationEndpoint?: { watchEndpoint?: { videoId?: string } } }> }
    | undefined;
  const firstRunVideoId = titleCol?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId;
  const videoId = (playlistItemData?.videoId || overlayNav?.videoId || firstRunVideoId || '').trim();
  if (!videoId) return null;

  const title = runsText(titleCol);
  if (!title) return null;

  const metaText = runsText(flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text);
  const metaParts = metaText
    .split(/\s*[•·]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  let artist = 'YouTube Music';
  let album = fallbackAlbum;
  let durationSec = 0;
  let playsLabel: string | undefined;

  for (const part of metaParts) {
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(part)) {
      durationSec = parseDurationText(part);
    } else if (/^(song|video|single|album|ep)$/i.test(part)) {
      continue;
    } else if (/views|plays/i.test(part)) {
      if (!playsLabel && /\d/.test(part)) playsLabel = part;
      continue;
    } else if (/subscribers|monthly audience/i.test(part)) {
      continue;
    } else if (artist === 'YouTube Music') {
      artist = part.replace(/\s*-\s*Topic$/i, '');
    } else if (album === fallbackAlbum) {
      album = part;
    }
  }

  const fixedCols =
    (node.fixedColumns as Array<{
      musicResponsiveListItemFixedColumnRenderer?: { text?: unknown };
    }>) || [];
  if (!durationSec && fixedCols[0]) {
    const dTxt = runsText(fixedCols[0].musicResponsiveListItemFixedColumnRenderer?.text);
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(dTxt)) {
      durationSec = parseDurationText(dTxt);
    }
  }

  const artworkUrl = pickBestThumb(node.thumbnail) || makeFallbackArtwork(title, index);
  return {
    id: `yt_${videoId}`,
    source: 'youtube',
    videoId,
    title,
    artist,
    album,
    durationSec,
    artworkUrl,
    originalArtworkUrl: artworkUrl,
    streamUrl: '',
    qualityLabel: 'YT',
    sourceDetail: 'YouTube Music',
    playsLabel,
  };
}

function normalizeBrowseId(raw: string): string {
  const clean = raw.trim();
  if (!clean) return '';
  if (clean.startsWith('VL') || clean.startsWith('PL') || clean.startsWith('RD') || clean.startsWith('OL')) {
    return clean.startsWith('VL') ? clean : `VL${clean}`;
  }
  return clean;
}

function parseTwoRowPlaylistCard(node: Record<string, unknown>): BrowseCard | null {
  const nav = node.navigationEndpoint as
    | {
        browseEndpoint?: { browseId?: string };
        watchEndpoint?: { playlistId?: string };
      }
    | undefined;
  const rawId = nav?.browseEndpoint?.browseId || nav?.watchEndpoint?.playlistId || '';
  const browseId = normalizeBrowseId(rawId);
  if (!browseId || browseId === 'VLLM' || browseId === 'VLSE') return null;

  const title = runsText(node.title);
  if (!title) return null;
  const subtitle = runsText(node.subtitle) || 'YouTube Playlist';
  const artworkUrl = pickBestThumb(node.thumbnailRenderer) || makeFallbackArtwork(title, 0);

  return {
    id: `yt_pl_${browseId}`,
    browseId,
    kind: 'playlist',
    title,
    subtitle,
    artworkUrl,
  };
}

function extractContinuationToken(data: Record<string, unknown>): string | undefined {
  let token: string | undefined;
  const walk = (node: unknown) => {
    if (token || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    const next = obj.nextContinuationData as { continuation?: string } | undefined;
    if (typeof next?.continuation === 'string' && next.continuation) {
      token = next.continuation;
      return;
    }
    const contItem = obj.continuationItemRenderer as
      | { continuationEndpoint?: { continuationCommand?: { token?: string } } }
      | undefined;
    const cmdToken = contItem?.continuationEndpoint?.continuationCommand?.token;
    if (typeof cmdToken === 'string' && cmdToken) {
      token = cmdToken;
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
  return token;
}

function collectTracksFromResponse(data: Record<string, unknown>, fallbackAlbum: string): Track[] {
  const tracks: Track[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.musicResponsiveListItemRenderer && typeof obj.musicResponsiveListItemRenderer === 'object') {
      const t = parseResponsiveItemToTrack(
        obj.musicResponsiveListItemRenderer as Record<string, unknown>,
        fallbackAlbum,
        tracks.length,
      );
      if (t && !seen.has(t.id)) {
        seen.add(t.id);
        tracks.push(t);
      }
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
  return dedupeTracks(tracks);
}

function collectPlaylistsFromResponse(data: Record<string, unknown>): BrowseCard[] {
  const cards: BrowseCard[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.musicTwoRowItemRenderer && typeof obj.musicTwoRowItemRenderer === 'object') {
      const c = parseTwoRowPlaylistCard(obj.musicTwoRowItemRenderer as Record<string, unknown>);
      if (c && !seen.has(c.browseId)) {
        seen.add(c.browseId);
        cards.push(c);
      }
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
  return cards;
}

// ============================================================================
// Public Opt-In YouTube Music Account API
// ============================================================================

export async function fetchYouTubeAccountProfile(): Promise<{
  accountName: string;
  accountAvatar: string;
} | null> {
  const data = await authenticatedInnerTubePost('account/account_menu', {});
  if (!data) return null;

  let accountName = '';
  let accountAvatar = '';

  const walk = (node: unknown) => {
    if (accountName && accountAvatar) return;
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.activeAccountHeaderRenderer && typeof obj.activeAccountHeaderRenderer === 'object') {
      const hdr = obj.activeAccountHeaderRenderer as Record<string, unknown>;
      accountName = runsText(hdr.accountName);
      accountAvatar = pickBestThumb(hdr.accountPhoto);
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);

  const session = readSession();
  if (session && (accountName || accountAvatar)) {
    writeSession({
      ...session,
      accountName: accountName || session.accountName || 'YouTube Music',
      accountAvatar: accountAvatar || session.accountAvatar || '',
    });
    emitChange();
  }

  return {
    accountName: accountName || session?.accountName || 'YouTube Music',
    accountAvatar: accountAvatar || session?.accountAvatar || '',
  };
}

export async function fetchYouTubeLikedSongs(continuation?: string): Promise<{
  tracks: Track[];
  continuation?: string;
}> {
  const payload: Record<string, unknown> = continuation
    ? { continuation }
    : { browseId: 'VLLM' };
  const data = await authenticatedInnerTubePost('browse', payload);
  if (!data) return { tracks: [] };
  const tracks = collectTracksFromResponse(data, 'YT Liked Music');
  const nextToken = extractContinuationToken(data);
  return { tracks, continuation: nextToken };
}

export async function fetchYouTubeUserPlaylists(): Promise<BrowseCard[]> {
  const [ownedRes, likedRes] = await Promise.allSettled([
    authenticatedInnerTubePost('browse', {
      browseId: 'FEmusic_library_privately_owned_playlists',
    }),
    authenticatedInnerTubePost('browse', {
      browseId: 'FEmusic_liked_playlists',
    }),
  ]);
  const owned =
    ownedRes.status === 'fulfilled' && ownedRes.value
      ? collectPlaylistsFromResponse(ownedRes.value)
      : [];
  const liked =
    likedRes.status === 'fulfilled' && likedRes.value
      ? collectPlaylistsFromResponse(likedRes.value)
      : [];

  const merged: BrowseCard[] = [];
  const seen = new Set<string>();
  for (const card of [...owned, ...liked]) {
    if (!seen.has(card.browseId)) {
      seen.add(card.browseId);
      merged.push(card);
    }
  }
  return merged;
}

export async function fetchYouTubePlaylistTracks(browseId: string): Promise<Track[]> {
  const normalized = normalizeBrowseId(browseId);
  if (!normalized) return [];
  const data = await authenticatedInnerTubePost('browse', { browseId: normalized });
  if (!data) return [];
  return collectTracksFromResponse(data, 'YouTube Playlist');
}

export async function fetchAuthenticatedHomePicks(): Promise<Track[]> {
  if (!isYouTubeConnected()) return [];
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return [];
  const data = await authenticatedInnerTubePost('browse', { browseId: 'FEmusic_home' }, 10_000);
  if (!data) return [];
  return collectTracksFromResponse(data, 'YouTube Music').slice(0, 16);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(label)), ms);
    promise
      .then((v) => {
        window.clearTimeout(timer);
        resolve(v);
      })
      .catch((err) => {
        window.clearTimeout(timer);
        reject(err);
      });
  });
}

export async function syncYouTubeLibraryNow(): Promise<YouTubeLibraryCache | null> {
  if (!isYouTubeConnected()) return null;
  syncingFlag = true;
  statusMessage = 'Syncing YouTube Music…';
  emitChange();
  try {
    const [, likedRes, playlists] = await withTimeout(
      Promise.all([
        fetchYouTubeAccountProfile().catch(() => null),
        fetchYouTubeLikedSongs(),
        fetchYouTubeUserPlaylists(),
      ]),
      20_000,
      'YouTube sync timed out (20s)',
    );

    if (expiredFlag) return null;

    const cache: YouTubeLibraryCache = {
      likedTracks: likedRes.tracks,
      likedContinuation: likedRes.continuation,
      playlists,
      fetchedAt: Date.now(),
    };
    writeLibCache(cache);

    const session = readSession();
    if (session) {
      writeSession({ ...session, lastSyncedAt: Date.now() });
    }
    statusMessage = null;
    return cache;
  } catch (err) {
    if (!expiredFlag) {
      statusMessage = err instanceof Error ? err.message : 'Sync failed — try again';
    }
    return readLibCache();
  } finally {
    syncingFlag = false;
    emitChange();
  }
}

export async function loadMoreYouTubeLikedSongs(): Promise<YouTubeLibraryCache | null> {
  const current = readLibCache();
  if (!current?.likedContinuation || !isYouTubeConnected()) return current;
  const next = await fetchYouTubeLikedSongs(current.likedContinuation);
  if (expiredFlag) return null;
  const merged: YouTubeLibraryCache = {
    likedTracks: dedupeTracks([...current.likedTracks, ...next.tracks]),
    likedContinuation: next.continuation,
    playlists: current.playlists,
    fetchedAt: Date.now(),
  };
  writeLibCache(merged);
  return merged;
}

export async function connectYouTubeMusic(): Promise<{
  connected: boolean;
  cancelled?: boolean;
  error?: string;
}> {
  if (!Capacitor.isNativePlatform()) {
    return { connected: false, error: 'Only available on Android APK' };
  }
  if (!isYouTubeAuthPluginAvailable()) {
    return { connected: false, error: 'Update Auralis APK to connect YouTube Music' };
  }

  try {
    const res = await YouTubeAuth.login();
    if (res.cancelled || !res.cookie) {
      return { connected: false, cancelled: true };
    }
    if (!extractSapisid(res.cookie)) {
      return { connected: false, error: 'Could not read YouTube session cookie (missing SAPISID)' };
    }

    expiredFlag = false;
    statusMessage = null;
    writeSession({
      cookie: res.cookie,
      visitorData: res.visitorData || '',
      dataSyncId: res.dataSyncId || '',
      accountName: res.accountName || 'YouTube Music',
      accountAvatar: '',
      connectedAt: Date.now(),
    });
    emitChange();

    // Immediately pull profile avatar/name + initial library cache in background (20s bounded)
    void syncYouTubeLibraryNow();
    return { connected: true };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err || 'Sign-in failed');
    if (/^cancelled$/i.test(raw.trim())) {
      return { connected: false, cancelled: true };
    }
    const msg = /not implemented|unimplemented/i.test(raw)
      ? 'Update Auralis APK to connect YouTube Music'
      : raw;
    statusMessage = msg;
    emitChange();
    return { connected: false, error: msg };
  }
}

export async function connectWithManualCookie(input: {
  cookie: string;
  visitorData?: string;
}): Promise<{ connected: boolean; error?: string }> {
  if (!Capacitor.isNativePlatform()) {
    return { connected: false, error: 'Only available on Android APK' };
  }
  if (!isYouTubeAuthPluginAvailable()) {
    return { connected: false, error: 'Update Auralis APK to connect YouTube Music' };
  }
  const cleanCookie = (input.cookie || '').trim().replace(/^cookie:\s*/i, '');
  if (!cleanCookie || !extractSapisid(cleanCookie)) {
    return {
      connected: false,
      error: 'Paste a full YouTube Music Cookie containing SAPISID= or __Secure-3PAPISID=',
    };
  }
  const cleanVisitor = (input.visitorData || '').trim();

  expiredFlag = false;
  statusMessage = null;
  writeSession({
    cookie: cleanCookie,
    visitorData: cleanVisitor,
    dataSyncId: '',
    accountName: 'YouTube Music',
    accountAvatar: '',
    connectedAt: Date.now(),
  });
  emitChange();

  const synced = await syncYouTubeLibraryNow();
  if (expiredFlag) {
    return {
      connected: false,
      error: 'Cookie rejected by YouTube (401/403). Check and paste a fresh Cookie.',
    };
  }
  if (!synced) {
    return { connected: false, error: statusMessage || 'Could not verify cookie with YouTube Music' };
  }
  return { connected: true };
}

export async function disconnectYouTubeMusic(): Promise<void> {
  expiredFlag = false;
  syncingFlag = false;
  statusMessage = null;
  writeSession(null);
  writeLibCache(null);
  if (isYouTubeAuthPluginAvailable()) {
    try {
      await YouTubeAuth.logout();
    } catch {
      // ignore cleanup failures
    }
  }
  emitChange();
}

/**
 * Fire-and-forget 2-way like sync to YouTube Music.
 * Never blocks UI, never throws, and silently no-ops when disconnected, offline, or toggled off.
 */
export function syncLikeToYouTube(track: Track, liked: boolean): void {
  if (!isYouTubeConnected()) return;
  if (!readPrefs().twoWayLikeSync) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const videoId = track.videoId?.trim();
  if (!videoId || track.source === 'local') return;

  const endpoint = liked ? 'like/like' : 'like/removelike';
  void authenticatedInnerTubePost(endpoint, { target: { videoId } }, 8_000).catch(() => {
    // intentionally silent fire-and-forget
  });
}
