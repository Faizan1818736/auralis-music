import type { AlgoMode, AppSettings, Track } from '../types/music';
import { dedupeTracks, filterOutExistingTracks } from '../utils/dedupe';
import { fetchRelatedTracks } from './musicProvider';
import {
  filterAndRankTracks,
  getDismissedTracks,
  getTrackNormalizedKey,
  isArtistBlockedAsSeed,
  isTrackDismissed,
  isTrackEarlySkippedTwice,
  normalizeArtistKey,
} from './notInterestedStore';
import {
  fetchReccoRecommendations,
  getCachedTrackMoodFeatures,
  getPrimaryArtist,
  scoreAudioFeatureCloseness,
  type ListeningContext,
  type ReccoAudioFeatures,
  type ReccoTrackCandidate,
} from './reccoBeatsApi';
import { fetchSaavnReco, searchSaavn } from './saavnApi';
import { fetchYouTubeMusicRadio, searchYouTube } from './youtubeApi';
import { CLOUD_SYNC_EVENT, scheduleCloudPush } from './cloudSyncService';
import { fetchAuthenticatedRelatedTracks, isYouTubeConnected } from './youtubeAuth';

export const ALGO_MODE_STORAGE_KEY = 'auralis_algo_mode';
const ALGO_MIGRATION_V2_KEY = 'auralis_algo_v2_migrated';

export interface RecommendationDiagnostics {
  mode: AlgoMode;
  context?: ListeningContext;
  lastStatus: 'idle' | 'ok' | 'fallback' | 'yt_only';
  lastReason: string;
  seedCount: number;
  negativeSeedCount: number;
  updatedAt: number;
}

// ============================================================================
// Language / Region Context Detection & Hard Script Safety Gate
// ============================================================================

const INDIAN_LANGUAGES = new Set([
  'hindi', 'haryanvi', 'punjabi', 'urdu', 'bollywood', 'sufi',
  'tamil', 'telugu', 'bengali', 'marathi', 'gujarati', 'bhojpuri',
  'rajasthani', 'kannada', 'malayalam', 'odia', 'assamese', 'indian',
]);

const INDIAN_ARTIST_CUES_RE =
  /\b(arijit|darshan\s*raval|pritam|shreya\s*ghoshal|atif\s*aslam|jubin\s*nautiyal|b\s*praak|vishal|shekhar|sunidhi|sonu\s*nigam|kishore\s*kumar|lata\s*mangeshkar|kumar\s*sanu|udit\s*narayan|alka\s*yagnik|mohit\s*chauhan|armaan\s*malik|anuv\s*jain|prateek\s*kuhad|diljit|karan\s*aujla|sidhu\s*moose|ap\s*dhillon|shubh|badshah|honey\s*singh|yo\s*yo|raftaar|kr\$na|krsna|seedhe\s*maut|talha\s*anjum|talhah\s*yunus|young\s*stunners|masoom\s*sharma|bintu\s*pabra|gulzaar\s*chhaniwala|duryodhan\s*rana|ajay\s*hooda|renuka\s*panwar|raju\s*punjabi|sapna\s*choudhary|sumit\s*goswami|khasa\s*aala|dhanda\s*nyoliwala|himesh|rahat\s*fateh|nusrat|shankar\s*mahadevan|amit\s*trivedi|a\.?\s*r\.?\s*rahman|anirudh|tanishk|sachin[\s-]*jigar|mithoon|sachet|parampara|jasleen|neha\s*kakkar|tony\s*kakkar|tulsi\s*kumar|dhvani|asees\s*kaur|stebin\s*ben|akhil|ammy\s*virk|hardy\s*sandhu|jass\s*manak|guru\s*randhawa|mankirt|parmish|kaka|gurnam|harbhajan|kuldeep\s*manak|coke\s*studio|t[\s-]*series|zee\s*music|yrf|sony\s*music\s*india|speed\s*records|saregama|tips\s*official|desimelodies|jatt)\b/i;

const HINGLISH_KEYWORDS_RE =
  /\b(dil|pyaar|pyar|ishq|mohabbat|tera|mera|teri|meri|tum|hum|yaad|zindagi|aankh|aankhein|dhadkan|saath|khuda|rabba|sanam|bewafa|dost|yaar|yaari|chori|chhora|jaat|baba|bhole|haryana|haryanvi|punjab|punjabi|bollywood|mujhe|tujhe|kya|hai|nahi|kyun|kabhi|sapna|raat|baarish|subah|sahiba|husn|jogi|heer|ranjha|mahiya|sajna|channa|deewana|aashiq|aashiqui|mehboob|junoon|suroor|khwab|safar|manzil|sirf|khushi|gham|judai|tanha|alvida|maahi|naina|kudi|munda|gabru|patola|nakhra|saans|pal|lamhe|dua|sajda|rab|bandeya|humdard|chahun|kesariya|agar\s*tum|tujh|kaash|wafa|sitam|befikre)\b/i;

const FOREIGN_GENRE_SPAM_RE =
  /\b(funk\s+do|montagem|phonk\s+brasileiro|pisadinha|sertanejo|forr[oó]|baile\s+funk|trap\s+pl|polski|piosenka|m[uú]sica\s+brasileira|mc\s+[a-z]+\s+funk|automotivo|megafunk)\b/i;

const DEVANAGARI_OR_GURMUKHI_RE = /[\u0900-\u097f\u0a00-\u0a7f]/;

interface ScriptFamily {
  name: string;
  re: RegExp;
}

const FOREIGN_SCRIPT_FAMILIES: ScriptFamily[] = [
  { name: 'polish', re: /[łŁśŚćĆźŹżŻąĄęĘńŃ]/ },
  { name: 'euro_diacritic', re: /[ãÃõÕçÇğĞşŞıİñÑøØåÅäÄöÖüÜß]/ },
  { name: 'cyrillic', re: /[\u0400-\u04ff]/ },
  { name: 'arabic', re: /[\u0600-\u06ff]/ },
  { name: 'cjk_hangul', re: /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/ },
  { name: 'thai', re: /[\u0e00-\u0e7f]/ },
  { name: 'greek', re: /[\u0370-\u03ff]/ },
  { name: 'hebrew', re: /[\u0590-\u05ff]/ },
  { name: 'vietnamese', re: /[\u1ea0-\u1ef9]/ },
];

export function isKnownIndianArtistName(artist: string): boolean {
  if (!artist) return false;
  if (DEVANAGARI_OR_GURMUKHI_RE.test(artist)) return true;
  return INDIAN_ARTIST_CUES_RE.test(artist);
}

function isTrackLikelyIndian(track: Pick<Track, 'title' | 'artist' | 'album' | 'language'>): boolean {
  const lang = (track.language || '').trim().toLowerCase();
  if (lang && INDIAN_LANGUAGES.has(lang)) return true;
  const combined = `${track.title || ''} ${track.artist || ''} ${track.album || ''}`;
  if (DEVANAGARI_OR_GURMUKHI_RE.test(combined)) return true;
  if (INDIAN_ARTIST_CUES_RE.test(combined)) return true;
  if (HINGLISH_KEYWORDS_RE.test(track.title || '')) return true;
  return false;
}

export function detectTrackContext(
  track: Pick<Track, 'title' | 'artist' | 'album' | 'language'> | null | undefined,
  recentHistory: Array<Pick<Track, 'title' | 'artist' | 'album' | 'language'>> = [],
): ListeningContext {
  if (track && isTrackLikelyIndian(track)) {
    return 'indian';
  }

  const lang = (track?.language || '').trim().toLowerCase();
  const sample = recentHistory.slice(0, 20);
  const indianCount = sample.filter((t) => isTrackLikelyIndian(t)).length;
  const indianRatio = sample.length > 0 ? indianCount / sample.length : 0;

  if (lang === 'english') {
    return indianRatio >= 0.65 ? 'mixed' : 'english';
  }

  if (indianRatio >= 0.4) return 'indian';
  if (sample.length >= 4 && indianRatio === 0) return 'english';
  return 'mixed';
}

function getActiveScriptFamilies(
  referenceTracks: Array<Pick<Track, 'title' | 'artist'>>,
): Set<string> {
  const allowed = new Set<string>();
  for (const t of referenceTracks) {
    const text = `${t.title || ''} ${t.artist || ''}`;
    for (const fam of FOREIGN_SCRIPT_FAMILIES) {
      if (fam.re.test(text)) allowed.add(fam.name);
    }
  }
  return allowed;
}

/**
 * Hard final language & script safety gate run before ANY track enters UP NEXT or Home mixes.
 * Rejects foreign diacritics/scripts (Polish, Portuguese, Cyrillic, Arabic, CJK, etc.)
 * unless the user's current track or recent 20 played songs use them.
 */
export function passesLanguageSafetyGate(
  track: Track,
  context: ListeningContext,
  referenceTracks: Array<Pick<Track, 'title' | 'artist'>>,
  allowedScripts?: Set<string>,
): boolean {
  if (!track || !track.title) return false;
  if (isTrackDismissed(track) || isTrackEarlySkippedTwice(track)) return false;

  const text = `${track.title || ''} ${track.artist || ''}`;
  const activeScripts = allowedScripts || getActiveScriptFamilies(referenceTracks);

  for (const fam of FOREIGN_SCRIPT_FAMILIES) {
    if (fam.re.test(text) && !activeScripts.has(fam.name)) {
      return false;
    }
  }

  if (context === 'indian' && FOREIGN_GENRE_SPAM_RE.test(text)) {
    return false;
  }

  return true;
}

export function applyLanguageSafetyGate(
  tracks: Track[],
  context: ListeningContext,
  referenceTracks: Array<Pick<Track, 'title' | 'artist'>>,
): Track[] {
  if (tracks.length === 0) return tracks;
  const activeScripts = getActiveScriptFamilies(referenceTracks);
  return tracks.filter((t) => passesLanguageSafetyGate(t, context, referenceTracks, activeScripts));
}

// ============================================================================
// Algo Mode State (default 'hybrid' + one-time v2 migration)
// ============================================================================

function readInitialAlgoMode(): AlgoMode {
  try {
    if (!localStorage.getItem(ALGO_MIGRATION_V2_KEY)) {
      localStorage.setItem(ALGO_MIGRATION_V2_KEY, '1');
      localStorage.setItem(ALGO_MODE_STORAGE_KEY, 'hybrid');
      return 'hybrid';
    }
    const saved = localStorage.getItem(ALGO_MODE_STORAGE_KEY);
    if (saved === 'youtube' || saved === 'spotify' || saved === 'hybrid') return saved;
  } catch {
    // ignore
  }
  return 'hybrid';
}

let activeAlgoMode: AlgoMode = readInitialAlgoMode();
const algoSubscribers = new Set<(mode: AlgoMode) => void>();

let lastDiagnostics: RecommendationDiagnostics = {
  mode: activeAlgoMode,
  lastStatus: 'idle',
  lastReason: '',
  seedCount: 0,
  negativeSeedCount: 0,
  updatedAt: 0,
};
const diagSubscribers = new Set<(diag: RecommendationDiagnostics) => void>();

function emitDiagnostics(patch: Partial<RecommendationDiagnostics>): void {
  lastDiagnostics = {
    ...lastDiagnostics,
    ...patch,
    mode: activeAlgoMode,
    updatedAt: Date.now(),
  };
  for (const cb of diagSubscribers) {
    try {
      cb(lastDiagnostics);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getAlgoMode(): AlgoMode {
  return activeAlgoMode;
}

export function setAlgoMode(next: AlgoMode): void {
  if (next === activeAlgoMode) return;
  activeAlgoMode = next;
  try {
    localStorage.setItem(ALGO_MODE_STORAGE_KEY, next);
  } catch {
    // ignore
  }
  scheduleCloudPush({ prefsChanged: true });
  for (const cb of algoSubscribers) {
    try {
      cb(next);
    } catch {
      // ignore subscriber errors
    }
  }
  emitDiagnostics({ mode: next });
}

if (typeof window !== 'undefined') {
  window.addEventListener(CLOUD_SYNC_EVENT, () => {
    const synced = readInitialAlgoMode();
    if (synced !== activeAlgoMode) {
      activeAlgoMode = synced;
      for (const cb of algoSubscribers) {
        try {
          cb(synced);
        } catch {
          // ignore
        }
      }
      emitDiagnostics({ mode: synced });
    }
  });
}

export function subscribeAlgoMode(listener: (mode: AlgoMode) => void): () => void {
  algoSubscribers.add(listener);
  return () => {
    algoSubscribers.delete(listener);
  };
}

export function getRecommendationDiagnostics(): RecommendationDiagnostics {
  return lastDiagnostics;
}

export function subscribeRecommendationDiagnostics(
  listener: (diag: RecommendationDiagnostics) => void,
): () => void {
  diagSubscribers.add(listener);
  listener(lastDiagnostics);
  return () => {
    diagSubscribers.delete(listener);
  };
}

/**
 * Enforces Spotify-style artist spacing so two tracks by the same primary artist
 * are never placed back-to-back whenever an alternative is available.
 */
export function enforceArtistSpacing(tracks: Track[]): Track[] {
  if (tracks.length <= 2) return tracks;
  const remaining = [...tracks];
  const result: Track[] = [];
  let lastArtist = '';

  while (remaining.length > 0) {
    let pickIdx = remaining.findIndex(
      (t) => normalizeArtistKey(t.artist) !== lastArtist,
    );
    if (pickIdx < 0) pickIdx = 0;
    const [picked] = remaining.splice(pickIdx, 1);
    result.push(picked);
    lastArtist = normalizeArtistKey(picked.artist);
  }

  return result;
}

// ============================================================================
// Language-Aware Retrieval Helpers
// ============================================================================

function pickSameContextHistorySeeds(
  currentTrack: Track,
  recentTracks: Track[],
  context: ListeningContext,
  maxSeeds = 2,
): Track[] {
  const curKey = getTrackNormalizedKey(currentTrack);
  const curArtist = normalizeArtistKey(currentTrack.artist);
  const picked: Track[] = [];
  const usedArtists = new Set<string>([curArtist]);

  for (const t of recentTracks) {
    if (!t?.id || t.source === 'local') continue;
    if (isTrackDismissed(t) || isArtistBlockedAsSeed(t.artist)) continue;
    if (getTrackNormalizedKey(t) === curKey) continue;
    const artistKey = normalizeArtistKey(t.artist);
    if (usedArtists.has(artistKey)) continue;

    if (context === 'indian' && !isTrackLikelyIndian(t)) continue;
    if (context === 'english' && isTrackLikelyIndian(t)) continue;

    usedArtists.add(artistKey);
    picked.push(t);
    if (picked.length >= maxSeeds) break;
  }

  return picked;
}

async function resolveSaavnIdForTrack(
  track: Track,
  settings: AppSettings,
): Promise<string> {
  if (track.source === 'saavn') {
    return (track.saavnId || track.id).replace(/^saavn_/, '').trim();
  }
  if ((settings.sourceMode || 'both') === 'youtube') return '';
  try {
    const cleanTitle = track.title.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').trim();
    const primaryArtist = getPrimaryArtist(track.artist);
    const hits = await searchSaavn(`${cleanTitle} ${primaryArtist}`.trim(), {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
      limit: 3,
    });
    const best = hits[0];
    return best ? (best.saavnId || best.id).replace(/^saavn_/, '').trim() : '';
  } catch {
    return '';
  }
}

async function fetchJioSaavnNativeRecs(
  track: Track,
  settings: AppSettings,
  limit = 18,
): Promise<Track[]> {
  if ((settings.sourceMode || 'both') === 'youtube') return [];
  const saavnId = await resolveSaavnIdForTrack(track, settings);
  if (!saavnId) return [];
  return fetchSaavnReco(saavnId, {
    preferredQuality: settings.preferredQuality,
    apiOverride: settings.saavnApiOverride,
    limit,
  });
}

async function fetchYouTubeMultiSeedRadio(
  currentTrack: Track,
  historySeeds: Track[],
  settings: AppSettings,
): Promise<Track[]> {
  if ((settings.sourceMode || 'both') === 'jiosaavn') return [];

  const tasks: Array<Promise<Track[]>> = [fetchRelatedTracks(currentTrack, settings)];
  for (const seed of historySeeds.slice(0, 2)) {
    const vid = seed.source === 'youtube' ? seed.videoId || seed.id.replace(/^yt_/, '') : '';
    if (vid) {
      tasks.push(fetchYouTubeMusicRadio(vid, 12).catch(() => [] as Track[]));
    } else {
      tasks.push(fetchRelatedTracks(seed, settings).then((arr) => arr.slice(0, 10)).catch(() => [] as Track[]));
    }
  }

  const settled = await Promise.allSettled(tasks);
  const combined: Track[] = [];
  for (const res of settled) {
    if (res.status === 'fulfilled') combined.push(...res.value);
  }
  return combined;
}

async function resolveReccoCandidateToTrack(
  candidate: ReccoTrackCandidate,
  settings: AppSettings,
): Promise<Track | null> {
  const sourceMode = settings.sourceMode || 'both';
  const primaryArtist = getPrimaryArtist(candidate.artist);
  const query = `${candidate.title} ${primaryArtist}`.trim();
  if (!query) return null;

  try {
    if (sourceMode === 'jiosaavn') {
      const hits = await searchSaavn(query, {
        preferredQuality: settings.preferredQuality,
        apiOverride: settings.saavnApiOverride,
        limit: 2,
      });
      return hits[0] || null;
    }

    if (sourceMode === 'youtube') {
      const hits = await searchYouTube(query, {
        customInstances: settings.pipedInstances,
        limit: 2,
      });
      return hits[0] || null;
    }

    const saavnHits = await searchSaavn(query, {
      preferredQuality: settings.preferredQuality,
      apiOverride: settings.saavnApiOverride,
      limit: 2,
    }).catch(() => [] as Track[]);
    if (saavnHits[0]) return saavnHits[0];

    const ytHits = await searchYouTube(query, {
      customInstances: settings.pipedInstances,
      limit: 2,
    }).catch(() => [] as Track[]);
    return ytHits[0] || null;
  } catch {
    return null;
  }
}

/**
 * Reranks valid same-language candidates by closeness in ReccoBeats cached audio features
 * (energy / valence / tempo) to the active song, without introducing foreign songs.
 */
function rerankByVibeCloseness(
  candidates: Track[],
  anchorFeatures: ReccoAudioFeatures | undefined,
): Track[] {
  if (!anchorFeatures || candidates.length <= 2) return candidates;
  return candidates
    .map((track, idx) => {
      const feat = getCachedTrackMoodFeatures(track) || undefined;
      const closeness = scoreAudioFeatureCloseness(anchorFeatures, feat);
      return { track, idx, closeness };
    })
    .sort((a, b) => {
      if (Math.abs(b.closeness - a.closeness) > 0.08) return b.closeness - a.closeness;
      return a.idx - b.idx;
    })
    .map((x) => x.track);
}

/**
 * Spotify-style variance blending across valid, language-safe tracks:
 * ~40% close-vibe (active track / reco.getreco reranked)
 * ~35% adjacent artists from user's history
 * ~25% fresh same-language discoveries
 */
function blendVariancePools(
  closeVibe: Track[],
  adjacentHistory: Track[],
  freshDiscoveries: Track[],
  targetCount = 24,
): Track[] {
  const out: Track[] = [];
  const used = new Set<string>();
  const take = (pool: Track[], count: number) => {
    let taken = 0;
    while (pool.length > 0 && taken < count && out.length < targetCount) {
      const item = pool.shift()!;
      if (used.has(item.id)) continue;
      used.add(item.id);
      out.push(item);
      taken += 1;
    }
  };

  while (
    out.length < targetCount &&
    (closeVibe.length > 0 || adjacentHistory.length > 0 || freshDiscoveries.length > 0)
  ) {
    // 4 close / 3 adjacent / 2 fresh (~44 / 33 / 22%)
    take(closeVibe, 2);
    take(adjacentHistory, 2);
    take(freshDiscoveries, 1);
    take(closeVibe, 1);
    take(adjacentHistory, 1);
    take(freshDiscoveries, 1);
    if (closeVibe.length === 0 && adjacentHistory.length === 0 && freshDiscoveries.length === 0) break;
  }

  return out;
}

/**
 * Interleaves YouTube radio (~65%) with Spotify-Style taste discovery (~35%):
 * pattern 2 YT : 1 Spotify.
 */
function interleaveHybrid65_35(ytTracks: Track[], tasteTracks: Track[]): Track[] {
  const out: Track[] = [];
  let yi = 0;
  let ti = 0;
  while (yi < ytTracks.length || ti < tasteTracks.length) {
    if (yi < ytTracks.length) out.push(ytTracks[yi++]);
    if (yi < ytTracks.length) out.push(ytTracks[yi++]);
    if (ti < tasteTracks.length) out.push(tasteTracks[ti++]);
  }
  return out;
}

async function fetchSpotifyStyleTastePool(
  currentTrack: Track,
  recentTracks: Track[],
  context: ListeningContext,
  settings: AppSettings,
): Promise<{
  closeVibe: Track[];
  adjacentHistory: Track[];
  freshDiscoveries: Track[];
  seedCount: number;
  negativeSeedCount: number;
  reason: string;
}> {
  const referenceTracks = [currentTrack, ...recentTracks.slice(0, 20)];
  const historySeeds = pickSameContextHistorySeeds(currentTrack, recentTracks, context, 2);
  const historyArtistKeys = new Set(
    recentTracks.slice(0, 30).map((t) => normalizeArtistKey(t.artist)).filter(Boolean),
  );
  const dismissed = getDismissedTracks().slice(0, 5);
  const positiveSeeds = [currentTrack, ...historySeeds]
    .filter((t) => t.source !== 'local' && !isTrackDismissed(t) && !isArtistBlockedAsSeed(t.artist))
    .slice(0, 5);

  // Run all 3 language-safe sources in parallel:
  // 1) JioSaavn reco.getreco (native Indian/Hindi/Haryanvi/Punjabi station)
  // 2) Multi-seed YouTube RDAMVM (active song + same-context history seeds)
  // 3) Strictly guarded ReccoBeats (seed >= 0.85 + ISRC IN/history guard + audio features)
  const [saavnSettled, ytMultiSettled, reccoSettled] = await Promise.allSettled([
    fetchJioSaavnNativeRecs(currentTrack, settings, 18),
    fetchYouTubeMultiSeedRadio(currentTrack, historySeeds, settings),
    fetchReccoRecommendations(positiveSeeds, dismissed, 20, {
      context,
      allowedArtistKeys: historyArtistKeys,
      isKnownIndianArtist: isKnownIndianArtistName,
    }),
  ]);

  const saavnRecs =
    saavnSettled.status === 'fulfilled'
      ? applyLanguageSafetyGate(saavnSettled.value, context, referenceTracks)
      : [];
  const ytMultiRecs =
    ytMultiSettled.status === 'fulfilled'
      ? applyLanguageSafetyGate(ytMultiSettled.value, context, referenceTracks)
      : [];
  const recco = reccoSettled.status === 'fulfilled' ? reccoSettled.value : null;
  const anchorFeat = recco?.anchorFeatures || getCachedTrackMoodFeatures(currentTrack) || undefined;

  // Resolve up to 5 strictly-guarded ReccoBeats candidates (IN ISRC or user-history artist only)
  let reccoResolved: Track[] = [];
  if (recco?.status === 'ok' && recco.candidates.length > 0) {
    const settled = await Promise.all(
      recco.candidates.slice(0, 5).map((c) => resolveReccoCandidateToTrack(c, settings)),
    );
    reccoResolved = applyLanguageSafetyGate(
      settled.filter((t): t is Track => Boolean(t)),
      context,
      referenceTracks,
    );
  }

  // Partition into 40% close-vibe / 35% adjacent history artist / 25% fresh same-language discovery
  const closeRaw = rerankByVibeCloseness(
    dedupeTracks([...saavnRecs.slice(0, 12), ...ytMultiRecs.slice(0, 8)]),
    anchorFeat,
  );
  const allExtra = dedupeTracks([...saavnRecs.slice(12), ...ytMultiRecs.slice(8), ...reccoResolved]);
  const adjacentHistory: Track[] = [];
  const freshDiscoveries: Track[] = [];

  for (const t of allExtra) {
    if (historyArtistKeys.has(normalizeArtistKey(t.artist))) {
      adjacentHistory.push(t);
    } else {
      freshDiscoveries.push(t);
    }
  }

  const seedCount = Math.max(
    recco?.seedIds.length || 0,
    (saavnRecs.length > 0 ? 1 : 0) + historySeeds.length + 1,
  );
  const parts: string[] = [];
  if (saavnRecs.length > 0) parts.push(`SaavnReco ${saavnRecs.length}`);
  if (ytMultiRecs.length > 0) parts.push(`YTMulti ${ytMultiRecs.length}`);
  if (reccoResolved.length > 0) parts.push(`Recco ${reccoResolved.length}`);

  return {
    closeVibe: closeRaw,
    adjacentHistory,
    freshDiscoveries,
    seedCount,
    negativeSeedCount: recco?.negativeSeedIds.length || 0,
    reason: parts.length > 0 ? `${context.toUpperCase()} (${parts.join(' · ')})` : 'No matches',
  };
}

// ============================================================================
// Unified 3-Mode Recommendation Router (`youtube` | `spotify` | `hybrid`)
// ============================================================================

export async function buildRecommendations(
  currentTrack: Track,
  recentTracks: Track[],
  settings: AppSettings,
  options: {
    mode?: AlgoMode;
    onBackgroundBatch?: (extraTracks: Track[]) => void;
  } = {},
): Promise<Track[]> {
  if (currentTrack.source === 'local') return [];
  const mode = options.mode || activeAlgoMode;
  const referenceTracks = [currentTrack, ...recentTracks.slice(0, 20)];
  const context = detectTrackContext(currentTrack, recentTracks);
  const excludeList = [currentTrack, ...recentTracks.slice(0, 15)];

  // 1) Authenticated YouTube Music Mode (RDAMVM + Related MPTRt tab) OR explicit Pure YouTube Radio
  const ytModeActive =
    mode === 'youtube' || (isYouTubeConnected() && settings.sourceMode !== 'jiosaavn');
  if (ytModeActive) {
    let relatedTabTracks: Track[] = [];
    const ytPromise = fetchRelatedTracks(currentTrack, settings);
    let relPromise: Promise<Track[]> = Promise.resolve([]);
    if (isYouTubeConnected()) {
      const directVid =
        currentTrack.videoId?.trim() ||
        (currentTrack.source === 'youtube' ? currentTrack.id.replace(/^yt_/, '') : '');
      if (directVid && /^[A-Za-z0-9_-]{11}$/.test(directVid)) {
        relPromise = fetchAuthenticatedRelatedTracks(directVid).catch(() => []);
      }
    }
    const [yt, rel] = await Promise.all([ytPromise, relPromise]);
    relatedTabTracks = rel;
    const combined = dedupeTracks([...yt, ...relatedTabTracks]);
    const safe = applyLanguageSafetyGate(combined, context, referenceTracks);
    const spaced = enforceArtistSpacing(filterAndRankTracks(filterOutExistingTracks(safe, excludeList)));
    emitDiagnostics({
      mode,
      context,
      lastStatus: 'yt_only',
      lastReason: isYouTubeConnected()
        ? `YT Auth RDAMVM [${context}] (${yt.length} + ${relatedTabTracks.length} related)`
        : `YouTube RDAMVM [${context}] (${spaced.length} tracks)`,
      seedCount: isArtistBlockedAsSeed(currentTrack.artist) ? 0 : 1,
      negativeSeedCount: 0,
    });
    return spaced;
  }

  // 2) Spotify-Style Language-Safe Taste Engine (Saavn reco.getreco + multi-seed YT + guarded ReccoBeats rerank)
  if (mode === 'spotify') {
    const pool = await fetchSpotifyStyleTastePool(currentTrack, recentTracks, context, settings);
    const blended = blendVariancePools(
      [...pool.closeVibe],
      [...pool.adjacentHistory],
      [...pool.freshDiscoveries],
      24,
    );
    const finalTracks = enforceArtistSpacing(
      filterAndRankTracks(
        applyLanguageSafetyGate(
          filterOutExistingTracks(dedupeTracks(blended), excludeList),
          context,
          referenceTracks,
        ),
      ),
    );

    if (finalTracks.length > 0) {
      emitDiagnostics({
        mode,
        context,
        lastStatus: 'ok',
        lastReason: pool.reason,
        seedCount: pool.seedCount,
        negativeSeedCount: pool.negativeSeedCount,
      });
      return finalTracks;
    }

    const fallbackYt = await fetchRelatedTracks(currentTrack, settings);
    const safeFallback = enforceArtistSpacing(
      filterAndRankTracks(
        applyLanguageSafetyGate(filterOutExistingTracks(fallbackYt, excludeList), context, referenceTracks),
      ),
    );
    emitDiagnostics({
      mode,
      context,
      lastStatus: 'fallback',
      lastReason: `Fallback -> YT Radio (${pool.reason})`,
      seedCount: pool.seedCount,
      negativeSeedCount: pool.negativeSeedCount,
    });
    return safeFallback;
  }

  // 3) Hybrid (Default — 65% YouTube RDAMVM [active + history seed] + 35% Spotify-Style Taste Discovery)
  const historySeeds = pickSameContextHistorySeeds(currentTrack, recentTracks, context, 1);
  const [ytSettled, tasteSettled] = await Promise.allSettled([
    fetchYouTubeMultiSeedRadio(currentTrack, historySeeds, settings),
    fetchSpotifyStyleTastePool(currentTrack, recentTracks, context, settings),
  ]);

  const ytRaw = ytSettled.status === 'fulfilled' ? ytSettled.value : [];
  const ytSafe = applyLanguageSafetyGate(filterAndRankTracks(ytRaw), context, referenceTracks);

  const taste = tasteSettled.status === 'fulfilled' ? tasteSettled.value : null;
  const tasteTracks = taste
    ? blendVariancePools(
        [...taste.closeVibe],
        [...taste.adjacentHistory],
        [...taste.freshDiscoveries],
        18,
      )
    : [];

  const merged = enforceArtistSpacing(
    filterAndRankTracks(
      applyLanguageSafetyGate(
        filterOutExistingTracks(
          dedupeTracks(interleaveHybrid65_35(ytSafe, tasteTracks)),
          excludeList,
        ),
        context,
        referenceTracks,
      ),
    ),
  );

  emitDiagnostics({
    mode,
    context,
    lastStatus: taste && tasteTracks.length > 0 ? 'ok' : 'fallback',
    lastReason:
      taste && tasteTracks.length > 0
        ? `Hybrid 65/35 [${context}] (YT ${ytSafe.length} + Taste ${tasteTracks.length})`
        : `Hybrid YT Radio [${context}] (${ytSafe.length} tracks)`,
    seedCount: taste?.seedCount || 1,
    negativeSeedCount: taste?.negativeSeedCount || 0,
  });

  return merged;
}
