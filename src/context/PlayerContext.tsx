import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import type { AlgoMode, RepeatMode, Track } from '../types/music';
import {
  ensurePlayableTrack,
  findAlternateProviderTrack,
  findJioSaavnFallbackForYouTube,
} from '../services/musicProvider';
import {
  buildRecommendations,
  getAlgoMode,
  setAlgoMode as persistAlgoMode,
  subscribeAlgoMode,
} from '../services/recommendationEngine';
import { sleepTimerService } from '../services/sleepTimerService';
import { getOfflineBlobRecord } from '../services/downloadStore';
import {
  NativeAudio,
  type NativeQueueTrackInput,
} from '../services/nativePlugins';
import { visualizerBridge } from '../services/visualizerBridge';
import {
  addListenSeconds,
  recordEarlySkip as recordStatEarlySkip,
  recordValidPlay,
} from '../services/statsStore';
import { isStreamUrlExpired, resetYouTubeSessionState } from '../services/youtubeApi';
import {
  reportYouTubePlaybackEvent,
  reportYouTubePlaybackProgress,
  startYouTubePlaybackSession,
} from '../services/youtubeAuth';
import {
  clearEarlySkip,
  dismissTrack,
  filterAndRankTracks,
  isTrackDismissed,
  recordEarlySkip,
  undoDismissTrack,
} from '../services/notInterestedStore';
import { dedupeTracks, filterOutExistingTracks } from '../utils/dedupe';
import { triggerHaptic } from '../utils/haptics';
import { findMatchingLocalOfflineTrack } from '../utils/localAudioTrack';
import { useLibrary } from './LibraryContext';
import { useTheme } from './ThemeContext';

const OFFLINE_BANNER_MSG = "You're offline — this song isn't cached";

function isDeviceOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function isOfflineFailure(errText?: string): boolean {
  if (isDeviceOffline()) return true;
  if (!errText) return false;
  return /failed to fetch|networkerror|err_internet_disconnected|network request failed|internet.*disconnected|no internet/i.test(
    errText,
  );
}

const SAAVN_MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36';
const NATIVE_PRELOAD_COUNT = 5;

let nativeQueueArmedCount = 0;
const nativeQueueListeners = new Set<(count: number) => void>();

function setNativeQueueArmedCount(count: number): void {
  const safe = Math.max(0, Math.floor(count));
  if (safe === nativeQueueArmedCount) return;
  nativeQueueArmedCount = safe;
  for (const cb of nativeQueueListeners) {
    try {
      cb(safe);
    } catch {
      // ignore listener errors
    }
  }
}

export function getNativeQueueArmedCount(): number {
  return nativeQueueArmedCount;
}

export function subscribeNativeQueueArmedCount(cb: (count: number) => void): () => void {
  nativeQueueListeners.add(cb);
  cb(nativeQueueArmedCount);
  return () => {
    nativeQueueListeners.delete(cb);
  };
}

interface PlayerContextValue {
  currentTrack: Track | null;
  queue: Track[];
  currentIndex: number;
  isPlaying: boolean;
  isLoadingAudio: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  shuffle: boolean;
  repeat: RepeatMode;
  algoMode: AlgoMode;
  isRefreshingAlgo: boolean;
  switchAlgoMode: (mode: AlgoMode) => Promise<void>;
  isNowPlayingOpen: boolean;
  playbackError: string | null;
  clearPlaybackError: () => void;
  openNowPlaying: () => void;
  closeNowPlaying: () => void;
  playTrack: (track: Track, contextQueue?: Track[]) => Promise<void>;
  playSingleWithRadio: (track: Track) => Promise<void>;
  playCollection: (
    tracks: Track[],
    startIndex?: number,
    options?: { shuffle?: boolean },
  ) => Promise<void>;
  togglePlayPause: () => void;
  playNextTrack: () => void;
  playPrevTrack: () => void;
  seekTo: (seconds: number) => void;
  setVolume: (vol: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  addPlayNext: (track: Track) => void;
  playNext: (track: Track) => void;
  promoteToPlayNext: (index: number) => void;
  addToQueue: (track: Track) => void;
  removeFromQueue: (index: number) => void;
  removeFromQueueWithUndo: (index: number) => void;
  moveQueueItem: (fromIndex: number, toIndex: number) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  clearUpcoming: () => void;
  markNotInterested: (track: Track) => void;
  switchAudioSource: (track?: Track) => Promise<void>;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);

function describeMediaError(err: MediaError | null): string {
  if (!err) return 'Audio stream failed';
  const map: Record<number, string> = {
    1: 'Aborted (MEDIA_ERR_ABORTED)',
    2: 'Network error (MEDIA_ERR_NETWORK)',
    3: 'Decode error (MEDIA_ERR_DECODE)',
    4: 'Source blocked/unsupported (MEDIA_ERR_SRC_NOT_SUPPORTED)',
  };
  return `Audio Error code ${err.code} (${map[err.code] || 'Unknown'})`;
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const {
    settings,
    recentlyPlayed,
    recordRecentPlay,
    notifyStatsChanged,
    showToast,
    clearOfflineToast,
    triggerOpenLibraryTab,
  } = useLibrary();
  const { updateAdaptiveFromArtwork } = useTheme();

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeEngineRef = useRef<'native' | 'web'>('web');
  const nativeTimeRef = useRef(0);
  const nativeDurationRef = useRef(0);
  const nativeHasMediaRef = useRef(false);
  const nativeLoadedTrackIdRef = useRef('');
  const nativeQueueCapableRef = useRef<boolean>(Capacitor.isNativePlatform());
  const nativeSyncSeqRef = useRef(0);
  const nativeSyncTimerRef = useRef<number | null>(null);
  const resolvedQueueTracksRef = useRef<Map<string, Track>>(new Map());
  const activeObjectUrlRef = useRef<string | null>(null);
  const fallbackAttemptRef = useRef<{
    trackId: string;
    bitrateIdx: number;
    triedAlternate: boolean;
    usingOfflineBlob: boolean;
  }>({
    trackId: '',
    bitrateIdx: 0,
    triedAlternate: false,
    usingOfflineBlob: false,
  });
  const ytRefreshAttemptRef = useRef<{
    trackId: string;
    skippedResolvers: string[];
    count: number;
  }>({
    trackId: '',
    skippedResolvers: [],
    count: 0,
  });
  const listenTrackerRef = useRef<{
    trackId: string;
    lastTime: number;
    accumulatedSec: number;
    flushedExtraSec: number;
    recordedPlay: boolean;
    clearedEarlySkip: boolean;
  }>({
    trackId: '',
    lastTime: 0,
    accumulatedSec: 0,
    flushedExtraSec: 0,
    recordedPlay: false,
    clearedEarlySkip: false,
  });
  const playRequestIdRef = useRef(0);
  const fetchingRelatedForRef = useRef('');
  const manualPinnedIdsRef = useRef<Set<string>>(new Set());
  const preFadeVolumeRef = useRef<number | null>(null);
  const recentlyPlayedRef = useRef<Track[]>(recentlyPlayed);
  recentlyPlayedRef.current = recentlyPlayed;
  const mediaSessionInitializedRef = useRef(false);
  const handleStreamErrorRef = useRef<(errText: string, httpStatus?: number) => Promise<void>>(
    async () => {},
  );
  const handleTrackEndedRef = useRef<() => void>(() => {});
  const handleListenProgressRef = useRef<(t: number, dur: number) => void>(() => {});
  const startStreamRef = useRef<(track: Track, allowFallbackReset?: boolean) => Promise<void>>(
    async () => {},
  );
  const lastHiddenAtRef = useRef<number | null>(null);
  const lastHandledTrackRef = useRef<{ id: string; ts: number }>({ id: '', ts: 0 });
  const handleNativeTrackSyncRef = useRef<
    (payload: {
      trackId: string;
      position?: number;
      duration?: number;
      isPlaying?: boolean;
      queuedCount?: number;
      completedTrackIds?: string[];
      pausedAtEndOfMediaItem?: boolean;
    }) => void
  >(() => {});

  const [queue, setQueue] = useState<Track[]>([]);
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(1);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [algoMode, setAlgoModeState] = useState<AlgoMode>(() => getAlgoMode());
  const [isRefreshingAlgo, setIsRefreshingAlgo] = useState(false);
  const [isNowPlayingOpen, setIsNowPlayingOpen] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  useEffect(() => subscribeAlgoMode(setAlgoModeState), []);

  const clearPlaybackError = useCallback(() => setPlaybackError(null), []);

  useEffect(() => {
    if (!playbackError) return;
    const t = window.setTimeout(() => setPlaybackError(null), 4000);
    return () => window.clearTimeout(t);
  }, [playbackError]);

  const queueRef = useRef<Track[]>(queue);
  const currentIndexRef = useRef<number>(currentIndex);
  const shuffleRef = useRef<boolean>(shuffle);
  const repeatModeRef = useRef<RepeatMode>(repeat);
  const originalQueueRef = useRef<Track[] | null>(null);

  queueRef.current = queue;
  currentIndexRef.current = currentIndex;
  shuffleRef.current = shuffle;
  repeatModeRef.current = repeat;

  const stateRef = useRef({
    queue,
    currentIndex,
    currentTrack,
    shuffle,
    repeat,
    settings,
    volume,
  });
  stateRef.current = { queue, currentIndex, currentTrack, shuffle, repeat, settings, volume };

  // Attach Sleep Timer soft 8-second fade-out & guaranteed volume restore hooks
  useEffect(() => {
    const applyFadeFactor = (factor: number) => {
      const clamped = Math.max(0, Math.min(1, factor));
      if (audioRef.current) {
        const base = preFadeVolumeRef.current ?? stateRef.current.volume;
        audioRef.current.volume = Math.max(0, Math.min(1, base * clamped));
      }
      if (Capacitor.isNativePlatform()) {
        if (typeof NativeAudio.setFadeVolume === 'function') {
          NativeAudio.setFadeVolume({ factor: clamped }).catch(() => {});
        } else {
          const base = preFadeVolumeRef.current ?? stateRef.current.volume;
          NativeAudio.setVolume({ volume: Math.max(0, Math.min(1, base * clamped)) }).catch(() => {});
        }
      }
    };

    return sleepTimerService.attachPlayerHooks({
      onFadeStep: (factor) => {
        if (preFadeVolumeRef.current === null) {
          preFadeVolumeRef.current = stateRef.current.volume;
        }
        applyFadeFactor(factor);
      },
      onComplete: (reason) => {
        if (activeEngineRef.current === 'native') {
          NativeAudio.pause().catch(() => {});
        } else {
          audioRef.current?.pause();
        }
        setIsPlaying(false);
        showToast(
          reason === 'end_of_track'
            ? 'Sleep timer paused after track'
            : 'Sleep timer paused playback',
        );
      },
      onRestoreVolume: () => {
        preFadeVolumeRef.current = null;
        applyFadeFactor(1);
      },
      onEndOfTrackModeChange: (enabled) => {
        if (
          Capacitor.isNativePlatform() &&
          typeof NativeAudio.setPauseAtEndOfMediaItems === 'function'
        ) {
          NativeAudio.setPauseAtEndOfMediaItems({ enabled }).catch(() => {});
        }
      },
    });
  }, [showToast]);

  const revokeActiveBlobUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  const getActiveTime = useCallback(() => {
    if (activeEngineRef.current === 'native') return nativeTimeRef.current;
    return audioRef.current?.currentTime || 0;
  }, []);

  const getActiveDuration = useCallback(() => {
    if (activeEngineRef.current === 'native') {
      return nativeDurationRef.current || stateRef.current.currentTrack?.durationSec || 0;
    }
    const d = audioRef.current?.duration;
    return Number.isFinite(d) && d && d > 0
      ? d
      : stateRef.current.currentTrack?.durationSec || 0;
  }, []);

  const stopInactiveEngine = useCallback((targetEngine: 'native' | 'web') => {
    if (targetEngine === 'native') {
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        if (audio.src) {
          audio.removeAttribute('src');
          audio.load();
        }
      }
    } else if (Capacitor.isNativePlatform() && nativeHasMediaRef.current) {
      nativeHasMediaRef.current = false;
      nativeLoadedTrackIdRef.current = '';
      setNativeQueueArmedCount(0);
      NativeAudio.stop().catch(() => {});
    }
  }, []);

  const scheduleNativeQueueSyncRef = useRef<(delayMs?: number) => void>(() => {});

  /**
   * Unified Audio Adapter:
   * - On Android native, plays remote http(s) URLs via Media3 ExoPlayer (custom User-Agent,
   *   NO WebView Origin/CORS headers, native byte-range 206 streaming).
   * - On Web preview OR for local/offline IndexedDB blob: URLs, uses HTML5 <audio>.
   */
  const loadIntoEngine = useCallback(
    async (
      track: Track,
      streamUrl: string,
      options: { startPositionSec?: number; autoPlay?: boolean } = {},
    ) => {
      const startPositionSec =
        options.startPositionSec && options.startPositionSec > 0 ? options.startPositionSec : 0;
      const autoPlay = options.autoPlay ?? true;
      const useNative =
        Capacitor.isNativePlatform() && /^(https?|content|file):\/\//i.test(streamUrl);

      activeEngineRef.current = useNative ? 'native' : 'web';
      visualizerBridge.setActiveEngine(activeEngineRef.current);
      stopInactiveEngine(activeEngineRef.current);

      if (useNative) {
        nativeHasMediaRef.current = true;
        nativeLoadedTrackIdRef.current = track.id;
        lastHandledTrackRef.current = { id: track.id, ts: Date.now() };
        nativeTimeRef.current = startPositionSec;
        nativeDurationRef.current = track.durationSec || 0;
        resolvedQueueTracksRef.current.set(track.id, { ...track, streamUrl });

        const isYouTube = track.source === 'youtube';
        const nativeSource: 'youtube' | 'jiosaavn' | 'local' =
          track.source === 'saavn' ? 'jiosaavn' : track.source === 'local' ? 'local' : 'youtube';
        const userAgent = isYouTube ? track.streamUserAgent || undefined : SAAVN_MOBILE_UA;
        const headers = isYouTube
          ? track.streamHeaders
          : track.source === 'saavn'
            ? { Referer: 'https://www.jiosaavn.com/' }
            : undefined;

        preFadeVolumeRef.current = null;
        await NativeAudio.setVolume({ volume: stateRef.current.volume }).catch(() => {});
        if (typeof NativeAudio.setFadeVolume === 'function') {
          await NativeAudio.setFadeVolume({ factor: 1 }).catch(() => {});
        }
        await NativeAudio.load({
          url: streamUrl,
          id: track.id,
          title: track.title,
          artist: track.artist,
          artwork: track.artworkUrl || '',
          duration: track.durationSec || 0,
          loudnessDb: track.loudnessDb,
          source: nativeSource,
          userAgent,
          headers,
          autoPlay,
          startPositionSec,
        });
        scheduleNativeQueueSyncRef.current(150);
        return;
      }

      const audio = audioRef.current;
      if (!audio) return;
      audio.volume = stateRef.current.volume;
      audio.removeAttribute('crossorigin');
      audio.src = streamUrl;
      audio.load();
      if (startPositionSec > 1) {
        audio.addEventListener(
          'loadedmetadata',
          () => {
            if (startPositionSec < (audio.duration || Infinity)) {
              audio.currentTime = startPositionSec;
            }
          },
          { once: true },
        );
      }
      if (autoPlay) {
        visualizerBridge.resumeWebAudioIfNeeded();
        await audio.play();
      }
    },
    [stopInactiveEngine],
  );

  useEffect(() => {
    const audio = new Audio();
    audio.preload = 'metadata';
    audioRef.current = audio;
    visualizerBridge.attachWebAudioElement(audio);
    return () => {
      audio.pause();
      audio.src = '';
      revokeActiveBlobUrl();
    };
  }, [revokeActiveBlobUrl]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
    if (Capacitor.isNativePlatform()) {
      NativeAudio.setVolume({ volume }).catch(() => {});
    }
  }, [volume]);

  useEffect(() => {
    if (currentTrack) {
      updateAdaptiveFromArtwork(currentTrack.artworkUrl, `${currentTrack.title}_${currentTrack.artist}`);
    }
  }, [currentTrack?.id, currentTrack?.artworkUrl, updateAdaptiveFromArtwork]);

  // Shared listening stats tracker for both HTML5 <audio> and Media3 ExoPlayer
  const handleListenProgress = useCallback(
    (t: number, rawDuration: number) => {
      const active = stateRef.current.currentTrack;
      if (!active) return;

      const tracker = listenTrackerRef.current;
      if (tracker.trackId !== active.id) {
        tracker.trackId = active.id;
        tracker.lastTime = t;
        tracker.accumulatedSec = 0;
        tracker.flushedExtraSec = 0;
        tracker.recordedPlay = false;
        tracker.clearedEarlySkip = false;
        return;
      }

      if (!tracker.clearedEarlySkip && t > 15) {
        tracker.clearedEarlySkip = true;
        clearEarlySkip(active);
      }

      const delta = t - tracker.lastTime;
      tracker.lastTime = t;
      // Ignore seeks / jumps and pauses
      if (delta > 0 && delta < 3) {
        tracker.accumulatedSec += delta;
        const dur = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : active.durationSec;
        const threshold = dur > 0 && dur < 60 ? Math.max(8, dur * 0.5) : 30;

        reportYouTubePlaybackProgress(active, t, dur || active.durationSec, tracker.accumulatedSec);

        if (!tracker.recordedPlay && tracker.accumulatedSec >= threshold) {
          tracker.recordedPlay = true;
          tracker.flushedExtraSec = tracker.accumulatedSec;
          const saved = recordValidPlay(
            { ...active, durationSec: dur || active.durationSec },
            tracker.accumulatedSec,
          );
          if (saved) notifyStatsChanged();
        } else if (tracker.recordedPlay && tracker.accumulatedSec - tracker.flushedExtraSec >= 10) {
          const extra = tracker.accumulatedSec - tracker.flushedExtraSec;
          tracker.flushedExtraSec = tracker.accumulatedSec;
          addListenSeconds(active.id, extra, dur || active.durationSec);
          notifyStatsChanged();
        }
      }
    },
    [notifyStatsChanged],
  );
  handleListenProgressRef.current = handleListenProgress;

  const triggerSmartReplace = useCallback(
    async (active: Track, reason: string): Promise<boolean> => {
      // Never auto-switch YouTube tracks to a different JioSaavn song
      if (active.source === 'youtube') return false;
      if ((stateRef.current.settings.sourceMode || 'both') !== 'both') return false;
      if (!stateRef.current.settings.autoFallback) return false;
      if (fallbackAttemptRef.current.triedAlternate) return false;
      if (active.source === 'local') return false;

      fallbackAttemptRef.current.triedAlternate = true;
      setIsLoadingAudio(true);

      const replacement = await findAlternateProviderTrack(active, stateRef.current.settings);
      if (
        replacement &&
        replacement.streamUrl &&
        stateRef.current.currentTrack?.id === active.id
      ) {
        revokeActiveBlobUrl();
        setCurrentTrack(replacement);
        setQueue((prev) => prev.map((t) => (t.id === active.id ? replacement : t)));
        showToast(
          replacement.source === 'youtube'
            ? 'Switched to YouTube backup'
            : `Switched to JioSaavn ${replacement.qualityLabel}`,
        );
        try {
          await loadIntoEngine(replacement, replacement.streamUrl, { autoPlay: true });
          setIsPlaying(true);
          setIsLoadingAudio(false);
          return true;
        } catch {
          // Fall through to showing original error
        }
      }

      setIsLoadingAudio(false);
      setIsPlaying(false);
      setPlaybackError(reason);
      showToast(reason);
      return false;
    },
    [loadIntoEngine, revokeActiveBlobUrl, showToast],
  );

  const retryTrackWithReset = useCallback(
    async (trackToRetry: Track) => {
      const target = stateRef.current.currentTrack?.id === trackToRetry.id
        ? stateRef.current.currentTrack
        : trackToRetry;
      const vid =
        target.source === 'youtube' ? target.videoId || target.id.replace(/^yt_/, '') : undefined;
      for (const [k, v] of resolvedQueueTracksRef.current.entries()) {
        if (v.source === 'youtube') resolvedQueueTracksRef.current.delete(k);
      }
      setIsLoadingAudio(true);
      setPlaybackError(null);
      await resetYouTubeSessionState({
        videoId: vid,
        clearAllUrls: true,
        refreshVisitor: true,
        reason: 'user tapped Retry',
      });
      await startStreamRef.current(
        { ...target, streamUrl: target.source === 'youtube' ? '' : target.streamUrl },
        true,
      );
    },
    [],
  );

  const showOfflineBanner = useCallback(() => {
    setIsLoadingAudio(false);
    setIsPlaying(false);
    setPlaybackError(null);
    showToast(OFFLINE_BANNER_MSG, {
      variant: 'offline',
      dismissable: true,
      durationMs: 12000,
      actionLabel: 'Play Offline',
      onAction: () => {
        setIsNowPlayingOpen(false);
        triggerOpenLibraryTab('local');
      },
    });
  }, [showToast, triggerOpenLibraryTab]);

  const tryPlayMatchingLocalTrack = useCallback(
    async (target: Track, reqId?: number): Promise<boolean> => {
      if (target.source === 'local') return false;
      const localMatch = await findMatchingLocalOfflineTrack(target);
      if (!localMatch?.streamUrl) return false;
      if (reqId !== undefined && reqId !== playRequestIdRef.current) return true;

      clearOfflineToast();
      revokeActiveBlobUrl();
      setCurrentTrack(localMatch);
      setCurrentTime(0);
      setDuration(localMatch.durationSec || target.durationSec || 0);
      await loadIntoEngine(localMatch, localMatch.streamUrl, { autoPlay: true });
      if (reqId === undefined || reqId === playRequestIdRef.current) {
        setIsPlaying(true);
        setIsLoadingAudio(false);
        showToast(`Playing offline copy · ${localMatch.title}`);
      }
      return true;
    },
    [clearOfflineToast, loadIntoEngine, revokeActiveBlobUrl, showToast],
  );

  // Shared error recovery pipeline (offline guard -> JioSaavn step-down -> YouTube client/expiry refresh -> JioSaavn auto-recovery -> Smart Replace)
  const handleStreamError = useCallback(
    async (errText: string, httpStatus?: number) => {
      const active = stateRef.current.currentTrack;
      if (!active) return;

      if (fallbackAttemptRef.current.usingOfflineBlob) {
        setIsLoadingAudio(false);
        setIsPlaying(false);
        setPlaybackError(`Offline file error: ${errText}`);
        showToast(`Offline file error: ${errText}`, { variant: 'error', durationMs: 8000 });
        return;
      }

      if (active.source !== 'local' && isOfflineFailure(errText)) {
        const matched = await tryPlayMatchingLocalTrack(active);
        if (!matched) showOfflineBanner();
        return;
      }

      if (fallbackAttemptRef.current.trackId !== active.id) {
        fallbackAttemptRef.current = {
          trackId: active.id,
          bitrateIdx: 0,
          triedAlternate: false,
          usingOfflineBlob: false,
        };
      }

      // 1) Step down JioSaavn bitrates first (320k -> 160k -> unmodified decrypted URL)
      if (active.source === 'saavn' && active.fallbackUrls && active.fallbackUrls.length > 1) {
        const nextBitrateIdx = fallbackAttemptRef.current.bitrateIdx + 1;
        if (nextBitrateIdx < active.fallbackUrls.length) {
          fallbackAttemptRef.current.bitrateIdx = nextBitrateIdx;
          const nextOpt = active.fallbackUrls[nextBitrateIdx];
          const updatedTrack: Track = {
            ...active,
            streamUrl: nextOpt.url,
            qualityLabel: nextOpt.quality,
            sourceDetail: `JioSaavn · ${nextOpt.quality.replace('k', ' kbps')}`,
          };
          setCurrentTrack(updatedTrack);
          showToast(`Stepped down to ${nextOpt.quality}`);
          try {
            await loadIntoEngine(updatedTrack, nextOpt.url, { autoPlay: true });
          } catch {
            // let next error event continue recovery
          }
          return;
        }
      }

      // 2) YouTube stream expired or returned 403/source error -> auto-failover across clients
      //    (VISIONOS -> IOS -> WEB_REMIX -> Piped) and resume cleanly at current playback timestamp.
      if (active.source === 'youtube') {
        if (ytRefreshAttemptRef.current.trackId !== active.id) {
          ytRefreshAttemptRef.current = {
            trackId: active.id,
            skippedResolvers: [],
            count: 0,
          };
        }

        const wasExpired = isStreamUrlExpired(active.streamUrl, active.streamExpiresAt);
        const attemptNum = ytRefreshAttemptRef.current.count + 1;
        if (attemptNum <= 3) {
          const skip = [...ytRefreshAttemptRef.current.skippedResolvers];
          if (
            !wasExpired &&
            active.streamResolver &&
            !skip.includes(active.streamResolver)
          ) {
            skip.push(active.streamResolver);
          }
          ytRefreshAttemptRef.current = {
            trackId: active.id,
            skippedResolvers: skip,
            count: attemptNum,
          };

          const resumePos = getActiveTime();
          setIsLoadingAudio(true);
          showToast(
            httpStatus === 403
              ? `HTTP 403 — switching YouTube client (${attemptNum}/3)…`
              : `Switching YouTube stream client (${attemptNum}/3)…`,
          );

          const refreshed = await ensurePlayableTrack(active, stateRef.current.settings, {
            forceFreshYouTube: true,
            forceRefreshPoToken: true,
            forceRefreshConfig: attemptNum === 1,
            skipResolvers: skip,
          });
          if (refreshed.streamUrl && stateRef.current.currentTrack?.id === active.id) {
            setCurrentTrack(refreshed);
            setQueue((prev) => prev.map((t) => (t.id === active.id ? refreshed : t)));
            try {
              await loadIntoEngine(refreshed, refreshed.streamUrl, {
                autoPlay: true,
                startPositionSec: resumePos > 1 ? resumePos : 0,
              });
              setIsPlaying(true);
              setIsLoadingAudio(false);
              return;
            } catch (retryLoadErr) {
              const retryMsg =
                retryLoadErr instanceof Error ? retryLoadErr.message : String(retryLoadErr);
              if (isOfflineFailure(retryMsg)) {
                const matched = await tryPlayMatchingLocalTrack(active);
                if (!matched) showOfflineBanner();
                return;
              }
              setIsLoadingAudio(false);
              setIsPlaying(false);
              setPlaybackError(retryMsg || errText);
              showToast(retryMsg || errText, {
                variant: 'error',
                durationMs: 12000,
                actionLabel: 'Retry',
                onAction: () => void retryTrackWithReset(active),
              });
              return;
            }
          }
        }

        if (isDeviceOffline()) {
          const matched = await tryPlayMatchingLocalTrack(active);
          if (!matched) showOfflineBanner();
          return;
        }

        // All YouTube retries exhausted — try automatic high-confidence JioSaavn audio fallback
        const saavnBackup = await findJioSaavnFallbackForYouTube(
          active,
          stateRef.current.settings,
        );
        if (saavnBackup?.streamUrl && stateRef.current.currentTrack?.id === active.id) {
          const resumePos = getActiveTime();
          revokeActiveBlobUrl();
          setCurrentTrack(saavnBackup);
          setQueue((prev) => prev.map((t) => (t.id === active.id ? saavnBackup : t)));
          try {
            await loadIntoEngine(saavnBackup, saavnBackup.streamUrl, {
              autoPlay: true,
              startPositionSec: resumePos > 1 ? resumePos : 0,
            });
            setIsPlaying(true);
            setIsLoadingAudio(false);
            showToast('Playing JioSaavn backup');
            return;
          } catch {
            // Fall through to error banner with Retry
          }
        }
      }

      if (isOfflineFailure(errText)) {
        const matched = await tryPlayMatchingLocalTrack(active);
        if (!matched) showOfflineBanner();
        return;
      }

      // 3) Bloomee-style Smart Replace (alternate source closest duration match)
      const replaced = await triggerSmartReplace(active, errText);
      if (!replaced) {
        setIsLoadingAudio(false);
        setIsPlaying(false);
        setPlaybackError(errText);
        showToast(errText, {
          variant: 'error',
          durationMs: 12000,
          actionLabel: 'Retry',
          onAction: () => void retryTrackWithReset(active),
        });
      }
    },
    [
      getActiveTime,
      loadIntoEngine,
      retryTrackWithReset,
      revokeActiveBlobUrl,
      showOfflineBanner,
      showToast,
      triggerSmartReplace,
      tryPlayMatchingLocalTrack,
    ],
  );
  handleStreamErrorRef.current = handleStreamError;

  const startStream = useCallback(
    async (track: Track, allowFallbackReset = true) => {
      const reqId = ++playRequestIdRef.current;
      setPlaybackError(null);
      setIsLoadingAudio(true);

      if (allowFallbackReset) {
        fallbackAttemptRef.current = {
          trackId: track.id,
          bitrateIdx: 0,
          triedAlternate: false,
          usingOfflineBlob: false,
        };
        ytRefreshAttemptRef.current = {
          trackId: track.id,
          skippedResolvers: [],
          count: 0,
        };
        listenTrackerRef.current = {
          trackId: track.id,
          lastTime: 0,
          accumulatedSec: 0,
          flushedExtraSec: 0,
          recordedPlay: false,
          clearedEarlySkip: false,
        };
      }

      try {
        // 1) Check IndexedDB for offline downloaded or local device audio first!
        const offline = await getOfflineBlobRecord(track.id);
        if (reqId !== playRequestIdRef.current) return;

        if (offline?.blob) {
          clearOfflineToast();
          revokeActiveBlobUrl();
          const objectUrl = URL.createObjectURL(offline.blob);
          activeObjectUrlRef.current = objectUrl;
          fallbackAttemptRef.current.usingOfflineBlob = true;

          const cachedArt = offline.localArtwork || track.localArtwork;
          const offlineTrack: Track = {
            ...track,
            streamUrl: objectUrl,
            localArtwork: cachedArt,
            artworkUrl: cachedArt || track.artworkUrl,
            sourceDetail: track.source === 'local' ? track.sourceDetail || 'Local Device' : 'Offline · Saved',
          };
          setCurrentTrack(offlineTrack);
          setCurrentTime(0);
          setDuration(track.durationSec || 0);
          await loadIntoEngine(offlineTrack, objectUrl, { autoPlay: true });
          if (reqId === playRequestIdRef.current) {
            setIsPlaying(true);
            setIsLoadingAudio(false);
          }
          return;
        }

        // 1.5) Direct native Android local phone audio (MediaStore content:// or cache file://)
        if (track.source === 'local' && /^(content|file):\/\//i.test(track.streamUrl || '')) {
          clearOfflineToast();
          setCurrentTrack(track);
          setCurrentTime(0);
          setDuration(track.durationSec || 0);
          await loadIntoEngine(track, track.streamUrl, { autoPlay: true });
          if (reqId === playRequestIdRef.current) {
            setIsPlaying(true);
            setIsLoadingAudio(false);
          }
          return;
        }

        // 1.8) Offline guard: try local matching copy first, otherwise show calm Offline Banner + Play Offline
        if (isDeviceOffline()) {
          const matched = await tryPlayMatchingLocalTrack(track, reqId);
          if (reqId !== playRequestIdRef.current) return;
          if (!matched) showOfflineBanner();
          return;
        }

        // 2) Obey Music Sources setting (never call a disabled provider API)
        const sourceMode = stateRef.current.settings.sourceMode || 'both';
        if (sourceMode === 'youtube' && track.source === 'saavn') {
          const msg = 'JioSaavn is turned off in Settings (YouTube Only mode)';
          if (reqId === playRequestIdRef.current) {
            setIsLoadingAudio(false);
            setIsPlaying(false);
            setPlaybackError(msg);
            showToast(msg, { variant: 'error', durationMs: 6000 });
          }
          return;
        }
        if (sourceMode === 'jiosaavn' && track.source === 'youtube') {
          const msg = 'YouTube is turned off in Settings (JioSaavn Only mode)';
          if (reqId === playRequestIdRef.current) {
            setIsLoadingAudio(false);
            setIsPlaying(false);
            setPlaybackError(msg);
            showToast(msg, { variant: 'error', durationMs: 6000 });
          }
          return;
        }

        // 3) Resolve stream URL fresh (on-demand Saavn details or fresh non-expired YouTube InnerTube URL)
        const playable = await ensurePlayableTrack(track, stateRef.current.settings, {
          forceFreshYouTube: track.source === 'youtube',
        });
        if (reqId !== playRequestIdRef.current) return;

        if (!playable.streamUrl) {
          if (isDeviceOffline()) {
            const matched = await tryPlayMatchingLocalTrack(track, reqId);
            if (reqId !== playRequestIdRef.current) return;
            if (!matched) showOfflineBanner();
            return;
          }

          if (track.source === 'youtube') {
            // Auto-recover via high-confidence JioSaavn audio match (zero dead-ends)
            const saavnBackup = await findJioSaavnFallbackForYouTube(
              track,
              stateRef.current.settings,
            );
            if (reqId !== playRequestIdRef.current) return;
            if (saavnBackup?.streamUrl) {
              revokeActiveBlobUrl();
              setCurrentTrack(saavnBackup);
              setQueue((prev) => prev.map((t) => (t.id === track.id ? saavnBackup : t)));
              setCurrentTime(0);
              setDuration(saavnBackup.durationSec || track.durationSec || 0);
              await loadIntoEngine(saavnBackup, saavnBackup.streamUrl, { autoPlay: true });
              if (reqId === playRequestIdRef.current) {
                setIsPlaying(true);
                if (activeEngineRef.current === 'web') {
                  setIsLoadingAudio(false);
                }
                showToast('Playing JioSaavn backup');
              }
              return;
            }

            if (isDeviceOffline()) {
              const matched = await tryPlayMatchingLocalTrack(track, reqId);
              if (reqId !== playRequestIdRef.current) return;
              if (!matched) showOfflineBanner();
              return;
            }

            const msg = 'Could not resolve playable YouTube stream (check Diagnostics)';
            if (reqId === playRequestIdRef.current) {
              setIsLoadingAudio(false);
              setIsPlaying(false);
              setPlaybackError(msg);
              showToast(msg, {
                variant: 'error',
                durationMs: 12000,
                actionLabel: 'Retry',
                onAction: () => void retryTrackWithReset(track),
              });
            }
            return;
          }
          const replaced = await triggerSmartReplace(
            track,
            'Could not resolve audio stream for this track',
          );
          if (!replaced && reqId === playRequestIdRef.current) {
            if (isDeviceOffline()) {
              const matched = await tryPlayMatchingLocalTrack(track, reqId);
              if (reqId !== playRequestIdRef.current) return;
              if (!matched) showOfflineBanner();
              return;
            }
            setIsLoadingAudio(false);
            setIsPlaying(false);
            setPlaybackError('Could not resolve audio stream for this track');
            showToast('Could not resolve audio stream for this track', {
              variant: 'error',
              durationMs: 12000,
              actionLabel: 'Retry',
              onAction: () => void retryTrackWithReset(track),
            });
          }
          return;
        }

        revokeActiveBlobUrl();
        setCurrentTrack(playable);
        setQueue((prev) => prev.map((t) => (t.id === track.id ? playable : t)));
        setCurrentTime(0);
        setDuration(playable.durationSec || 0);

        await loadIntoEngine(playable, playable.streamUrl, { autoPlay: true });
        if (reqId === playRequestIdRef.current) {
          setIsPlaying(true);
          if (activeEngineRef.current === 'web') {
            setIsLoadingAudio(false);
          }
        }
      } catch (err) {
        if (reqId === playRequestIdRef.current) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg && !msg.includes('interrupted') && !msg.includes('aborted')) {
            if (isOfflineFailure(msg)) {
              const matched = await tryPlayMatchingLocalTrack(track, reqId);
              if (reqId !== playRequestIdRef.current) return;
              if (!matched) showOfflineBanner();
              return;
            }
            setIsLoadingAudio(false);
            setPlaybackError(msg);
            showToast(msg, {
              variant: 'error',
              durationMs: 12000,
              actionLabel: 'Retry',
              onAction: () => void retryTrackWithReset(track),
            });
          }
        }
      }
    },
    [
      clearOfflineToast,
      loadIntoEngine,
      retryTrackWithReset,
      revokeActiveBlobUrl,
      showOfflineBanner,
      showToast,
      triggerSmartReplace,
      tryPlayMatchingLocalTrack,
    ],
  );
  startStreamRef.current = startStream;

  const fisherYatesShuffle = useCallback((items: Track[]): Track[] => {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }, []);

  const playTrack = useCallback(
    async (track: Track, contextQueue?: Track[]) => {
      const isPlaylistQueue = Boolean(contextQueue && contextQueue.length > 0);
      if (isPlaylistQueue && contextQueue) {
        const cleanQueue = dedupeTracks(contextQueue);
        const existingIdx = cleanQueue.findIndex((t) => t.id === track.id);
        const ordered =
          existingIdx !== -1 ? cleanQueue : dedupeTracks([track, ...cleanQueue]);
        const targetIdx = ordered.findIndex((t) => t.id === track.id);
        const safeIdx = targetIdx >= 0 ? targetIdx : 0;

        originalQueueRef.current = ordered;
        if (shuffleRef.current && ordered.length > 2) {
          const current = ordered[safeIdx];
          const rest = ordered.filter((_, i) => i !== safeIdx);
          const shuffledQueue = [current, ...fisherYatesShuffle(rest)];
          queueRef.current = shuffledQueue;
          currentIndexRef.current = 0;
          setQueue(shuffledQueue);
          setCurrentIndex(0);
        } else {
          queueRef.current = ordered;
          currentIndexRef.current = safeIdx;
          setQueue(ordered);
          setCurrentIndex(safeIdx);
        }
      } else {
        // Single-track play (Search, Speed Dial, Home shelf cards):
        // clear stale UP NEXT immediately so old search/queue items never linger
        fetchingRelatedForRef.current = '';
        manualPinnedIdsRef.current.clear();
        originalQueueRef.current = [track];
        queueRef.current = [track];
        currentIndexRef.current = 0;
        setQueue([track]);
        setCurrentIndex(0);
      }

      setCurrentTrack(track);
      recordRecentPlay(track);
      startYouTubePlaybackSession(track);

      // Immediately start 3-way recommendation fill (YT Radio / Spotify-Style ReccoBeats / Hybrid)
      const sourceMode = stateRef.current.settings.sourceMode || 'both';
      const sourceAllowed =
        sourceMode === 'both' ||
        (sourceMode === 'youtube' && track.source === 'youtube') ||
        (sourceMode === 'jiosaavn' && track.source === 'saavn');

      if (!isPlaylistQueue && track.source !== 'local' && sourceAllowed) {
        fetchingRelatedForRef.current = track.id;
        const appendBatch = (incoming: Track[]) => {
          if (stateRef.current.currentTrack?.id !== track.id) return;
          const cleaned = filterAndRankTracks(incoming);
          if (cleaned.length === 0) return;
          const prepared = shuffleRef.current ? fisherYatesShuffle(cleaned) : cleaned;
          setQueue((prev) => {
            const fresh = filterOutExistingTracks(prepared, prev);
            if (fresh.length === 0) return prev;
            const nextQ = [...prev, ...fresh];
            queueRef.current = nextQ;
            if (originalQueueRef.current) {
              const origFresh = filterOutExistingTracks(cleaned, originalQueueRef.current);
              if (origFresh.length > 0) {
                originalQueueRef.current = [...originalQueueRef.current, ...origFresh];
              }
            }
            return nextQ;
          });
        };

        buildRecommendations(track, recentlyPlayedRef.current, stateRef.current.settings, {
          onBackgroundBatch: appendBatch,
        })
          .then(appendBatch)
          .catch(() => {});
      }

      await startStream(track, true);
    },
    [fisherYatesShuffle, recordRecentPlay, startStream],
  );

  const playSingleWithRadio = useCallback(
    async (track: Track) => {
      await playTrack(track);
    },
    [playTrack],
  );

  const playCollection = useCallback(
    async (tracks: Track[], startIndex = 0, options?: { shuffle?: boolean }) => {
      if (!tracks || tracks.length === 0) return;

      if (options?.shuffle === true) {
        const cleanQueue = dedupeTracks(tracks);
        if (cleanQueue.length === 0) return;
        const shuffledQueue = fisherYatesShuffle(cleanQueue);
        shuffleRef.current = true;
        setShuffle(true);
        originalQueueRef.current = cleanQueue;
        queueRef.current = shuffledQueue;
        currentIndexRef.current = 0;
        setQueue(shuffledQueue);
        setCurrentIndex(0);
        setCurrentTrack(shuffledQueue[0]);
        recordRecentPlay(shuffledQueue[0]);
        startYouTubePlaybackSession(shuffledQueue[0]);
        await startStream(shuffledQueue[0], true);
        return;
      }

      if (options?.shuffle === false) {
        shuffleRef.current = false;
        setShuffle(false);
      }

      const clampedIndex = Math.max(0, Math.min(startIndex, tracks.length - 1));
      await playTrack(tracks[clampedIndex], tracks);
    },
    [fisherYatesShuffle, playTrack, recordRecentPlay, startStream],
  );

  const playIndex = useCallback(
    async (idx: number) => {
      const q = queueRef.current;
      if (idx < 0 || idx >= q.length) return;
      const target = q[idx];
      currentIndexRef.current = idx;
      setCurrentIndex(idx);
      setCurrentTrack(target);
      recordRecentPlay(target);
      startYouTubePlaybackSession(target);
      await startStream(target, true);
    },
    [recordRecentPlay, startStream],
  );

  const playNextTrack = useCallback(() => {
    const active = stateRef.current.currentTrack;
    const tracker = listenTrackerRef.current;
    const elapsed = getActiveTime();
    if (active) {
      reportYouTubePlaybackEvent('skipped', elapsed);
    }
    if (
      active &&
      tracker.trackId === active.id &&
      !tracker.recordedPlay &&
      tracker.accumulatedSec >= 1
    ) {
      recordEarlySkip(active);
      recordStatEarlySkip(active);
      notifyStatsChanged();
    }

    const q = queueRef.current;
    const idx = currentIndexRef.current;
    const rep = repeatModeRef.current;
    if (q.length === 0) return;

    if (idx >= 0 && q[idx] && elapsed > 0.5 && elapsed <= 15) {
      recordEarlySkip(q[idx]);
    }

    // Because upcoming tracks after currentIndex are already Fisher-Yates shuffled when Shuffle is ON,
    // advancing to idx + 1 always plays the exact next track shown at the top of UP NEXT.
    if (idx + 1 < q.length) {
      const nextTrack = q[idx + 1];
      const cachedNext = resolvedQueueTracksRef.current.get(nextTrack.id);
      const cachedFresh =
        Boolean(cachedNext?.streamUrl && /^https?:\/\//i.test(cachedNext.streamUrl)) &&
        (cachedNext?.source !== 'youtube' ||
          !isStreamUrlExpired(cachedNext.streamUrl, cachedNext.streamExpiresAt));
      if (
        Capacitor.isNativePlatform() &&
        activeEngineRef.current === 'native' &&
        nativeQueueCapableRef.current &&
        typeof NativeAudio.skipNext === 'function' &&
        cachedFresh
      ) {
        NativeAudio.skipNext()
          .then((res) => {
            if (!res?.skipped) void playIndex(idx + 1);
          })
          .catch(() => void playIndex(idx + 1));
        return;
      }
      playIndex(idx + 1);
    } else if (rep === 'all') {
      playIndex(0);
    } else if (rep === 'one' && q[idx]) {
      playIndex(idx);
    } else {
      if (activeEngineRef.current === 'native') {
        NativeAudio.pause().catch(() => {});
      } else {
        audioRef.current?.pause();
      }
      setIsPlaying(false);
    }
  }, [getActiveTime, notifyStatsChanged, playIndex]);

  const handleTrackEnded = useCallback(() => {
    reportYouTubePlaybackEvent('ended', getActiveTime());
    // End of Current Track Sleep Timer pauses cleanly right when the active song finishes
    if (sleepTimerService.consumeTrackEnded()) {
      if (activeEngineRef.current === 'native') {
        NativeAudio.pause().catch(() => {});
      } else {
        audioRef.current?.pause();
      }
      setIsPlaying(false);
      showToast('Sleep timer paused after track');
      return;
    }

    const rep = repeatModeRef.current;
    if (rep === 'one') {
      nativeTimeRef.current = 0;
      setCurrentTime(0);
      setIsPlaying(true);
      if (activeEngineRef.current === 'native') {
        NativeAudio.seek({ positionSec: 0 })
          .then(() => NativeAudio.play())
          .catch(() => {
            const active = stateRef.current.currentTrack;
            if (active) void startStream(active, false);
          });
      } else if (audioRef.current) {
        audioRef.current.currentTime = 0;
        audioRef.current.play().catch(() => {
          const active = stateRef.current.currentTrack;
          if (active) void startStream(active, false);
        });
      }
      return;
    }
    const q = queueRef.current;
    const idx = currentIndexRef.current;
    if (idx + 1 < q.length) {
      playIndex(idx + 1);
    } else if (rep === 'all' && q.length > 0) {
      playIndex(0);
    } else {
      if (activeEngineRef.current === 'native') {
        NativeAudio.pause().catch(() => {});
      } else {
        audioRef.current?.pause();
      }
      setIsPlaying(false);
    }
  }, [getActiveTime, playIndex, showToast, startStream]);
  handleTrackEndedRef.current = handleTrackEnded;

  const seekTo = useCallback(
    (seconds: number) => {
      if (!Number.isFinite(seconds)) return;
      const maxDur = getActiveDuration();
      const clamped = Math.max(0, Math.min(seconds, maxDur > 0 ? maxDur : seconds));

      if (activeEngineRef.current === 'native') {
        nativeTimeRef.current = clamped;
        setCurrentTime(clamped);
        NativeAudio.seek({ positionSec: clamped }).catch(() => {});
        return;
      }

      const audio = audioRef.current;
      if (!audio) return;
      audio.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [getActiveDuration],
  );

  const playPrevTrack = useCallback(() => {
    if (getActiveTime() > 3) {
      seekTo(0);
      return;
    }
    const q = queueRef.current;
    const idx = currentIndexRef.current;
    const rep = repeatModeRef.current;
    if (q.length === 0) return;
    if (idx > 0) {
      const prevTrack = q[idx - 1];
      const cachedPrev = resolvedQueueTracksRef.current.get(prevTrack.id);
      const cachedFresh =
        Boolean(cachedPrev?.streamUrl && /^https?:\/\//i.test(cachedPrev.streamUrl)) &&
        (cachedPrev?.source !== 'youtube' ||
          !isStreamUrlExpired(cachedPrev.streamUrl, cachedPrev.streamExpiresAt));
      if (
        Capacitor.isNativePlatform() &&
        activeEngineRef.current === 'native' &&
        nativeQueueCapableRef.current &&
        typeof NativeAudio.skipPrevious === 'function' &&
        cachedFresh
      ) {
        NativeAudio.skipPrevious()
          .then((res) => {
            if (!res?.skipped) void playIndex(idx - 1);
          })
          .catch(() => void playIndex(idx - 1));
        return;
      }
      playIndex(idx - 1);
    } else if (rep === 'all') {
      playIndex(q.length - 1);
    } else {
      seekTo(0);
    }
  }, [getActiveTime, playIndex, seekTo]);

  const resumePlayback = useCallback(() => {
    const active = stateRef.current.currentTrack;
    if (!active) return;

    if (activeEngineRef.current === 'native') {
      if (!nativeHasMediaRef.current || (active.source === 'youtube' && isStreamUrlExpired(active.streamUrl, active.streamExpiresAt))) {
        startStream(active, false);
        return;
      }
      NativeAudio.play()
        .then(() => setIsPlaying(true))
        .catch(() => startStream(active, false));
      return;
    }

    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.src || (active.source === 'youtube' && isStreamUrlExpired(active.streamUrl, active.streamExpiresAt))) {
      startStream(active, false);
      return;
    }
    audio
      .play()
      .then(() => setIsPlaying(true))
      .catch(() => startStream(active, false));
  }, [startStream]);

  const pausePlayback = useCallback(() => {
    reportYouTubePlaybackEvent('paused', getActiveTime());
    if (activeEngineRef.current === 'native') {
      NativeAudio.pause().catch(() => {});
    } else {
      audioRef.current?.pause();
    }
    setIsPlaying(false);
  }, [getActiveTime]);

  const togglePlayPause = useCallback(() => {
    if (!stateRef.current.currentTrack) return;
    if (isPlaying) {
      pausePlayback();
    } else {
      resumePlayback();
    }
  }, [isPlaying, pausePlayback, resumePlayback]);

  const isTrackStreamFresh = useCallback((t: Track): boolean => {
    if (!t.streamUrl || !/^(https?|content|file):\/\//i.test(t.streamUrl)) return false;
    if (t.source === 'youtube' && isStreamUrlExpired(t.streamUrl, t.streamExpiresAt)) {
      return false;
    }
    return true;
  }, []);

  const syncUpcomingNativeQueue = useCallback(async () => {
    if (
      !Capacitor.isNativePlatform() ||
      !nativeQueueCapableRef.current ||
      activeEngineRef.current !== 'native' ||
      !nativeHasMediaRef.current
    ) {
      return;
    }
    if (typeof NativeAudio.setUpcomingQueue !== 'function') {
      nativeQueueCapableRef.current = false;
      setNativeQueueArmedCount(0);
      return;
    }

    const activeTrack = stateRef.current.currentTrack;
    if (!activeTrack || nativeLoadedTrackIdRef.current !== activeTrack.id) {
      return;
    }

    const seq = ++nativeSyncSeqRef.current;
    const q = queueRef.current;
    const ci = currentIndexRef.current;
    if (ci < 0 || ci >= q.length) return;

    const candidates = q
      .slice(ci + 1, ci + 1 + NATIVE_PRELOAD_COUNT)
      .filter((t) => t.id !== activeTrack.id);

    if (candidates.length === 0) {
      try {
        await NativeAudio.setUpcomingQueue({ tracks: [] });
        if (seq === nativeSyncSeqRef.current) {
          setNativeQueueArmedCount(0);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/not implemented|unimplemented/i.test(msg)) {
          nativeQueueCapableRef.current = false;
          setNativeQueueArmedCount(0);
        }
      }
      return;
    }

    const sourceMode = stateRef.current.settings.sourceMode || 'both';
    const resolvedItems = await Promise.all(
      candidates.map(async (cand): Promise<Track | null> => {
        if (cand.source === 'local') {
          return /^(content|file):\/\//i.test(cand.streamUrl || '') ? cand : null;
        }
        if (sourceMode === 'youtube' && cand.source === 'saavn') return null;
        if (sourceMode === 'jiosaavn' && cand.source === 'youtube') return null;

        // Skip tracks that only live as offline WebView blobs (ExoPlayer can't read blob: URLs)
        try {
          const offline = await getOfflineBlobRecord(cand.id);
          if (offline?.blob) return null;
        } catch {
          // ignore
        }

        const cached = resolvedQueueTracksRef.current.get(cand.id);
        if (cached && isTrackStreamFresh(cached)) {
          return cached;
        }
        if (isTrackStreamFresh(cand)) {
          resolvedQueueTracksRef.current.set(cand.id, cand);
          return cand;
        }

        try {
          const playable = await ensurePlayableTrack(cand, stateRef.current.settings, {
            forceFreshYouTube: false,
          });
          if (playable && isTrackStreamFresh(playable)) {
            resolvedQueueTracksRef.current.set(playable.id, playable);
            return playable;
          }
        } catch {
          // One failing candidate must never block the rest of the queue
        }
        return null;
      }),
    );

    if (seq !== nativeSyncSeqRef.current) return;
    if (
      activeEngineRef.current !== 'native' ||
      !nativeHasMediaRef.current ||
      stateRef.current.currentTrack?.id !== activeTrack.id
    ) {
      return;
    }

    const payload: NativeQueueTrackInput[] = [];
    for (const playable of resolvedItems) {
      if (!playable || !playable.streamUrl) break;
      const isYouTube = playable.source === 'youtube';
      const nativeSource: 'youtube' | 'jiosaavn' | 'local' =
        playable.source === 'saavn' ? 'jiosaavn' : playable.source === 'local' ? 'local' : 'youtube';
      payload.push({
        id: playable.id,
        url: playable.streamUrl,
        title: playable.title,
        artist: playable.artist,
        artwork: playable.artworkUrl || '',
        duration: playable.durationSec || 0,
        loudnessDb: playable.loudnessDb,
        source: nativeSource,
        userAgent: isYouTube ? playable.streamUserAgent || undefined : SAAVN_MOBILE_UA,
        headers: isYouTube
          ? playable.streamHeaders
          : playable.source === 'saavn'
            ? { Referer: 'https://www.jiosaavn.com/' }
            : undefined,
      });
    }

    try {
      const res = await NativeAudio.setUpcomingQueue({ tracks: payload });
      if (seq === nativeSyncSeqRef.current) {
        setNativeQueueArmedCount(
          typeof res?.queuedCount === 'number' ? res.queuedCount : payload.length,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/not implemented|unimplemented/i.test(msg)) {
        nativeQueueCapableRef.current = false;
        setNativeQueueArmedCount(0);
      }
    }
  }, [isTrackStreamFresh]);

  const scheduleNativeQueueSync = useCallback(
    (delayMs = 150) => {
      if (!Capacitor.isNativePlatform() || !nativeQueueCapableRef.current) return;
      if (nativeSyncTimerRef.current !== null) {
        window.clearTimeout(nativeSyncTimerRef.current);
      }
      nativeSyncTimerRef.current = window.setTimeout(() => {
        nativeSyncTimerRef.current = null;
        void syncUpcomingNativeQueue();
      }, delayMs);
    },
    [syncUpcomingNativeQueue],
  );
  scheduleNativeQueueSyncRef.current = scheduleNativeQueueSync;

  useEffect(() => {
    return () => {
      if (nativeSyncTimerRef.current !== null) {
        window.clearTimeout(nativeSyncTimerRef.current);
        nativeSyncTimerRef.current = null;
      }
    };
  }, []);

  const handleNativeTrackSync = useCallback(
    (payload: {
      trackId: string;
      position?: number;
      duration?: number;
      isPlaying?: boolean;
      queuedCount?: number;
      completedTrackIds?: string[];
      pausedAtEndOfMediaItem?: boolean;
    }) => {
      if (activeEngineRef.current !== 'native') return;

      if (typeof payload.queuedCount === 'number') {
        setNativeQueueArmedCount(payload.queuedCount);
      }

      if (Array.isArray(payload.completedTrackIds) && payload.completedTrackIds.length > 0) {
        const q = queueRef.current;
        for (const cid of payload.completedTrackIds) {
          const found = resolvedQueueTracksRef.current.get(cid) || q.find((t) => t.id === cid);
          if (found) {
            recordRecentPlay(found);
          }
        }
      }

      if (payload.pausedAtEndOfMediaItem) {
        if (sleepTimerService.consumeTrackEnded()) {
          setIsPlaying(false);
          showToast('Sleep timer paused after track');
        }
      }

      const incomingId = payload.trackId?.trim();
      const curTrack = stateRef.current.currentTrack;

      if (incomingId && (!curTrack || curTrack.id !== incomingId)) {
        // Idempotent guard so simultaneous mediaItemTransition & foreground resync never double-handle
        const now = Date.now();
        if (
          lastHandledTrackRef.current.id === incomingId &&
          now - lastHandledTrackRef.current.ts < 800
        ) {
          return;
        }
        const q = queueRef.current;
        const nextIdx = q.findIndex((t) => t.id === incomingId);
        if (nextIdx >= 0) {
          lastHandledTrackRef.current = { id: incomingId, ts: now };
          const prevIdx = currentIndexRef.current;
          // Record any intermediate tracks that played while the WebView was asleep
          if (prevIdx >= 0 && nextIdx > prevIdx) {
            for (let i = prevIdx + 1; i <= nextIdx; i += 1) {
              const t = q[i];
              if (t) recordRecentPlay(t);
            }
          } else if (q[nextIdx]) {
            recordRecentPlay(q[nextIdx]);
          }

          const syncedTrack = resolvedQueueTracksRef.current.get(incomingId) || q[nextIdx];
          if (curTrack && curTrack.id !== syncedTrack.id) {
            reportYouTubePlaybackEvent('ended', curTrack.durationSec || nativeTimeRef.current);
          }
          startYouTubePlaybackSession(syncedTrack);
          nativeHasMediaRef.current = true;
          nativeLoadedTrackIdRef.current = syncedTrack.id;
          currentIndexRef.current = nextIdx;
          setCurrentIndex(nextIdx);
          setCurrentTrack(syncedTrack);

          fallbackAttemptRef.current = {
            trackId: syncedTrack.id,
            bitrateIdx: 0,
            triedAlternate: false,
            usingOfflineBlob: false,
          };
          ytRefreshAttemptRef.current = {
            trackId: syncedTrack.id,
            skippedResolvers: [],
            count: 0,
          };
          listenTrackerRef.current = {
            trackId: syncedTrack.id,
            lastTime: typeof payload.position === 'number' ? payload.position : 0,
            accumulatedSec: 0,
            flushedExtraSec: 0,
            recordedPlay: false,
            clearedEarlySkip: false,
          };

          if (typeof payload.position === 'number' && Number.isFinite(payload.position)) {
            nativeTimeRef.current = payload.position;
            setCurrentTime(payload.position);
          } else {
            nativeTimeRef.current = 0;
            setCurrentTime(0);
          }
          const nextDur =
            typeof payload.duration === 'number' && Number.isFinite(payload.duration) && payload.duration > 0
              ? payload.duration
              : syncedTrack.durationSec || 0;
          if (nextDur > 0) {
            nativeDurationRef.current = nextDur;
            setDuration(nextDur);
          }
          if (typeof payload.isPlaying === 'boolean') {
            setIsPlaying(payload.isPlaying);
          }
          setIsLoadingAudio(false);
          setPlaybackError(null);

          // Top up the native ExoPlayer queue without restarting the already-playing song
          scheduleNativeQueueSync(120);
          return;
        }
      }

      // Same track: simply sync live timestamp & playing state
      if (typeof payload.position === 'number' && Number.isFinite(payload.position)) {
        nativeTimeRef.current = payload.position;
        setCurrentTime(payload.position);
      }
      if (typeof payload.duration === 'number' && Number.isFinite(payload.duration) && payload.duration > 0) {
        nativeDurationRef.current = payload.duration;
        setDuration(payload.duration);
      }
      if (typeof payload.isPlaying === 'boolean') {
        setIsPlaying(payload.isPlaying);
      }
    },
    [recordRecentPlay, scheduleNativeQueueSync, showToast],
  );
  handleNativeTrackSyncRef.current = handleNativeTrackSync;

  const syncFromNativePlaybackState = useCallback(async () => {
    if (
      !Capacitor.isNativePlatform() ||
      activeEngineRef.current !== 'native' ||
      !nativeHasMediaRef.current
    ) {
      return;
    }
    if (typeof NativeAudio.getPlaybackState !== 'function') return;
    try {
      const state = await NativeAudio.getPlaybackState({ clearCompleted: true });
      if (!state) return;
      const upcomingCount = Array.isArray(state.queuedTrackIds)
        ? Math.max(
            0,
            state.queuedTrackIds.length - (state.currentIndex >= 0 ? state.currentIndex + 1 : 0),
          )
        : undefined;
      handleNativeTrackSyncRef.current({
        trackId: state.trackId || '',
        position: state.position,
        duration: state.duration,
        isPlaying: state.isPlaying,
        queuedCount: upcomingCount,
        completedTrackIds: state.completedTrackIds,
        pausedAtEndOfMediaItem: state.pausedAtEndOfMediaItem,
      });
      // Always ensure the native queue is topped up after returning to foreground
      if (typeof upcomingCount === 'number' && upcomingCount < NATIVE_PRELOAD_COUNT) {
        scheduleNativeQueueSync(150);
      }
    } catch {
      // Older native APK without getPlaybackState
    }
  }, [scheduleNativeQueueSync]);

  // Native Media3 ExoPlayer listeners (Android APK only)
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    let disposed = false;
    const handles: PluginListenerHandle[] = [];

    const setup = async () => {
      try {
        const hState = await NativeAudio.addListener('stateChange', (evt) => {
          if (activeEngineRef.current !== 'native') return;
          if (evt.pausedAtEndOfMediaItem) {
            if (sleepTimerService.consumeTrackEnded()) {
              setIsPlaying(false);
              showToast('Sleep timer paused after track');
              return;
            }
          }
          setIsPlaying(Boolean(evt.isPlaying));
          setIsLoadingAudio(Boolean(evt.isBuffering));
          if (typeof evt.currentTime === 'number' && Number.isFinite(evt.currentTime)) {
            nativeTimeRef.current = evt.currentTime;
            setCurrentTime(evt.currentTime);
          }
          if (typeof evt.duration === 'number' && Number.isFinite(evt.duration) && evt.duration > 0) {
            nativeDurationRef.current = evt.duration;
            setDuration(evt.duration);
          }
        });
        if (disposed) {
          hState.remove();
          return;
        }
        handles.push(hState);

        const hTime = await NativeAudio.addListener('timeUpdate', (evt) => {
          if (activeEngineRef.current !== 'native') return;
          const t = Number.isFinite(evt.currentTime) ? evt.currentTime : 0;
          const d = Number.isFinite(evt.duration) && evt.duration > 0 ? evt.duration : nativeDurationRef.current;
          nativeTimeRef.current = t;
          if (d > 0) {
            nativeDurationRef.current = d;
            setDuration(d);
          }
          setCurrentTime(t);
          handleListenProgressRef.current(t, d);
        });
        if (disposed) {
          hTime.remove();
          return;
        }
        handles.push(hTime);

        const hTransition = await NativeAudio.addListener('mediaItemTransition', (evt) => {
          if (activeEngineRef.current !== 'native') return;
          handleNativeTrackSyncRef.current({
            trackId: evt.trackId || '',
            position: evt.position,
            duration: evt.duration,
            isPlaying: evt.isPlaying,
          });
        });
        if (disposed) {
          hTransition.remove();
          return;
        }
        handles.push(hTransition);

        const hErrSkip = await NativeAudio.addListener('trackErrorSkipped', () => {
          if (activeEngineRef.current !== 'native') return;
          scheduleNativeQueueSync(120);
        });
        if (disposed) {
          hErrSkip.remove();
          return;
        }
        handles.push(hErrSkip);

        const hEnd = await NativeAudio.addListener('ended', () => {
          if (activeEngineRef.current !== 'native') return;
          handleTrackEndedRef.current();
        });
        if (disposed) {
          hEnd.remove();
          return;
        }
        handles.push(hEnd);

        const hErr = await NativeAudio.addListener('error', (evt) => {
          if (activeEngineRef.current !== 'native') return;
          if (evt.autoSkipped) {
            // Kotlin already jumped to the next queued MediaItem in background
            return;
          }
          const msg = evt.message || 'Native ExoPlayer error';
          handleStreamErrorRef.current(msg, evt.httpStatus);
        });
        if (disposed) {
          hErr.remove();
          return;
        }
        handles.push(hErr);

        const hApp = await CapacitorApp.addListener('appStateChange', ({ isActive }) => {
          if (typeof NativeAudio.setAppForeground === 'function') {
            NativeAudio.setAppForeground({ isForeground: isActive }).catch(() => {});
          }
          if (!isActive) {
            lastHiddenAtRef.current = Date.now();
            return;
          }
          const hiddenForMs =
            lastHiddenAtRef.current != null ? Date.now() - lastHiddenAtRef.current : 0;
          lastHiddenAtRef.current = null;
          if (hiddenForMs > 10 * 60 * 1000) {
            for (const [k, v] of resolvedQueueTracksRef.current.entries()) {
              if (v.source === 'youtube') resolvedQueueTracksRef.current.delete(k);
            }
            void resetYouTubeSessionState({
              clearAllUrls: true,
              refreshVisitor: true,
              reason: 'resumed after >10m in background',
            });
          }
          void syncFromNativePlaybackState();
        });
        if (disposed) {
          hApp.remove();
          return;
        }
        handles.push(hApp);
      } catch {
        // Ignore if native plugin unavailable
      }
    };

    const onVisibility = () => {
      const fg = !document.hidden;
      if (typeof NativeAudio.setAppForeground === 'function') {
        NativeAudio.setAppForeground({ isForeground: fg }).catch(() => {});
      }
      if (!fg) {
        lastHiddenAtRef.current = Date.now();
        return;
      }
      const hiddenForMs =
        lastHiddenAtRef.current != null ? Date.now() - lastHiddenAtRef.current : 0;
      lastHiddenAtRef.current = null;
      if (hiddenForMs > 10 * 60 * 1000) {
        for (const [k, v] of resolvedQueueTracksRef.current.entries()) {
          if (v.source === 'youtube') resolvedQueueTracksRef.current.delete(k);
        }
        void resetYouTubeSessionState({
          clearAllUrls: true,
          refreshVisitor: true,
          reason: 'tab resumed after >10m hidden',
        });
      }
      void syncFromNativePlaybackState();
    };
    const onOnline = () => {
      for (const [k, v] of resolvedQueueTracksRef.current.entries()) {
        if (v.source === 'youtube') resolvedQueueTracksRef.current.delete(k);
      }
      void resetYouTubeSessionState({
        clearAllUrls: true,
        refreshVisitor: true,
        reason: 'network reconnected',
      });
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    setup();

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      for (const h of handles) {
        try {
          h.remove();
        } catch {
          // ignore
        }
      }
    };
  }, [scheduleNativeQueueSync, showToast, syncFromNativePlaybackState]);

  // Keep the next 5 upcoming tracks pre-resolved & armed inside ExoPlayer whenever queue order changes
  const upcomingIdsKey = queue
    .slice(Math.max(0, currentIndex + 1), Math.max(0, currentIndex + 1 + NATIVE_PRELOAD_COUNT))
    .map((t) => t.id)
    .join('|');

  useEffect(() => {
    if (!Capacitor.isNativePlatform() || !currentTrack) return;
    if (activeEngineRef.current !== 'native' || !nativeHasMediaRef.current) return;
    if (nativeLoadedTrackIdRef.current !== currentTrack.id) return;
    scheduleNativeQueueSync(140);
  }, [currentTrack?.id, upcomingIdsKey, settings.sourceMode, scheduleNativeQueueSync]);

  // HTMLAudioElement listeners (Web preview & offline/local blob: playback)
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onPlay = () => {
      if (activeEngineRef.current !== 'web') return;
      visualizerBridge.setActiveEngine('web');
      visualizerBridge.resumeWebAudioIfNeeded();
      setIsPlaying(true);
      setIsLoadingAudio(false);
    };
    const onPause = () => {
      if (activeEngineRef.current !== 'web') return;
      setIsPlaying(false);
    };
    const onWaiting = () => {
      if (activeEngineRef.current !== 'web') return;
      setIsLoadingAudio(true);
    };
    const onCanPlay = () => {
      if (activeEngineRef.current !== 'web') return;
      setIsLoadingAudio(false);
    };
    const onTimeUpdate = () => {
      if (activeEngineRef.current !== 'web') return;
      const t = audio.currentTime;
      setCurrentTime(t);
      handleListenProgressRef.current(t, audio.duration);
    };
    const onLoadedMetadata = () => {
      if (activeEngineRef.current !== 'web') return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    };
    const onEnded = () => {
      if (activeEngineRef.current !== 'web') return;
      handleTrackEndedRef.current();
    };
    const onError = () => {
      if (activeEngineRef.current !== 'web') return;
      const errText = describeMediaError(audio.error);
      handleStreamErrorRef.current(errText);
    };

    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
  }, []);

  // Auto-populate Up Next related tracks (keep >= 5 upcoming so ExoPlayer always has a full buffer)
  useEffect(() => {
    if (!currentTrack || currentTrack.source === 'local') return;
    const sourceMode = settings.sourceMode || 'both';
    const sourceAllowed =
      sourceMode === 'both' ||
      (sourceMode === 'youtube' && currentTrack.source === 'youtube') ||
      (sourceMode === 'jiosaavn' && currentTrack.source === 'saavn');
    if (!sourceAllowed) return;

    const remaining = queue.length - currentIndex - 1;
    if (remaining > 4 || fetchingRelatedForRef.current === currentTrack.id) return;

    fetchingRelatedForRef.current = currentTrack.id;
    const appendAutoBatch = (related: Track[]) => {
      const cleaned = filterAndRankTracks(related);
      if (cleaned.length === 0) return;
      if (stateRef.current.currentTrack?.id !== currentTrack.id) return;
      setQueue((prev) => {
        const fresh = filterOutExistingTracks(cleaned, prev);
        if (fresh.length === 0) return prev;
        const nextQ = [...prev, ...fresh];
        queueRef.current = nextQ;
        if (originalQueueRef.current) {
          const origFresh = filterOutExistingTracks(cleaned, originalQueueRef.current);
          if (origFresh.length > 0) {
            originalQueueRef.current = [...originalQueueRef.current, ...origFresh];
          }
        }
        return nextQ;
      });
    };

    buildRecommendations(currentTrack, recentlyPlayedRef.current, settings, {
      mode: algoMode,
      onBackgroundBatch: appendAutoBatch,
    })
      .then(appendAutoBatch)
      .catch(() => {});
  }, [currentTrack?.id, currentIndex, queue.length, settings, algoMode]);

  // Sync Spotify-style Loudness Normalization & Battery Saver Audio Offload live to native ExoPlayer
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    if (typeof NativeAudio.setLoudnessNormalization === 'function') {
      NativeAudio.setLoudnessNormalization({
        enabled: settings.normalizeVolume !== false,
        level: settings.volumeLevel || 'normal',
      }).catch(() => {});
    }
  }, [settings.normalizeVolume, settings.volumeLevel]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    if (typeof NativeAudio.setAudioOffloadEnabled === 'function') {
      NativeAudio.setAudioOffloadEnabled({
        enabled: settings.audioOffloadEnabled !== false,
      }).catch(() => {});
    }
  }, [settings.audioOffloadEnabled]);

  // Lock-screen & notification controls:
  // - On Android native, AuralisPlaybackService owns the single authoritative MediaSessionCompat
  //   (updated natively by ExoPlayer even when WebView JS is frozen). We only call non-interrupting
  //   NativeAudio.updateMetadata() as a secondary sync safeguard.
  // - On Web preview, use standard navigator.mediaSession.
  useEffect(() => {
    if (!currentTrack) return;
    if (!isPlaying && !mediaSessionInitializedRef.current) return;
    mediaSessionInitializedRef.current = true;

    const artwork =
      currentTrack.artworkUrl && currentTrack.artworkUrl.startsWith('http')
        ? [{ src: currentTrack.artworkUrl, sizes: '500x500', type: 'image/jpeg' }]
        : [];

    if (Capacitor.isNativePlatform()) {
      if (
        activeEngineRef.current === 'native' &&
        typeof NativeAudio.updateMetadata === 'function'
      ) {
        NativeAudio.updateMetadata({
          id: currentTrack.id,
          title: currentTrack.title,
          artist: currentTrack.artist,
          artwork: currentTrack.artworkUrl || '',
          duration: duration || currentTrack.durationSec || 0,
        }).catch(() => {});
      }
      return;
    }

    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: currentTrack.title,
          artist: currentTrack.artist,
          album: currentTrack.album || 'Auralis',
          artwork,
        });
        navigator.mediaSession.setActionHandler('play', () => {
          resumePlayback();
        });
        navigator.mediaSession.setActionHandler('pause', () => {
          pausePlayback();
        });
        navigator.mediaSession.setActionHandler('previoustrack', playPrevTrack);
        navigator.mediaSession.setActionHandler('nexttrack', playNextTrack);
        navigator.mediaSession.setActionHandler('seekto', (details) => {
          if (typeof details.seekTime === 'number') seekTo(details.seekTime);
        });
      } catch {
        // ignore unsupported browser handlers
      }
    }
  }, [currentTrack, duration, isPlaying, pausePlayback, playNextTrack, playPrevTrack, resumePlayback, seekTo]);

  useEffect(() => {
    if (!currentTrack || !mediaSessionInitializedRef.current) return;
    if (Capacitor.isNativePlatform()) return;
    const state = isPlaying ? 'playing' : 'paused';
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = state;
      } catch {
        // ignore
      }
    }
  }, [currentTrack, isPlaying]);

  const setVolume = useCallback((vol: number) => {
    setVolumeState(Math.max(0, Math.min(1, vol)));
  }, []);

  const toggleShuffle = useCallback(() => {
    triggerHaptic('light');
    const nextShuffle = !shuffleRef.current;
    shuffleRef.current = nextShuffle;
    setShuffle(nextShuffle);

    const curQueue = queueRef.current;
    const curIdx = currentIndexRef.current;
    const curTrack = stateRef.current.currentTrack;

    if (nextShuffle) {
      // Save unshuffled queue before shuffling upcoming tracks
      originalQueueRef.current = [...curQueue];
      if (curIdx >= 0 && curIdx < curQueue.length - 1) {
        const head = curQueue.slice(0, curIdx + 1);
        const upcoming = curQueue.slice(curIdx + 1);
        const shuffledQueue = [...head, ...fisherYatesShuffle(upcoming)];
        queueRef.current = shuffledQueue;
        setQueue(shuffledQueue);
      }
      showToast('Shuffle on');
    } else {
      // Restore saved original order around the currently playing track without interrupting playback
      const saved = originalQueueRef.current;
      if (saved && saved.length > 0) {
        const extras = curQueue.filter((t) => !saved.some((s) => s.id === t.id));
        const restored = extras.length > 0 ? [...saved, ...extras] : [...saved];
        const newIdx = curTrack
          ? restored.findIndex((t) => t.id === curTrack.id)
          : curIdx;
        if (newIdx >= 0) {
          currentIndexRef.current = newIdx;
          setCurrentIndex(newIdx);
        }
        queueRef.current = restored;
        setQueue(restored);
      }
      originalQueueRef.current = null;
      showToast('Shuffle off');
    }
  }, [fisherYatesShuffle, showToast]);

  const cycleRepeat = useCallback(() => {
    triggerHaptic('light');
    const prev = repeatModeRef.current;
    const next: RepeatMode = prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off';
    repeatModeRef.current = next;
    setRepeat(next);
    if (Capacitor.isNativePlatform()) {
      NativeAudio.setRepeatMode({ mode: next }).catch(() => {});
    }
    showToast(
      next === 'one' ? 'Repeat: One' : next === 'all' ? 'Repeat: All' : 'Repeat: Off',
    );
  }, [showToast]);

  // Keep native ExoPlayer repeatMode aligned when switching tracks or initial mount
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    NativeAudio.setRepeatMode({ mode: repeat }).catch(() => {});
  }, [repeat]);

  const addPlayNext = useCallback(
    (track: Track) => {
      if (!stateRef.current.currentTrack) {
        void playTrack(track, [track]);
        return;
      }
      manualPinnedIdsRef.current.add(track.id);
      setQueue((prev) => {
        const curId = stateRef.current.currentTrack?.id;
        const filtered = prev.filter((t) => t.id !== track.id);
        const curIdx = curId ? filtered.findIndex((t) => t.id === curId) : -1;
        const insertAt = curIdx >= 0 ? curIdx + 1 : 0;
        const next = [...filtered];
        next.splice(insertAt, 0, track);
        queueRef.current = next;
        if (curIdx >= 0) {
          currentIndexRef.current = curIdx;
          setCurrentIndex(curIdx);
        }
        if (originalQueueRef.current) {
          const origFiltered = originalQueueRef.current.filter((t) => t.id !== track.id);
          const origCurIdx = curId ? origFiltered.findIndex((t) => t.id === curId) : -1;
          const origNext = [...origFiltered];
          origNext.splice(origCurIdx >= 0 ? origCurIdx + 1 : 0, 0, track);
          originalQueueRef.current = origNext;
        }
        return next;
      });
      showToast(`Playing next: ${track.title}`);
      triggerHaptic('light');
    },
    [playTrack, showToast],
  );

  const promoteToPlayNext = useCallback(
    (index: number) => {
      const q = queueRef.current;
      const ci = currentIndexRef.current;
      const target = q[index];
      if (!target || index <= ci) return;
      if (index === ci + 1) {
        showToast(`Already next: ${target.title}`);
        return;
      }
      manualPinnedIdsRef.current.add(target.id);
      setQueue((prev) => {
        const curId = stateRef.current.currentTrack?.id;
        const item = prev[index];
        if (!item) return prev;
        const next = [...prev];
        next.splice(index, 1);
        const newCurIdx = curId ? next.findIndex((t) => t.id === curId) : ci;
        const insertAt = newCurIdx >= 0 ? newCurIdx + 1 : 0;
        next.splice(insertAt, 0, item);
        queueRef.current = next;
        if (newCurIdx >= 0) {
          currentIndexRef.current = newCurIdx;
          setCurrentIndex(newCurIdx);
        }
        return next;
      });
      showToast(`Playing next: ${target.title}`);
      triggerHaptic('light');
    },
    [showToast],
  );

  const addToQueue = useCallback(
    (track: Track) => {
      manualPinnedIdsRef.current.add(track.id);
      setQueue((prev) => {
        if (prev.some((t) => t.id === track.id)) {
          showToast('Already in queue');
          return prev;
        }
        const next = [...prev, track];
        queueRef.current = next;
        if (originalQueueRef.current && !originalQueueRef.current.some((t) => t.id === track.id)) {
          originalQueueRef.current = [...originalQueueRef.current, track];
        }
        showToast('Added to Up Next');
        return next;
      });
    },
    [showToast],
  );

  const removeFromQueue = useCallback((index: number) => {
    setQueue((prev) => {
      if (index < 0 || index >= prev.length) return prev;
      const removed = prev[index];
      if (removed) manualPinnedIdsRef.current.delete(removed.id);
      const next = prev.filter((_, i) => i !== index);
      queueRef.current = next;
      const ci = currentIndexRef.current;
      const nextCi = index < ci ? ci - 1 : index === ci ? Math.min(ci, next.length - 1) : ci;
      currentIndexRef.current = nextCi;
      setCurrentIndex(nextCi);
      if (originalQueueRef.current && removed) {
        originalQueueRef.current = originalQueueRef.current.filter((t) => t.id !== removed.id);
      }
      return next;
    });
  }, []);

  const removeFromQueueWithUndo = useCallback(
    (index: number) => {
      const prevQueue = [...queueRef.current];
      const prevOrig = originalQueueRef.current ? [...originalQueueRef.current] : null;
      const prevIdx = currentIndexRef.current;
      const removed = prevQueue[index];
      if (!removed) return;
      const wasPinned = manualPinnedIdsRef.current.has(removed.id);
      removeFromQueue(index);
      showToast(`Removed "${removed.title}"`, {
        actionLabel: 'Undo',
        durationMs: 4000,
        onAction: () => {
          if (wasPinned) manualPinnedIdsRef.current.add(removed.id);
          queueRef.current = prevQueue;
          originalQueueRef.current = prevOrig;
          setQueue(prevQueue);
          const curId = stateRef.current.currentTrack?.id;
          const nextIdx = curId ? prevQueue.findIndex((t) => t.id === curId) : prevIdx;
          if (nextIdx >= 0) {
            currentIndexRef.current = nextIdx;
            setCurrentIndex(nextIdx);
          }
        },
      });
    },
    [removeFromQueue, showToast],
  );

  const moveQueueItem = useCallback((fromIndex: number, toIndex: number) => {
    setQueue((prev) => {
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= prev.length ||
        toIndex >= prev.length
      ) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      if (moved) manualPinnedIdsRef.current.add(moved.id);
      next.splice(toIndex, 0, moved);
      queueRef.current = next;
      const curTrackId = stateRef.current.currentTrack?.id;
      if (curTrackId) {
        const newIdx = next.findIndex((t) => t.id === curTrackId);
        if (newIdx !== -1) {
          currentIndexRef.current = newIdx;
          setCurrentIndex(newIdx);
        }
      }
      return next;
    });
  }, []);

  const reorderQueue = moveQueueItem;

  const clearUpcoming = useCallback(() => {
    setQueue((prev) => {
      const idx = currentIndexRef.current;
      const next = idx < 0 || idx >= prev.length ? [] : prev.slice(0, idx + 1);
      const keepIds = new Set(next.map((t) => t.id));
      for (const id of Array.from(manualPinnedIdsRef.current)) {
        if (!keepIds.has(id)) manualPinnedIdsRef.current.delete(id);
      }
      queueRef.current = next;
      if (originalQueueRef.current) {
        originalQueueRef.current = [...next];
      }
      return next;
    });
    showToast('Cleared Up Next queue');
  }, [showToast]);

  const switchAlgoMode = useCallback(
    async (mode: AlgoMode) => {
      triggerHaptic('light');
      persistAlgoMode(mode);
      setAlgoModeState(mode);

      const active = stateRef.current.currentTrack;
      if (!active || active.source === 'local') {
        showToast(
          mode === 'spotify'
            ? 'Algorithm: Spotify-Style'
            : mode === 'youtube'
              ? 'Algorithm: YouTube Radio'
              : 'Algorithm: Hybrid',
        );
        return;
      }

      const sourceMode = stateRef.current.settings.sourceMode || 'both';
      const sourceAllowed =
        sourceMode === 'both' ||
        (sourceMode === 'youtube' && active.source === 'youtube') ||
        (sourceMode === 'jiosaavn' && active.source === 'saavn');
      if (!sourceAllowed) return;

      setIsRefreshingAlgo(true);
      fetchingRelatedForRef.current = active.id;

      // Preserve currently playing track + all past tracks + all manually pinned upcoming items
      const curIdx = currentIndexRef.current;
      const head = queueRef.current.slice(0, Math.max(0, curIdx + 1));
      const pinnedUpcoming = queueRef.current
        .slice(Math.max(0, curIdx + 1))
        .filter((t) => manualPinnedIdsRef.current.has(t.id));

      const applyRebuild = (incoming: Track[], replaceAuto: boolean) => {
        if (stateRef.current.currentTrack?.id !== active.id) return;
        const cleaned = filterAndRankTracks(incoming);
        const base = [...head, ...pinnedUpcoming];
        if (replaceAuto) {
          const fresh = filterOutExistingTracks(cleaned, base);
          const nextQ = [...base, ...fresh];
          queueRef.current = nextQ;
          originalQueueRef.current = nextQ;
          setQueue(nextQ);
        } else if (cleaned.length > 0) {
          setQueue((prev) => {
            const fresh = filterOutExistingTracks(cleaned, prev);
            if (fresh.length === 0) return prev;
            const nextQ = [...prev, ...fresh];
            queueRef.current = nextQ;
            if (originalQueueRef.current) {
              originalQueueRef.current = [...originalQueueRef.current, ...fresh];
            }
            return nextQ;
          });
        }
      };

      try {
        const recs = await buildRecommendations(
          active,
          recentlyPlayedRef.current,
          stateRef.current.settings,
          {
            mode,
            onBackgroundBatch: (extra) => applyRebuild(extra, false),
          },
        );
        applyRebuild(recs, true);
      } finally {
        setIsRefreshingAlgo(false);
      }
    },
    [showToast],
  );

  const markNotInterested = useCallback(
    (track: Track) => {
      triggerHaptic('medium');
      const prevQueue = [...queueRef.current];
      const prevOrigQueue = originalQueueRef.current ? [...originalQueueRef.current] : null;
      const prevIndex = currentIndexRef.current;
      const prevTrack = stateRef.current.currentTrack;
      const wasCurrentDismissed = Boolean(
        prevTrack && (prevTrack.id === track.id || isTrackDismissed(track)),
      );

      const { entry, alreadyExisted } = dismissTrack(track);
      const isDismissedMatch = (t: Track) => t.id === track.id || isTrackDismissed(t);

      // Splice all matching occurrences from originalQueue immediately (so toggling Shuffle off never restores it)
      if (originalQueueRef.current) {
        originalQueueRef.current = originalQueueRef.current.filter((t) => !isDismissedMatch(t));
      }

      // Splice all matching occurrences from active queue immediately
      const nextQueue = queueRef.current.filter((t) => !isDismissedMatch(t));
      queueRef.current = nextQueue;
      setQueue(nextQueue);

      const curStillMatches = Boolean(prevTrack && isDismissedMatch(prevTrack));
      if (curStillMatches) {
        if (nextQueue.length > 0) {
          // Pick the track that shifted into prevIndex, or wrap to 0 if repeat=all, else last surviving
          let nextIdx = prevIndex;
          if (nextIdx >= nextQueue.length) {
            nextIdx = repeatModeRef.current === 'all' ? 0 : nextQueue.length - 1;
          }
          if (nextIdx < 0) nextIdx = 0;
          const nextTrack = nextQueue[nextIdx];
          currentIndexRef.current = nextIdx;
          setCurrentIndex(nextIdx);
          setCurrentTrack(nextTrack);
          recordRecentPlay(nextTrack);
          void startStream(nextTrack, true);
        } else {
          currentIndexRef.current = -1;
          setCurrentIndex(-1);
          setCurrentTrack(null);
          if (activeEngineRef.current === 'native') {
            NativeAudio.pause().catch(() => {});
          } else {
            audioRef.current?.pause();
          }
          setIsPlaying(false);
        }
      } else if (prevTrack) {
        const survivingIdx = nextQueue.findIndex((t) => t.id === prevTrack.id);
        if (survivingIdx >= 0) {
          currentIndexRef.current = survivingIdx;
          setCurrentIndex(survivingIdx);
        }
      }

      showToast("Won't recommend this again", {
        actionLabel: alreadyExisted ? undefined : 'Undo',
        durationMs: 4000,
        onAction: alreadyExisted
          ? undefined
          : () => {
              undoDismissTrack(entry.id);
              originalQueueRef.current = prevOrigQueue;
              queueRef.current = prevQueue;
              setQueue(prevQueue);
              if (curStillMatches && prevTrack) {
                currentIndexRef.current = prevIndex;
                setCurrentIndex(prevIndex);
                setCurrentTrack(prevTrack);
                void startStream(prevTrack, true);
              } else if (prevTrack && !wasCurrentDismissed) {
                const idx = prevQueue.findIndex((t) => t.id === prevTrack.id);
                if (idx >= 0) {
                  currentIndexRef.current = idx;
                  setCurrentIndex(idx);
                }
              }
            },
      });
    },
    [recordRecentPlay, showToast, startStream],
  );

  const openNowPlaying = useCallback(() => setIsNowPlayingOpen(true), []);
  const closeNowPlaying = useCallback(() => setIsNowPlayingOpen(false), []);

  const switchAudioSource = useCallback(
    async (explicitTrack?: Track) => {
      const target = explicitTrack || stateRef.current.currentTrack;
      if (!target) return;
      if (target.source === 'local') {
        showToast('Local device files have no alternate stream source');
        return;
      }
      if ((stateRef.current.settings.sourceMode || 'both') !== 'both') {
        showToast('Enable "Both (Smart Mix)" in Settings to switch sources');
        return;
      }

      const targetLabel = target.source === 'saavn' ? 'YouTube' : 'JioSaavn 320k';
      showToast(`Searching ${targetLabel} for alternate stream…`);
      setIsLoadingAudio(true);

      try {
        const replacement = await findAlternateProviderTrack(target, stateRef.current.settings);
        if (!replacement || !replacement.streamUrl) {
          setIsLoadingAudio(false);
          showToast(`No matching stream found on ${targetLabel}`);
          return;
        }

        const resumeTime =
          stateRef.current.currentTrack?.id === target.id ? getActiveTime() : 0;

        revokeActiveBlobUrl();
        fallbackAttemptRef.current = {
          trackId: replacement.id,
          bitrateIdx: 0,
          triedAlternate: true,
          usingOfflineBlob: false,
        };
        ytRefreshAttemptRef.current = {
          trackId: replacement.id,
          skippedResolvers: [],
          count: 0,
        };
        setCurrentTrack(replacement);
        setQueue((prev) => prev.map((t) => (t.id === target.id ? replacement : t)));
        await loadIntoEngine(replacement, replacement.streamUrl, {
          autoPlay: true,
          startPositionSec: resumeTime > 2 ? resumeTime : 0,
        });
        setIsPlaying(true);
        setIsLoadingAudio(false);
        showToast(
          replacement.source === 'youtube'
            ? 'Switched to YouTube backup'
            : `Switched to JioSaavn ${replacement.qualityLabel}`,
        );
      } catch (err) {
        setIsLoadingAudio(false);
        showToast(`Switch failed: ${err instanceof Error ? err.message : 'network error'}`);
      }
    },
    [getActiveTime, loadIntoEngine, revokeActiveBlobUrl, showToast],
  );

  const value = useMemo(
    () => ({
      currentTrack,
      queue,
      currentIndex,
      isPlaying,
      isLoadingAudio,
      currentTime,
      duration,
      volume,
      shuffle,
      repeat,
      algoMode,
      isRefreshingAlgo,
      switchAlgoMode,
      isNowPlayingOpen,
      playbackError,
      clearPlaybackError,
      openNowPlaying,
      closeNowPlaying,
      playTrack,
      playSingleWithRadio,
      playCollection,
      togglePlayPause,
      playNextTrack,
      playPrevTrack,
      seekTo,
      setVolume,
      toggleShuffle,
      cycleRepeat,
      addPlayNext,
      playNext: addPlayNext,
      promoteToPlayNext,
      addToQueue,
      removeFromQueue,
      removeFromQueueWithUndo,
      moveQueueItem,
      reorderQueue,
      clearUpcoming,
      markNotInterested,
      switchAudioSource,
    }),
    [
      currentTrack,
      queue,
      currentIndex,
      isPlaying,
      isLoadingAudio,
      currentTime,
      duration,
      volume,
      shuffle,
      repeat,
      algoMode,
      isRefreshingAlgo,
      switchAlgoMode,
      isNowPlayingOpen,
      playbackError,
      clearPlaybackError,
      openNowPlaying,
      closeNowPlaying,
      playTrack,
      playSingleWithRadio,
      playCollection,
      togglePlayPause,
      playNextTrack,
      playPrevTrack,
      seekTo,
      setVolume,
      toggleShuffle,
      cycleRepeat,
      addPlayNext,
      promoteToPlayNext,
      addToQueue,
      removeFromQueue,
      removeFromQueueWithUndo,
      moveQueueItem,
      reorderQueue,
      clearUpcoming,
      markNotInterested,
      switchAudioSource,
    ],
  );

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside PlayerProvider');
  return ctx;
}
