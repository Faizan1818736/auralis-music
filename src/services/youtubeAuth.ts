import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { Track } from '../types/music';
import type { BrowseCard } from './ytMusicBrowse';
import { dedupeTracks } from '../utils/dedupe';
import { decodeHtmlEntities, makeFallbackArtwork } from '../utils/format';
import { YouTubeAuth } from './nativePlugins';
import { registerAuthenticatedYtmBridge, searchYouTubeMusic } from './youtubeApi';

// Strictly device-local keys — NEVER synced to Firebase/Firestore, NEVER exported in JSON backups, NEVER logged.
const YT_SESSION_KEY = 'auralis_yt_auth_session_v1';
const YT_PREFS_KEY = 'auralis_yt_auth_prefs_v1';
const YT_LIB_CACHE_KEY = 'auralis_yt_auth_lib_cache_v1';

const YTM_ORIGIN = 'https://music.youtube.com';
const YTM_API_BASE = 'https://music.youtube.com/youtubei/v1/';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_LIKED_TRACKS = 2500;
const MAX_PLAYLIST_TRACKS = 2500;
const MAX_HISTORY_TRACKS = 200;
const MAX_LIKED_PAGES = 25;
const MAX_PLAYLIST_PAGES = 25;

interface StoredYouTubeSession {
  cookie: string;
  visitorData?: string;
  dataSyncId?: string;
  accountName?: string;
  accountHandle?: string;
  accountAvatar?: string;
  connectedAt: number;
  lastSyncedAt?: number;
}

interface StoredYouTubePrefs {
  twoWayLikeSync: boolean;
  syncHistoryToYouTube: boolean;
}

export interface YouTubeHomeShelf {
  id: string;
  title: string;
  tracks: Track[];
}

export interface YouTubeHomeChip {
  label: string;
  params: string;
}

export type YouTubeSpeedDialSource = 'yt_mobile' | 'fallback';

export interface YouTubeLibraryCache {
  likedTracks: Track[];
  likedContinuation?: string;
  playlists: BrowseCard[];
  historyTracks: Track[];
  homeTracks: Track[];
  homeShelves: YouTubeHomeShelf[];
  homeChips?: YouTubeHomeChip[];
  speedDialTracks?: Track[];
  speedDialPinnedIds?: string[];
  speedDialSource?: YouTubeSpeedDialSource;
  fetchedAt: number;
}

export interface YouTubeSyncDiagnostic {
  httpStatus: number | null;
  loggedIn: boolean | null;
  hasSapisid: boolean;
  note?: string;
}

export interface YouTubeHistoryStatus {
  text: string;
  state: 'idle' | 'ok' | 'verified' | 'skipped' | 'error';
  httpStatus?: number | null;
  videoId?: string;
  trackTitle?: string;
  updatedAt: number;
}

export interface YouTubeAuthSnapshot {
  isNative: boolean;
  pluginAvailable: boolean;
  connected: boolean;
  expired: boolean;
  syncing: boolean;
  statusMessage: string | null;
  accountName: string;
  accountHandle: string;
  accountAvatar: string;
  twoWayLikeSync: boolean;
  syncHistoryToYouTube: boolean;
  lastSyncedAt: number | null;
  lastDiag: YouTubeSyncDiagnostic | null;
  historyStatus: YouTubeHistoryStatus | null;
  speedDialSource: YouTubeSpeedDialSource | null;
  libraryRev: number;
}

type AuthListener = (snap: YouTubeAuthSnapshot) => void;
const listeners = new Set<AuthListener>();

let expiredFlag = false;
let syncingFlag = false;
let statusMessage: string | null = null;
let lastDiag: YouTubeSyncDiagnostic | null = null;
let historyStatus: YouTubeHistoryStatus | null = null;
let libraryRev = 0;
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
      return {
        twoWayLikeSync:
          typeof parsed.twoWayLikeSync === 'boolean' ? parsed.twoWayLikeSync : true,
        syncHistoryToYouTube:
          typeof parsed.syncHistoryToYouTube === 'boolean'
            ? parsed.syncHistoryToYouTube
            : true,
      };
    }
  } catch {
    // ignore
  }
  return { twoWayLikeSync: true, syncHistoryToYouTube: true };
}

function writePrefs(prefs: StoredYouTubePrefs): void {
  try {
    localStorage.setItem(YT_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

function normalizeLibCache(raw: Partial<YouTubeLibraryCache> | null): YouTubeLibraryCache | null {
  if (!raw || typeof raw !== 'object') return null;
  if (!Array.isArray(raw.likedTracks) && !Array.isArray(raw.playlists)) return null;
  return {
    likedTracks: Array.isArray(raw.likedTracks) ? raw.likedTracks : [],
    likedContinuation: typeof raw.likedContinuation === 'string' ? raw.likedContinuation : undefined,
    playlists: Array.isArray(raw.playlists) ? raw.playlists : [],
    historyTracks: Array.isArray(raw.historyTracks) ? raw.historyTracks : [],
    homeTracks: Array.isArray(raw.homeTracks) ? raw.homeTracks : [],
    homeShelves: Array.isArray(raw.homeShelves)
      ? raw.homeShelves.filter(
          (s): s is YouTubeHomeShelf =>
            Boolean(s && typeof s.title === 'string' && Array.isArray(s.tracks)),
        )
      : [],
    homeChips: Array.isArray(raw.homeChips)
      ? raw.homeChips.filter(
          (c): c is YouTubeHomeChip =>
            Boolean(c && typeof c.label === 'string' && typeof c.params === 'string'),
        )
      : [],
    speedDialTracks: Array.isArray(raw.speedDialTracks) ? raw.speedDialTracks : [],
    speedDialPinnedIds: Array.isArray(raw.speedDialPinnedIds) ? raw.speedDialPinnedIds : [],
    speedDialSource:
      raw.speedDialSource === 'yt_mobile' || raw.speedDialSource === 'fallback'
        ? raw.speedDialSource
        : undefined,
    fetchedAt: typeof raw.fetchedAt === 'number' ? raw.fetchedAt : Date.now(),
  };
}

function readLibCache(): YouTubeLibraryCache | null {
  if (memLibCache) return memLibCache;
  try {
    const raw = localStorage.getItem(YT_LIB_CACHE_KEY);
    if (!raw) return null;
    const parsed = normalizeLibCache(JSON.parse(raw) as Partial<YouTubeLibraryCache>);
    if (parsed) {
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
  libraryRev += 1;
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
    accountHandle: connected ? session?.accountHandle || '' : '',
    accountAvatar: connected ? session?.accountAvatar || '' : '',
    twoWayLikeSync: prefs.twoWayLikeSync,
    syncHistoryToYouTube: prefs.syncHistoryToYouTube,
    lastSyncedAt: connected && session?.lastSyncedAt ? session.lastSyncedAt : null,
    lastDiag,
    historyStatus: connected ? historyStatus : null,
    speedDialSource: connected ? readLibCache()?.speedDialSource || null : null,
    libraryRev,
  };
}

function setHistoryStatus(next: YouTubeHistoryStatus | null): void {
  historyStatus = next;
  emitChange();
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
  writePrefs({ ...readPrefs(), twoWayLikeSync: Boolean(enabled) });
  emitChange();
}

export function setSyncHistoryToYouTube(enabled: boolean): void {
  writePrefs({ ...readPrefs(), syncHistoryToYouTube: Boolean(enabled) });
  emitChange();
}

// ============================================================================
// SAPISIDHASH (1P / 3P) & Brand-Safe Authenticated WEB_REMIX Headers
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

/**
 * Only attach X-Goog-PageId when dataSyncId has TWO non-empty segments ("delegatedId||personalId").
 * Personal Google accounts have "<gaiaId>||" (empty 2nd segment) — sending X-Goog-PageId for
 * personal accounts breaks VLLM / playlists / account_menu and causes "0 liked • 0 playlists".
 */
function deriveBrandPageId(dataSyncId?: string): string {
  if (!dataSyncId || !dataSyncId.includes('||')) return '';
  const parts = dataSyncId.split('||').map((s) => s.trim());
  if (parts.length >= 2 && parts[0] && parts[1]) {
    return parts[0];
  }
  return '';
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

async function buildAuthorizationHeader(
  cookieStr: string,
  origin: string = YTM_ORIGIN,
): Promise<string> {
  const ts = Math.floor(Date.now() / 1000);
  const sapisid = extractCookieValue(cookieStr, 'SAPISID');
  const sapisid1p = extractCookieValue(cookieStr, '__Secure-1PAPISID');
  const sapisid3p = extractCookieValue(cookieStr, '__Secure-3PAPISID');

  const parts: string[] = [];
  const primary = sapisid || sapisid3p || sapisid1p;
  if (!primary) return '';

  const primaryHash = await sha1Hex(`${ts} ${primary} ${origin}`);
  parts.push(`SAPISIDHASH ${ts}_${primaryHash}`);

  if (sapisid1p) {
    const h1 = await sha1Hex(`${ts} ${sapisid1p} ${origin}`);
    parts.push(`SAPISID1PHASH ${ts}_${h1}`);
  }
  if (sapisid3p) {
    const h3 = await sha1Hex(`${ts} ${sapisid3p} ${origin}`);
    parts.push(`SAPISID3PHASH ${ts}_${h3}`);
  }
  return parts.join(' ');
}

interface PlayerClientProfile {
  origin: string;
  referer: string;
  clientName: 'WEB_REMIX' | 'TVHTML5' | 'WEB';
  clientNameHeader: string;
  clientVersion: string;
  endpointUrl: string;
}

async function buildAuthenticatedHeaders(
  session: StoredYouTubeSession,
  clientVersion: string,
  opts?: { origin?: string; referer?: string; clientNameHeader?: string },
): Promise<Record<string, string> | null> {
  const origin = opts?.origin || YTM_ORIGIN;
  const referer = opts?.referer || `${origin}/`;
  const authHeader = await buildAuthorizationHeader(session.cookie, origin);
  if (!authHeader) return null;

  const brandPageId = deriveBrandPageId(session.dataSyncId);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': DESKTOP_UA,
    'Accept-Language': 'en-IN,en;q=0.9',
    Origin: origin,
    Referer: referer,
    'X-Origin': origin,
    'X-Goog-AuthUser': '0',
    'X-YouTube-Client-Name': opts?.clientNameHeader || '67',
    'X-YouTube-Client-Version': clientVersion,
    Cookie: session.cookie,
    Authorization: authHeader,
  };
  if (brandPageId) {
    headers['X-Goog-PageId'] = brandPageId;
  }
  if (session.visitorData) {
    headers['X-Goog-Visitor-Id'] = session.visitorData;
  }
  return headers;
}

async function buildAuthenticatedStatsHeaders(
  session: StoredYouTubeSession,
  clientVersion: string,
  opts?: { origin?: string; referer?: string; clientNameHeader?: string },
): Promise<Record<string, string> | null> {
  const origin = opts?.origin || YTM_ORIGIN;
  const referer = opts?.referer || `${origin}/`;
  const authHeader = await buildAuthorizationHeader(session.cookie, origin);
  if (!authHeader) return null;

  const brandPageId = deriveBrandPageId(session.dataSyncId);
  const headers: Record<string, string> = {
    'User-Agent': DESKTOP_UA,
    'Accept-Language': 'en-IN,en;q=0.9',
    Origin: origin,
    Referer: referer,
    'X-Origin': origin,
    'X-Goog-AuthUser': '0',
    'X-YouTube-Client-Name': opts?.clientNameHeader || '67',
    'X-YouTube-Client-Version': clientVersion,
    Cookie: session.cookie,
    Authorization: authHeader,
  };
  if (brandPageId) {
    headers['X-Goog-PageId'] = brandPageId;
  }
  if (session.visitorData) {
    headers['X-Goog-Visitor-Id'] = session.visitorData;
  }
  return headers;
}

function markSessionExpired(): void {
  writeSession(null);
  writeLibCache(null);
  expiredFlag = true;
  syncingFlag = false;
  historyStatus = null;
  statusMessage = 'Session expired — reconnect';
  emitChange();
}

interface InnerTubeCallResult {
  status: number;
  data: Record<string, unknown> | null;
  loggedIn: boolean | null;
}

function extractLoggedInFlag(json: Record<string, unknown> | null): boolean | null {
  if (!json) return null;
  const trackingParams = (json.responseContext as { serviceTrackingParams?: Array<{ params?: Array<{ key?: string; value?: string }> }> } | undefined)
    ?.serviceTrackingParams;
  if (!Array.isArray(trackingParams)) return null;
  for (const service of trackingParams) {
    if (!Array.isArray(service?.params)) continue;
    for (const p of service.params) {
      if (p?.key === 'logged_in') {
        return p.value === '1' || p.value === 'true';
      }
    }
  }
  return null;
}

async function authenticatedInnerTubeCall(
  endpointPath: string,
  payload: Record<string, unknown>,
  timeoutMs = 15_000,
  extraQuery?: string,
): Promise<InnerTubeCallResult> {
  if (!isYouTubeAuthPluginAvailable()) {
    return { status: 0, data: null, loggedIn: null };
  }
  const session = readSession();
  if (!session?.cookie || expiredFlag) {
    return { status: 0, data: null, loggedIn: null };
  }

  const clientVersion = getDynamicClientVersion();
  const headers = await buildAuthenticatedHeaders(session, clientVersion);
  if (!headers) {
    markSessionExpired();
    return { status: 0, data: null, loggedIn: false };
  }

  const brandPageId = deriveBrandPageId(session.dataSyncId);
  const client: Record<string, unknown> = {
    clientName: 'WEB_REMIX',
    clientVersion,
    hl: 'en',
    gl: 'IN',
  };
  if (session.visitorData) {
    client.visitorData = session.visitorData;
  }

  const user: Record<string, unknown> = {
    lockedSafetyMode: false,
  };
  if (brandPageId) {
    user.onBehalfOfUser = brandPageId;
  }

  const body: Record<string, unknown> = {
    context: {
      client,
      user,
    },
    ...payload,
  };

  const qs = extraQuery ? `${extraQuery}&prettyPrint=false` : 'prettyPrint=false';

  try {
    const res = await YouTubeAuth.innerTubePost({
      url: `${YTM_API_BASE}${endpointPath}?${qs}`,
      body,
      headers,
      timeoutMs,
    });

    if (res.status === 401 || res.status === 403) {
      markSessionExpired();
      return { status: res.status, data: null, loggedIn: false };
    }
    if (res.status < 200 || res.status >= 300 || !res.data) {
      return { status: res.status, data: null, loggedIn: null };
    }

    const json = JSON.parse(res.data) as Record<string, unknown>;
    const errStatus = (json.error as { status?: string } | undefined)?.status;
    if (errStatus === 'UNAUTHENTICATED' || errStatus === 'PERMISSION_DENIED') {
      markSessionExpired();
      return { status: res.status, data: null, loggedIn: false };
    }
    return { status: res.status, data: json, loggedIn: extractLoggedInFlag(json) };
  } catch {
    return { status: 0, data: null, loggedIn: null };
  }
}

async function authenticatedInnerTubePost(
  endpointPath: string,
  payload: Record<string, unknown>,
  timeoutMs = 15_000,
  extraQuery?: string,
): Promise<Record<string, unknown> | null> {
  const res = await authenticatedInnerTubeCall(endpointPath, payload, timeoutMs, extraQuery);
  return res.data;
}

// ============================================================================
// Resilient Recursive InnerTube Parsers
// ============================================================================

function runsText(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const rec = obj as { runs?: Array<{ text?: string }>; simpleText?: string };
  if (typeof rec.simpleText === 'string') return decodeHtmlEntities(rec.simpleText).trim();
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
  const navVideoId = (node.navigationEndpoint as { watchEndpoint?: { videoId?: string } } | undefined)
    ?.watchEndpoint?.videoId;
  const videoId = (
    playlistItemData?.videoId ||
    overlayNav?.videoId ||
    firstRunVideoId ||
    navVideoId ||
    ''
  ).trim();
  if (!videoId || videoId.length < 6) return null;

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

function isExcludedPlaylistTile(title: string, browseId: string): boolean {
  const lowerTitle = title.trim().toLowerCase();
  if (
    !browseId ||
    browseId === 'VLLM' ||
    browseId === 'VLSE' ||
    browseId === 'SPcreate_playlist' ||
    browseId.startsWith('FEmusic_')
  ) {
    return true;
  }
  if (lowerTitle === 'new playlist' || lowerTitle === 'liked music' || lowerTitle === 'episodes for later') {
    return true;
  }
  return false;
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
  const title = runsText(node.title);
  if (!title || isExcludedPlaylistTile(title, browseId)) return null;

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

function parseResponsivePlaylistCard(node: Record<string, unknown>): BrowseCard | null {
  const nav = node.navigationEndpoint as
    | {
        browseEndpoint?: { browseId?: string };
        watchEndpoint?: { playlistId?: string };
      }
    | undefined;
  const rawId = nav?.browseEndpoint?.browseId || nav?.watchEndpoint?.playlistId || '';
  const browseId = normalizeBrowseId(rawId);
  if (!browseId) return null;

  const flexCols =
    (node.flexColumns as Array<{
      musicResponsiveListItemFlexColumnRenderer?: { text?: unknown };
    }>) || [];
  const title = runsText(flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
  if (!title || isExcludedPlaylistTile(title, browseId)) return null;
  if (!(browseId.startsWith('VL') || browseId.startsWith('PL') || browseId.startsWith('RD'))) {
    return null;
  }

  const subtitle =
    runsText(flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text) || 'YouTube Playlist';
  const artworkUrl = pickBestThumb(node.thumbnail) || makeFallbackArtwork(title, 0);
  return {
    id: `yt_pl_${browseId}`,
    browseId,
    kind: 'playlist',
    title,
    subtitle,
    artworkUrl,
  };
}

function extractAllContinuationTokens(data: Record<string, unknown>): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (t: unknown) => {
    if (typeof t === 'string') {
      const clean = t.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        tokens.push(clean);
      }
    }
  };
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    // 1. Modern ViewModel format: continuationItemViewModel.continuationCommand.innertubeCommand.continuationCommand.token
    if (obj.continuationItemViewModel && typeof obj.continuationItemViewModel === 'object') {
      const vm = obj.continuationItemViewModel as {
        continuationCommand?: {
          innertubeCommand?: { continuationCommand?: { token?: string } };
          continuationCommand?: { token?: string };
        };
      };
      push(vm.continuationCommand?.innertubeCommand?.continuationCommand?.token);
      push(vm.continuationCommand?.continuationCommand?.token);
    }
    // 2. Standard renderer format: continuationItemRenderer.continuationEndpoint.continuationCommand.token
    if (obj.continuationItemRenderer && typeof obj.continuationItemRenderer === 'object') {
      const cir = obj.continuationItemRenderer as {
        continuationEndpoint?: { continuationCommand?: { token?: string } };
      };
      push(cir.continuationEndpoint?.continuationCommand?.token);
    }
    // 3. Legacy format: continuations[].nextContinuationData.continuation
    if (Array.isArray(obj.continuations)) {
      for (const entry of obj.continuations) {
        const next = (entry as { nextContinuationData?: { continuation?: string } } | undefined)
          ?.nextContinuationData;
        push(next?.continuation);
      }
    }
    if (obj.nextContinuationData && typeof obj.nextContinuationData === 'object') {
      push((obj.nextContinuationData as { continuation?: string }).continuation);
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
  return tokens;
}

function extractContinuationToken(
  data: Record<string, unknown>,
  visited?: Set<string>,
): string | undefined {
  const all = extractAllContinuationTokens(data);
  if (!visited) return all[0];
  return all.find((t) => !visited.has(t));
}

function parsePlaylistVideoRendererToTrack(
  node: Record<string, unknown>,
  fallbackAlbum: string,
  index: number,
): { track: Track; dedupeKey: string } | null {
  const videoId = typeof node.videoId === 'string' ? node.videoId.trim() : '';
  if (!videoId || videoId.length < 6) return null;
  const title = runsText(node.title);
  if (!title) return null;
  const artist =
    runsText(node.shortBylineText).replace(/\s*-\s*Topic$/i, '') || 'YouTube Music';
  const lenSec =
    Number(node.lengthSeconds) || parseDurationText(runsText(node.lengthText));
  const artworkUrl = pickBestThumb(node.thumbnail) || makeFallbackArtwork(title, index);
  const setVideoId = typeof node.setVideoId === 'string' ? node.setVideoId.trim() : '';
  return {
    dedupeKey: setVideoId || videoId,
    track: {
      id: `yt_${videoId}`,
      source: 'youtube',
      videoId,
      title,
      artist,
      album: fallbackAlbum,
      durationSec: Number.isFinite(lenSec) ? lenSec : 0,
      artworkUrl,
      originalArtworkUrl: artworkUrl,
      streamUrl: '',
      qualityLabel: 'YT',
      sourceDetail: 'YouTube Music',
    },
  };
}

function parseLockupViewModelToTrack(
  node: Record<string, unknown>,
  fallbackAlbum: string,
  index: number,
): { track: Track; dedupeKey: string } | null {
  const rawContentId = typeof node.contentId === 'string' ? node.contentId.trim() : '';
  const navVideoId = (
    node.rendererContext as {
      commandContext?: { onTap?: { innertubeCommand?: { watchEndpoint?: { videoId?: string } } } };
    }
  )?.commandContext?.onTap?.innertubeCommand?.watchEndpoint?.videoId;
  const videoId = (navVideoId || (YT_VIDEO_ID_RE.test(rawContentId) ? rawContentId : '')).trim();
  if (!videoId || !YT_VIDEO_ID_RE.test(videoId)) return null;

  const metaVm = (node.metadata as { lockupMetadataViewModel?: Record<string, unknown> } | undefined)
    ?.lockupMetadataViewModel;
  const titleObj = metaVm?.title as { content?: string } | undefined;
  const title = decodeHtmlEntities(titleObj?.content || '').trim();
  if (!title) return null;

  let artist = 'YouTube Music';
  const rows = (
    metaVm?.metadata as {
      contentMetadataViewModel?: {
        metadataRows?: Array<{ metadataParts?: Array<{ text?: { content?: string } }> }>;
      };
    }
  )?.contentMetadataViewModel?.metadataRows;
  if (Array.isArray(rows) && rows[0]?.metadataParts?.[0]?.text?.content) {
    artist = decodeHtmlEntities(rows[0].metadataParts[0].text.content)
      .replace(/\s*-\s*Topic$/i, '')
      .trim();
  }

  const thumbVm = (
    node.contentImage as {
      collectionThumbnailViewModel?: {
        primaryThumbnail?: { thumbnailViewModel?: { image?: { sources?: Array<{ url?: string; width?: number }> } } };
      };
      thumbnailViewModel?: { image?: { sources?: Array<{ url?: string; width?: number }> } };
    }
  );
  const sources =
    thumbVm?.thumbnailViewModel?.image?.sources ||
    thumbVm?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel?.image?.sources ||
    [];
  const bestSrc = [...sources].sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url || '';
  const artworkUrl = upgradeThumbUrl(bestSrc) || makeFallbackArtwork(title, index);

  return {
    dedupeKey: videoId,
    track: {
      id: `yt_${videoId}`,
      source: 'youtube',
      videoId,
      title,
      artist,
      album: fallbackAlbum,
      durationSec: 0,
      artworkUrl,
      originalArtworkUrl: artworkUrl,
      streamUrl: '',
      qualityLabel: 'YT',
      sourceDetail: 'YouTube Music',
    },
  };
}

function parseTwoRowItemToTrack(
  node: Record<string, unknown>,
  fallbackAlbum: string,
  index: number,
): { track: Track; dedupeKey: string } | null {
  const nav = node.navigationEndpoint as
    | { watchEndpoint?: { videoId?: string } }
    | undefined;
  const videoId = (nav?.watchEndpoint?.videoId || '').trim();
  if (!videoId || !YT_VIDEO_ID_RE.test(videoId)) return null;
  const title = runsText(node.title);
  if (!title) return null;
  const sub = runsText(node.subtitle);
  const artist =
    sub
      .split(/\s*[•·]\s*/)
      .map((s) => s.trim())
      .find((s) => s && !/^(song|video|single|album|ep)$/i.test(s) && !/views|plays/i.test(s))
      ?.replace(/\s*-\s*Topic$/i, '') || 'YouTube Music';
  const artworkUrl = pickBestThumb(node.thumbnailRenderer) || makeFallbackArtwork(title, index);
  return {
    dedupeKey: videoId,
    track: {
      id: `yt_${videoId}`,
      source: 'youtube',
      videoId,
      title,
      artist,
      album: fallbackAlbum,
      durationSec: 0,
      artworkUrl,
      originalArtworkUrl: artworkUrl,
      streamUrl: '',
      qualityLabel: 'YT',
      sourceDetail: 'YouTube Music',
    },
  };
}

function collectTracksFromResponse(
  data: Record<string, unknown>,
  fallbackAlbum: string,
  opts?: { preserveSetDuplicates?: boolean },
): Track[] {
  const tracks: Track[] = [];
  const seen = new Set<string>();
  const push = (item: { track: Track; dedupeKey: string } | null) => {
    if (!item) return;
    if (seen.has(item.dedupeKey)) return;
    seen.add(item.dedupeKey);
    tracks.push(item.track);
  };
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.musicResponsiveListItemRenderer && typeof obj.musicResponsiveListItemRenderer === 'object') {
      const r = obj.musicResponsiveListItemRenderer as Record<string, unknown>;
      const t = parseResponsiveItemToTrack(r, fallbackAlbum, tracks.length);
      if (t) {
        const setVideoId =
          typeof (r.playlistItemData as { playlistSetVideoId?: string } | undefined)?.playlistSetVideoId === 'string'
            ? ((r.playlistItemData as { playlistSetVideoId?: string }).playlistSetVideoId || '').trim()
            : '';
        push({ track: t, dedupeKey: setVideoId || t.videoId || t.id });
      }
      return;
    }
    if (obj.playlistVideoRenderer && typeof obj.playlistVideoRenderer === 'object') {
      push(
        parsePlaylistVideoRendererToTrack(
          obj.playlistVideoRenderer as Record<string, unknown>,
          fallbackAlbum,
          tracks.length,
        ),
      );
      return;
    }
    if (obj.lockupViewModel && typeof obj.lockupViewModel === 'object') {
      push(
        parseLockupViewModelToTrack(
          obj.lockupViewModel as Record<string, unknown>,
          fallbackAlbum,
          tracks.length,
        ),
      );
      return;
    }
    if (obj.musicTwoRowItemRenderer && typeof obj.musicTwoRowItemRenderer === 'object') {
      push(
        parseTwoRowItemToTrack(
          obj.musicTwoRowItemRenderer as Record<string, unknown>,
          fallbackAlbum,
          tracks.length,
        ),
      );
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
  return opts?.preserveSetDuplicates ? tracks : dedupeTracks(tracks);
}

function collectPlaylistsFromResponse(data: Record<string, unknown>): BrowseCard[] {
  const cards: BrowseCard[] = [];
  const seen = new Set<string>();
  const pushCard = (c: BrowseCard | null) => {
    if (c && !seen.has(c.browseId)) {
      seen.add(c.browseId);
      cards.push(c);
    }
  };
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.musicTwoRowItemRenderer && typeof obj.musicTwoRowItemRenderer === 'object') {
      pushCard(parseTwoRowPlaylistCard(obj.musicTwoRowItemRenderer as Record<string, unknown>));
      return;
    }
    if (obj.musicResponsiveListItemRenderer && typeof obj.musicResponsiveListItemRenderer === 'object') {
      pushCard(
        parseResponsivePlaylistCard(obj.musicResponsiveListItemRenderer as Record<string, unknown>),
      );
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
  return cards;
}

function collectHomeChipsFromResponse(data: Record<string, unknown>): YouTubeHomeChip[] {
  const chips: YouTubeHomeChip[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.chipCloudChipRenderer && typeof obj.chipCloudChipRenderer === 'object') {
      const chip = obj.chipCloudChipRenderer as {
        text?: unknown;
        navigationEndpoint?: { browseEndpoint?: { browseId?: string; params?: string } };
      };
      const label = runsText(chip.text);
      const params = chip.navigationEndpoint?.browseEndpoint?.params?.trim() || '';
      if (label && params && !seen.has(params)) {
        seen.add(params);
        chips.push({ label, params });
      }
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
  return chips;
}

function collectHomeShelvesFromResponse(data: Record<string, unknown>): {
  tracks: Track[];
  shelves: YouTubeHomeShelf[];
  chips: YouTubeHomeChip[];
} {
  const shelves: YouTubeHomeShelf[] = [];
  const allTracks: Track[] = [];
  const seenShelfTitles = new Set<string>();

  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.musicCarouselShelfRenderer && typeof obj.musicCarouselShelfRenderer === 'object') {
      const shelf = obj.musicCarouselShelfRenderer as {
        header?: { musicCarouselShelfBasicHeaderRenderer?: { title?: unknown } };
        contents?: unknown[];
      };
      const title = runsText(shelf.header?.musicCarouselShelfBasicHeaderRenderer?.title);
      const tracks = collectTracksFromResponse(
        { contents: shelf.contents || [] },
        title || 'YouTube Music',
      );
      if (tracks.length > 0) {
        allTracks.push(...tracks);
        const key = (title || 'picks').toLowerCase();
        if (title && !seenShelfTitles.has(key)) {
          seenShelfTitles.add(key);
          shelves.push({
            id: `yt-home-${key.replace(/[^a-z0-9]+/g, '-')}`,
            title,
            tracks,
          });
        }
      }
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);

  const uniqueTracks =
    allTracks.length > 0 ? dedupeTracks(allTracks) : collectTracksFromResponse(data, 'YouTube Music');
  const chips = collectHomeChipsFromResponse(data);
  return { tracks: uniqueTracks, shelves, chips };
}

// ============================================================================
// Public Opt-In YouTube Music Account API
// ============================================================================

export async function fetchYouTubeAccountProfile(): Promise<{
  accountName: string;
  accountHandle: string;
  accountAvatar: string;
  httpStatus: number;
  loggedIn: boolean | null;
} | null> {
  const res = await authenticatedInnerTubeCall('account/account_menu', {});
  if (!res.data) {
    return {
      accountName: readSession()?.accountName || 'YouTube Music',
      accountHandle: readSession()?.accountHandle || '',
      accountAvatar: readSession()?.accountAvatar || '',
      httpStatus: res.status,
      loggedIn: res.loggedIn,
    };
  }

  let accountName = '';
  let accountHandle = '';
  let accountAvatar = '';

  const walk = (node: unknown) => {
    if (accountName && accountAvatar && accountHandle) return;
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.activeAccountHeaderRenderer && typeof obj.activeAccountHeaderRenderer === 'object') {
      const hdr = obj.activeAccountHeaderRenderer as Record<string, unknown>;
      if (!accountName) accountName = runsText(hdr.accountName);
      if (!accountHandle) {
        accountHandle = runsText(hdr.channelHandle) || runsText(hdr.email);
      }
      if (!accountAvatar) accountAvatar = pickBestThumb(hdr.accountPhoto);
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(res.data);

  const session = readSession();
  if (session && (accountName || accountHandle || accountAvatar)) {
    writeSession({
      ...session,
      accountName: accountName || session.accountName || 'YouTube Music',
      accountHandle: accountHandle || session.accountHandle || '',
      accountAvatar: accountAvatar || session.accountAvatar || '',
    });
    emitChange();
  }

  return {
    accountName: accountName || session?.accountName || 'YouTube Music',
    accountHandle: accountHandle || session?.accountHandle || '',
    accountAvatar: accountAvatar || session?.accountAvatar || '',
    httpStatus: res.status,
    loggedIn: res.loggedIn,
  };
}

export interface YouTubePlaylistLoadResult {
  tracks: Track[];
  pagesLoaded: number;
  diagNote?: string;
  hasUnavailableHint?: boolean;
}

interface ExtractedTrackEntry {
  track: Track;
  dedupeKey: string;
}

function extractTracksFromItemsArray(
  items: unknown[],
  fallbackAlbum: string,
  startIndex: number,
): ExtractedTrackEntry[] {
  const out: ExtractedTrackEntry[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    if (obj.musicResponsiveListItemRenderer && typeof obj.musicResponsiveListItemRenderer === 'object') {
      const r = obj.musicResponsiveListItemRenderer as Record<string, unknown>;
      const t = parseResponsiveItemToTrack(r, fallbackAlbum, startIndex + out.length);
      if (t) {
        const setVideoId =
          typeof (r.playlistItemData as { playlistSetVideoId?: string } | undefined)?.playlistSetVideoId === 'string'
            ? ((r.playlistItemData as { playlistSetVideoId?: string }).playlistSetVideoId || '').trim()
            : '';
        out.push({ track: t, dedupeKey: setVideoId || t.videoId || t.id });
      }
      continue;
    }
    if (obj.playlistVideoRenderer && typeof obj.playlistVideoRenderer === 'object') {
      const item = parsePlaylistVideoRendererToTrack(
        obj.playlistVideoRenderer as Record<string, unknown>,
        fallbackAlbum,
        startIndex + out.length,
      );
      if (item) out.push(item);
      continue;
    }
    if (obj.lockupViewModel && typeof obj.lockupViewModel === 'object') {
      const item = parseLockupViewModelToTrack(
        obj.lockupViewModel as Record<string, unknown>,
        fallbackAlbum,
        startIndex + out.length,
      );
      if (item) out.push(item);
      continue;
    }
    if (obj.musicTwoRowItemRenderer && typeof obj.musicTwoRowItemRenderer === 'object') {
      const item = parseTwoRowItemToTrack(
        obj.musicTwoRowItemRenderer as Record<string, unknown>,
        fallbackAlbum,
        startIndex + out.length,
      );
      if (item) out.push(item);
    }
  }
  return out;
}

function extractTokensFromNodes(nodes: unknown[], visited?: Set<string>): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (t: unknown) => {
    if (typeof t !== 'string') return;
    const clean = t.trim();
    if (!clean || seen.has(clean) || visited?.has(clean)) return;
    seen.add(clean);
    tokens.push(clean);
  };
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const obj = node as Record<string, unknown>;
    // 1. Standard renderer format
    if (obj.continuationItemRenderer && typeof obj.continuationItemRenderer === 'object') {
      const cir = obj.continuationItemRenderer as {
        continuationEndpoint?: { continuationCommand?: { token?: string } };
      };
      push(cir.continuationEndpoint?.continuationCommand?.token);
    }
    // 2. Modern ViewModel format
    if (obj.continuationItemViewModel && typeof obj.continuationItemViewModel === 'object') {
      const vm = obj.continuationItemViewModel as {
        continuationCommand?: {
          innertubeCommand?: { continuationCommand?: { token?: string } };
          continuationCommand?: { token?: string };
        };
      };
      push(vm.continuationCommand?.innertubeCommand?.continuationCommand?.token);
      push(vm.continuationCommand?.continuationCommand?.token);
    }
    // 3. Legacy continuations[].nextContinuationData.continuation
    if (obj.nextContinuationData && typeof obj.nextContinuationData === 'object') {
      push((obj.nextContinuationData as { continuation?: string }).continuation);
    }
    if (Array.isArray(obj.continuations)) {
      for (const c of obj.continuations) {
        push((c as { nextContinuationData?: { continuation?: string } } | undefined)?.nextContinuationData?.continuation);
      }
    }
  }
  return tokens;
}

function hasUnavailableMessageNotice(items: unknown[]): boolean {
  for (const node of items) {
    if (!node || typeof node !== 'object') continue;
    const obj = node as Record<string, unknown>;
    if (obj.messageRenderer && typeof obj.messageRenderer === 'object') {
      const txt = JSON.stringify(obj.messageRenderer);
      if (/unavailable|hidden|deleted|private/i.test(txt)) return true;
    }
  }
  return false;
}

function findPrimaryPlaylistShelf(data: Record<string, unknown>): {
  contents: unknown[];
  continuations: unknown[];
} | null {
  let found: { contents: unknown[]; continuations: unknown[] } | null = null;
  const walk = (node: unknown) => {
    if (found || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    for (const key of ['musicPlaylistShelfRenderer', 'playlistVideoListRenderer']) {
      const shelf = obj[key] as { contents?: unknown[]; continuations?: unknown[] } | undefined;
      if (shelf && typeof shelf === 'object' && Array.isArray(shelf.contents)) {
        found = {
          contents: shelf.contents,
          continuations: Array.isArray(shelf.continuations) ? shelf.continuations : [],
        };
        return;
      }
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);
  return found;
}

function extractScopedPlaylistPage(
  data: Record<string, unknown>,
  fallbackAlbum: string,
  isContinuationPage: boolean,
  visitedTokens: Set<string>,
  startIndex: number,
): {
  entries: ExtractedTrackEntry[];
  nextToken?: string;
  foundShelf: boolean;
  hasUnavailableHint: boolean;
} {
  if (!isContinuationPage) {
    const shelf = findPrimaryPlaylistShelf(data);
    if (shelf) {
      const entries = extractTracksFromItemsArray(shelf.contents, fallbackAlbum, startIndex);
      // Scan ALL shelf contents (NOT just last element — YT appends messageRenderer after continuationItem)
      const tokens = extractTokensFromNodes(
        [...shelf.contents, ...shelf.continuations],
        visitedTokens,
      );
      return {
        entries,
        nextToken: tokens[0],
        foundShelf: true,
        hasUnavailableHint: hasUnavailableMessageNotice(shelf.contents),
      };
    }
  }

  // Continuation page (or page 1 fallback when wrapped in onResponseReceivedActions / continuationContents)
  const itemArrays: unknown[][] = [];
  const contArrays: unknown[][] = [];

  const actions = data.onResponseReceivedActions;
  if (Array.isArray(actions)) {
    for (const action of actions) {
      const a = action as {
        appendContinuationItemsAction?: { continuationItems?: unknown[] };
        reloadContinuationItemsCommand?: { continuationItems?: unknown[] };
      };
      if (Array.isArray(a?.appendContinuationItemsAction?.continuationItems)) {
        itemArrays.push(a.appendContinuationItemsAction.continuationItems);
      }
      if (Array.isArray(a?.reloadContinuationItemsCommand?.continuationItems)) {
        itemArrays.push(a.reloadContinuationItemsCommand.continuationItems);
      }
    }
  }

  const cc = data.continuationContents as
    | {
        musicPlaylistShelfContinuation?: { contents?: unknown[]; continuations?: unknown[] };
        playlistVideoListContinuation?: { contents?: unknown[]; continuations?: unknown[] };
      }
    | undefined;
  if (Array.isArray(cc?.musicPlaylistShelfContinuation?.contents)) {
    itemArrays.push(cc.musicPlaylistShelfContinuation.contents);
  }
  if (Array.isArray(cc?.musicPlaylistShelfContinuation?.continuations)) {
    contArrays.push(cc.musicPlaylistShelfContinuation.continuations);
  }
  if (Array.isArray(cc?.playlistVideoListContinuation?.contents)) {
    itemArrays.push(cc.playlistVideoListContinuation.contents);
  }
  if (Array.isArray(cc?.playlistVideoListContinuation?.continuations)) {
    contArrays.push(cc.playlistVideoListContinuation.continuations);
  }

  if (itemArrays.length === 0 && contArrays.length === 0) {
    const fallbackShelf = findPrimaryPlaylistShelf(data);
    if (fallbackShelf) {
      itemArrays.push(fallbackShelf.contents);
      contArrays.push(fallbackShelf.continuations);
    }
  }

  const flatItems = itemArrays.flat();
  const flatConts = contArrays.flat();
  const entries = extractTracksFromItemsArray(flatItems, fallbackAlbum, startIndex);
  const tokens = extractTokensFromNodes([...flatItems, ...flatConts], visitedTokens);

  return {
    entries,
    nextToken: tokens[0],
    foundShelf: itemArrays.length > 0,
    hasUnavailableHint: hasUnavailableMessageNotice(flatItems),
  };
}

async function fetchPlaylistContinuationPage(
  token: string,
  timeoutMs = 15_000,
): Promise<{ data: Record<string, unknown> | null; usedFallbackQuery: boolean }> {
  const bodyData = await authenticatedInnerTubePost('browse', { continuation: token }, timeoutMs);
  if (bodyData) {
    const probe = extractScopedPlaylistPage(bodyData, 'YouTube Playlist', true, new Set([token]), 0);
    if (probe.entries.length > 0 || probe.nextToken) {
      return { data: bodyData, usedFallbackQuery: false };
    }
  }
  // Fallback once to ctoken query-param format with { context } only
  const enc = encodeURIComponent(token);
  const queryData = await authenticatedInnerTubePost(
    'browse',
    {},
    timeoutMs,
    `ctoken=${enc}&continuation=${enc}&type=next`,
  );
  return { data: queryData, usedFallbackQuery: true };
}

export async function fetchYouTubeLikedSongs(options?: {
  continuation?: string;
  fetchAllPages?: boolean;
}): Promise<{
  tracks: Track[];
  continuation?: string;
  httpStatus: number;
  loggedIn: boolean | null;
}> {
  const isCont = Boolean(options?.continuation);
  const firstRes = isCont
    ? await authenticatedInnerTubeCall('browse', { continuation: options!.continuation })
    : await authenticatedInnerTubeCall('browse', { browseId: 'VLLM' });
  if (!firstRes.data) {
    return { tracks: [], httpStatus: firstRes.status, loggedIn: firstRes.loggedIn };
  }

  const visitedTokens = new Set<string>();
  if (options?.continuation) visitedTokens.add(options.continuation);

  const seenKeys = new Set<string>();
  const tracks: Track[] = [];
  const appendEntries = (entries: ExtractedTrackEntry[]): number => {
    let added = 0;
    for (const e of entries) {
      if (seenKeys.has(e.dedupeKey)) continue;
      seenKeys.add(e.dedupeKey);
      tracks.push(e.track);
      added += 1;
    }
    return added;
  };

  const page1 = extractScopedPlaylistPage(firstRes.data, 'YT Liked Music', isCont, visitedTokens, 0);
  appendEntries(page1.entries);
  let nextToken = page1.nextToken;

  if (options?.fetchAllPages && nextToken) {
    let page = 1;
    while (nextToken && page < MAX_LIKED_PAGES && tracks.length < MAX_LIKED_TRACKS) {
      const tokenToFetch = nextToken;
      visitedTokens.add(tokenToFetch);
      page += 1;
      const { data: more } = await fetchPlaylistContinuationPage(tokenToFetch, 15_000);
      if (!more) break;
      const parsed = extractScopedPlaylistPage(
        more,
        'YT Liked Music',
        true,
        visitedTokens,
        tracks.length,
      );
      const added = appendEntries(parsed.entries);
      if (added === 0 && !parsed.nextToken) break;
      nextToken = parsed.nextToken;
    }
  }

  return {
    tracks: tracks.slice(0, MAX_LIKED_TRACKS),
    continuation: nextToken,
    httpStatus: firstRes.status,
    loggedIn: firstRes.loggedIn,
  };
}

export async function fetchYouTubeUserPlaylists(): Promise<{
  playlists: BrowseCard[];
  httpStatus: number;
  loggedIn: boolean | null;
}> {
  const likedRes = await authenticatedInnerTubeCall('browse', {
    browseId: 'FEmusic_liked_playlists',
  });
  const liked = likedRes.data ? collectPlaylistsFromResponse(likedRes.data) : [];

  const ownedRes = await authenticatedInnerTubeCall('browse', {
    browseId: 'FEmusic_library_privately_owned_playlists',
  });
  const owned = ownedRes.data ? collectPlaylistsFromResponse(ownedRes.data) : [];

  const merged: BrowseCard[] = [];
  const seen = new Set<string>();
  for (const card of [...liked, ...owned]) {
    if (!seen.has(card.browseId)) {
      seen.add(card.browseId);
      merged.push(card);
    }
  }
  return {
    playlists: merged,
    httpStatus: likedRes.status || ownedRes.status,
    loggedIn: likedRes.loggedIn ?? ownedRes.loggedIn,
  };
}

export async function fetchYouTubeHistoryTracks(): Promise<Track[]> {
  const data = await authenticatedInnerTubePost('browse', { browseId: 'FEmusic_history' }, 12_000);
  if (!data) return [];
  return collectTracksFromResponse(data, 'YouTube History').slice(0, MAX_HISTORY_TRACKS);
}

export async function fetchAuthenticatedHomeBundle(): Promise<{
  tracks: Track[];
  shelves: YouTubeHomeShelf[];
  chips: YouTubeHomeChip[];
}> {
  if (!isYouTubeConnected()) return { tracks: [], shelves: [], chips: [] };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { tracks: [], shelves: [], chips: [] };
  }
  const data = await authenticatedInnerTubePost('browse', { browseId: 'FEmusic_home' }, 12_000);
  if (!data) return { tracks: [], shelves: [], chips: [] };
  return collectHomeShelvesFromResponse(data);
}

export async function fetchAuthenticatedHomeChipShelves(
  params: string,
): Promise<YouTubeHomeShelf[]> {
  if (!isYouTubeConnected() || !params.trim()) return [];
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return [];
  const data = await authenticatedInnerTubePost(
    'browse',
    { browseId: 'FEmusic_home', params: params.trim() },
    12_000,
  );
  if (!data) return [];
  return collectHomeShelvesFromResponse(data).shelves;
}

export async function fetchAuthenticatedHomePicks(): Promise<Track[]> {
  const bundle = await fetchAuthenticatedHomeBundle();
  return bundle.tracks;
}

/**
 * Probes authenticated FEmusic_home with ANDROID_MUSIC context (clientName 21) to check
 * if YouTube returns the native mobile "Speed dial" shelf and pinned item markers.
 * Falls back cleanly to WEB_REMIX Listen Again / Quick Picks if rejected or omitted.
 */
export async function probeAndroidMusicSpeedDial(): Promise<{
  source: YouTubeSpeedDialSource;
  tracks: Track[];
  pinnedIds: string[];
}> {
  if (!isYouTubeConnected() || !isYouTubeAuthPluginAvailable()) {
    return { source: 'fallback', tracks: [], pinnedIds: [] };
  }
  const session = readSession();
  if (!session?.cookie || expiredFlag) {
    return { source: 'fallback', tracks: [], pinnedIds: [] };
  }
  const authHeader = await buildAuthorizationHeader(session.cookie, YTM_ORIGIN);
  if (!authHeader) return { source: 'fallback', tracks: [], pinnedIds: [] };

  const brandPageId = deriveBrandPageId(session.dataSyncId);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'com.google.android.apps.youtube.music/7.21.50 (Linux; U; Android 14) gzip',
    'Accept-Language': 'en-IN,en;q=0.9',
    Origin: YTM_ORIGIN,
    Referer: `${YTM_ORIGIN}/`,
    'X-Origin': YTM_ORIGIN,
    'X-Goog-AuthUser': '0',
    'X-YouTube-Client-Name': '21',
    'X-YouTube-Client-Version': '7.21.50',
    Cookie: session.cookie,
    Authorization: authHeader,
  };
  if (brandPageId) headers['X-Goog-PageId'] = brandPageId;
  if (session.visitorData) headers['X-Goog-Visitor-Id'] = session.visitorData;

  const client: Record<string, unknown> = {
    clientName: 'ANDROID_MUSIC',
    clientVersion: '7.21.50',
    androidSdkVersion: 34,
    hl: 'en',
    gl: 'IN',
  };
  if (session.visitorData) client.visitorData = session.visitorData;
  const user: Record<string, unknown> = { lockedSafetyMode: false };
  if (brandPageId) user.onBehalfOfUser = brandPageId;

  try {
    const res = await YouTubeAuth.innerTubePost({
      url: 'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false',
      body: {
        context: { client, user },
        browseId: 'FEmusic_home',
      },
      headers,
      timeoutMs: 6_000,
    });
    if (res.status < 200 || res.status >= 300 || !res.data) {
      return { source: 'fallback', tracks: [], pinnedIds: [] };
    }
    const json = JSON.parse(res.data) as Record<string, unknown>;
    let foundShelf: unknown = null;
    const findSpeedDial = (node: unknown) => {
      if (foundShelf || !node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const c of node) findSpeedDial(c);
        return;
      }
      const obj = node as Record<string, unknown>;
      for (const shelfKey of ['musicCarouselShelfRenderer', 'gridRenderer', 'shelfRenderer']) {
        const shelf = obj[shelfKey] as Record<string, unknown> | undefined;
        if (!shelf || typeof shelf !== 'object') continue;
        const hdrTitle =
          runsText((shelf.header as { musicCarouselShelfBasicHeaderRenderer?: { title?: unknown } } | undefined)?.musicCarouselShelfBasicHeaderRenderer?.title) ||
          runsText((shelf.header as { gridHeaderRenderer?: { title?: unknown } } | undefined)?.gridHeaderRenderer?.title) ||
          runsText(shelf.title);
        if (/speed\s*dial/i.test(hdrTitle)) {
          foundShelf = shelf;
          return;
        }
      }
      for (const val of Object.values(obj)) {
        if (val && typeof val === 'object') findSpeedDial(val);
      }
    };
    findSpeedDial(json);
    if (!foundShelf) {
      return { source: 'fallback', tracks: [], pinnedIds: [] };
    }

    const tracks = collectTracksFromResponse(foundShelf as Record<string, unknown>, 'Speed dial');
    if (tracks.length === 0) {
      return { source: 'fallback', tracks: [], pinnedIds: [] };
    }

    const pinnedIds: string[] = [];
    const scanPins = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const c of node) scanPins(c);
        return;
      }
      const obj = node as Record<string, unknown>;
      const str = JSON.stringify(obj.badges || obj.menu || '');
      const vid =
        (obj.playlistItemData as { videoId?: string } | undefined)?.videoId ||
        (obj.navigationEndpoint as { watchEndpoint?: { videoId?: string } } | undefined)?.watchEndpoint?.videoId;
      if (vid && /PIN|KEEP_PIN|UNPIN/i.test(str)) {
        pinnedIds.push(`yt_${vid}`);
      }
      for (const val of Object.values(obj)) {
        if (val && typeof val === 'object') scanPins(val);
      }
    };
    scanPins(foundShelf);

    return {
      source: 'yt_mobile',
      tracks,
      pinnedIds: Array.from(new Set(pinnedIds)),
    };
  } catch {
    return { source: 'fallback', tracks: [], pinnedIds: [] };
  }
}

export async function fetchYouTubePlaylistTracksDetailed(
  browseId: string,
): Promise<YouTubePlaylistLoadResult> {
  const normalized = normalizeBrowseId(browseId);
  if (!normalized) return { tracks: [], pagesLoaded: 0, diagNote: 'invalid browseId' };
  const firstData = await authenticatedInnerTubePost('browse', { browseId: normalized }, 15_000);
  if (!firstData) return { tracks: [], pagesLoaded: 0, diagNote: 'p1: empty response' };

  const visitedTokens = new Set<string>();
  const seenKeys = new Set<string>();
  const tracks: Track[] = [];
  const appendEntries = (entries: ExtractedTrackEntry[]): number => {
    let added = 0;
    for (const e of entries) {
      if (seenKeys.has(e.dedupeKey)) continue;
      seenKeys.add(e.dedupeKey);
      tracks.push(e.track);
      added += 1;
    }
    return added;
  };

  const page1 = extractScopedPlaylistPage(firstData, 'YouTube Playlist', false, visitedTokens, 0);
  appendEntries(page1.entries);
  let nextToken = page1.nextToken;
  let pagesLoaded = 1;
  let hasUnavailableHint = page1.hasUnavailableHint;
  let diagNote: string | undefined;

  if (!page1.foundShelf) {
    diagNote = 'p1: no playlist shelf found';
  } else if (!nextToken) {
    diagNote = hasUnavailableHint ? 'unavailable tracks hidden by YT' : 'p1: no shelf token';
  }

  while (nextToken && pagesLoaded < MAX_PLAYLIST_PAGES && tracks.length < MAX_PLAYLIST_TRACKS) {
    const tokenToFetch = nextToken;
    visitedTokens.add(tokenToFetch);
    pagesLoaded += 1;
    const { data: more } = await fetchPlaylistContinuationPage(tokenToFetch, 15_000);
    if (!more) {
      diagNote = `p${pagesLoaded}: continuation request failed`;
      break;
    }
    const parsed = extractScopedPlaylistPage(
      more,
      'YouTube Playlist',
      true,
      visitedTokens,
      tracks.length,
    );
    if (parsed.hasUnavailableHint) hasUnavailableHint = true;
    const added = appendEntries(parsed.entries);
    if (added === 0 && !parsed.nextToken) {
      diagNote = hasUnavailableHint
        ? 'unavailable tracks hidden by YT'
        : `p${pagesLoaded}: empty continuation`;
      break;
    }
    if (!parsed.nextToken) {
      diagNote = hasUnavailableHint
        ? 'unavailable tracks hidden by YT'
        : undefined;
    }
    nextToken = parsed.nextToken;
  }

  return {
    tracks: tracks.slice(0, MAX_PLAYLIST_TRACKS),
    pagesLoaded,
    diagNote,
    hasUnavailableHint,
  };
}

export async function fetchYouTubePlaylistTracks(browseId: string): Promise<Track[]> {
  const res = await fetchYouTubePlaylistTracksDetailed(browseId);
  return res.tracks;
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

export async function syncYouTubeLibraryNow(options?: {
  manual?: boolean;
}): Promise<YouTubeLibraryCache | null> {
  if (!isYouTubeConnected()) return null;
  const sessionBefore = readSession();
  const hasSapisid = Boolean(sessionBefore?.cookie && extractSapisid(sessionBefore.cookie));

  syncingFlag = true;
  statusMessage = 'Syncing YouTube Music…';
  emitChange();

  try {
    const [profileRes, likedRes, playlistRes, historyTracks, homeBundle, speedDialProbe] =
      await withTimeout(
        Promise.all([
          fetchYouTubeAccountProfile().catch(() => null),
          fetchYouTubeLikedSongs({ fetchAllPages: true }),
          fetchYouTubeUserPlaylists(),
          fetchYouTubeHistoryTracks().catch(() => [] as Track[]),
          fetchAuthenticatedHomeBundle().catch(() => ({
            tracks: [] as Track[],
            shelves: [] as YouTubeHomeShelf[],
            chips: [] as YouTubeHomeChip[],
          })),
          probeAndroidMusicSpeedDial().catch(() => ({
            source: 'fallback' as YouTubeSpeedDialSource,
            tracks: [] as Track[],
            pinnedIds: [] as string[],
          })),
        ]),
        35_000,
        'YouTube sync timed out (35s)',
      );

    if (expiredFlag) return null;

    const httpStatus = likedRes.httpStatus || playlistRes.httpStatus || profileRes?.httpStatus || null;
    const loggedIn = likedRes.loggedIn ?? playlistRes.loggedIn ?? profileRes?.loggedIn ?? null;

    lastDiag = {
      httpStatus,
      loggedIn,
      hasSapisid,
      note:
        options?.manual && likedRes.tracks.length === 0 && playlistRes.playlists.length === 0
          ? `HTTP ${httpStatus ?? '?'} · loggedIn: ${loggedIn === null ? '?' : loggedIn} · SAPISID: ${hasSapisid ? 'yes' : 'no'}`
          : undefined,
    };

    const cache: YouTubeLibraryCache = {
      likedTracks: likedRes.tracks,
      likedContinuation: likedRes.continuation,
      playlists: playlistRes.playlists,
      historyTracks,
      homeTracks: homeBundle.tracks,
      homeShelves: homeBundle.shelves,
      homeChips: homeBundle.chips,
      speedDialTracks: speedDialProbe.tracks,
      speedDialPinnedIds: speedDialProbe.pinnedIds,
      speedDialSource: speedDialProbe.source,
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
  const next = await fetchYouTubeLikedSongs({ continuation: current.likedContinuation });
  if (expiredFlag) return null;
  const merged: YouTubeLibraryCache = {
    ...current,
    likedTracks: dedupeTracks([...current.likedTracks, ...next.tracks]).slice(0, MAX_LIKED_TRACKS),
    likedContinuation: next.continuation,
    fetchedAt: Date.now(),
  };
  writeLibCache(merged);
  emitChange();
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
    lastDiag = null;
    writeSession({
      cookie: res.cookie,
      visitorData: res.visitorData || '',
      dataSyncId: res.dataSyncId || '',
      accountName: res.accountName || 'YouTube Music',
      accountHandle: '',
      accountAvatar: '',
      connectedAt: Date.now(),
    });
    emitChange();

    void syncYouTubeLibraryNow({ manual: true });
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
  lastDiag = null;
  writeSession({
    cookie: cleanCookie,
    visitorData: cleanVisitor,
    dataSyncId: '',
    accountName: 'YouTube Music',
    accountHandle: '',
    accountAvatar: '',
    connectedAt: Date.now(),
  });
  emitChange();

  const synced = await syncYouTubeLibraryNow({ manual: true });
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
  lastDiag = null;
  activePlaybackTracking = null;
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

// ============================================================================
// 2-Way Likes & Playback History / Watchtime Sync (Fire-and-Forget, Zero Audio Impact)
// ============================================================================

export function syncLikeToYouTube(track: Track, liked: boolean): void {
  if (!isYouTubeConnected()) return;
  if (track.source === 'local') return;
  const videoId = track.videoId?.trim();
  if (!videoId) return;

  // Keep active YT Liked Music cache instantly in sync with Heart taps
  const current = readLibCache();
  if (current) {
    const nextLiked = liked
      ? dedupeTracks([{ ...track, id: `yt_${videoId}`, videoId }, ...current.likedTracks]).slice(
          0,
          MAX_LIKED_TRACKS,
        )
      : current.likedTracks.filter((t) => t.videoId !== videoId && t.id !== track.id);
    writeLibCache({ ...current, likedTracks: nextLiked });
    emitChange();
  }

  if (!readPrefs().twoWayLikeSync) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const endpoint = liked ? 'like/like' : 'like/removelike';
  void authenticatedInnerTubePost(endpoint, { target: { videoId } }, 8_000).catch(() => {
    // intentionally silent fire-and-forget
  });
}

interface ActivePlaybackTracking {
  videoId: string;
  trackId: string;
  trackTitle: string;
  cpn: string;
  statsProfile: PlayerClientProfile;
  playbackUrl: string | null;
  watchtimeUrl: string | null;
  playbackSent: boolean;
  lastWatchtimeAtSec: number;
  lastWatchtimeReportedSec: number;
  lastTimeSec: number;
  durationSec: number;
  finalSent: boolean;
}

const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const saavnVideoIdCache = new Map<string, string | null>();
let activePlaybackTracking: ActivePlaybackTracking | null = null;
let sessionSeq = 0;

function extractYouTubeVideoId(track: Track | null | undefined): string | null {
  if (!track) return null;
  const candidate = track.videoId?.trim();
  if (candidate && YT_VIDEO_ID_RE.test(candidate)) return candidate;
  if (track.source === 'youtube' && track.id?.startsWith('yt_')) {
    const raw = track.id.slice(3).trim();
    if (YT_VIDEO_ID_RE.test(raw)) return raw;
  }
  return null;
}

async function resolveVideoIdForHistory(track: Track): Promise<string | null> {
  const direct = extractYouTubeVideoId(track);
  if (direct) return direct;
  if (track.source === 'local') return null;

  const cacheKey = `${track.title.trim().toLowerCase()}::${(track.artist || '').split(',')[0].trim().toLowerCase()}`;
  if (saavnVideoIdCache.has(cacheKey)) {
    return saavnVideoIdCache.get(cacheKey) || null;
  }

  try {
    const primaryArtist = (track.artist || '').split(',')[0].trim();
    const q = primaryArtist ? `${track.title} ${primaryArtist}` : track.title;
    const res = await searchYouTubeMusic(q, 'songs', { limit: 5 });
    const match = (res.songs || [])
      .map((s) => extractYouTubeVideoId(s))
      .find((id): id is string => Boolean(id));
    const chosen = match || null;
    saavnVideoIdCache.set(cacheKey, chosen);
    if (saavnVideoIdCache.size > 150) {
      const oldestKey = saavnVideoIdCache.keys().next().value;
      if (oldestKey) saavnVideoIdCache.delete(oldestKey);
    }
    return chosen;
  } catch {
    return null;
  }
}

function generateCpn(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const buf = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < 16; i += 1) buf[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < 16; i += 1) out += chars[buf[i] % chars.length];
  return out;
}

function getPlayerClientProfiles(): PlayerClientProfile[] {
  return [
    {
      origin: 'https://music.youtube.com',
      referer: 'https://music.youtube.com/',
      clientName: 'WEB_REMIX',
      clientNameHeader: '67',
      clientVersion: getDynamicClientVersion(),
      endpointUrl: 'https://music.youtube.com/youtubei/v1/player?prettyPrint=false',
    },
    {
      origin: 'https://www.youtube.com',
      referer: 'https://www.youtube.com/tv',
      clientName: 'TVHTML5',
      clientNameHeader: '7',
      clientVersion: '7.20260101.12.00',
      endpointUrl: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    },
    {
      origin: 'https://www.youtube.com',
      referer: 'https://www.youtube.com/',
      clientName: 'WEB',
      clientNameHeader: '1',
      clientVersion: '2.20260101.00.00',
      endpointUrl: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    },
  ];
}

function rewriteTrackingUrl(
  rawUrl: string | undefined,
  videoId: string,
  cpn: string,
  profile: PlayerClientProfile,
  durationSec: number,
): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === 's.youtube.com') {
      parsed.hostname = new URL(profile.origin).hostname;
    }
    // Preserve ALL signed query params (ei, of, vm, plid, etc.) untouched
    parsed.searchParams.set('cpn', cpn);
    parsed.searchParams.set('ver', '2');
    parsed.searchParams.set('c', profile.clientName);
    parsed.searchParams.set('cver', profile.clientVersion);
    parsed.searchParams.set('ns', 'yt');
    parsed.searchParams.set('el', 'detailpage');
    parsed.searchParams.set('docid', videoId);
    if (durationSec > 0) {
      parsed.searchParams.set('len', String(Math.round(durationSec)));
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

interface MultiClientTrackingResult {
  ok: boolean;
  profile: PlayerClientProfile | null;
  playbackUrl: string | null;
  watchtimeUrl: string | null;
  durationSec: number;
  lastHttpStatus: number;
  diagSummary: string;
}

/**
 * Fetches authenticated playbackTracking URLs trying WEB_REMIX -> TVHTML5 -> WEB.
 * Uses origin-matched SAPISIDHASH, full cpn + playbackContext body, and brand-only X-Goog-PageId.
 * Never logs cookies/tokens and never calls markSessionExpired on a single client error.
 */
async function fetchPlayerTrackingMultiClient(
  videoId: string,
  cpn: string,
  fallbackDurationSec: number,
): Promise<MultiClientTrackingResult> {
  const idValid = YT_VIDEO_ID_RE.test(videoId);
  if (!idValid) {
    return {
      ok: false,
      profile: null,
      playbackUrl: null,
      watchtimeUrl: null,
      durationSec: fallbackDurationSec,
      lastHttpStatus: 0,
      diagSummary: `invalid videoId (${videoId.length}ch)`,
    };
  }

  const session = readSession();
  if (!session?.cookie || !isYouTubeAuthPluginAvailable()) {
    return {
      ok: false,
      profile: null,
      playbackUrl: null,
      watchtimeUrl: null,
      durationSec: fallbackDurationSec,
      lastHttpStatus: 0,
      diagSummary: 'no active session',
    };
  }

  const brandPageId = deriveBrandPageId(session.dataSyncId);
  const sts = Math.floor(Date.now() / 86_400_000) - 1;
  const profiles = getPlayerClientProfiles();
  const diagParts: string[] = [];
  let lastHttpStatus = 0;

  for (const profile of profiles) {
    const headers = await buildAuthenticatedHeaders(session, profile.clientVersion, {
      origin: profile.origin,
      referer: profile.referer,
      clientNameHeader: profile.clientNameHeader,
    });
    if (!headers) {
      diagParts.push(`${profile.clientName}=NO_AUTH_HDR`);
      continue;
    }

    const client: Record<string, unknown> = {
      clientName: profile.clientName,
      clientVersion: profile.clientVersion,
      hl: 'en',
      gl: 'IN',
    };
    if (session.visitorData) {
      client.visitorData = session.visitorData;
    }

    const user: Record<string, unknown> = {
      lockedSafetyMode: false,
    };
    if (brandPageId) {
      user.onBehalfOfUser = brandPageId;
    }

    const body: Record<string, unknown> = {
      context: { client, user },
      videoId,
      cpn,
      racyCheckOk: true,
      contentCheckOk: true,
      playbackContext: {
        contentPlaybackContext: {
          signatureTimestamp: sts,
          html5Preference: 'HTML5_PREF_WANTS',
        },
      },
    };

    try {
      const res = await YouTubeAuth.innerTubePost({
        url: profile.endpointUrl,
        body,
        headers,
        timeoutMs: 10_000,
      });
      lastHttpStatus = res.status || 0;

      if (res.status < 200 || res.status >= 300 || !res.data) {
        diagParts.push(`${profile.clientName}=HTTP_${res.status || 'ERR'}`);
        continue;
      }

      const json = JSON.parse(res.data) as Record<string, unknown>;
      const pt = json.playbackTracking as
        | {
            videostatsPlaybackUrl?: { baseUrl?: string };
            videostatsWatchtimeUrl?: { baseUrl?: string };
          }
        | undefined;
      const rawPlayback = pt?.videostatsPlaybackUrl?.baseUrl;
      const rawWatchtime = pt?.videostatsWatchtimeUrl?.baseUrl;
      const realDur =
        Number((json.videoDetails as { lengthSeconds?: string } | undefined)?.lengthSeconds) ||
        fallbackDurationSec;

      if (rawPlayback) {
        const playbackUrl = rewriteTrackingUrl(rawPlayback, videoId, cpn, profile, realDur);
        const watchtimeUrl = rewriteTrackingUrl(rawWatchtime, videoId, cpn, profile, realDur);
        if (playbackUrl) {
          return {
            ok: true,
            profile,
            playbackUrl,
            watchtimeUrl,
            durationSec: realDur,
            lastHttpStatus: res.status,
            diagSummary: `${profile.clientName}=OK`,
          };
        }
      }

      const playability = json.playabilityStatus as
        | { status?: string; reason?: string }
        | undefined;
      const st = (playability?.status || 'UNKNOWN').trim();
      const reason = (playability?.reason || '').trim().slice(0, 28);
      diagParts.push(
        reason ? `${profile.clientName}=${st}(${reason})` : `${profile.clientName}=${st}(no tracking)`,
      );
    } catch {
      diagParts.push(`${profile.clientName}=NET_ERR`);
    }
  }

  return {
    ok: false,
    profile: null,
    playbackUrl: null,
    watchtimeUrl: null,
    durationSec: fallbackDurationSec,
    lastHttpStatus,
    diagSummary: `HTTP ${lastHttpStatus || 'err'} • id11=yes • ${diagParts.join(' • ')}`,
  };
}

interface StatsPingResult {
  status: number;
  ok: boolean;
}

async function sendAuthenticatedStatsGet(
  url: string,
  profile: PlayerClientProfile,
): Promise<StatsPingResult> {
  if (!isYouTubeConnected() || !readPrefs().syncHistoryToYouTube) {
    return { status: 0, ok: false };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { status: 0, ok: false };
  }
  const session = readSession();
  if (!session?.cookie) return { status: 0, ok: false };
  const headers = await buildAuthenticatedStatsHeaders(session, profile.clientVersion, {
    origin: profile.origin,
    referer: profile.referer,
    clientNameHeader: profile.clientNameHeader,
  });
  if (!headers) return { status: 0, ok: false };

  try {
    if (isYouTubeAuthPluginAvailable()) {
      try {
        const res = await YouTubeAuth.innerTubeGet({
          url,
          headers,
          timeoutMs: 10_000,
        });
        return { status: res.status, ok: res.status >= 200 && res.status < 300 };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '');
        if (!/not implemented|unimplemented/i.test(msg)) {
          return { status: 0, ok: false };
        }
      }
    }
    const res = await CapacitorHttp.get({
      url,
      headers,
      connectTimeout: 8_000,
      readTimeout: 8_000,
    });
    return { status: res.status, ok: res.status >= 200 && res.status < 300 };
  } catch {
    return { status: 0, ok: false };
  }
}

async function verifyVideoInYouTubeHistory(videoId: string): Promise<boolean> {
  try {
    const data = await authenticatedInnerTubePost('browse', { browseId: 'FEmusic_history' }, 10_000);
    if (!data) return false;
    const tracks = collectTracksFromResponse(data, 'YouTube History').slice(0, 15);
    return tracks.some((t) => extractYouTubeVideoId(t) === videoId);
  } catch {
    return false;
  }
}

function scheduleHistoryVerify(
  tracking: ActivePlaybackTracking,
  httpStatus: number,
): void {
  const shortTitle = tracking.trackTitle.slice(0, 28);
  setHistoryStatus({
    text: `Last history sync: ${shortTitle} (HTTP ${httpStatus})`,
    state: 'ok',
    httpStatus,
    videoId: tracking.videoId,
    trackTitle: tracking.trackTitle,
    updatedAt: Date.now(),
  });
  setTimeout(() => {
    void (async () => {
      if (!isYouTubeConnected()) return;
      const found = await verifyVideoInYouTubeHistory(tracking.videoId);
      setHistoryStatus({
        text: found
          ? `Last history sync: ${shortTitle} (HTTP ${httpStatus} • verified)`
          : `Last history sync: ${shortTitle} (HTTP ${httpStatus} • sent)`,
        state: found ? 'verified' : 'ok',
        httpStatus,
        videoId: tracking.videoId,
        trackTitle: tracking.trackTitle,
        updatedAt: Date.now(),
      });
      void silentRefreshYouTubeHomeAndHistory();
    })();
  }, 6_000);
}

/**
 * Starts a background, fire-and-forget YouTube Music playbackTracking session.
 * NEVER passes cookies to audio stream resolution or ExoPlayer.
 * For JioSaavn tracks without a videoId, resolves a matching 11-char YT videoId in background.
 */
export function startYouTubePlaybackSession(track: Track): void {
  const seq = ++sessionSeq;
  if (!isYouTubeConnected() || !readPrefs().syncHistoryToYouTube) {
    activePlaybackTracking = null;
    return;
  }
  if (track.source === 'local') {
    activePlaybackTracking = null;
    setHistoryStatus({
      text: 'Skipped: local audio file',
      state: 'skipped',
      trackTitle: track.title,
      updatedAt: Date.now(),
    });
    return;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    activePlaybackTracking = null;
    return;
  }

  activePlaybackTracking = null;

  void (async () => {
    const videoId = await resolveVideoIdForHistory(track);
    if (seq !== sessionSeq) return;
    if (!videoId || !YT_VIDEO_ID_RE.test(videoId)) {
      setHistoryStatus({
        text: `Skipped: no 11-char YT videoId for ${track.title.slice(0, 22)}`,
        state: 'skipped',
        trackTitle: track.title,
        updatedAt: Date.now(),
      });
      return;
    }

    const cpn = generateCpn();
    const durSec = track.durationSec || 0;
    const result = await fetchPlayerTrackingMultiClient(videoId, cpn, durSec);
    if (seq !== sessionSeq) return;

    if (!result.ok || !result.playbackUrl || !result.profile) {
      setHistoryStatus({
        text: `Failed: ${result.diagSummary}`,
        state: 'error',
        httpStatus: result.lastHttpStatus || null,
        videoId,
        trackTitle: track.title || 'Track',
        updatedAt: Date.now(),
      });
      return;
    }

    activePlaybackTracking = {
      videoId,
      trackId: track.id,
      trackTitle: track.title || 'Track',
      cpn,
      statsProfile: result.profile,
      playbackUrl: result.playbackUrl,
      watchtimeUrl: result.watchtimeUrl,
      playbackSent: false,
      lastWatchtimeAtSec: 0,
      lastWatchtimeReportedSec: 0,
      lastTimeSec: 0,
      durationSec: result.durationSec,
      finalSent: false,
    };
  })().catch(() => {
    // silent
  });
}

function sendWatchtimePing(
  tracking: ActivePlaybackTracking,
  state: 'playing' | 'paused' | 'ended',
  currentTimeSec: number,
  isFinal: boolean,
): void {
  if (!tracking.watchtimeUrl) return;
  const et = Math.max(tracking.lastWatchtimeAtSec, Math.round(currentTimeSec));
  const st = Math.max(0, Math.round(tracking.lastWatchtimeAtSec));
  const len = Math.max(et, Math.round(tracking.durationSec || 0));
  tracking.lastWatchtimeAtSec = et;

  try {
    const url = new URL(tracking.watchtimeUrl);
    url.searchParams.set('st', String(st));
    url.searchParams.set('et', String(et));
    url.searchParams.set('cmt', String(Math.round(currentTimeSec)));
    url.searchParams.set('len', String(len));
    url.searchParams.set('state', state);
    if (isFinal) url.searchParams.set('final', '1');
    void sendAuthenticatedStatsGet(url.toString(), tracking.statsProfile);
  } catch {
    // silent
  }
}

export function reportYouTubePlaybackProgress(
  track: Track,
  currentTimeSec: number,
  durationSec: number,
  accumulatedSec: number,
): void {
  const tracking = activePlaybackTracking;
  if (!tracking || tracking.trackId !== track.id) return;
  if (!isYouTubeConnected() || !readPrefs().syncHistoryToYouTube) return;

  tracking.lastTimeSec = currentTimeSec;
  if (durationSec > 0) tracking.durationSec = durationSec;

  // Immediately update live ytHistory cache at >= 6s so Speed Dial reflects plays without restart
  if (accumulatedSec >= 6) {
    recordLiveYouTubeHistoryTrack(track);
  }

  // Send authenticated GET api/stats/playback ping after ~5s of real listening
  if (!tracking.playbackSent && accumulatedSec >= 5 && tracking.playbackUrl) {
    tracking.playbackSent = true;
    void sendAuthenticatedStatsGet(tracking.playbackUrl, tracking.statsProfile).then((res) => {
      if (res.ok) {
        scheduleHistoryVerify(tracking, res.status);
      } else {
        setHistoryStatus({
          text: `Failed: HTTP ${res.status || 'network'}`,
          state: 'error',
          httpStatus: res.status || null,
          videoId: tracking.videoId,
          trackTitle: tracking.trackTitle,
          updatedAt: Date.now(),
        });
      }
    });
  }

  // Send authenticated GET api/stats/watchtime ping at ~20s played (and every 30s thereafter)
  if (
    tracking.watchtimeUrl &&
    accumulatedSec >= 20 &&
    accumulatedSec - tracking.lastWatchtimeReportedSec >= 30
  ) {
    tracking.lastWatchtimeReportedSec = accumulatedSec;
    sendWatchtimePing(tracking, 'playing', currentTimeSec, false);
  }
}

export function reportYouTubePlaybackEvent(
  event: 'paused' | 'ended' | 'skipped',
  currentTimeSec?: number,
): void {
  const tracking = activePlaybackTracking;
  if (!tracking || tracking.finalSent) return;
  if (!isYouTubeConnected() || !readPrefs().syncHistoryToYouTube) return;

  const t =
    typeof currentTimeSec === 'number' && Number.isFinite(currentTimeSec)
      ? currentTimeSec
      : tracking.lastTimeSec;

  if (event === 'paused') {
    if (t >= 3 && tracking.watchtimeUrl) {
      sendWatchtimePing(tracking, 'paused', t, false);
    }
    return;
  }

  // 'ended' or 'skipped'
  tracking.finalSent = true;
  if (!tracking.playbackSent && t >= 5 && tracking.playbackUrl) {
    tracking.playbackSent = true;
    void sendAuthenticatedStatsGet(tracking.playbackUrl, tracking.statsProfile).then((res) => {
      if (res.ok) {
        scheduleHistoryVerify(tracking, res.status);
      }
    });
  }
  if (t >= 3 && tracking.watchtimeUrl) {
    sendWatchtimePing(tracking, 'ended', t, true);
  }
}

/**
 * One-tap diagnostic triggered from Settings -> YouTube Music -> "Test History Sync".
 * Uses the active track (or a cached YT track) to fetch playbackTracking via multi-client
 * /player (WEB_REMIX -> TVHTML5 -> WEB), sends an authenticated GET playback ping,
 * and verifies whether YouTube accepts it in FEmusic_history.
 */
export async function testYouTubeHistorySync(
  activeTrack?: Track | null,
): Promise<YouTubeHistoryStatus> {
  const now = Date.now();
  if (!isYouTubeConnected()) {
    const s: YouTubeHistoryStatus = {
      text: 'Skipped: YouTube Music not connected',
      state: 'skipped',
      updatedAt: now,
    };
    setHistoryStatus(s);
    return s;
  }
  if (!readPrefs().syncHistoryToYouTube) {
    const s: YouTubeHistoryStatus = {
      text: 'Skipped: Sync History toggle is OFF',
      state: 'skipped',
      updatedAt: now,
    };
    setHistoryStatus(s);
    return s;
  }
  if (!isYouTubeAuthPluginAvailable()) {
    const s: YouTubeHistoryStatus = {
      text: 'Skipped: native Android plugin unavailable',
      state: 'skipped',
      updatedAt: now,
    };
    setHistoryStatus(s);
    return s;
  }

  const cache = readLibCache();
  const sampleTrack =
    activeTrack && activeTrack.source !== 'local'
      ? activeTrack
      : cache?.likedTracks?.[0] || cache?.homeTracks?.[0] || cache?.historyTracks?.[0] || null;

  if (!sampleTrack) {
    const s: YouTubeHistoryStatus = {
      text: 'Skipped: play any song first or tap Sync Now',
      state: 'skipped',
      updatedAt: now,
    };
    setHistoryStatus(s);
    return s;
  }

  const videoId = await resolveVideoIdForHistory(sampleTrack);
  if (!videoId || !YT_VIDEO_ID_RE.test(videoId)) {
    const s: YouTubeHistoryStatus = {
      text: 'Skipped: no 11-char YT videoId',
      state: 'skipped',
      trackTitle: sampleTrack.title,
      updatedAt: now,
    };
    setHistoryStatus(s);
    return s;
  }

  const cpn = generateCpn();
  const result = await fetchPlayerTrackingMultiClient(videoId, cpn, sampleTrack.durationSec || 0);
  if (!result.ok || !result.playbackUrl || !result.profile) {
    const s: YouTubeHistoryStatus = {
      text: `Failed: ${result.diagSummary}`,
      state: 'error',
      httpStatus: result.lastHttpStatus || null,
      videoId,
      trackTitle: sampleTrack.title,
      updatedAt: Date.now(),
    };
    setHistoryStatus(s);
    return s;
  }

  const pingRes = await sendAuthenticatedStatsGet(result.playbackUrl, result.profile);
  const shortTitle = sampleTrack.title.slice(0, 22);
  if (!pingRes.ok) {
    const s: YouTubeHistoryStatus = {
      text: `Failed: ${result.profile.clientName} stats HTTP ${pingRes.status || 'network'}`,
      state: 'error',
      httpStatus: pingRes.status || null,
      videoId,
      trackTitle: sampleTrack.title,
      updatedAt: Date.now(),
    };
    setHistoryStatus(s);
    return s;
  }

  setHistoryStatus({
    text: `Last history sync: ${shortTitle} (${result.profile.clientName} HTTP ${pingRes.status} • checking…)`,
    state: 'ok',
    httpStatus: pingRes.status,
    videoId,
    trackTitle: sampleTrack.title,
    updatedAt: Date.now(),
  });

  await new Promise((r) => setTimeout(r, 5_000));
  const verified = await verifyVideoInYouTubeHistory(videoId);
  const finalStatus: YouTubeHistoryStatus = {
    text: verified
      ? `Last history sync: ${shortTitle} (${result.profile.clientName} HTTP ${pingRes.status} • verified)`
      : `Last history sync: ${shortTitle} (${result.profile.clientName} HTTP ${pingRes.status} • sent)`,
    state: verified ? 'verified' : 'ok',
    httpStatus: pingRes.status,
    videoId,
    trackTitle: sampleTrack.title,
    updatedAt: Date.now(),
  };
  setHistoryStatus(finalStatus);
  return finalStatus;
}

// ============================================================================
// Live History Updates + Authenticated /next (RDAMVM Radio & Related MPTRt Tab)
// ============================================================================

let lastLiveHistoryTrackId = '';
let lastSilentRefreshAt = 0;

/**
 * Immediately prepends a track played >= 6s into cached ytHistory (memory + localStorage)
 * so Speed Dial updates live without waiting for a restart.
 */
export function recordLiveYouTubeHistoryTrack(track: Track): void {
  if (!isYouTubeConnected() || !track?.id || track.source === 'local') return;
  if (lastLiveHistoryTrackId === track.id) return;
  lastLiveHistoryTrackId = track.id;

  const current = readLibCache();
  if (!current) return;
  const normalized: Track =
    track.source === 'youtube' && track.videoId
      ? { ...track, id: `yt_${track.videoId}` }
      : track;
  const nextHistory = dedupeTracks([normalized, ...(current.historyTracks || [])]).slice(
    0,
    MAX_HISTORY_TRACKS,
  );
  writeLibCache({ ...current, historyTracks: nextHistory });
  emitChange();
}

export async function silentRefreshYouTubeHomeAndHistory(): Promise<void> {
  if (!isYouTubeConnected()) return;
  const now = Date.now();
  if (now - lastSilentRefreshAt < 20_000) return;
  lastSilentRefreshAt = now;

  try {
    const [historyTracks, homeBundle] = await Promise.all([
      fetchYouTubeHistoryTracks().catch(() => null),
      fetchAuthenticatedHomeBundle().catch(() => null),
    ]);
    if (expiredFlag) return;
    const current = readLibCache();
    if (!current) return;
    writeLibCache({
      ...current,
      historyTracks:
        historyTracks && historyTracks.length > 0 ? historyTracks : current.historyTracks,
      homeTracks:
        homeBundle && homeBundle.tracks.length > 0 ? homeBundle.tracks : current.homeTracks,
      homeShelves:
        homeBundle && homeBundle.shelves.length > 0 ? homeBundle.shelves : current.homeShelves,
      homeChips:
        homeBundle && homeBundle.chips.length > 0 ? homeBundle.chips : current.homeChips,
      fetchedAt: Date.now(),
    });
    emitChange();
  } catch {
    // silent background refresh
  }
}

function parsePanelTracksFromNext(
  data: Record<string, unknown>,
  excludeVideoId: string,
): { tracks: Track[]; automixPlaylistId?: string; relatedBrowseId?: string; continuation?: string } {
  const tracks: Track[] = [];
  const seen = new Set<string>([excludeVideoId]);
  let automixPlaylistId: string | undefined;
  let relatedBrowseId: string | undefined;

  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;

    if (obj.playlistPanelVideoRenderer && typeof obj.playlistPanelVideoRenderer === 'object') {
      const r = obj.playlistPanelVideoRenderer as Record<string, unknown>;
      const vid = typeof r.videoId === 'string' ? r.videoId.trim() : '';
      if (vid && !seen.has(vid)) {
        seen.add(vid);
        const title = runsText(r.title);
        const rawArtist =
          runsText(r.shortBylineText) || runsText(r.longBylineText) || 'YouTube Music';
        const artist = rawArtist
          .split(/\s*[•·]\s*/)[0]
          .replace(/\s*-\s*Topic$/i, '')
          .trim();
        const durationSec = parseDurationText(runsText(r.lengthText));
        const artworkUrl = pickBestThumb(r.thumbnail) || makeFallbackArtwork(title, tracks.length);
        if (title) {
          tracks.push({
            id: `yt_${vid}`,
            source: 'youtube',
            videoId: vid,
            title,
            artist: artist || 'YouTube Music',
            album: 'YouTube Radio',
            durationSec,
            artworkUrl,
            originalArtworkUrl: artworkUrl,
            streamUrl: '',
            qualityLabel: 'YT',
            sourceDetail: 'YouTube Music',
          });
        }
      }
      return;
    }

    if (
      !automixPlaylistId &&
      obj.automixPreviewVideoRenderer &&
      typeof obj.automixPreviewVideoRenderer === 'object'
    ) {
      const plId = (
        obj.automixPreviewVideoRenderer as {
          content?: {
            automixPlaylistVideoRenderer?: {
              navigationEndpoint?: { watchPlaylistEndpoint?: { playlistId?: string } };
            };
          };
        }
      )?.content?.automixPlaylistVideoRenderer?.navigationEndpoint?.watchPlaylistEndpoint
        ?.playlistId;
      if (typeof plId === 'string' && plId.trim()) {
        automixPlaylistId = plId.trim();
      }
    }

    if (!relatedBrowseId && obj.tabRenderer && typeof obj.tabRenderer === 'object') {
      const bid = (
        obj.tabRenderer as {
          endpoint?: { browseEndpoint?: { browseId?: string } };
        }
      )?.endpoint?.browseEndpoint?.browseId;
      if (typeof bid === 'string' && bid.startsWith('MPTRt_')) {
        relatedBrowseId = bid;
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(data);

  return {
    tracks,
    automixPlaylistId,
    relatedBrowseId,
    continuation: extractContinuationToken(data),
  };
}

/**
 * Fetches authenticated YouTube Music Up Next / Autoplay Radio (`RDAMVM<videoId>`),
 * following `automixPreviewVideoRenderer` and continuation tokens when needed.
 */
export async function fetchAuthenticatedNextRadio(
  videoId: string,
  limit = 25,
): Promise<Track[]> {
  if (!isYouTubeConnected()) return [];
  const cleanId = (videoId || '').trim();
  if (!YT_VIDEO_ID_RE.test(cleanId)) return [];

  const first = await authenticatedInnerTubePost(
    'next',
    {
      videoId: cleanId,
      playlistId: `RDAMVM${cleanId}`,
      isAudioOnly: true,
      enablePersistentPlaylistPanel: true,
    },
    10_000,
  );
  if (!first) return [];

  const parsed = parsePanelTracksFromNext(first, cleanId);
  let tracks = parsed.tracks;

  // Follow automixPreviewVideoRenderer playlist if initial batch is short
  if (tracks.length < limit && parsed.automixPlaylistId) {
    const autoData = await authenticatedInnerTubePost(
      'next',
      {
        playlistId: parsed.automixPlaylistId,
        isAudioOnly: true,
        enablePersistentPlaylistPanel: true,
      },
      10_000,
    );
    if (autoData) {
      tracks = dedupeTracks([...tracks, ...parsePanelTracksFromNext(autoData, cleanId).tracks]);
    }
  }

  // Follow continuation token if still short
  if (tracks.length < limit && parsed.continuation) {
    const contData = await authenticatedInnerTubePost(
      'next',
      { continuation: parsed.continuation },
      10_000,
    );
    if (contData) {
      tracks = dedupeTracks([...tracks, ...parsePanelTracksFromNext(contData, cleanId).tracks]);
    }
  }

  return dedupeTracks(tracks).slice(0, limit);
}

/**
 * Pulls related songs from the authenticated `/next` response's "Related" tab (`MPTRt_...`).
 */
export async function fetchAuthenticatedRelatedTracks(videoId: string): Promise<Track[]> {
  if (!isYouTubeConnected()) return [];
  const cleanId = (videoId || '').trim();
  if (!YT_VIDEO_ID_RE.test(cleanId)) return [];

  const nextData = await authenticatedInnerTubePost(
    'next',
    {
      videoId: cleanId,
      playlistId: `RDAMVM${cleanId}`,
      isAudioOnly: true,
    },
    10_000,
  );
  if (!nextData) return [];
  const { relatedBrowseId } = parsePanelTracksFromNext(nextData, cleanId);
  if (!relatedBrowseId) return [];

  const relatedData = await authenticatedInnerTubePost(
    'browse',
    { browseId: relatedBrowseId },
    10_000,
  );
  if (!relatedData) return [];
  return collectTracksFromResponse(relatedData, 'Related').filter(
    (t) => t.videoId !== cleanId,
  );
}

let ytmBridgeRegistered = false;

/**
 * Lazily registers the zero-circular-import bridge so youtubeApi.ts routes radio/search/suggestions
 * through the signed-in YouTube session while connected (audio streams never receive cookies).
 * Called inside App's mount useEffect — NEVER at module top-level (prevents TDZ boot crashes).
 */
export function ensureAuthenticatedYtmBridge(): void {
  if (ytmBridgeRegistered) return;
  ytmBridgeRegistered = true;
  registerAuthenticatedYtmBridge({
    postJson: (endpointPath, payload, timeoutMs) =>
      isYouTubeConnected()
        ? authenticatedInnerTubePost(endpointPath, payload, timeoutMs)
        : Promise.resolve(null),
    fetchRadio: (videoId, limit) => fetchAuthenticatedNextRadio(videoId, limit),
  });
}

