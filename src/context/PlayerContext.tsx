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
import { Capacitor } from '@capacitor/core';
import { MediaSession } from '@capgo/capacitor-media-session';
import type { RepeatMode, Track } from '../types/music';
import {
  ensurePlayableTrack,
  fetchRelatedTracks,
  findAlternateProviderTrack,
} from '../services/musicProvider';
import { getOfflineBlobRecord } from '../services/downloadStore';
import { addListenSeconds, recordValidPlay } from '../services/statsStore';
import { useLibrary } from './LibraryContext';
import { useTheme } from './ThemeContext';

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
  isNowPlayingOpen: boolean;
  playbackError: string | null;
  clearPlaybackError: () => void;
  openNowPlaying: () => void;
  closeNowPlaying: () => void;
  playTrack: (track: Track, contextQueue?: Track[]) => Promise<void>;
  togglePlayPause: () => void;
  playNextTrack: () => void;
  playPrevTrack: () => void;
  seekTo: (seconds: number) => void;
  setVolume: (vol: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  addPlayNext: (track: Track) => void;
  addToQueue: (track: Track) => void;
  removeFromQueue: (index: number) => void;
  moveQueueItem: (fromIndex: number, toIndex: number) => void;
  clearUpcoming: () => void;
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
  const { settings, recordRecentPlay, notifyStatsChanged, showToast } = useLibrary();
  const { updateAdaptiveFromArtwork } = useTheme();

  const audioRef = useRef<HTMLAudioElement | null>(null);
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
  const listenTrackerRef = useRef<{
    trackId: string;
    lastTime: number;
    accumulatedSec: number;
    flushedExtraSec: number;
    recordedPlay: boolean;
  }>({
    trackId: '',
    lastTime: 0,
    accumulatedSec: 0,
    flushedExtraSec: 0,
    recordedPlay: false,
  });
  const playRequestIdRef = useRef(0);
  const fetchingRelatedForRef = useRef('');
  const mediaSessionInitializedRef = useRef(false);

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
  const [isNowPlayingOpen, setIsNowPlayingOpen] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  const clearPlaybackError = useCallback(() => setPlaybackError(null), []);

  useEffect(() => {
    if (!playbackError) return;
    const t = window.setTimeout(() => setPlaybackError(null), 4000);
    return () => window.clearTimeout(t);
  }, [playbackError]);

  const stateRef = useRef({
    queue,
    currentIndex,
    currentTrack,
    shuffle,
    repeat,
    settings,
  });
  stateRef.current = { queue, currentIndex, currentTrack, shuffle, repeat, settings };

  const revokeActiveBlobUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    const audio = new Audio();
    audio.preload = 'metadata';
    audioRef.current = audio;
    return () => {
      audio.pause();
      audio.src = '';
      revokeActiveBlobUrl();
    };
  }, [revokeActiveBlobUrl]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    if (currentTrack) {
      updateAdaptiveFromArtwork(currentTrack.artworkUrl, `${currentTrack.title}_${currentTrack.artist}`);
    }
  }, [currentTrack?.id, currentTrack?.artworkUrl, updateAdaptiveFromArtwork]);

  const triggerSmartReplace = useCallback(
    async (active: Track, reason: string): Promise<boolean> => {
      const audio = audioRef.current;
      if (!audio) return false;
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
        showToast(
          replacement.source === 'youtube'
            ? 'Switched to YouTube backup'
            : `Switched to JioSaavn ${replacement.qualityLabel}`,
        );
        audio.removeAttribute('crossorigin');
        audio.src = replacement.streamUrl;
        audio.load();
        await audio.play().catch(() => {});
        setIsLoadingAudio(false);
        return true;
      }

      setIsLoadingAudio(false);
      setIsPlaying(false);
      setPlaybackError(reason);
      showToast(reason);
      return false;
    },
    [revokeActiveBlobUrl, showToast],
  );

  const startStream = useCallback(
    async (track: Track, allowFallbackReset = true) => {
      const audio = audioRef.current;
      if (!audio) return;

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
        listenTrackerRef.current = {
          trackId: track.id,
          lastTime: 0,
          accumulatedSec: 0,
          flushedExtraSec: 0,
          recordedPlay: false,
        };
      }

      try {
        // 1) Check IndexedDB for offline downloaded or local device audio first!
        const offline = await getOfflineBlobRecord(track.id);
        if (reqId !== playRequestIdRef.current) return;

        if (offline?.blob) {
          revokeActiveBlobUrl();
          const objectUrl = URL.createObjectURL(offline.blob);
          activeObjectUrlRef.current = objectUrl;
          fallbackAttemptRef.current.usingOfflineBlob = true;

          const offlineTrack: Track = {
            ...track,
            streamUrl: objectUrl,
            sourceDetail: track.source === 'local' ? track.sourceDetail || 'Local Device' : 'Offline · Saved',
          };
          setCurrentTrack(offlineTrack);
          setCurrentTime(0);
          setDuration(track.durationSec || 0);
          audio.removeAttribute('crossorigin');
          audio.src = objectUrl;
          audio.load();
          await audio.play();
          if (reqId === playRequestIdRef.current) {
            setIsPlaying(true);
            setIsLoadingAudio(false);
          }
          return;
        }

        // 2) Resolve stream URL fresh (on-demand Saavn details or fresh YouTube InnerTube URL)
        const playable = await ensurePlayableTrack(track, stateRef.current.settings);
        if (reqId !== playRequestIdRef.current) return;

        if (!playable.streamUrl) {
          const replaced = await triggerSmartReplace(
            track,
            'Could not resolve audio stream for this track',
          );
          if (!replaced && reqId === playRequestIdRef.current) {
            setIsLoadingAudio(false);
          }
          return;
        }

        revokeActiveBlobUrl();
        setCurrentTrack(playable);
        setQueue((prev) => prev.map((t) => (t.id === track.id ? playable : t)));
        setCurrentTime(0);
        setDuration(playable.durationSec || 0);

        audio.removeAttribute('crossorigin');
        audio.src = playable.streamUrl;
        audio.load();
        await audio.play();
        if (reqId === playRequestIdRef.current) {
          setIsPlaying(true);
          setIsLoadingAudio(false);
        }
      } catch (err) {
        if (reqId === playRequestIdRef.current) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg && !msg.includes('interrupted') && !msg.includes('aborted')) {
            setIsLoadingAudio(false);
            setPlaybackError(msg);
            showToast(msg);
          }
        }
      }
    },
    [revokeActiveBlobUrl, showToast, triggerSmartReplace],
  );

  const playTrack = useCallback(
    async (track: Track, contextQueue?: Track[]) => {
      if (contextQueue && contextQueue.length > 0) {
        const idx = contextQueue.findIndex((t) => t.id === track.id);
        if (idx !== -1) {
          setQueue(contextQueue);
          setCurrentIndex(idx);
        } else {
          setQueue([track, ...contextQueue]);
          setCurrentIndex(0);
        }
      } else {
        setQueue((prev) => {
          const existingIdx = prev.findIndex((t) => t.id === track.id);
          if (existingIdx !== -1) {
            setCurrentIndex(existingIdx);
            return prev;
          }
          setCurrentIndex(0);
          return [track, ...prev];
        });
      }

      setCurrentTrack(track);
      recordRecentPlay(track);
      await startStream(track, true);
    },
    [recordRecentPlay, startStream],
  );

  const playIndex = useCallback(
    async (idx: number) => {
      const { queue: q } = stateRef.current;
      if (idx < 0 || idx >= q.length) return;
      const target = q[idx];
      setCurrentIndex(idx);
      setCurrentTrack(target);
      recordRecentPlay(target);
      await startStream(target, true);
    },
    [recordRecentPlay, startStream],
  );

  const playNextTrack = useCallback(() => {
    const { queue: q, currentIndex: idx, shuffle: isShuffle, repeat: rep } = stateRef.current;
    if (q.length === 0) return;

    if (isShuffle && q.length > 1) {
      let nextIdx = idx;
      let guard = 0;
      while (nextIdx === idx && guard < 12) {
        nextIdx = Math.floor(Math.random() * q.length);
        guard += 1;
      }
      playIndex(nextIdx);
      return;
    }

    if (idx + 1 < q.length) {
      playIndex(idx + 1);
    } else if (rep === 'all') {
      playIndex(0);
    } else if (audioRef.current) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
  }, [playIndex]);

  const playPrevTrack = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    const { queue: q, currentIndex: idx, repeat: rep } = stateRef.current;
    if (q.length === 0) return;
    if (idx > 0) {
      playIndex(idx - 1);
    } else if (rep === 'all') {
      playIndex(q.length - 1);
    } else if (audio) {
      audio.currentTime = 0;
      setCurrentTime(0);
    }
  }, [playIndex]);

  const togglePlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !stateRef.current.currentTrack) return;

    if (audio.paused) {
      if (!audio.src) {
        startStream(stateRef.current.currentTrack, false);
        return;
      }
      audio
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => {
          if (stateRef.current.currentTrack) startStream(stateRef.current.currentTrack, false);
        });
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }, [startStream]);

  const seekTo = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(seconds)) return;
    const clamped = Math.max(
      0,
      Math.min(seconds, audio.duration || stateRef.current.currentTrack?.durationSec || seconds),
    );
    audio.currentTime = clamped;
    setCurrentTime(clamped);
  }, []);

  // HTMLAudioElement listeners with JioSaavn bitrate step-down + Bloomee Smart Replace
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onPlay = () => {
      setIsPlaying(true);
      setIsLoadingAudio(false);
    };
    const onPause = () => setIsPlaying(false);
    const onWaiting = () => setIsLoadingAudio(true);
    const onCanPlay = () => setIsLoadingAudio(false);
    const onTimeUpdate = () => {
      const t = audio.currentTime;
      setCurrentTime(t);

      const active = stateRef.current.currentTrack;
      if (!active) return;

      const tracker = listenTrackerRef.current;
      if (tracker.trackId !== active.id) {
        tracker.trackId = active.id;
        tracker.lastTime = t;
        tracker.accumulatedSec = 0;
        tracker.flushedExtraSec = 0;
        tracker.recordedPlay = false;
        return;
      }

      const delta = t - tracker.lastTime;
      tracker.lastTime = t;
      // Ignore seeks / jumps and pauses
      if (delta > 0 && delta < 3) {
        tracker.accumulatedSec += delta;
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : active.durationSec;
        const threshold = dur > 0 && dur < 50 ? Math.max(8, dur * 0.5) : 25;

        if (!tracker.recordedPlay && tracker.accumulatedSec >= threshold) {
          tracker.recordedPlay = true;
          tracker.flushedExtraSec = tracker.accumulatedSec;
          const saved = recordValidPlay({ ...active, durationSec: dur || active.durationSec }, tracker.accumulatedSec);
          if (saved) notifyStatsChanged();
        } else if (tracker.recordedPlay && tracker.accumulatedSec - tracker.flushedExtraSec >= 10) {
          const extra = tracker.accumulatedSec - tracker.flushedExtraSec;
          tracker.flushedExtraSec = tracker.accumulatedSec;
          addListenSeconds(active.id, extra);
          notifyStatsChanged();
        }
      }
    };
    const onLoadedMetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    };
    const onEnded = () => {
      if (stateRef.current.repeat === 'one') {
        audio.currentTime = 0;
        audio.play().catch(() => {});
        return;
      }
      playNextTrack();
    };

    const onError = async () => {
      const active = stateRef.current.currentTrack;
      if (!active) return;
      const errText = describeMediaError(audio.error);

      if (fallbackAttemptRef.current.usingOfflineBlob) {
        setIsLoadingAudio(false);
        setIsPlaying(false);
        setPlaybackError(`Offline file error: ${errText}`);
        showToast(`Offline file error: ${errText}`);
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
          setCurrentTrack((prev) =>
            prev
              ? {
                  ...prev,
                  streamUrl: nextOpt.url,
                  qualityLabel: nextOpt.quality,
                  sourceDetail: `JioSaavn · ${nextOpt.quality.replace('k', ' kbps')}`,
                }
              : prev,
          );
          showToast(`Stepped down to ${nextOpt.quality}`);
          audio.src = nextOpt.url;
          audio.load();
          audio.play().catch(() => {});
          return;
        }
      }

      // 2) Bloomee-style Smart Replace (alternate source closest duration match)
      await triggerSmartReplace(active, errText);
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
  }, [playNextTrack, showToast, triggerSmartReplace]);

  // Auto-populate Up Next related tracks
  useEffect(() => {
    if (!currentTrack || currentTrack.source === 'local') return;
    const remaining = queue.length - currentIndex - 1;
    if (remaining > 1 || fetchingRelatedForRef.current === currentTrack.id) return;

    fetchingRelatedForRef.current = currentTrack.id;
    fetchRelatedTracks(currentTrack, settings).then((related) => {
      if (related.length === 0) return;
      setQueue((prev) => {
        const existing = new Set(prev.map((t) => t.id));
        const fresh = related.filter((r) => !existing.has(r.id));
        return fresh.length > 0 ? [...prev, ...fresh] : prev;
      });
    });
  }, [currentTrack?.id, currentIndex, queue.length, settings]);

  // Lock-screen & notification controls: lazily initialized ONLY after user actually taps Play
  useEffect(() => {
    if (!currentTrack) return;
    if (!isPlaying && !mediaSessionInitializedRef.current) return;

    const artwork =
      currentTrack.artworkUrl && currentTrack.artworkUrl.startsWith('http')
        ? [{ src: currentTrack.artworkUrl, sizes: '500x500', type: 'image/jpeg' }]
        : [];

    if (Capacitor.isNativePlatform()) {
      try {
        if (!mediaSessionInitializedRef.current) {
          mediaSessionInitializedRef.current = true;
          MediaSession.setActionHandler({ action: 'play' }, () => {
            audioRef.current?.play().catch(() => {});
          }).catch(() => {});
          MediaSession.setActionHandler({ action: 'pause' }, () => {
            audioRef.current?.pause();
          }).catch(() => {});
          MediaSession.setActionHandler({ action: 'previoustrack' }, playPrevTrack).catch(() => {});
          MediaSession.setActionHandler({ action: 'nexttrack' }, playNextTrack).catch(() => {});
          MediaSession.setActionHandler({ action: 'seekto' }, (details) => {
            if (typeof details.seekTime === 'number') seekTo(details.seekTime);
          }).catch(() => {});
        }

        MediaSession.setMetadata({
          title: currentTrack.title,
          artist: currentTrack.artist,
          album: currentTrack.album || 'Auralis',
          artwork,
        }).catch(() => {});
      } catch {
        // Never allow native MediaSession errors to crash the app
      }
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
          audioRef.current?.play().catch(() => {});
        });
        navigator.mediaSession.setActionHandler('pause', () => {
          audioRef.current?.pause();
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
  }, [currentTrack, isPlaying, playNextTrack, playPrevTrack, seekTo]);

  useEffect(() => {
    if (!currentTrack || !mediaSessionInitializedRef.current) return;
    const state = isPlaying ? 'playing' : 'paused';
    if (Capacitor.isNativePlatform()) {
      try {
        MediaSession.setPlaybackState({ playbackState: state }).catch(() => {});
      } catch {
        // Never crash on native playback state update
      }
    }
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = state;
      } catch {
        // ignore
      }
    }
  }, [currentTrack, isPlaying]);

  useEffect(() => {
    if (!currentTrack || !mediaSessionInitializedRef.current || !duration || duration <= 0) return;
    if (Capacitor.isNativePlatform()) {
      try {
        MediaSession.setPositionState({
          duration,
          position: Math.min(currentTime, duration),
          playbackRate: isPlaying ? 1 : 0,
        }).catch(() => {});
      } catch {
        // Never crash on native position state update
      }
    }
  }, [Math.floor(currentTime / 2), duration, isPlaying, currentTrack?.id]);

  const setVolume = useCallback((vol: number) => {
    setVolumeState(Math.max(0, Math.min(1, vol)));
  }, []);

  const toggleShuffle = useCallback(() => setShuffle((s) => !s), []);
  const cycleRepeat = useCallback(() => {
    setRepeat((prev) => (prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off'));
  }, []);

  const addPlayNext = useCallback(
    (track: Track) => {
      setQueue((prev) => {
        const filtered = prev.filter((t) => t.id !== track.id);
        const curIdx = stateRef.current.currentTrack
          ? filtered.findIndex((t) => t.id === stateRef.current.currentTrack?.id)
          : -1;
        const insertAt = curIdx >= 0 ? curIdx + 1 : 0;
        const next = [...filtered];
        next.splice(insertAt, 0, track);
        if (curIdx >= 0) setCurrentIndex(curIdx);
        return next;
      });
      showToast('Will play next');
    },
    [showToast],
  );

  const addToQueue = useCallback(
    (track: Track) => {
      setQueue((prev) => {
        if (prev.some((t) => t.id === track.id)) {
          showToast('Already in queue');
          return prev;
        }
        showToast('Added to queue');
        return [...prev, track];
      });
    },
    [showToast],
  );

  const removeFromQueue = useCallback((index: number) => {
    setQueue((prev) => {
      if (index < 0 || index >= prev.length) return prev;
      const next = prev.filter((_, i) => i !== index);
      setCurrentIndex((ci) => (index < ci ? ci - 1 : index === ci ? Math.min(ci, next.length - 1) : ci));
      return next;
    });
  }, []);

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
      next.splice(toIndex, 0, moved);
      const curTrackId = stateRef.current.currentTrack?.id;
      if (curTrackId) {
        const newIdx = next.findIndex((t) => t.id === curTrackId);
        if (newIdx !== -1) setCurrentIndex(newIdx);
      }
      return next;
    });
  }, []);

  const clearUpcoming = useCallback(() => {
    setQueue((prev) => {
      const idx = stateRef.current.currentIndex;
      if (idx < 0 || idx >= prev.length) return [];
      return prev.slice(0, idx + 1);
    });
    showToast('Cleared Up Next queue');
  }, [showToast]);

  const openNowPlaying = useCallback(() => setIsNowPlayingOpen(true), []);
  const closeNowPlaying = useCallback(() => setIsNowPlayingOpen(false), []);

  const switchAudioSource = useCallback(
    async (explicitTrack?: Track) => {
      const target = explicitTrack || stateRef.current.currentTrack;
      const audio = audioRef.current;
      if (!target || !audio) return;
      if (target.source === 'local') {
        showToast('Local device files have no alternate stream source');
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
          stateRef.current.currentTrack?.id === target.id && Number.isFinite(audio.currentTime)
            ? audio.currentTime
            : 0;

        revokeActiveBlobUrl();
        fallbackAttemptRef.current = {
          trackId: replacement.id,
          bitrateIdx: 0,
          triedAlternate: true,
          usingOfflineBlob: false,
        };
        setCurrentTrack(replacement);
        setQueue((prev) => prev.map((t) => (t.id === target.id ? replacement : t)));
        audio.removeAttribute('crossorigin');
        audio.src = replacement.streamUrl;
        audio.load();
        if (resumeTime > 2) {
          audio.addEventListener(
            'loadedmetadata',
            () => {
              if (resumeTime < (audio.duration || Infinity)) {
                audio.currentTime = resumeTime;
              }
            },
            { once: true },
          );
        }
        await audio.play().catch(() => {});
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
    [revokeActiveBlobUrl, showToast],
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
      isNowPlayingOpen,
      playbackError,
      clearPlaybackError,
      openNowPlaying,
      closeNowPlaying,
      playTrack,
      togglePlayPause,
      playNextTrack,
      playPrevTrack,
      seekTo,
      setVolume,
      toggleShuffle,
      cycleRepeat,
      addPlayNext,
      addToQueue,
      removeFromQueue,
      moveQueueItem,
      clearUpcoming,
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
      isNowPlayingOpen,
      playbackError,
      clearPlaybackError,
      openNowPlaying,
      closeNowPlaying,
      playTrack,
      togglePlayPause,
      playNextTrack,
      playPrevTrack,
      seekTo,
      setVolume,
      toggleShuffle,
      cycleRepeat,
      addPlayNext,
      addToQueue,
      removeFromQueue,
      moveQueueItem,
      clearUpcoming,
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
