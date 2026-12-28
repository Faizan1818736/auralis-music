import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Heart,
  ListEnd,
  ListMusic,
  Loader2,
  MicVocal,
  Moon,
  MoreVertical,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Repeat1,
  Share2,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  User,
  Volume2,
  X,
} from 'lucide-react';
import type { LyricsData } from '../types/music';
import {
  fetchNextLyricsSource,
  fetchSyncedLyrics,
  getLyricsOffsetSec,
  getLyricsPositionInfo,
  setLyricsOffsetSec,
} from '../services/lyricsApi';
import { getOfflineBlobRecord } from '../services/downloadStore';
import {
  explainAndTranslateLyrics,
  getCachedLyricsInsight,
  isAiReady,
  type LyricsInsight,
} from '../services/geminiApi';
import { sleepTimerService, type SleepTimerSnapshot } from '../services/sleepTimerService';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useTheme } from '../context/ThemeContext';
import { useBackHandler } from '../utils/backNavigation';
import { parseTrackArtists, type ParsedArtist } from '../utils/artistParser';
import {
  cycleRomanizeDisplayMode,
  getCachedRomanization,
  getRomanizeDisplayMode,
  hasNonLatinScript,
  ROMANIZE_MODE_EVENT,
  romanizeLyricsLines,
  setRomanizeDisplayMode,
  type RomanizeDisplayMode,
} from '../utils/romanizeLyrics';
import { formatTime } from '../utils/format';
import { triggerHaptic } from '../utils/haptics';
import { Capacitor } from '@capacitor/core';
import { NativeAudio } from '../services/nativePlugins';
import { TrackArtwork } from './TrackArtwork';
import { ReactiveAuraLayer } from './ReactiveAuraLayer';
import { SpectrumWaveLayer } from './SpectrumWaveLayer';
import { UpNextQueuePanel } from './UpNextQueuePanel';

type SheetMode = 'artwork' | 'lyrics' | 'queue';

export function NowPlayingSheet() {
  const {
    currentTrack,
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
    closeNowPlaying,
    togglePlayPause,
    playNextTrack,
    playPrevTrack,
    seekTo,
    setVolume,
    toggleShuffle,
    cycleRepeat,
    addPlayNext,
    addToQueue,
  } = usePlayer();

  const {
    isLiked,
    toggleLike,
    isDownloaded,
    downloadingIds,
    downloadTrack,
    removeDownload,
    openActionSheet,
    openSleepTimer,
    openArtistProfile,
    showToast,
  } = useLibrary();
  const {
    adaptivePalette,
    updateAdaptiveFromArtwork,
    appStyle,
    reactiveLightsMode,
    lightsIntensity,
  } = useTheme();
  const [sleepSnap, setSleepSnap] = useState<SleepTimerSnapshot>(() =>
    sleepTimerService.getSnapshot(),
  );
  useEffect(() => sleepTimerService.subscribe(setSleepSnap), []);

  const [mode, setMode] = useState<SheetMode>('artwork');
  const [artistPickerOpen, setArtistPickerOpen] = useState(false);
  const [lyrics, setLyrics] = useState<LyricsData | null>(null);
  const [loadingLyrics, setLoadingLyrics] = useState(false);
  const [lyricsPos, setLyricsPos] = useState<{
    index: number;
    totalFound: number;
    checkedAll: boolean;
  }>({ index: 0, totalFound: 0, checkedAll: false });
  const [lyricsOffsetSec, setLyricsOffsetState] = useState(0);
  const [lyricsInsight, setLyricsInsight] = useState<LyricsInsight | null>(null);
  const [loadingInsight, setLoadingInsight] = useState(false);
  const [romanizeMode, setRomanizeMode] = useState<RomanizeDisplayMode>(() =>
    getRomanizeDisplayMode(),
  );
  const [romanizedLines, setRomanizedLines] = useState<string[] | null>(null);
  const [loadingRomanize, setLoadingRomanize] = useState(false);

  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubValue, setScrubValue] = useState(0);

  // Double-tap ±10s seek indicator (left/right half of artwork area)
  const [seekOverlay, setSeekOverlay] = useState<{
    side: 'left' | 'right';
    amount: number;
    seq: number;
  } | null>(null);
  const seekHideTimerRef = useRef<number | null>(null);
  const tapStartRef = useRef<{ x: number; y: number; time: number; moved: boolean } | null>(null);
  const lastTouchTapAtRef = useRef(0);
  const doubleTapStateRef = useRef<{
    lastSide: 'left' | 'right' | null;
    lastTapAt: number;
    chainingSide: 'left' | 'right' | null;
    accumulated: number;
    pendingTarget: number | null;
  }>({
    lastSide: null,
    lastTapAt: 0,
    chainingSide: null,
    accumulated: 0,
    pendingTarget: null,
  });

  // Zero-rerender direct DOM swipe-down / horizontal artwork swipe & reactive beat-pop refs
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  const drawerCloseTimerRef = useRef<number | null>(null);
  const artworkPopRef = useRef<HTMLDivElement | null>(null);
  const innerGlowRef = useRef<HTMLDivElement | null>(null);
  const outerGlowRef = useRef<HTMLDivElement | null>(null);
  const vinylSpinRef = useRef<HTMLDivElement | null>(null);
  const artworkSwipeRef = useRef<HTMLDivElement | null>(null);
  const artworkStageRef = useRef<HTMLDivElement | null>(null);
  const coverBoxRef = useRef<HTMLDivElement | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const dragDeltaRef = useRef(0);
  const artworkGestureRef = useRef<{
    startX: number;
    startY: number;
    startTime: number;
    axis: 'none' | 'x' | 'y';
    lastDx: number;
    lastDy: number;
    width: number;
  } | null>(null);
  const artworkTransitionTimerRef = useRef<number | null>(null);

  const activeLyricRef = useRef<HTMLButtonElement | null>(null);
  const lyricsContainerRef = useRef<HTMLDivElement | null>(null);
  const userScrollingLyricsRef = useRef(0);

  // Priority 90 — Close multi-artist picker before Queue/Lyrics or Now Playing
  useBackHandler(isNowPlayingOpen && artistPickerOpen, 90, () => {
    setArtistPickerOpen(false);
    return true;
  });

  // Priority 80 — Inside Now Playing: close Lyrics or Queue back to main cover view
  useBackHandler(isNowPlayingOpen && mode !== 'artwork', 80, () => {
    setMode('artwork');
    return true;
  });

  // Priority 60 — Collapse full-screen NowPlayingSheet down to Mini-Player
  useBackHandler(isNowPlayingOpen, 60, () => {
    closeNowPlaying();
    return true;
  });

  useEffect(() => {
    if (isNowPlayingOpen) {
      dragDeltaRef.current = 0;
      if (sheetRef.current) {
        sheetRef.current.style.transform = 'translate3d(0, 0, 0)';
      }
      document.body.style.overflow = 'hidden';
    } else {
      setArtistPickerOpen(false);
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isNowPlayingOpen]);

  // Keep square album artwork strictly inside its flex slot with breathing room above SpectrumWaveLayer
  // and zero upward push into the drag handle / top header / status bar (especially YTM & Spotify styles).
  useEffect(() => {
    if (!isNowPlayingOpen || mode !== 'artwork') return;
    const stageEl = artworkStageRef.current;
    const boxEl = coverBoxRef.current;
    if (!stageEl || !boxEl || appStyle === 'vinyl_studio') return;

    const applySize = () => {
      const rect = stageEl.getBoundingClientRect();
      const isYtmOrSpotify = appStyle === 'youtube_music' || appStyle === 'spotify';
      const vertPad = isYtmOrSpotify ? 10 : 12;
      const horizPad = 8;
      const maxCap = isYtmOrSpotify
        ? Math.min(window.innerHeight * 0.44, 340)
        : Math.min(window.innerHeight * 0.42, 330);
      const widthCap = isYtmOrSpotify
        ? Math.min(window.innerWidth * 0.82, 340)
        : Math.min(window.innerWidth * 0.74, 310);
      const slotW = Math.max(0, rect.width - horizPad);
      const slotH = Math.max(0, rect.height - vertPad);
      const candidate = Math.min(slotW || widthCap, slotH || maxCap, maxCap, widthCap);
      if (candidate > 0) {
        const px = Math.round(Math.max(140, candidate));
        boxEl.style.width = `${px}px`;
        boxEl.style.height = `${px}px`;
      }
    };

    applySize();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(applySize) : null;
    ro?.observe(stageEl);
    window.addEventListener('resize', applySize);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', applySize);
    };
  }, [isNowPlayingOpen, mode, appStyle, reactiveLightsMode]);

  useEffect(() => {
    if (seekHideTimerRef.current !== null) {
      window.clearTimeout(seekHideTimerRef.current);
      seekHideTimerRef.current = null;
    }
    setSeekOverlay(null);
    doubleTapStateRef.current = {
      lastSide: null,
      lastTapAt: 0,
      chainingSide: null,
      accumulated: 0,
      pendingTarget: null,
    };
    if (artworkTransitionTimerRef.current !== null) {
      window.clearTimeout(artworkTransitionTimerRef.current);
      artworkTransitionTimerRef.current = null;
    }
    if (artworkSwipeRef.current) {
      artworkSwipeRef.current.style.transition = 'none';
      artworkSwipeRef.current.style.transform = 'translate3d(0, 0, 0)';
      artworkSwipeRef.current.style.opacity = '1';
    }
    return () => {
      if (seekHideTimerRef.current !== null) {
        window.clearTimeout(seekHideTimerRef.current);
        seekHideTimerRef.current = null;
      }
      if (artworkTransitionTimerRef.current !== null) {
        window.clearTimeout(artworkTransitionTimerRef.current);
        artworkTransitionTimerRef.current = null;
      }
    };
  }, [currentTrack?.id, isNowPlayingOpen]);

  // Reset position info, load timing offset & fetch synced lyrics per track
  useEffect(() => {
    if (!currentTrack || !isNowPlayingOpen) return;
    let cancelled = false;
    setLyricsOffsetState(getLyricsOffsetSec(currentTrack.id));
    setLyricsInsight(getCachedLyricsInsight(currentTrack.id));
    setLoadingLyrics(true);

    (async () => {
      try {
        const offline = await getOfflineBlobRecord(currentTrack.id);
        if (offline?.lyrics && (offline.lyrics.synced || offline.lyrics.plainText)) {
          if (!cancelled) {
            setLyrics(offline.lyrics);
            setLyricsPos({ index: 1, totalFound: 1, checkedAll: false });
          }
          return;
        }
        if (currentTrack.source === 'local') {
          if (!cancelled) {
            setLyrics({ synced: false, lines: [], source: 'none', sourceLabel: 'Local file' });
            setLyricsPos({ index: 0, totalFound: 0, checkedAll: true });
          }
          return;
        }
        const data = await fetchSyncedLyrics(currentTrack);
        if (!cancelled) {
          setLyrics(data);
          setLyricsPos(getLyricsPositionInfo(currentTrack.id, data.source));
        }
      } finally {
        if (!cancelled) setLoadingLyrics(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, isNowPlayingOpen]);

  const handleExplainLyrics = async () => {
    if (!currentTrack || !lyrics) return;
    if (!isAiReady()) {
      showToast('AI is currently unavailable. Add a Gemini API key in Settings.');
      return;
    }
    const text = lyrics.synced
      ? lyrics.lines.map((l) => l.text).join('\n')
      : lyrics.plainText || '';
    if (!text.trim()) {
      showToast('No lyrics text to explain yet');
      return;
    }
    setLoadingInsight(true);
    try {
      const insight = await explainAndTranslateLyrics(currentTrack, text, 'English');
      setLyricsInsight(insight);
    } catch (err) {
      showToast(`AI Explain failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingInsight(false);
    }
  };

  const handleNudgeLyrics = (delta: number) => {
    if (!currentTrack) return;
    const next = delta === 0 ? 0 : lyricsOffsetSec + delta;
    const saved = setLyricsOffsetSec(currentTrack.id, next);
    setLyricsOffsetState(saved);
  };

  const handleTryNextLyricsSource = async () => {
    if (!currentTrack || currentTrack.source === 'local') return;
    const prevSource = lyrics?.source || 'none';
    setLoadingLyrics(true);
    try {
      const result = await fetchNextLyricsSource(currentTrack, prevSource);
      if (result.data.source === 'none') {
        setLyrics(result.data);
        setLyricsPos({ index: 0, totalFound: 0, checkedAll: true });
        showToast('No lyrics sources matched this track');
      } else {
        setLyrics(result.data);
        setLyricsPos({
          index: result.index,
          totalFound: result.totalFound,
          checkedAll: result.checkedAll,
        });
        if (result.looped && result.data.source === prevSource) {
          showToast(`Only ${result.data.sourceLabel || result.data.source} matched this track`);
        } else if (result.looped) {
          showToast(`Looped back to source ${result.index} (${result.data.sourceLabel || result.data.source})`);
        } else {
          showToast(`Loaded ${result.data.sourceLabel || result.data.source} (${result.index}/${result.totalFound})`);
        }
      }
    } finally {
      setLoadingLyrics(false);
    }
  };

  useEffect(() => {
    const onModeChange = (e: Event) => {
      const next = (e as CustomEvent<RomanizeDisplayMode>).detail;
      if (next === 'romanized' || next === 'dual' || next === 'original') {
        setRomanizeMode(next);
      } else {
        setRomanizeMode(getRomanizeDisplayMode());
      }
    };
    window.addEventListener(ROMANIZE_MODE_EVENT, onModeChange);
    return () => window.removeEventListener(ROMANIZE_MODE_EVENT, onModeChange);
  }, []);

  const lyricsSourceLines = useMemo(() => {
    if (lyrics?.synced && lyrics.lines.length > 0) {
      return lyrics.lines.map((l) => l.text);
    }
    if (lyrics?.plainText) {
      return lyrics.plainText.replace(/\r\n/g, '\n').split('\n');
    }
    return [];
  }, [lyrics]);

  const lyricsHaveNonLatin = useMemo(
    () => lyricsSourceLines.some((l) => hasNonLatinScript(l)),
    [lyricsSourceLines],
  );

  useEffect(() => {
    if (!currentTrack || !lyricsHaveNonLatin || romanizeMode === 'original') {
      if (!lyricsHaveNonLatin) setRomanizedLines(null);
      setLoadingRomanize(false);
      return;
    }

    // Check LRU cache synchronously first for instant repeat/offline display
    const cached = getCachedRomanization(currentTrack.id, lyricsSourceLines);
    if (cached) {
      setRomanizedLines(cached);
      setLoadingRomanize(false);
      return;
    }

    let cancelled = false;
    setLoadingRomanize(true);
    romanizeLyricsLines(currentTrack.id, lyricsSourceLines)
      .then((res) => {
        if (!cancelled) {
          setRomanizedLines(res.lines);
        }
      })
      .catch(() => {
        // Keep original lyrics visible on unexpected errors
      })
      .finally(() => {
        if (!cancelled) setLoadingRomanize(false);
      });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, lyricsSourceLines, lyricsHaveNonLatin, romanizeMode]);

  const handleCycleRomanize = () => {
    triggerHaptic('light');
    const next = cycleRomanizeDisplayMode(romanizeMode);
    setRomanizeMode(next);
    setRomanizeDisplayMode(next);
  };

  const activeLyricIdx = useMemo(() => {
    if (!lyrics?.synced || lyrics.lines.length === 0) return -1;
    const t = (isScrubbing ? scrubValue : currentTime) + lyricsOffsetSec;
    let idx = -1;
    for (let i = 0; i < lyrics.lines.length; i += 1) {
      if (lyrics.lines[i].timeSec <= t + 0.18) idx = i;
      else break;
    }
    return idx;
  }, [lyrics, currentTime, isScrubbing, scrubValue, lyricsOffsetSec]);

  useEffect(() => {
    if (mode !== 'lyrics' || activeLyricIdx < 0) return;
    if (Date.now() - userScrollingLyricsRef.current < 3500) return;
    activeLyricRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [activeLyricIdx, mode]);

  useEffect(() => {
    if (!isNowPlayingOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (artistPickerOpen) {
          setArtistPickerOpen(false);
        } else if (mode !== 'artwork') {
          setMode('artwork');
        } else {
          closeNowPlaying();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isNowPlayingOpen, artistPickerOpen, mode, closeNowPlaying]);

  useEffect(() => {
    setArtistPickerOpen(false);
  }, [currentTrack?.id]);

  // Native { passive: false } scroll-safe swipe-down & swipe-right-back for Queue & Lyrics
  useEffect(() => {
    const el = drawerPanelRef.current;
    if (!isNowPlayingOpen || mode === 'artwork' || !el) return;

    el.style.transition = 'none';
    el.style.transform = 'translate3d(0, 0, 0)';
    el.style.opacity = '1';

    let active = false;
    let owner: 'none' | 'close-y' | 'close-x' | 'scroll' = 'none';
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let lastDx = 0;
    let lastDy = 0;
    let startedOnHandle = false;
    let initialScrollTop = 0;

    const resetPanel = (animate: boolean) => {
      if (drawerCloseTimerRef.current !== null) {
        window.clearTimeout(drawerCloseTimerRef.current);
        drawerCloseTimerRef.current = null;
      }
      el.style.transition = animate
        ? 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.24s ease'
        : 'none';
      el.style.transform = 'translate3d(0, 0, 0)';
      el.style.opacity = '1';
    };

    const dismissPanel = (axis: 'x' | 'y') => {
      triggerHaptic('light');
      el.style.transition =
        'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.20s ease';
      el.style.transform =
        axis === 'x' ? 'translate3d(100%, 0, 0)' : 'translate3d(0, 100%, 0)';
      el.style.opacity = '0';
      if (drawerCloseTimerRef.current !== null) {
        window.clearTimeout(drawerCloseTimerRef.current);
      }
      drawerCloseTimerRef.current = window.setTimeout(() => {
        drawerCloseTimerRef.current = null;
        setMode('artwork');
      }, 180);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const target = e.target as HTMLElement | null;
      // Zero conflict with Queue drag-to-reorder handle, active reorder drag, or text inputs
      if (
        target?.closest('[data-drag-handle]') ||
        target?.closest('[aria-label^="Drag to reorder"]') ||
        target?.closest('input, textarea, select') ||
        el.querySelector('[data-queue-dragging="true"]')
      ) {
        active = false;
        owner = 'none';
        return;
      }

      const touch = e.touches[0];
      startedOnHandle = Boolean(target?.closest('[data-drawer-handle]'));
      const scrollEl = el.querySelector<HTMLElement>('[data-swipe-scroll-container]');
      initialScrollTop = scrollEl ? scrollEl.scrollTop : 0;
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = performance.now();
      lastDx = 0;
      lastDy = 0;
      owner = 'none';
      active = true;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!active || e.touches.length !== 1) return;
      if (el.querySelector('[data-queue-dragging="true"]')) {
        active = false;
        owner = 'none';
        resetPanel(true);
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      lastDx = dx;
      lastDy = dy;

      if (owner === 'scroll') return;

      if (owner === 'none') {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;

        // Deliberate rightward swipe-back closes regardless of scroll position
        if (dx > 0 && dx > Math.abs(dy) * 1.5) {
          owner = 'close-x';
          el.style.transition = 'none';
        } else if (dy > 0 && dy > Math.abs(dx) && (startedOnHandle || initialScrollTop <= 0)) {
          // Downward swipe closes when started on top drag handle or when list began at top
          owner = 'close-y';
          el.style.transition = 'none';
        } else {
          owner = 'scroll';
          return;
        }
      }

      if (owner === 'close-y') {
        if (e.cancelable) e.preventDefault();
        const clampedY = Math.max(0, dy);
        el.style.transform = `translate3d(0, ${clampedY}px, 0)`;
        el.style.opacity = String(Math.max(0.35, 1 - clampedY / 360));
      } else if (owner === 'close-x') {
        if (e.cancelable) e.preventDefault();
        const clampedX = Math.max(0, dx);
        el.style.transform = `translate3d(${clampedX}px, 0, 0)`;
        el.style.opacity = String(Math.max(0.35, 1 - clampedX / 340));
      }
    };

    const onTouchEnd = () => {
      if (!active) return;
      active = false;
      const dt = Math.max(1, performance.now() - startTime);
      if (owner === 'close-y') {
        const clampedY = Math.max(0, lastDy);
        const velocityY = clampedY / dt;
        if (clampedY > 70 || (clampedY > 32 && velocityY > 0.45)) {
          dismissPanel('y');
        } else {
          resetPanel(true);
        }
      } else if (owner === 'close-x') {
        const clampedX = Math.max(0, lastDx);
        const velocityX = clampedX / dt;
        if (clampedX > 70 || (clampedX > 32 && velocityX > 0.45)) {
          dismissPanel('x');
        } else {
          resetPanel(true);
        }
      }
      owner = 'none';
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      if (drawerCloseTimerRef.current !== null) {
        window.clearTimeout(drawerCloseTimerRef.current);
        drawerCloseTimerRef.current = null;
      }
    };
  }, [isNowPlayingOpen, mode]);

  const parsedArtists = useMemo<ParsedArtist[]>(
    () => (currentTrack ? parseTrackArtists(currentTrack) : []),
    [currentTrack?.artist, currentTrack?.artists, currentTrack?.source],
  );

  const handleSelectArtist = (artist: ParsedArtist) => {
    setArtistPickerOpen(false);
    closeNowPlaying();
    openArtistProfile({
      name: artist.name,
      browseId: artist.browseId,
      provider: artist.provider,
      artworkUrl: parsedArtists.length === 1 ? currentTrack?.artworkUrl : undefined,
    });
  };

  const handleArtistTap = () => {
    if (parsedArtists.length === 0) return;
    triggerHaptic('light');
    if (parsedArtists.length === 1) {
      handleSelectArtist(parsedArtists[0]);
      return;
    }
    setArtistPickerOpen(true);
  };

  if (!isNowPlayingOpen || !currentTrack) return null;

  const effectiveDuration = Math.max(duration || currentTrack.durationSec || 0, 1);
  const displayTime = isScrubbing ? scrubValue : currentTime;
  const progressPct = Math.min(100, Math.max(0, (displayTime / effectiveDuration) * 100));
  const liked = isLiked(currentTrack.id);
  const downloaded = isDownloaded(currentTrack.id);
  const isDownloading = downloadingIds.has(currentTrack.id);

  // Pure DOM swipe-down handlers (ZERO React state updates during drag -> 120 FPS!)
  const handleHeaderTouchStart = (e: React.TouchEvent) => {
    touchStartYRef.current = e.touches[0].clientY;
    dragDeltaRef.current = 0;
    if (sheetRef.current) {
      sheetRef.current.style.transition = 'none';
    }
  };

  const handleHeaderTouchMove = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null || !sheetRef.current) return;
    const delta = e.touches[0].clientY - touchStartYRef.current;
    if (delta > 0) {
      dragDeltaRef.current = delta;
      sheetRef.current.style.transform = `translate3d(0, ${delta}px, 0)`;
    }
  };

  const handleHeaderTouchEnd = () => {
    const el = sheetRef.current;
    const delta = dragDeltaRef.current;
    touchStartYRef.current = null;
    dragDeltaRef.current = 0;

    if (!el) return;
    el.style.transition = 'transform 0.36s cubic-bezier(0.22, 1, 0.36, 1)';
    if (delta > 110) {
      el.style.transform = 'translate3d(0, 100%, 0)';
      window.setTimeout(() => closeNowPlaying(), 220);
    } else {
      el.style.transform = 'translate3d(0, 0, 0)';
    }
  };

  const handleScrubCommit = (val: number) => {
    setIsScrubbing(false);
    seekTo(val);
  };

  const registerArtworkTap = (side: 'left' | 'right') => {
    const now = Date.now();
    const st = doubleTapStateRef.current;
    const isChaining = st.chainingSide === side && now - st.lastTapAt <= 600;
    const isDoubleTap = st.lastSide === side && now - st.lastTapAt <= 360;

    if (!isChaining && !isDoubleTap) {
      st.lastSide = side;
      st.lastTapAt = now;
      st.chainingSide = null;
      return;
    }

    const delta = side === 'left' ? -10 : 10;
    const baseTime =
      isChaining && st.pendingTarget !== null ? st.pendingTarget : currentTime;
    const maxDur = Math.max(duration || currentTrack.durationSec || 0, 0);
    const nextTarget =
      side === 'left'
        ? Math.max(0, baseTime + delta)
        : Math.min(maxDur > 0 ? maxDur : baseTime + delta, baseTime + delta);

    const nextAmount = isChaining ? st.accumulated + 10 : 10;

    st.lastSide = side;
    st.lastTapAt = now;
    st.chainingSide = side;
    st.accumulated = nextAmount;
    st.pendingTarget = nextTarget;

    seekTo(nextTarget);
    setSeekOverlay((prev) => ({
      side,
      amount: nextAmount,
      seq: (prev?.seq || 0) + 1,
    }));

    if (seekHideTimerRef.current !== null) {
      window.clearTimeout(seekHideTimerRef.current);
    }
    seekHideTimerRef.current = window.setTimeout(() => {
      setSeekOverlay(null);
      doubleTapStateRef.current.chainingSide = null;
      doubleTapStateRef.current.accumulated = 0;
      doubleTapStateRef.current.pendingTarget = null;
      seekHideTimerRef.current = null;
    }, 700);
  };

  const handleArtworkTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const touch = e.touches[0];
    if (!touch) return;
    const width = e.currentTarget.getBoundingClientRect().width || window.innerWidth || 360;
    tapStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      moved: false,
    };
    artworkGestureRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      startTime: Date.now(),
      axis: 'none',
      lastDx: 0,
      lastDy: 0,
      width,
    };
    if (artworkTransitionTimerRef.current !== null) {
      window.clearTimeout(artworkTransitionTimerRef.current);
      artworkTransitionTimerRef.current = null;
    }
    if (artworkSwipeRef.current) {
      artworkSwipeRef.current.style.transition = 'none';
    }
    if (sheetRef.current) {
      sheetRef.current.style.transition = 'none';
    }
  };

  const handleArtworkTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = tapStartRef.current;
    const g = artworkGestureRef.current;
    const touch = e.touches[0];
    if (!touch || !g) return;

    const dx = touch.clientX - g.startX;
    const dy = touch.clientY - g.startY;
    g.lastDx = dx;
    g.lastDy = dy;

    if (start && !start.moved && (Math.abs(dx) > 12 || Math.abs(dy) > 12)) {
      start.moved = true;
    }

    if (g.axis === 'none') {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        g.axis = 'x';
      } else if (dy > 12 && dy > Math.abs(dx) * 1.4) {
        g.axis = 'y';
        touchStartYRef.current = g.startY;
      }
    }

    if (g.axis === 'x') {
      if (artworkSwipeRef.current) {
        const opacity = Math.max(0.45, 1 - Math.abs(dx) / 340);
        artworkSwipeRef.current.style.transform = `translate3d(${dx}px, 0, 0)`;
        artworkSwipeRef.current.style.opacity = `${opacity}`;
      }
    } else if (g.axis === 'y' && dy > 0 && sheetRef.current) {
      dragDeltaRef.current = dy;
      sheetRef.current.style.transform = `translate3d(0, ${dy}px, 0)`;
    }
  };

  const handleArtworkTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = tapStartRef.current;
    const g = artworkGestureRef.current;
    tapStartRef.current = null;
    artworkGestureRef.current = null;

    if (g && g.axis === 'x') {
      const el = artworkSwipeRef.current;
      const elapsed = Math.max(1, Date.now() - g.startTime);
      const velocity = Math.abs(g.lastDx) / elapsed;
      const threshold = g.width * 0.22;
      const isFlick = Math.abs(g.lastDx) >= 40 && velocity >= 0.45;
      if (Math.abs(g.lastDx) >= threshold || isFlick) {
        const goNext = g.lastDx < 0;
        triggerHaptic('light');
        if (el) {
          el.style.transition =
            'transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease-out';
          el.style.transform = `translate3d(${goNext ? '-115%' : '115%'}, 0, 0)`;
          el.style.opacity = '0.2';
        }
        artworkTransitionTimerRef.current = window.setTimeout(() => {
          artworkTransitionTimerRef.current = null;
          if (goNext) playNextTrack();
          else playPrevTrack();
          if (artworkSwipeRef.current) {
            artworkSwipeRef.current.style.transition = 'none';
            artworkSwipeRef.current.style.transform = `translate3d(${goNext ? '24%' : '-24%'}, 0, 0)`;
            artworkSwipeRef.current.style.opacity = '0.35';
            requestAnimationFrame(() => {
              if (!artworkSwipeRef.current) return;
              artworkSwipeRef.current.style.transition =
                'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.25s ease-out';
              artworkSwipeRef.current.style.transform = 'translate3d(0, 0, 0)';
              artworkSwipeRef.current.style.opacity = '1';
            });
          }
        }, 160);
      } else if (el) {
        el.style.transition =
          'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.25s ease-out';
        el.style.transform = 'translate3d(0, 0, 0)';
        el.style.opacity = '1';
      }
      return;
    }

    if (g && g.axis === 'y') {
      handleHeaderTouchEnd();
      return;
    }

    if (!start || start.moved || Date.now() - start.time > 350) return;
    const touch = e.changedTouches[0];
    if (!touch) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;

    lastTouchTapAtRef.current = Date.now();
    const side: 'left' | 'right' = touch.clientX < rect.left + rect.width / 2 ? 'left' : 'right';
    registerArtworkTap(side);
  };

  const handleArtworkClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (Date.now() - lastTouchTapAtRef.current < 450) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const side: 'left' | 'right' = e.clientX < rect.left + rect.width / 2 ? 'left' : 'right';
    registerArtworkTap(side);
  };

  return (
    <div
      ref={sheetRef}
      className="fixed inset-0 z-[70] flex flex-col overflow-hidden bg-[#06070a]"
      style={{
        transform: 'translate3d(0, 0, 0)',
        willChange: 'transform',
        animation: 'slideUpSheet 0.38s cubic-bezier(0.22, 1, 0.36, 1) both',
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Now Playing"
    >
      {/* Cohesive Backdrop per App Style (strictly z-0 beneath ReactiveAuraLayer) */}
      <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
        {appStyle === 'youtube_music' ? (
          <>
            <div
              className="absolute inset-0"
              style={{
                background: `radial-gradient(circle at 50% 28%, rgba(${adaptivePalette.primaryRgb}, 0.22) 0%, #030303 65%)`,
              }}
            />
          </>
        ) : appStyle === 'spotify' ? (
          <div
            className="absolute inset-0"
            style={{
              background: `linear-gradient(180deg, rgba(${adaptivePalette.primaryRgb}, 0.42) 0%, rgba(18,18,18,0.92) 55%, #121212 100%)`,
            }}
          />
        ) : appStyle === 'vinyl_studio' ? (
          <div
            className="absolute inset-0"
            style={{
              background: `radial-gradient(circle at 50% 26%, rgba(${adaptivePalette.primaryRgb}, 0.24) 0%, #100d0b 68%)`,
            }}
          />
        ) : (
          <>
            <div
              className="ambient-orb"
              style={{
                width: '82vmax',
                height: '82vmax',
                top: '-26vmax',
                left: '-22vmax',
                opacity: 0.65,
                background: `radial-gradient(circle, rgba(${adaptivePalette.primaryRgb}, 0.64) 0%, rgba(${adaptivePalette.primaryRgb}, 0.14) 44%, transparent 72%)`,
              }}
            />
            <div
              className="ambient-orb"
              style={{
                width: '74vmax',
                height: '74vmax',
                bottom: '-24vmax',
                right: '-18vmax',
                opacity: 0.54,
                background: `radial-gradient(circle, rgba(${adaptivePalette.secondaryRgb}, 0.55) 0%, rgba(${adaptivePalette.secondaryRgb}, 0.12) 44%, transparent 72%)`,
              }}
            />
            <div
              className="absolute inset-0"
              style={{
                background:
                  'linear-gradient(180deg, rgba(6,7,11,0.36) 0%, rgba(6,7,11,0.64) 55%, rgba(6,7,11,0.92) 100%)',
              }}
            />
          </>
        )}
      </div>

      {/* Single beat-reactive loop driving album pulse/tilt, two static cover glow layers, and vinyl kick */}
      {reactiveLightsMode !== 'off' && (
        <ReactiveAuraLayer
          mode={reactiveLightsMode}
          intensityPct={lightsIntensity}
          appStyle={appStyle}
          track={currentTrack}
          lyricsHint={
            lyrics?.plainText ||
            (lyrics?.synced ? lyrics.lines.slice(0, 6).map((l) => l.text).join(' ') : undefined)
          }
          isPlaying={isPlaying}
          isVisible={isNowPlayingOpen}
          adaptivePalette={adaptivePalette}
          artworkPopRef={artworkPopRef}
          innerGlowRef={innerGlowRef}
          outerGlowRef={outerGlowRef}
          vinylSpinRef={vinylSpinRef}
        />
      )}

      {/* Floating Error Pill (top-14, z-50, never overlaps title/controls) */}
      {playbackError && (
        <div className="absolute top-14 inset-x-4 z-50 flex justify-center pointer-events-none animate-fade-in">
          <div className="pointer-events-auto max-w-[420px] flex items-center gap-2 rounded-full bg-rose-950/95 border border-rose-400/35 px-3.5 py-2 text-[12px] font-semibold text-rose-100 shadow-2xl">
            <span className="truncate">{playbackError}</span>
            <button
              type="button"
              onClick={clearPlaybackError}
              aria-label="Dismiss error"
              className="p-0.5 rounded-full hover:bg-white/15 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content Container */}
      <div
        className={`relative z-10 flex h-full w-full max-w-[520px] mx-auto flex-col px-6 pb-safe ${
          mode === 'artwork' && reactiveLightsMode !== 'off' ? 'gap-2.5' : 'gap-4'
        }`}
        style={{
          paddingTop: 'calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 12px)',
        }}
      >
        {/* Top Bar (direct DOM swipe-down drag handle) */}
        <div
          className="pt-1 pb-1 shrink-0 touch-none"
          onTouchStart={handleHeaderTouchStart}
          onTouchMove={handleHeaderTouchMove}
          onTouchEnd={handleHeaderTouchEnd}
        >
          <div className="mx-auto mb-2.5 h-1.5 w-11 rounded-full bg-white/30" />
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                closeNowPlaying();
              }}
              aria-label="Collapse now playing"
              className="p-2 -ml-2 rounded-full text-white/80 hover:text-white hover:bg-white/10 active:scale-90 transition-transform transition-colors shrink-0"
            >
              <ChevronDown className="w-6 h-6" />
            </button>

            <div className="text-center min-w-0 px-2 flex-1">
              <p className="text-[11px] font-bold tracking-[0.14em] uppercase text-white/70 leading-none">
                Now Playing
              </p>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  triggerHaptic('light');
                  openSleepTimer();
                }}
                aria-label="Sleep timer"
                title={sleepSnap.mode !== 'off' ? `Sleep Timer: ${sleepSnap.label}` : 'Sleep Timer'}
                className={`flex items-center gap-1 rounded-full active:scale-90 transition-transform transition-colors shrink-0 ${
                  sleepSnap.mode !== 'off'
                    ? 'px-2.5 py-1.5 bg-[rgba(var(--accent-rgb),0.22)] border border-[rgba(var(--accent-rgb),0.45)] text-[var(--accent-primary)]'
                    : 'p-2 text-white/75 hover:text-white hover:bg-white/10'
                }`}
              >
                <Moon className="w-4 h-4 shrink-0" />
                {sleepSnap.mode !== 'off' && (
                  <span className="text-[11px] font-bold tabular-nums leading-none">
                    {sleepSnap.mode === 'end_of_track' ? 'End' : sleepSnap.label}
                  </span>
                )}
              </button>

              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  openActionSheet(currentTrack);
                }}
                aria-label="Track options"
                className="p-2 -mr-2 rounded-full text-white/80 hover:text-white hover:bg-white/10 active:scale-90 transition-transform transition-colors shrink-0"
              >
                <MoreVertical className="w-5 h-5" />
              </button>
            </div>
          </div>
        </div>

        {/* Center Stage */}
        <div
          className={`flex-1 min-h-0 flex flex-col justify-center ${
            mode === 'artwork' ? 'overflow-hidden' : 'overflow-hidden'
          }`}
        >
          {mode === 'artwork' && (
            <div
              ref={artworkStageRef}
              className={`relative flex-1 min-h-0 w-full flex items-center justify-center select-none ${
                (appStyle === 'youtube_music' || appStyle === 'spotify') && reactiveLightsMode !== 'off'
                  ? 'pt-3 pb-2'
                  : 'py-1'
              }`}
              onTouchStart={handleArtworkTouchStart}
              onTouchMove={handleArtworkTouchMove}
              onTouchEnd={handleArtworkTouchEnd}
              onClick={handleArtworkClick}
            >
              <div
                ref={artworkSwipeRef}
                className="relative flex items-center justify-center will-change-transform"
                style={{ transform: 'translate3d(0, 0, 0)' }}
              >
                {/* Two static glow layers behind artwork (opacity & scale written via ref only, never clipped) */}
                {reactiveLightsMode !== 'off' && (
                  <>
                    <div
                      ref={outerGlowRef}
                      aria-hidden="true"
                      className={`pointer-events-none absolute -inset-4 will-change-[transform,opacity] ${
                        appStyle === 'vinyl_studio'
                          ? 'rounded-full'
                          : appStyle === 'auralis_special'
                            ? 'rounded-[34px]'
                            : 'rounded-2xl'
                      }`}
                      style={{
                        background: `radial-gradient(circle, rgba(${adaptivePalette.primaryRgb}, 0.44) 0%, rgba(${adaptivePalette.secondaryRgb}, 0.16) 48%, transparent 74%)`,
                      }}
                    />
                    <div
                      ref={innerGlowRef}
                      aria-hidden="true"
                      className={`pointer-events-none absolute -inset-1.5 will-change-[transform,opacity] ${
                        appStyle === 'vinyl_studio'
                          ? 'rounded-full'
                          : appStyle === 'auralis_special'
                            ? 'rounded-[28px]'
                            : 'rounded-xl'
                      }`}
                      style={{
                        background: `radial-gradient(circle, rgba(${adaptivePalette.primaryRgb}, 0.62) 0%, rgba(${adaptivePalette.primaryRgb}, 0.18) 58%, transparent 78%)`,
                      }}
                    />
                  </>
                )}

                <div
                  ref={artworkPopRef}
                  className="relative z-[2] flex items-center justify-center will-change-transform"
                >
              {appStyle === 'vinyl_studio' ? (
                <div className="relative flex items-center justify-center w-[min(86vw,340px)] h-[min(60vw,28vh,228px)] shrink-0">
                  {/* Emerging spinning vinyl disc behind sleeve */}
                  <div
                    ref={vinylSpinRef}
                    className={`vinyl-disc ${isPlaying ? 'vinyl-disc-playing' : ''} absolute right-[4%] top-1/2 -translate-y-1/2 w-[min(56vw,26vh,212px)] aspect-square rounded-full border border-white/15 shadow-2xl flex items-center justify-center transition-transform duration-700`}
                    style={{
                      transform: isPlaying
                        ? 'translate3d(0, -50%, 0)'
                        : 'translate3d(-24%, -50%, 0)',
                    }}
                  >
                    <div className="w-[38%] h-[38%] rounded-full overflow-hidden border-[3px] border-black/85">
                      <TrackArtwork
                        src={currentTrack.localArtwork || currentTrack.artworkUrl}
                        fallbackSrc={currentTrack.localArtwork ? currentTrack.artworkUrl : currentTrack.originalArtworkUrl}
                        trackId={currentTrack.id}
                        source={currentTrack.source}
                        title={currentTrack.title}
                        artist={currentTrack.artist}
                        album={currentTrack.album}
                        folder={currentTrack.sourceDetail}
                        localUri={currentTrack.streamUrl}
                        priorityLocalArt={true}
                        alt={currentTrack.title}
                        className="w-full h-full rounded-full"
                        onResolvedSrc={(healedUrl) => {
                          updateAdaptiveFromArtwork(healedUrl, currentTrack.title || currentTrack.id);
                          if (
                            Capacitor.isNativePlatform() &&
                            !healedUrl.startsWith('data:') &&
                            typeof NativeAudio.updateMetadata === 'function'
                          ) {
                            NativeAudio.updateMetadata({
                              id: currentTrack.id,
                              title: currentTrack.title,
                              artist: currentTrack.artist,
                              artwork: healedUrl,
                              duration: duration || currentTrack.durationSec || 0,
                            }).catch(() => {});
                          }
                        }}
                      />
                    </div>
                    <div className="pointer-events-none absolute w-3 h-3 rounded-full bg-[#100d0b] border border-amber-200/35" />
                  </div>
                  {/* Album sleeve in front */}
                  <div className="relative z-10 -translate-x-[16%] w-[min(58vw,27vh,220px)] aspect-square rounded-2xl shadow-[0_18px_40px_rgba(0,0,0,0.75)] border border-amber-100/15 overflow-hidden">
                    <TrackArtwork
                      src={currentTrack.localArtwork || currentTrack.artworkUrl}
                      fallbackSrc={currentTrack.localArtwork ? currentTrack.artworkUrl : currentTrack.originalArtworkUrl}
                      trackId={currentTrack.id}
                      source={currentTrack.source}
                      title={currentTrack.title}
                      artist={currentTrack.artist}
                      album={currentTrack.album}
                      folder={currentTrack.sourceDetail}
                      localUri={currentTrack.streamUrl}
                      priorityLocalArt={true}
                      alt={currentTrack.title}
                      className="w-full h-full rounded-2xl"
                      onResolvedSrc={(healedUrl) => {
                        updateAdaptiveFromArtwork(healedUrl, currentTrack.title || currentTrack.id);
                        if (
                          Capacitor.isNativePlatform() &&
                          !healedUrl.startsWith('data:') &&
                          typeof NativeAudio.updateMetadata === 'function'
                        ) {
                          NativeAudio.updateMetadata({
                            id: currentTrack.id,
                            title: currentTrack.title,
                            artist: currentTrack.artist,
                            artwork: healedUrl,
                            duration: duration || currentTrack.durationSec || 0,
                          }).catch(() => {});
                        }
                      }}
                    />
                  </div>
                </div>
              ) : (
                <div
                  ref={coverBoxRef}
                  className={`${
                    appStyle === 'youtube_music'
                      ? 'w-[min(82vw,340px)] rounded-xl'
                      : appStyle === 'spotify'
                        ? 'w-[min(82vw,340px)] rounded-xl'
                        : 'w-[min(72vw,34vh,290px)] rounded-[26px]'
                  } aspect-square shrink min-h-0 min-w-0 transition-transform duration-300`}
                  style={{
                    maxHeight:
                      appStyle === 'youtube_music' || appStyle === 'spotify'
                        ? '44vh'
                        : 'min(42vh, 330px)',
                    flexShrink: 1,
                    transform:
                      appStyle === 'auralis_special'
                        ? isPlaying
                          ? 'scale(1)'
                          : 'scale(0.88)'
                        : 'scale(1)',
                    transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
                    boxShadow:
                      appStyle === 'youtube_music'
                        ? '0 18px 42px rgba(0, 0, 0, 0.72)'
                        : isPlaying
                          ? `0 22px 50px -10px rgba(${adaptivePalette.primaryRgb}, 0.44), 0 16px 36px rgba(0, 0, 0, 0.65)`
                          : '0 14px 30px rgba(0, 0, 0, 0.5)',
                  }}
                >
                  <TrackArtwork
                    src={currentTrack.localArtwork || currentTrack.artworkUrl}
                    fallbackSrc={currentTrack.localArtwork ? currentTrack.artworkUrl : currentTrack.originalArtworkUrl}
                    trackId={currentTrack.id}
                    source={currentTrack.source}
                    title={currentTrack.title}
                    artist={currentTrack.artist}
                    album={currentTrack.album}
                    folder={currentTrack.sourceDetail}
                    localUri={currentTrack.streamUrl}
                    priorityLocalArt={true}
                    alt={currentTrack.title}
                    className={`w-full h-full border border-white/12 ${
                      appStyle === 'auralis_special' ? 'rounded-[26px]' : 'rounded-xl'
                    }`}
                    onResolvedSrc={(healedUrl) => {
                      updateAdaptiveFromArtwork(healedUrl, currentTrack.title || currentTrack.id);
                      if (
                        Capacitor.isNativePlatform() &&
                        !healedUrl.startsWith('data:') &&
                        typeof NativeAudio.updateMetadata === 'function'
                      ) {
                        NativeAudio.updateMetadata({
                          id: currentTrack.id,
                          title: currentTrack.title,
                          artist: currentTrack.artist,
                          artwork: healedUrl,
                          duration: duration || currentTrack.durationSec || 0,
                        }).catch(() => {});
                      }
                    }}
                  />
                </div>
              )}
                </div>
              </div>

              {/* YouTube-style Double-Tap ±10s Dark-Glass Ripple & Pill */}
              {seekOverlay && (
                <div
                  key={`${seekOverlay.side}-${seekOverlay.seq}`}
                  className={`pointer-events-none absolute inset-y-2 ${
                    seekOverlay.side === 'left'
                      ? 'left-0 right-1/2 rounded-r-[48px] rounded-l-3xl justify-start pl-4'
                      : 'left-1/2 right-0 rounded-l-[48px] rounded-r-3xl justify-end pr-4'
                  } flex items-center bg-black/35 animate-fade-in`}
                >
                  <div className="flex items-center gap-1 rounded-full bg-black/65 border border-white/18 px-3.5 py-2 text-[13.5px] font-extrabold text-white shadow-xl tabular-nums">
                    {seekOverlay.side === 'left' ? (
                      <>
                        <span className="text-white/80">«</span>
                        <span>{seekOverlay.amount}s</span>
                      </>
                    ) : (
                      <>
                        <span>{seekOverlay.amount}s</span>
                        <span className="text-white/80">»</span>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {mode !== 'artwork' && (
            <div
              ref={drawerPanelRef}
              className="flex flex-col h-full min-h-0 will-change-[transform,opacity]"
              style={{ transform: 'translate3d(0, 0, 0)', opacity: 1 }}
            >
              {/* Subtle top drag pill for swipe-down / swipe-back return to Now Playing */}
              <div
                data-drawer-handle="true"
                aria-label="Drag down to return to player"
                className="shrink-0 flex flex-col items-center justify-center pt-0.5 pb-2 cursor-grab active:cursor-grabbing"
                style={{ touchAction: 'none' }}
              >
                <div className="h-1 w-10 rounded-full bg-white/30" />
              </div>

          {mode === 'lyrics' && (
            <div className="flex flex-col flex-1 min-h-0">
              {/* Lyrics Source Badge + Timing Nudge + Explain & Try Next Source Buttons */}
              <div className="shrink-0 flex flex-col gap-1.5 pb-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 border border-white/15 px-2.5 py-1 text-[11px] font-semibold text-white/85 tabular-nums">
                    <span>
                      {lyrics?.sourceLabel || (loadingLyrics ? 'Searching 5 sources…' : 'Lyrics')}
                    </span>
                    {lyrics?.source !== 'none' && lyricsPos.totalFound > 0 && (
                      <span className="text-white/55 font-mono text-[10px]">
                        ({lyricsPos.index}/{lyricsPos.totalFound}
                        {!lyricsPos.checkedAll ? '+' : ''})
                      </span>
                    )}
                  </span>
                  <div className="flex items-center gap-1.5 flex-wrap justify-end">
                    {lyricsHaveNonLatin && (
                      <button
                        type="button"
                        id="lyrics-romanize-toggle"
                        onClick={handleCycleRomanize}
                        aria-label={`Lyrics script mode: ${romanizeMode}`}
                        title="Cycle: Original → Romanized → Dual"
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-bold active:scale-95 transition-transform transition-colors ${
                          romanizeMode !== 'original'
                            ? 'bg-[rgba(var(--accent-rgb),0.24)] border-[var(--accent-primary)]/50 text-white'
                            : 'bg-white/10 border-white/15 text-white/85 hover:bg-white/16'
                        }`}
                      >
                        {loadingRomanize ? (
                          <Loader2 className="w-3 h-3 animate-spin text-[var(--accent-primary)]" />
                        ) : (
                          <span className="font-display text-[11.5px] leading-none">Aa</span>
                        )}
                        <span className="text-[10px] font-semibold opacity-85">
                          {romanizeMode === 'romanized'
                            ? 'Roman'
                            : romanizeMode === 'dual'
                              ? 'Dual'
                              : 'Orig'}
                        </span>
                      </button>
                    )}
                    {(lyrics?.synced || lyrics?.plainText) && (
                      <button
                        type="button"
                        disabled={loadingInsight}
                        onClick={handleExplainLyrics}
                        className="inline-flex items-center gap-1 rounded-full bg-[rgba(var(--accent-rgb),0.18)] border border-[var(--accent-primary)]/35 hover:bg-[rgba(var(--accent-rgb),0.28)] px-2.5 py-1 text-[11px] font-semibold text-white active:scale-95 transition-transform disabled:opacity-50"
                      >
                        {loadingInsight ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Sparkles className="w-3 h-3 text-[var(--accent-primary)]" />
                        )}
                        {lyricsInsight ? 'Insight' : 'Explain'}
                      </button>
                    )}
                    {currentTrack.source !== 'local' && (
                      <button
                        type="button"
                        disabled={loadingLyrics}
                        onClick={handleTryNextLyricsSource}
                        className="inline-flex items-center gap-1 rounded-full bg-white/10 hover:bg-white/18 px-3 py-1 text-[11px] font-semibold text-white/90 active:scale-95 transition-transform transition-colors disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${loadingLyrics ? 'animate-spin' : ''}`} />
                        Try Next Source
                      </button>
                    )}
                  </div>
                </div>

                {lyrics?.synced && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10.5px] font-semibold text-white/45 mr-0.5">Sync</span>
                    <button
                      type="button"
                      onClick={() => handleNudgeLyrics(-0.5)}
                      className="rounded-full bg-white/[0.08] hover:bg-white/15 border border-white/10 px-2.5 py-0.5 text-[10.5px] font-mono font-semibold text-white/85 active:scale-95 transition-transform tabular-nums"
                    >
                      -0.5s
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNudgeLyrics(0)}
                      title="Tap to reset offset"
                      className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-mono font-semibold active:scale-95 transition-transform tabular-nums ${
                        lyricsOffsetSec !== 0
                          ? 'bg-[rgba(var(--accent-rgb),0.2)] border-[var(--accent-primary)]/40 text-white'
                          : 'bg-white/[0.05] border-white/10 text-white/60'
                      }`}
                    >
                      {lyricsOffsetSec > 0 ? `+${lyricsOffsetSec.toFixed(1)}s` : `${lyricsOffsetSec.toFixed(1)}s`}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNudgeLyrics(0.5)}
                      className="rounded-full bg-white/[0.08] hover:bg-white/15 border border-white/10 px-2.5 py-0.5 text-[10.5px] font-mono font-semibold text-white/85 active:scale-95 transition-transform tabular-nums"
                    >
                      +0.5s
                    </button>
                  </div>
                )}
              </div>

              {lyricsInsight && (
                <div className="shrink-0 mb-2 rounded-2xl bg-white/[0.07] border border-white/12 p-3 text-[12px] space-y-1.5 max-h-36 overflow-y-auto no-scrollbar">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[var(--accent-primary)] flex items-center gap-1 text-[11px] uppercase tracking-wide">
                      <Sparkles className="w-3 h-3" />
                      Poetic Meaning & Translation
                    </span>
                    <button
                      type="button"
                      onClick={() => setLyricsInsight(null)}
                      aria-label="Hide AI insight"
                      className="text-white/50 hover:text-white"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-white/88 leading-relaxed">{lyricsInsight.meaning}</p>
                  {lyricsInsight.translation && (
                    <p className="text-white/65 whitespace-pre-line border-t border-white/10 pt-1.5 text-[11.5px]">
                      {lyricsInsight.translation}
                    </p>
                  )}
                </div>
              )}

              {/* Zero backdrop-filter scrollable lyrics view */}
              <div
                ref={lyricsContainerRef}
                data-swipe-scroll-container="true"
                onScroll={() => {
                  userScrollingLyricsRef.current = Date.now();
                }}
                onTouchStart={() => {
                  userScrollingLyricsRef.current = Date.now();
                }}
                className="flex-1 min-h-0 overflow-y-auto no-scrollbar py-6 px-1"
                style={{
                  maskImage:
                    'linear-gradient(to bottom, transparent 0%, black 10%, black 88%, transparent 100%)',
                  WebkitMaskImage:
                    'linear-gradient(to bottom, transparent 0%, black 10%, black 88%, transparent 100%)',
                }}
              >
                {loadingLyrics ? (
                  <div className="h-full flex flex-col items-center justify-center gap-3 text-white/60">
                    <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-primary)]" />
                    <p className="text-sm font-medium">Searching LRCLIB, KuGou, YT Music & JioSaavn…</p>
                  </div>
                ) : lyrics?.synced && lyrics.lines.length > 0 ? (
                  <div className="flex flex-col gap-5 py-8">
                    {lyrics.lines.map((line, idx) => {
                      const isActive = idx === activeLyricIdx;
                      const rom =
                        lyricsHaveNonLatin &&
                        romanizeMode !== 'original' &&
                        romanizedLines &&
                        romanizedLines.length === lyrics.lines.length
                          ? romanizedLines[idx]
                          : null;
                      const showDual = Boolean(
                        rom &&
                          romanizeMode === 'dual' &&
                          hasNonLatinScript(line.text) &&
                          rom.toLowerCase() !== line.text.toLowerCase(),
                      );
                      return (
                        <button
                          key={`${line.timeSec}-${idx}`}
                          ref={isActive ? activeLyricRef : null}
                          type="button"
                          onClick={() => {
                            userScrollingLyricsRef.current = 0;
                            seekTo(Math.max(0, line.timeSec - lyricsOffsetSec));
                          }}
                          className={`lyric-line text-left font-display font-extrabold tracking-tight leading-[1.2] cursor-pointer ${
                            isActive
                              ? 'lyric-line-active text-[25px] sm:text-[28px] scale-[1.02] origin-left'
                              : 'lyric-line-inactive text-[20px] sm:text-[22px] text-white/55'
                          }`}
                        >
                          <span className="block">{rom || line.text}</span>
                          {showDual && (
                            <span
                              className={`block font-sans font-medium mt-1 leading-snug ${
                                isActive
                                  ? 'text-[14px] text-white/65'
                                  : 'text-[12.5px] text-white/40'
                              }`}
                            >
                              {line.text}
                            </span>
                          )}
                        </button>
                      );
                    })}
                    <p className="text-[11px] text-white/35 pt-8">
                      {lyrics.sourceLabel} · Tap any line to seek
                    </p>
                  </div>
                ) : lyrics?.plainText ? (
                  <div className="space-y-4 py-4">
                    {lyricsHaveNonLatin &&
                    romanizeMode !== 'original' &&
                    romanizedLines &&
                    romanizedLines.length === lyricsSourceLines.length ? (
                      <div className="space-y-2.5">
                        {lyricsSourceLines.map((orig, idx) => {
                          const rom = romanizedLines[idx] || orig;
                          const showDual =
                            romanizeMode === 'dual' &&
                            hasNonLatinScript(orig) &&
                            rom.toLowerCase() !== orig.toLowerCase();
                          if (!orig.trim()) return <div key={idx} className="h-2" />;
                          return (
                            <div key={idx}>
                              <p className="text-[17.5px] font-semibold leading-relaxed text-white/88">
                                {rom}
                              </p>
                              {showDual && (
                                <p className="text-[13px] font-medium leading-snug text-white/50 mt-0.5">
                                  {orig}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="whitespace-pre-line text-[17.5px] font-semibold leading-relaxed text-white/88">
                        {lyrics.plainText}
                      </p>
                    )}
                    <p className="text-[11px] text-white/35 pt-4">
                      Plain lyrics via {lyrics.sourceLabel}
                    </p>
                  </div>
                ) : (
                  <div className="h-full flex flex-col items-center justify-center text-center px-4">
                    <MicVocal className="w-10 h-10 text-white/25 mb-3" />
                    <p className="font-display text-lg font-bold text-white/85">
                      No lyrics found
                    </p>
                    <p className="text-sm text-white/50 mt-1">
                      Checked LRCLIB, KuGou, YT Music, JioSaavn & Lyrics.ovh.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {mode === 'queue' && (
            <div className="flex-1 min-h-0">
              <UpNextQueuePanel />
            </div>
          )}
            </div>
          )}
        </div>

        {/* Bounded 60 FPS Vertical-Ray Spectrum Wave Strip (strictly above title/controls, zero overlap) */}
        {mode === 'artwork' && reactiveLightsMode !== 'off' && (
            <div className="shrink-0 -mx-6">
              <SpectrumWaveLayer
                mode={reactiveLightsMode}
                intensityPct={lightsIntensity}
                track={currentTrack}
                lyricsHint={
                  lyrics?.plainText ||
                  (lyrics?.synced
                    ? lyrics.lines.slice(0, 6).map((l) => l.text).join(' ')
                    : undefined)
                }
                isPlaying={isPlaying}
                isVisible={isNowPlayingOpen && mode === 'artwork'}
                adaptivePalette={adaptivePalette}
              />
            </div>
          )}

        {/* Bottom Controls */}
        <div className="shrink-0 space-y-3 pb-1">
          {/* Title + Heart / Download */}
          <div className="flex items-center justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <h2
                className={`truncate font-display text-white leading-tight ${
                  appStyle === 'spotify'
                    ? 'text-[23px] font-extrabold tracking-tight'
                    : 'text-[21px] sm:text-[23px] font-extrabold'
                }`}
              >
                {currentTrack.title}
              </h2>
              {parsedArtists.length > 0 ? (
                <button
                  type="button"
                  onClick={handleArtistTap}
                  aria-label={`View artist ${currentTrack.artist}`}
                  className="inline-flex items-center gap-0.5 max-w-full min-h-[28px] -ml-0.5 px-0.5 text-[14.5px] font-medium text-white/72 hover:text-white active:opacity-60 transition-opacity text-left"
                >
                  <span className="truncate">{currentTrack.artist}</span>
                  <ChevronRight className="w-3.5 h-3.5 text-white/45 shrink-0" />
                </button>
              ) : (
                <p className="truncate text-[14.5px] font-medium text-white/68 mt-0.5 min-h-[28px] flex items-center">
                  {currentTrack.artist}
                </p>
              )}
            </div>

            {appStyle !== 'youtube_music' && (
              <div className="flex items-center gap-1.5 shrink-0">
                {appStyle !== 'spotify' && currentTrack.source !== 'local' && (
                  <button
                    type="button"
                    disabled={isDownloading}
                    onClick={() =>
                      downloaded ? removeDownload(currentTrack.id) : downloadTrack(currentTrack)
                    }
                    aria-label={downloaded ? 'Remove offline download' : 'Download offline'}
                    className={`h-10 w-10 rounded-full flex items-center justify-center bg-white/10 hover:bg-white/18 active:scale-90 transition-transform transition-colors ${
                      downloaded ? 'text-emerald-400' : 'text-white/80'
                    }`}
                  >
                    {isDownloading ? (
                      <Loader2 className="w-[18px] h-[18px] animate-spin" />
                    ) : downloaded ? (
                      <CheckCircle2 className="w-[18px] h-[18px]" />
                    ) : (
                      <Download className="w-[18px] h-[18px]" />
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => toggleLike(currentTrack)}
                  aria-label={liked ? 'Unlike track' : 'Like track'}
                  className={`h-10 w-10 rounded-full flex items-center justify-center active:scale-90 transition-transform transition-colors ${
                    appStyle === 'spotify'
                      ? liked
                        ? 'text-[var(--accent-primary)]'
                        : 'text-white/75 hover:text-white'
                      : liked
                        ? 'bg-white/10 text-[var(--accent-primary)]'
                        : 'bg-white/10 text-white/80 hover:bg-white/18'
                  }`}
                >
                  <Heart className="w-5 h-5" fill={liked ? 'currentColor' : 'none'} />
                </button>
              </div>
            )}
          </div>

          {/* YouTube Music Style Scrollable Action Pill Bar */}
          {appStyle === 'youtube_music' && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar -mx-1 px-1">
              <button
                type="button"
                onClick={() => toggleLike(currentTrack)}
                className={`shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-semibold border ${
                  liked
                    ? 'bg-white/18 border-white/25 text-[var(--accent-primary)]'
                    : 'bg-[#1c1c1c] border-white/10 text-white/90'
                }`}
              >
                <Heart className="w-3.5 h-3.5" fill={liked ? 'currentColor' : 'none'} />
                {liked ? 'Liked' : 'Like'}
              </button>

              <button
                type="button"
                onClick={() => addPlayNext(currentTrack)}
                className="shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-semibold bg-[#1c1c1c] border border-white/10 text-white/90"
              >
                <ListMusic className="w-3.5 h-3.5" />
                Play Next
              </button>

              <button
                type="button"
                onClick={() => addToQueue(currentTrack)}
                className="shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-semibold bg-[#1c1c1c] border border-white/10 text-white/90"
              >
                <ListEnd className="w-3.5 h-3.5" />
                Queue
              </button>

              {currentTrack.source !== 'local' && (
                <button
                  type="button"
                  disabled={isDownloading}
                  onClick={() =>
                    downloaded ? removeDownload(currentTrack.id) : downloadTrack(currentTrack)
                  }
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-semibold bg-[#1c1c1c] border border-white/10 text-white/90 disabled:opacity-50"
                >
                  {isDownloading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : downloaded ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  {downloaded ? 'Saved' : 'Download'}
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  const info = `${currentTrack.title} — ${currentTrack.artist} (via Auralis)`;
                  if (typeof navigator.share === 'function') {
                    navigator.share({ title: currentTrack.title, text: info }).catch(() => {});
                  } else {
                    navigator.clipboard?.writeText(info).catch(() => {});
                    showToast('Track info copied');
                  }
                }}
                className="shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-semibold bg-[#1c1c1c] border border-white/10 text-white/90"
              >
                <Share2 className="w-3.5 h-3.5" />
                Share
              </button>
            </div>
          )}

          {/* Scrubber + Timestamps */}
          <div>
            <div className="relative h-6 flex items-center">
              <div
                className={`w-full rounded-full bg-white/18 overflow-hidden ${
                  appStyle === 'spotify' ? 'h-[4px]' : 'h-[6px]'
                }`}
              >
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${progressPct}%`,
                    background:
                      appStyle === 'vinyl_studio'
                        ? 'var(--accent-primary)'
                        : 'linear-gradient(90deg, rgba(255,255,255,0.75), #ffffff)',
                  }}
                />
              </div>
              <input
                type="range"
                aria-label="Seek position"
                min={0}
                max={effectiveDuration}
                step={0.1}
                value={Math.min(displayTime, effectiveDuration)}
                onChange={(e) => {
                  setIsScrubbing(true);
                  setScrubValue(Number(e.target.value));
                }}
                onMouseUp={(e) => handleScrubCommit(Number((e.target as HTMLInputElement).value))}
                onTouchEnd={(e) => handleScrubCommit(Number((e.target as HTMLInputElement).value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
            <div
              className={`flex justify-between text-[12px] font-medium tabular-nums -mt-1 ${
                appStyle === 'vinyl_studio'
                  ? 'font-mono text-[var(--accent-primary)] drop-shadow-[0_0_8px_rgba(var(--accent-rgb),0.6)]'
                  : 'text-white/55'
              }`}
            >
              <span>{formatTime(displayTime)}</span>
              <span>
                {appStyle === 'spotify' || appStyle === 'youtube_music'
                  ? formatTime(effectiveDuration)
                  : `-${formatTime(Math.max(0, effectiveDuration - displayTime))}`}
              </span>
            </div>
          </div>

          {/* Transport Controls */}
          <div className="relative z-10 flex items-center justify-between px-1">
            <button
              type="button"
              onClick={toggleShuffle}
              aria-label={shuffle ? 'Disable shuffle' : 'Enable shuffle'}
              aria-pressed={shuffle}
              className={`relative min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full active:scale-90 transition-all ${
                shuffle
                  ? 'text-[var(--accent-primary)] bg-[rgba(var(--accent-rgb),0.16)]'
                  : 'text-white/55 hover:text-white'
              }`}
            >
              <Shuffle className="w-5 h-5" />
              {shuffle && (
                <span className="absolute bottom-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent-primary)]" />
              )}
            </button>

            <button
              type="button"
              onClick={playPrevTrack}
              aria-label="Previous track"
              className="p-3 rounded-full text-white hover:bg-white/10 active:scale-90 transition-all"
            >
              <SkipBack className="w-7 h-7" fill="currentColor" />
            </button>

            <button
              type="button"
              onClick={togglePlayPause}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className={`w-[68px] h-[68px] rounded-full flex items-center justify-center active:scale-92 transition-transform shadow-2xl ${
                appStyle === 'vinyl_studio'
                  ? 'bg-accent text-[#0a0908] ring-4 ring-white/10'
                  : 'bg-white text-[#07090d]'
              }`}
              style={{
                boxShadow:
                  appStyle === 'spotify' || appStyle === 'youtube_music'
                    ? 'none'
                    : `0 10px 28px rgba(${adaptivePalette.primaryRgb}, 0.36)`,
              }}
            >
              {isLoadingAudio ? (
                <Loader2 className="w-7 h-7 animate-spin" />
              ) : isPlaying ? (
                <Pause className="w-7 h-7" fill="currentColor" />
              ) : (
                <Play className="w-7 h-7 translate-x-[2px]" fill="currentColor" />
              )}
            </button>

            <button
              type="button"
              onClick={playNextTrack}
              aria-label="Next track"
              className="p-3 rounded-full text-white hover:bg-white/10 active:scale-90 transition-all"
            >
              <SkipForward className="w-7 h-7" fill="currentColor" />
            </button>

            <button
              type="button"
              onClick={cycleRepeat}
              aria-label={`Repeat mode: ${repeat}`}
              aria-pressed={repeat !== 'off'}
              className={`relative min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full active:scale-90 transition-all ${
                repeat === 'one'
                  ? 'text-[var(--accent-primary)] bg-[rgba(var(--accent-rgb),0.22)] ring-1 ring-[var(--accent-primary)]/45'
                  : repeat === 'all'
                    ? 'text-[var(--accent-primary)] bg-[rgba(var(--accent-rgb),0.16)]'
                    : 'text-white/55 hover:text-white'
              }`}
            >
              {repeat === 'one' ? (
                <>
                  <Repeat1 className="w-5 h-5" />
                  <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-0.5 rounded-full bg-[var(--accent-primary)] text-[9px] font-black text-[#06090f] flex items-center justify-center leading-none">
                    1
                  </span>
                </>
              ) : (
                <>
                  <Repeat className="w-5 h-5" />
                  {repeat === 'all' && (
                    <span className="absolute bottom-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent-primary)]" />
                  )}
                </>
              )}
            </button>
          </div>

          <div className="hidden sm:flex items-center gap-2.5 px-2">
            <Volume2 className="w-4 h-4 text-white/50 shrink-0" />
            <div className="relative flex-1 h-4 flex items-center">
              <div className="w-full h-1 rounded-full bg-white/18 overflow-hidden">
                <div
                  className="h-full bg-white/80 rounded-full"
                  style={{ width: `${volume * 100}%` }}
                />
              </div>
              <input
                type="range"
                aria-label="Volume"
                min={0}
                max={1}
                step={0.02}
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
          </div>

          {/* Style-Matched Bottom Tabs / Expandable Lyrics Card */}
          {appStyle === 'youtube_music' ? (
            <div className="grid grid-cols-2 border-t border-white/10 pt-2.5 -mx-2 text-center">
              <button
                type="button"
                onClick={() => setMode((m) => (m === 'queue' ? 'artwork' : 'queue'))}
                className={`py-1.5 text-[11.5px] font-bold uppercase tracking-wider border-b-2 transition-colors ${
                  mode === 'queue'
                    ? 'text-white border-white'
                    : 'text-white/55 border-transparent hover:text-white/85'
                }`}
              >
                Up Next
              </button>
              <button
                type="button"
                onClick={() => setMode((m) => (m === 'lyrics' ? 'artwork' : 'lyrics'))}
                className={`py-1.5 text-[11.5px] font-bold uppercase tracking-wider border-b-2 transition-colors ${
                  mode === 'lyrics'
                    ? 'text-white border-white'
                    : 'text-white/55 border-transparent hover:text-white/85'
                }`}
              >
                Lyrics
              </button>
            </div>
          ) : appStyle === 'spotify' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setMode((m) => (m === 'lyrics' ? 'artwork' : 'lyrics'))}
                  className="flex-1 rounded-2xl px-4 py-2.5 text-left flex items-center justify-between bg-[rgba(var(--accent-rgb),0.24)] border border-white/10 active:scale-[0.985] transition-transform"
                >
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-white/75">
                      Lyrics
                    </p>
                    <p className="truncate text-[13px] font-semibold text-white">
                      {mode === 'lyrics'
                        ? 'Tap to return to cover'
                        : lyrics?.synced && lyrics.lines[Math.max(0, activeLyricIdx)]
                          ? lyrics.lines[Math.max(0, activeLyricIdx)].text
                          : 'Tap to view synced lyrics'}
                    </p>
                  </div>
                  <MicVocal className="w-4 h-4 text-white/85 shrink-0 ml-2" />
                </button>

                <button
                  type="button"
                  onClick={() => setMode((m) => (m === 'queue' ? 'artwork' : 'queue'))}
                  aria-label="Queue"
                  className={`h-[52px] w-12 rounded-2xl flex items-center justify-center border shrink-0 ${
                    mode === 'queue'
                      ? 'bg-white text-[#121212] border-transparent'
                      : 'bg-white/10 text-white border-white/10'
                  }`}
                >
                  <ListMusic className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center gap-2.5 pt-0.5">
              <button
                type="button"
                onClick={() => setMode((m) => (m === 'lyrics' ? 'artwork' : 'lyrics'))}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-semibold transition-colors transition-transform active:scale-95 ${
                  mode === 'lyrics'
                    ? 'bg-white text-[#08090d] shadow-md'
                    : 'bg-white/10 text-white/75 hover:bg-white/16'
                }`}
              >
                <MicVocal className="w-4 h-4" />
                Lyrics
              </button>

              <button
                type="button"
                onClick={() => setMode((m) => (m === 'queue' ? 'artwork' : 'queue'))}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-semibold transition-colors transition-transform active:scale-95 ${
                  mode === 'queue'
                    ? 'bg-white text-[#08090d] shadow-md'
                    : 'bg-white/10 text-white/75 hover:bg-white/16'
                }`}
              >
                <ListMusic className="w-4 h-4" />
                Queue
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Multi-Artist Picker Bottom Sheet */}
      {artistPickerOpen && parsedArtists.length > 1 && (
        <div
          className="fixed inset-0 z-[130] flex items-end justify-center bg-black/65 animate-fade-in"
          role="dialog"
          aria-modal="true"
          aria-label="View Artist"
          onClick={() => setArtistPickerOpen(false)}
        >
          <div
            className="w-full max-w-[520px] rounded-t-[28px] ios-glass-strong border-t border-white/15 px-5 pt-4 shadow-2xl max-h-[70dvh] overflow-y-auto overscroll-contain"
            style={{ paddingBottom: 'calc(max(env(safe-area-inset-bottom, 0px), 56px) + 16px)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/25" />
            <div className="flex items-center justify-between gap-2 mb-3">
              <p className="font-display text-[17px] font-bold text-white">View Artist</p>
              <button
                type="button"
                onClick={() => setArtistPickerOpen(false)}
                aria-label="Close"
                className="p-1.5 rounded-full text-white/60 hover:text-white hover:bg-white/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1.5">
              {parsedArtists.map((artist) => (
                <button
                  key={`${artist.provider || 'any'}_${artist.browseId || artist.name}`}
                  type="button"
                  onClick={() => handleSelectArtist(artist)}
                  className="w-full flex items-center justify-between gap-3 rounded-2xl ios-glass-tile px-3.5 py-3 text-left hover:bg-white/15 active:scale-[0.985] transition-transform"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-[rgba(var(--accent-rgb),0.18)] border border-[rgba(var(--accent-rgb),0.32)] flex items-center justify-center shrink-0">
                      <User className="w-4 h-4 text-[var(--accent-primary)]" />
                    </div>
                    <span className="truncate text-[14.5px] font-semibold text-white">
                      {artist.name}
                    </span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-white/45 shrink-0" />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
