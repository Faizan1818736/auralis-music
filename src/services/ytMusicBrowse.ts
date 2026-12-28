import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { Track } from '../types/music';
import { dedupeTracks } from '../utils/dedupe';
import { decodeHtmlEntities, makeFallbackArtwork } from '../utils/format';
import { searchYouTubeMusic } from './youtubeApi';

export type HomeCapsuleId =
  | 'all'
  | 'bollywood'
  | 'punjabi'
  | 'haryanvi'
  | 'english'
  | 'party'
  | 'chill'
  | 'hip-hop'
  | 'workout';

export interface HomeCapsuleConfig {
  id: HomeCapsuleId;
  label: string;
}

export const HOME_CAPSULES: readonly HomeCapsuleConfig[] = [
  { id: 'all', label: 'All' },
  { id: 'bollywood', label: 'Bollywood' },
  { id: 'punjabi', label: 'Punjabi' },
  { id: 'haryanvi', label: 'Haryanvi' },
  { id: 'english', label: 'English' },
  { id: 'party', label: 'Party' },
  { id: 'chill', label: 'Chill' },
  { id: 'hip-hop', label: 'Hip-Hop' },
  { id: 'workout', label: 'Workout' },
];

export type BrowseCardKind = 'playlist' | 'chart' | 'album' | 'artist' | 'station' | 'mix';

export interface BrowseCard {
  id: string;
  browseId: string;
  kind: BrowseCardKind;
  title: string;
  subtitle: string;
  artworkUrl: string;
  badge?: string;
  language?: 'english' | 'hindi' | 'punjabi' | 'haryanvi' | 'other';
  /** Pre-populated tracks for generated Mix / Station cards (no extra fetch required). */
  inlineTracks?: Track[];
  accentColor?: string;
}

export interface BrowseShelf {
  id: string;
  title: string;
  subtitle?: string;
  layout: 'cards' | 'artists' | 'stations' | 'songs';
  cards?: BrowseCard[];
  tracks?: Track[];
}

export interface HomeDiscoveryBundle {
  charts: BrowseCard[];
  indiaArtists: BrowseCard[];
  globalArtists: BrowseCard[];
  englishCharts: BrowseCard[];
  explorePlaylists: BrowseCard[];
  newReleases: BrowseCard[];
  indiaTopSongs: Track[];
  usTopSongs: Track[];
  fetchedAt: number;
}

export interface CollectionDetailResult {
  id: string;
  kind: BrowseCardKind;
  title: string;
  subtitle: string;
  artworkUrl: string;
  tracks: Track[];
  relatedCards: BrowseCard[];
}

export const HOME_CACHE_KEY = 'auralis_home_cache_v4';
const OLD_CACHE_KEYS = [
  'auralis_home_cache_v1',
  'auralis_home_cache_v2',
  'auralis_home_cache_v3',
  'auralis_home_feed_cache_v1',
  'auralis_english_picks_v1',
  'auralis_bottom_recs_v1',
];

const YTM_BROWSE_URL = 'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HOME_TTL_MS = 30 * 60 * 1000;
const CAPSULE_TTL_MS = 20 * 60 * 1000;

interface HomeCacheEnvelope {
  home?: HomeDiscoveryBundle;
  capsules?: Partial<Record<Exclude<HomeCapsuleId, 'all'>, { shelves: BrowseShelf[]; fetchedAt: number }>>;
  moodCategoryMap?: Record<string, { browseId: string; params: string }>;
  moodFetchedAt?: number;
}

// Clear stale pre-v4 caches immediately so old junk shelves never linger
(function purgeLegacyHomeCaches() {
  try {
    for (const k of OLD_CACHE_KEYS) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore
  }
})();

let memoryCache: HomeCacheEnvelope | null = null;

function readCache(): HomeCacheEnvelope {
  if (memoryCache) return memoryCache;
  try {
    const raw = localStorage.getItem(HOME_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as HomeCacheEnvelope;
      if (parsed && typeof parsed === 'object') {
        memoryCache = parsed;
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  memoryCache = {};
  return memoryCache;
}

function writeCache(next: HomeCacheEnvelope): void {
  memoryCache = next;
  try {
    localStorage.setItem(HOME_CACHE_KEY, JSON.stringify(next));
  } catch {
    // If quota exceeded, keep in-memory cache only
  }
}

export function clearYtmHomeCache(): void {
  memoryCache = {};
  try {
    localStorage.removeItem(HOME_CACHE_KEY);
  } catch {
    // ignore
  }
}

function getDynamicClientVersion(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `1.${y}${m}${d}.01.00`;
}

function buildWebRemixHeaders(clientVersion: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'User-Agent': DESKTOP_UA,
    'Accept-Language': 'en-IN,en;q=0.9',
    Origin: 'https://music.youtube.com',
    Referer: 'https://music.youtube.com/',
    'X-YouTube-Client-Name': '67',
    'X-YouTube-Client-Version': clientVersion,
  };
}

function buildWebRemixContext(clientVersion: string, gl: string) {
  return {
    client: {
      clientName: 'WEB_REMIX',
      clientVersion,
      hl: 'en',
      gl,
    },
  };
}

async function ytmBrowsePost(
  payload: Record<string, unknown>,
  gl: 'IN' | 'US' = 'IN',
  timeoutMs = 11_000,
): Promise<Record<string, unknown>> {
  const clientVersion = getDynamicClientVersion();
  const headers = buildWebRemixHeaders(clientVersion);
  const body = {
    context: buildWebRemixContext(clientVersion, gl),
    ...payload,
  };

  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.post({
      url: YTM_BROWSE_URL,
      headers,
      data: body,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`YouTube Music browse HTTP ${res.status}`);
    }
    return (typeof res.data === 'string' ? JSON.parse(res.data) : res.data) as Record<
      string,
      unknown
    >;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(YTM_BROWSE_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`YouTube Music browse HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  } finally {
    window.clearTimeout(timer);
  }
}

// Strict language detectors so English sections never leak Hindi/Haryanvi/Punjabi/Rajasthani
const NON_LATIN_INDIC_RE = /[\u0900-\u0DFF\u0600-\u06FF]/;
const DESI_FILTER_RE =
  /\b(hindi|bollywood|punjabi|haryanvi|rajasthani|bhojpuri|desi|tamil|telugu|malayalam|kannada|marathi|gujarati|bengali|bangla|urdu|qawwali|ghazal|bhajan|kirtan|arijit|darshan|shreya|pritam|jubin|atif|badshah|diljit|karan\s*aujla|ap\s*dhillon|sidhu|moosewala|honey\s*singh|neha\s*kakkar|sonu\s*nigam|alka\s*yagnik|udit|kumar\s*sanu|armaan\s*malik|vishal|anirudh|rahman|sapna\s*choudhary|masoom\s*sharma|dhanda\s*nyoliwala|khasa\s*aala|renuka\s*panwar|ajay\s*hooda|himesh|mika|raftaar|kr\$na|divine|mc\s*stan|india|indian)\b/i;

export function detectTrackLanguage(text: string): 'english' | 'hindi' | 'punjabi' | 'haryanvi' | 'other' {
  const s = (text || '').trim();
  if (!s) return 'other';
  if (/\b(haryanvi|masoom\s*sharma|dhanda\s*nyoliwala|sapna\s*choudhary|ajay\s*hooda|renuka\s*panwar|khasa\s*aala)\b/i.test(s)) {
    return 'haryanvi';
  }
  if (/\b(punjabi|diljit|karan\s*aujla|ap\s*dhillon|sidhu|moosewala|shubh|gurdas|ammy\s*virk|b\s*praak|guru\s*randhawa|jass\s*manak)\b/i.test(s)) {
    return 'punjabi';
  }
  if (NON_LATIN_INDIC_RE.test(s) || DESI_FILTER_RE.test(s)) {
    return 'hindi';
  }
  return 'english';
}

export function isStrictlyEnglishText(text: string): boolean {
  if (!text) return false;
  if (NON_LATIN_INDIC_RE.test(text)) return false;
  if (DESI_FILTER_RE.test(text)) return false;
  return true;
}

export function isStrictlyEnglishTrack(t: Track): boolean {
  return isStrictlyEnglishText(`${t.title} ${t.artist} ${t.album || ''}`);
}

// ============================================================================
// InnerTube JSON parsers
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
  if (raw.startsWith('//')) raw = `https:${raw}`;
  // Upscale tiny googleusercontent thumbs to crisp 544×544 square artwork
  if (raw.includes('googleusercontent.com') && /=w\d+-h\d+/.test(raw)) {
    return raw.replace(/=w\d+-h\d+[^&]*/, '=w544-h544-l90-rj');
  }
  return raw;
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

function normalizeBrowseId(raw: string): string {
  const clean = raw.trim();
  if (!clean) return '';
  if (
    clean.startsWith('VL') ||
    clean.startsWith('UC') ||
    clean.startsWith('MPRE') ||
    clean.startsWith('OLAK') ||
    clean.startsWith('FEmusic')
  ) {
    return clean;
  }
  if (clean.startsWith('PL') || clean.startsWith('RDCLAK') || clean.startsWith('RD')) {
    return `VL${clean}`;
  }
  return clean;
}

function parseTwoRowItem(node: Record<string, unknown>, defaultKind: BrowseCardKind = 'playlist'): BrowseCard | null {
  const nav = node.navigationEndpoint as
    | {
        browseEndpoint?: {
          browseId?: string;
          browseEndpointContextSupportedConfigs?: {
            browseEndpointContextMusicConfig?: { pageType?: string };
          };
        };
        watchEndpoint?: { videoId?: string; playlistId?: string };
      }
    | undefined;

  let browseId = nav?.browseEndpoint?.browseId || '';
  if (!browseId && nav?.watchEndpoint?.playlistId) {
    browseId = `VL${nav.watchEndpoint.playlistId}`;
  }
  browseId = normalizeBrowseId(browseId);
  if (!browseId) return null;

  const pageType =
    nav?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig
      ?.pageType || '';
  const title = runsText(node.title);
  if (!title) return null;
  const subtitle = runsText(node.subtitle);
  const artworkUrl = pickBestThumb(node.thumbnailRenderer);
  if (!artworkUrl) return null;

  let kind: BrowseCardKind = defaultKind;
  if (pageType.includes('ARTIST') || browseId.startsWith('UC')) kind = 'artist';
  else if (pageType.includes('ALBUM') || browseId.startsWith('MPRE') || browseId.startsWith('OLAK')) kind = 'album';
  else if (browseId.startsWith('VLRD')) kind = 'station';
  else if (/chart|top\s+\d+|trending/i.test(title)) kind = 'chart';

  return {
    id: `${kind}_${browseId}`,
    browseId,
    kind,
    title,
    subtitle,
    artworkUrl,
    language: detectTrackLanguage(`${title} ${subtitle}`),
  };
}

function parseResponsiveItemToCard(node: Record<string, unknown>): BrowseCard | null {
  const nav = node.navigationEndpoint as
    | {
        browseEndpoint?: {
          browseId?: string;
          browseEndpointContextSupportedConfigs?: {
            browseEndpointContextMusicConfig?: { pageType?: string };
          };
        };
      }
    | undefined;
  const browseId = normalizeBrowseId(nav?.browseEndpoint?.browseId || '');
  if (!browseId) return null;

  const pageType =
    nav?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig
      ?.pageType || '';
  const flexCols = (node.flexColumns as Array<{ musicResponsiveListItemFlexColumnRenderer?: { text?: unknown } }>) || [];
  const title = runsText(flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
  if (!title) return null;
  const subtitle = runsText(flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text);
  const artworkUrl = pickBestThumb(node.thumbnail);
  if (!artworkUrl) return null;

  const kind: BrowseCardKind =
    pageType.includes('ARTIST') || browseId.startsWith('UC')
      ? 'artist'
      : pageType.includes('ALBUM') || browseId.startsWith('MPRE')
        ? 'album'
        : 'playlist';

  return {
    id: `${kind}_${browseId}`,
    browseId,
    kind,
    title,
    subtitle,
    artworkUrl,
    language: detectTrackLanguage(`${title} ${subtitle}`),
  };
}

function parseResponsiveItemToTrack(
  node: Record<string, unknown>,
  fallbackAlbum: string,
  fallbackArtwork: string,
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

  const flexCols = (node.flexColumns as Array<{ musicResponsiveListItemFlexColumnRenderer?: { text?: unknown } }>) || [];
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
      if (!playsLabel && /\d/.test(part)) playsLabel = part.trim();
      continue;
    } else if (/subscribers|monthly audience/i.test(part)) {
      continue;
    } else if (artist === 'YouTube Music') {
      artist = part.replace(/\s*-\s*Topic$/i, '');
    } else if (album === fallbackAlbum) {
      album = part;
    }
  }

  const fixedCols = (node.fixedColumns as Array<{ musicResponsiveListItemFixedColumnRenderer?: { text?: unknown } }>) || [];
  if (!durationSec && fixedCols[0]) {
    const dTxt = runsText(fixedCols[0].musicResponsiveListItemFixedColumnRenderer?.text);
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(dTxt)) {
      durationSec = parseDurationText(dTxt);
    }
  }

  const artworkUrl = pickBestThumb(node.thumbnail) || fallbackArtwork || makeFallbackArtwork(title, index);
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
    sourceDetail: 'YouTube · Audio',
    playsLabel,
  };
}

function collectCardsAndTracks(data: Record<string, unknown>, fallbackTitle = 'YouTube Music'): {
  cards: BrowseCard[];
  artists: BrowseCard[];
  tracks: Track[];
} {
  const cards: BrowseCard[] = [];
  const artists: BrowseCard[] = [];
  const tracks: Track[] = [];
  const seenCardIds = new Set<string>();
  const seenTrackIds = new Set<string>();

  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;

    if (obj.musicTwoRowItemRenderer && typeof obj.musicTwoRowItemRenderer === 'object') {
      const card = parseTwoRowItem(obj.musicTwoRowItemRenderer as Record<string, unknown>);
      if (card && !seenCardIds.has(card.browseId)) {
        seenCardIds.add(card.browseId);
        if (card.kind === 'artist') artists.push(card);
        else cards.push(card);
      }
      return;
    }

    if (obj.musicResponsiveListItemRenderer && typeof obj.musicResponsiveListItemRenderer === 'object') {
      const r = obj.musicResponsiveListItemRenderer as Record<string, unknown>;
      const t = parseResponsiveItemToTrack(r, fallbackTitle, '', tracks.length);
      if (t) {
        if (!seenTrackIds.has(t.id)) {
          seenTrackIds.add(t.id);
          tracks.push(t);
        }
      } else {
        const card = parseResponsiveItemToCard(r);
        if (card && !seenCardIds.has(card.browseId)) {
          seenCardIds.add(card.browseId);
          if (card.kind === 'artist') artists.push(card);
          else cards.push(card);
        }
      }
      return;
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };

  walk(data);
  return { cards, artists, tracks: dedupeTracks(tracks) };
}

function collectNamedShelves(data: Record<string, unknown>): BrowseShelf[] {
  const shelves: BrowseShelf[] = [];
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
        header?: {
          musicCarouselShelfBasicHeaderRenderer?: { title?: unknown; strapline?: unknown };
        };
        contents?: unknown[];
      };
      const title = runsText(shelf.header?.musicCarouselShelfBasicHeaderRenderer?.title);
      const subtitle = runsText(shelf.header?.musicCarouselShelfBasicHeaderRenderer?.strapline);
      const items = collectCardsAndTracks({ contents: shelf.contents || [] }, title || 'Playlist');
      const key = title.toLowerCase();
      if (title && !seenShelfTitles.has(key)) {
        if (items.cards.length > 0) {
          seenShelfTitles.add(key);
          shelves.push({
            id: `ytm-${key.replace(/[^a-z0-9]+/g, '-')}`,
            title,
            subtitle: subtitle || undefined,
            layout: 'cards',
            cards: items.cards.slice(0, 14),
          });
        } else if (items.artists.length > 0) {
          seenShelfTitles.add(key);
          shelves.push({
            id: `ytm-art-${key.replace(/[^a-z0-9]+/g, '-')}`,
            title,
            subtitle: subtitle || undefined,
            layout: 'artists',
            cards: items.artists.slice(0, 14),
          });
        } else if (items.tracks.length > 0) {
          seenShelfTitles.add(key);
          shelves.push({
            id: `ytm-sng-${key.replace(/[^a-z0-9]+/g, '-')}`,
            title,
            subtitle: subtitle || undefined,
            layout: 'songs',
            tracks: items.tracks.slice(0, 14),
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
  return shelves;
}

// ============================================================================
// Public Discovery Endpoints
// ============================================================================

export function getCachedHomeDiscovery(): HomeDiscoveryBundle | null {
  const c = readCache();
  if (!c.home) return null;
  return c.home;
}

export function getCachedCapsuleShelves(capsule: Exclude<HomeCapsuleId, 'all'>): BrowseShelf[] | null {
  const entry = readCache().capsules?.[capsule];
  if (!entry || !Array.isArray(entry.shelves) || entry.shelves.length === 0) return null;
  if (Date.now() - entry.fetchedAt > CAPSULE_TTL_MS) return null;
  return entry.shelves;
}

/**
 * Fetches curated discovery data using ONLY official YouTube Music browse endpoints:
 * - FEmusic_charts (IN)
 * - FEmusic_new_releases
 * (Skips unused US Charts & FEmusic_explore fetches so Home loads fast with zero wasted requests.)
 */
export async function fetchHomeDiscovery(options: { forceRefresh?: boolean } = {}): Promise<HomeDiscoveryBundle> {
  const cache = readCache();
  if (
    !options.forceRefresh &&
    cache.home &&
    cache.home.charts.length + cache.home.newReleases.length > 0 &&
    Date.now() - cache.home.fetchedAt < HOME_TTL_MS
  ) {
    return cache.home;
  }

  const [inChartsRes, releasesRes] = await Promise.allSettled([
    ytmBrowsePost({ browseId: 'FEmusic_charts', formData: { selectedValues: ['IN'] } }, 'IN'),
    ytmBrowsePost({ browseId: 'FEmusic_new_releases' }, 'IN'),
  ]);

  const inParsed =
    inChartsRes.status === 'fulfilled'
      ? collectCardsAndTracks(inChartsRes.value, 'India Charts')
      : { cards: [], artists: [], tracks: [] };
  const releasesParsed =
    releasesRes.status === 'fulfilled'
      ? collectCardsAndTracks(releasesRes.value, 'New Releases')
      : { cards: [], artists: [], tracks: [] };

  const dedupeCards = (arr: BrowseCard[]) => {
    const seen = new Set<string>();
    return arr.filter((c) => {
      if (!c.browseId || seen.has(c.browseId)) return false;
      if (/\bshorts\b/i.test(c.title)) return false;
      seen.add(c.browseId);
      return true;
    });
  };

  const charts = dedupeCards(inParsed.cards).slice(0, 14);
  const newReleases = dedupeCards(releasesParsed.cards).slice(0, 16);

  const bundle: HomeDiscoveryBundle = {
    charts,
    indiaArtists: dedupeCards(inParsed.artists).slice(0, 16),
    globalArtists: [],
    englishCharts: [],
    explorePlaylists: [],
    newReleases,
    indiaTopSongs: inParsed.tracks.slice(0, 20),
    usTopSongs: [],
    fetchedAt: Date.now(),
  };

  if (bundle.charts.length > 0 || bundle.newReleases.length > 0) {
    writeCache({ ...readCache(), home: bundle });
  }

  return bundle;
}

/**
 * Fetches `FEmusic_moods_and_genres` once and indexes real `params` tokens by lowercased title.
 */
async function getMoodCategoryMap(): Promise<Record<string, { browseId: string; params: string }>> {
  const cache = readCache();
  if (
    cache.moodCategoryMap &&
    Object.keys(cache.moodCategoryMap).length > 0 &&
    cache.moodFetchedAt &&
    Date.now() - cache.moodFetchedAt < 6 * 60 * 60 * 1000
  ) {
    return cache.moodCategoryMap;
  }

  const data = await ytmBrowsePost({ browseId: 'FEmusic_moods_and_genres' }, 'IN');
  const map: Record<string, { browseId: string; params: string }> = {};

  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.musicNavigationButtonRenderer && typeof obj.musicNavigationButtonRenderer === 'object') {
      const btn = obj.musicNavigationButtonRenderer as {
        buttonText?: unknown;
        clickCommand?: { browseEndpoint?: { browseId?: string; params?: string } };
      };
      const label = runsText(btn.buttonText).toLowerCase();
      const bId = btn.clickCommand?.browseEndpoint?.browseId;
      const params = btn.clickCommand?.browseEndpoint?.params;
      if (label && bId && params) {
        map[label] = { browseId: bId, params };
      }
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };

  walk(data);
  if (Object.keys(map).length > 0) {
    writeCache({ ...readCache(), moodCategoryMap: map, moodFetchedAt: Date.now() });
  }
  return map;
}

const CAPSULE_MATCH_TERMS: Record<Exclude<HomeCapsuleId, 'all'>, string[]> = {
  bollywood: ['bollywood', 'hindi', 'desi'],
  punjabi: ['punjabi'],
  haryanvi: ['haryanvi'],
  english: ['pop', 'indie', 'rock', 'english'],
  party: ['party', 'dance', 'club'],
  chill: ['chill', 'feel good', 'relax'],
  'hip-hop': ['hip-hop', 'hip hop', 'rap'],
  workout: ['workout', 'energize', 'gym'],
};

/**
 * Loads real YouTube Music browse shelves for the selected language/mood capsule.
 * - `english`: strictly pulls from `US` charts/playlists and filters out Hindi/Haryanvi/Punjabi.
 * - `bollywood` / `punjabi` / `haryanvi` / moods: pulls real `FEmusic_moods_and_genres_category` playlists.
 */
export async function fetchCapsuleShelves(
  capsule: Exclude<HomeCapsuleId, 'all'>,
  options: { forceRefresh?: boolean } = {},
): Promise<BrowseShelf[]> {
  if (!options.forceRefresh) {
    const cached = getCachedCapsuleShelves(capsule);
    if (cached) return cached;
  }

  let shelves: BrowseShelf[] = [];

  if (capsule === 'english') {
    const usRes = await ytmBrowsePost(
      { browseId: 'FEmusic_charts', formData: { selectedValues: ['US'] } },
      'US',
    );
    const parsed = collectCardsAndTracks(usRes, 'US Top Charts');
    const engCharts = parsed.cards.filter((c) => isStrictlyEnglishText(`${c.title} ${c.subtitle}`));
    const engArtists = parsed.artists.filter((a) => isStrictlyEnglishText(a.title));
    const engSongs = parsed.tracks.filter(isStrictlyEnglishTrack);

    if (engCharts.length > 0) {
      shelves.push({
        id: 'en-charts',
        title: 'English Charts & Playlists',
        subtitle: 'United States & Global hits',
        layout: 'cards',
        cards: engCharts.slice(0, 14),
      });
    }
    if (engSongs.length > 0) {
      shelves.push({
        id: 'en-top-songs',
        title: 'Top English Songs',
        subtitle: 'Direct from US Charts',
        layout: 'songs',
        tracks: engSongs.slice(0, 15),
      });
    }
    if (engArtists.length > 0) {
      shelves.push({
        id: 'en-artists',
        title: 'Top Global Artists',
        layout: 'artists',
        cards: engArtists.slice(0, 14),
      });
    }
  } else {
    const moodMap = await getMoodCategoryMap().catch(() => ({} as Record<string, { browseId: string; params: string }>));
    const terms = CAPSULE_MATCH_TERMS[capsule];
    const matchedEntry = Object.entries(moodMap).find(([label]) =>
      terms.some((term) => label.includes(term)),
    );

    if (matchedEntry) {
      const data = await ytmBrowsePost(
        { browseId: matchedEntry[1].browseId, params: matchedEntry[1].params },
        'IN',
      );
      shelves = collectNamedShelves(data);
      if (shelves.length === 0) {
        const parsed = collectCardsAndTracks(data, capsule);
        if (parsed.cards.length > 0) {
          shelves.push({
            id: `cap-${capsule}`,
            title: `${HOME_CAPSULES.find((c) => c.id === capsule)?.label || capsule} Picks`,
            subtitle: 'Curated by YouTube Music',
            layout: 'cards',
            cards: parsed.cards.slice(0, 16),
          });
        }
      }
    }

    // Fallback to matching cards inside FEmusic_charts (IN) for regional languages missing from mood grid
    if (shelves.length === 0) {
      const chartsData = await ytmBrowsePost(
        { browseId: 'FEmusic_charts', formData: { selectedValues: ['IN'] } },
        'IN',
      );
      const parsed = collectCardsAndTracks(chartsData, 'India Charts');
      const matchedCards = parsed.cards.filter((c) =>
        terms.some((t) => `${c.title} ${c.subtitle}`.toLowerCase().includes(t)),
      );
      const cards = matchedCards.length > 0 ? matchedCards : parsed.cards;
      if (cards.length > 0) {
        shelves.push({
          id: `cap-fb-${capsule}`,
          title: `${HOME_CAPSULES.find((c) => c.id === capsule)?.label || capsule} Charts`,
          subtitle: 'YouTube Music India',
          layout: 'cards',
          cards: cards.slice(0, 14),
        });
      }
      const matchedSongs = parsed.tracks.filter((t) =>
        terms.some((k) => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(k)),
      );
      if (matchedSongs.length > 0) {
        shelves.push({
          id: `cap-sng-${capsule}`,
          title: 'Top Songs',
          layout: 'songs',
          tracks: matchedSongs.slice(0, 14),
        });
      }
    }
  }

  if (shelves.length > 0) {
    const prev = readCache();
    writeCache({
      ...prev,
      capsules: {
        ...(prev.capsules || {}),
        [capsule]: { shelves, fetchedAt: Date.now() },
      },
    });
  }

  return shelves;
}

/**
 * Loads full tracklist (or Artist top songs + albums) for any tapped Home card.
 */
export async function fetchBrowseCollectionDetail(
  card: BrowseCard,
): Promise<CollectionDetailResult> {
  if (card.inlineTracks && card.inlineTracks.length > 0) {
    return {
      id: card.id,
      kind: card.kind,
      title: card.title,
      subtitle: card.subtitle,
      artworkUrl: card.artworkUrl,
      tracks: card.inlineTracks,
      relatedCards: [],
    };
  }

  const browseId = normalizeBrowseId(card.browseId);
  const gl: 'IN' | 'US' = card.language === 'english' ? 'US' : 'IN';
  const data = await ytmBrowsePost({ browseId }, gl, 12_000);

  let title = card.title;
  let subtitle = card.subtitle;
  let artworkUrl = card.artworkUrl;

  const walkHeader = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walkHeader(child);
      return;
    }
    const obj = node as Record<string, unknown>;
    const hdr =
      (obj.musicResponsiveHeaderRenderer as Record<string, unknown> | undefined) ||
      (obj.musicDetailHeaderRenderer as Record<string, unknown> | undefined) ||
      (obj.musicImmersiveHeaderRenderer as Record<string, unknown> | undefined);
    if (hdr) {
      const t = runsText(hdr.title);
      if (t) title = t;
      const sub = [runsText(hdr.subtitle), runsText(hdr.secondSubtitle)]
        .filter(Boolean)
        .join(' • ');
      if (sub) subtitle = sub;
      const img = pickBestThumb(hdr.thumbnail);
      if (img) artworkUrl = img;
      return;
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walkHeader(val);
    }
  };
  walkHeader(data);

  const parsed = collectCardsAndTracks(data, title);
  const tracks =
    card.language === 'english' && card.kind !== 'artist'
      ? parsed.tracks.filter(isStrictlyEnglishTrack)
      : parsed.tracks;

  return {
    id: card.id,
    kind: card.kind,
    title,
    subtitle,
    artworkUrl,
    tracks: tracks.length > 0 ? tracks : parsed.tracks,
    relatedCards: parsed.cards.filter((c) => c.browseId !== browseId).slice(0, 14),
  };
}

// ============================================================================
// 3 YouTube Music-Style Compact Multi-Row Home Song Shelves (Cached)
// ============================================================================

export interface HomeSongShelvesBundle {
  songMixes: Track[];
  trendingForYou: Track[];
  heardInShorts: Track[];
  tasteKey: string;
  fetchedAt: number;
}

const SONG_SHELVES_CACHE_KEY = 'auralis_home_song_shelves_v1';
const SONG_SHELVES_TTL_MS = 30 * 60 * 1000;
let songShelvesMemoryCache: HomeSongShelvesBundle | null = null;

function readSongShelvesCache(): HomeSongShelvesBundle | null {
  if (songShelvesMemoryCache) return songShelvesMemoryCache;
  try {
    const raw = localStorage.getItem(SONG_SHELVES_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as HomeSongShelvesBundle;
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.songMixes)) {
      songShelvesMemoryCache = parsed;
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

function writeSongShelvesCache(bundle: HomeSongShelvesBundle): void {
  songShelvesMemoryCache = bundle;
  try {
    localStorage.setItem(SONG_SHELVES_CACHE_KEY, JSON.stringify(bundle));
  } catch {
    // Keep in-memory cache even if storage quota is full
  }
}

export function getCachedHomeSongShelves(): HomeSongShelvesBundle | null {
  return readSongShelvesCache();
}

function inferPreferredLang(tracks: Track[]): 'hindi' | 'punjabi' | 'haryanvi' | 'english' | 'mixed' {
  if (tracks.length === 0) return 'mixed';
  const counts: Record<string, number> = { hindi: 0, punjabi: 0, haryanvi: 0, english: 0 };
  for (const t of tracks.slice(0, 16)) {
    const lang = detectTrackLanguage(`${t.title} ${t.artist} ${t.album || ''} ${t.language || ''}`);
    if (lang in counts) counts[lang] += 1;
  }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  if (!top || top[1] < 2) return 'mixed';
  return top[0] as 'hindi' | 'punjabi' | 'haryanvi' | 'english';
}

function buildTrendingQuery(lang: 'hindi' | 'punjabi' | 'haryanvi' | 'english' | 'mixed'): string {
  switch (lang) {
    case 'haryanvi':
      return 'trending haryanvi punjabi hit songs';
    case 'punjabi':
      return 'trending punjabi hit songs';
    case 'hindi':
      return 'trending bollywood hindi hit songs';
    case 'english':
      return 'trending english pop hit songs';
    default:
      return 'trending bollywood punjabi haryanvi songs india';
  }
}

function cleanShelfSongs(tracks: Track[], maxCount = 16): Track[] {
  return dedupeTracks(
    tracks.filter((t) => {
      if (!t.id || !t.title) return false;
      if (t.durationSec > 0 && t.durationSec > 660) return false;
      return !/\b(full movie|movie jukebox|audio jukebox|official trailer|teaser)\b/i.test(t.title);
    }),
  ).slice(0, maxCount);
}

/**
 * Fetches 3 YouTube Music-style horizontal song shelves ("Song mixes", "Trending songs for you",
 * "Heard in Shorts") in parallel with memory + localStorage caching so Home stays fast.
 */
export async function fetchHomeSongShelves(options: {
  seedTracks?: Track[];
  seedArtists?: string[];
  fallbackSongs?: Track[];
  forceRefresh?: boolean;
}): Promise<HomeSongShelvesBundle> {
  const seedTracks = options.seedTracks || [];
  const seedArtists = (options.seedArtists || [])
    .map((a) => a.trim())
    .filter((a) => a && a !== 'YouTube Music' && a !== 'Local Device Audio')
    .slice(0, 3);
  const preferredLang = inferPreferredLang(seedTracks);
  const primarySeed = seedArtists[0] || '';
  const tasteKey = `${preferredLang}::${primarySeed.toLowerCase()}`;

  const cached = readSongShelvesCache();
  if (
    !options.forceRefresh &&
    cached &&
    cached.tasteKey === tasteKey &&
    cached.songMixes.length + cached.trendingForYou.length + cached.heardInShorts.length > 0 &&
    Date.now() - cached.fetchedAt < SONG_SHELVES_TTL_MS
  ) {
    return cached;
  }

  const mixQuery = primarySeed
    ? `${primarySeed} ${seedArtists[1] || ''} hit songs mix`.trim()
    : 'Arijit Singh Pritam Bollywood hit songs mix';
  const trendingQuery = buildTrendingQuery(preferredLang);
  const shortsQuery = 'viral trending songs youtube shorts instagram reels india';

  const [mixRes, trendRes, shortsRes] = await Promise.allSettled([
    searchYouTubeMusic(mixQuery, 'songs', { limit: 16 }),
    searchYouTubeMusic(trendingQuery, 'songs', { limit: 16 }),
    searchYouTubeMusic(shortsQuery, 'songs', { limit: 16 }),
  ]);

  const rawMix = mixRes.status === 'fulfilled' ? mixRes.value.songs : [];
  const rawTrend = trendRes.status === 'fulfilled' ? trendRes.value.songs : [];
  const rawShorts = shortsRes.status === 'fulfilled' ? shortsRes.value.songs : [];

  const songMixes = cleanShelfSongs(
    [...seedTracks.slice(0, 4), ...rawMix, ...(options.fallbackSongs || []).slice(0, 6)],
    16,
  );
  const mixIds = new Set(songMixes.map((t) => t.id));

  const trendPool = [...rawTrend, ...(options.fallbackSongs || [])];
  const trendingForYou = cleanShelfSongs(
    [...trendPool.filter((t) => !mixIds.has(t.id)), ...trendPool],
    16,
  );
  const usedIds = new Set([...mixIds, ...trendingForYou.map((t) => t.id)]);

  const heardInShorts = cleanShelfSongs(
    [...rawShorts.filter((t) => !usedIds.has(t.id)), ...rawShorts],
    16,
  );

  const bundle: HomeSongShelvesBundle = {
    songMixes,
    trendingForYou,
    heardInShorts,
    tasteKey,
    fetchedAt: Date.now(),
  };

  if (songMixes.length + trendingForYou.length + heardInShorts.length > 0) {
    writeSongShelvesCache(bundle);
  } else if (cached) {
    return cached;
  }

  return bundle;
}
