import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Flame, Heart, MoreVertical, Pin, Play, Radio, RefreshCw, Sparkles } from 'lucide-react';
import type { HomeSection, Track } from '../types/music';
import {
  getCachedEnglishPicks,
  getCachedHomeFeed,
  loadEnglishPicksShelf,
  loadHomeFeed,
} from '../services/musicProvider';
import {
  fetchMoodChipTracks,
  getCachedMoodChipTracks,
  type MoodChipConfig,
} from '../data/moodChips';
import {
  filterAndRankTracks,
  getNotInterestedRevision,
  isTrackDismissed,
  subscribeNotInterested,
} from '../services/notInterestedStore';
import {
  buildBottomRecommendationShelves,
  buildMadeForYouMix,
  buildSmartSpeedDialTracks,
  getCachedBottomRecShelves,
  getCachedMadeForYou,
  getFavoriteSong,
  getTopTracks,
  hasPersonalHistory,
  type BottomRecShelf,
  type MadeForYouMix,
} from '../services/statsStore';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useTheme } from '../context/ThemeContext';
import { dedupeTracks } from '../utils/dedupe';
import { triggerHaptic } from '../utils/haptics';
import { TrackArtwork, triggerGlobalArtworkRetry } from '../components/TrackArtwork';
import { TrackRow } from '../components/TrackRow';
import { AuralisLogo } from '../components/AuralisLogo';
import { UserAvatar } from '../components/UserAvatar';
import { WrappedModal } from '../components/WrappedModal';
import { AiDjModal } from '../components/AiDjModal';

const ENGLISH_CAPSULES: readonly (MoodChipConfig | { id: 'all'; label: 'All'; query: '' })[] = [
  { id: 'all', label: 'All', query: '' },
  { id: 'en-pop', label: 'Pop', query: 'English pop hits songs' },
  { id: 'en-indie', label: 'Indie', query: 'English indie chill songs' },
  { id: 'en-chill', label: 'Chill', query: 'English chill acoustic songs' },
  { id: 'en-hip-hop', label: 'Hip-Hop', query: 'English hip hop rap hits' },
  { id: 'en-workout', label: 'Workout', query: 'English workout gym hype songs' },
];

interface CarouselCardProps {
  track: Track;
  active: boolean;
  isPlaying: boolean;
  isVinylStyle: boolean;
  onPlay: (track: Track) => void;
  onOptions: (track: Track) => void;
}

const CarouselCard = memo(function CarouselCard({
  track,
  active,
  isPlaying,
  isVinylStyle,
  onPlay,
  onOptions,
}: CarouselCardProps) {
  return (
    <article
      className="w-[128px] shrink-0 snap-start group cursor-pointer"
      onClick={() => onPlay(track)}
      onContextMenu={(e) => {
        e.preventDefault();
        onOptions(track);
      }}
    >
      <div className={`relative mb-2 w-[128px] h-[128px] ${isVinylStyle ? 'vinyl-sleeve-card mr-1.5' : ''}`}>
        <TrackArtwork
          src={track.localArtwork || track.artworkUrl}
          fallbackSrc={track.localArtwork ? track.artworkUrl : track.originalArtworkUrl}
          trackId={track.id}
          source={track.source}
          alt={track.title}
          className="w-[128px] h-[128px] aspect-square rounded-xl shadow-lg border border-white/10"
          imgClassName="group-hover:scale-[1.04] transition-transform duration-300"
          isActive={active}
          isPlaying={isPlaying}
        />

        <button
          type="button"
          aria-label={`Options for ${track.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onOptions(track);
          }}
          className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/65 flex items-center justify-center text-white/90 hover:text-white active:scale-90 transition-transform"
        >
          <MoreVertical className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          aria-label={`Play ${track.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onPlay(track);
          }}
          className={`absolute bottom-1.5 right-1.5 w-8 h-8 rounded-full flex items-center justify-center bg-accent shadow-lg transition-opacity transition-transform duration-200 ${
            active
              ? 'opacity-100 scale-100'
              : 'opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0'
          }`}
        >
          <Play className="w-3.5 h-3.5 translate-x-[1px]" fill="currentColor" />
        </button>
      </div>

      <p
        className={`truncate text-[13px] font-medium leading-snug ${
          active ? 'text-[var(--accent-primary)]' : 'text-white/95'
        }`}
      >
        {track.title}
      </p>
      <p className="truncate text-[11px] text-white/65 mt-0.5 min-h-[15px]">{track.artist}</p>
    </article>
  );
});

interface SpeedDialTileProps {
  track: Track;
  active: boolean;
  isPlaying: boolean;
  pinned: boolean;
  onClick: (track: Track) => void;
  onTouchStart: (track: Track) => void;
  onTouchEnd: () => void;
  onContextMenu: (track: Track) => void;
}

const SpeedDialTile = memo(function SpeedDialTile({
  track,
  active,
  isPlaying,
  pinned,
  onClick,
  onTouchStart,
  onTouchEnd,
  onContextMenu,
}: SpeedDialTileProps) {
  return (
    <button
      type="button"
      onClick={() => onClick(track)}
      onTouchStart={() => onTouchStart(track)}
      onTouchEnd={onTouchEnd}
      onTouchMove={onTouchEnd}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(track);
      }}
      className={`aspect-square rounded-xl overflow-hidden relative text-left bg-white/[0.05] active:scale-[0.96] transition-transform ${
        active ? 'speed-dial-active shadow-lg' : ''
      }`}
    >
      <TrackArtwork
        src={track.localArtwork || track.artworkUrl}
        fallbackSrc={track.localArtwork ? track.artworkUrl : track.originalArtworkUrl}
        trackId={track.id}
        source={track.source}
        alt={track.title}
        className="w-full h-full rounded-none"
        isActive={active}
        isPlaying={isPlaying}
      />
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2"
        style={{
          background:
            'linear-gradient(to top, rgba(0,0,0,0.84) 0%, rgba(0,0,0,0.32) 55%, transparent 100%)',
        }}
      />
      {pinned && (
        <span
          className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-black/55 flex items-center justify-center"
          aria-label="Pinned"
        >
          <Pin className="w-3 h-3 text-white rotate-45" fill="currentColor" />
        </span>
      )}
      <p className="absolute inset-x-2 bottom-1.5 text-[11px] font-semibold text-white truncate leading-tight drop-shadow">
        {track.title}
      </p>
    </button>
  );
});

interface HomeScreenProps {
  onGoToSearch: () => void;
  onGoToSettings?: () => void;
}

export function HomeScreen({ onGoToSearch, onGoToSettings }: HomeScreenProps) {
  const {
    settings,
    likedSongs,
    pinnedTracks,
    isPinned,
    recentlyPlayed,
    statsRevision,
    openActionSheet,
    currentUser,
    openAccountModal,
  } = useLibrary();
  const { playTrack, currentTrack, isPlaying, isNowPlayingOpen } = usePlayer();
  const { appStyle } = useTheme();

  const sourceMode = settings.sourceMode || 'both';
  const [sections, setSections] = useState<HomeSection[]>(() => getCachedHomeFeed(settings));
  const [englishPicks, setEnglishPicks] = useState<HomeSection | null>(() =>
    getCachedEnglishPicks(settings),
  );
  const [bottomShelves, setBottomShelves] = useState<BottomRecShelf[]>(() =>
    getCachedBottomRecShelves(sourceMode),
  );
  const [loading, setLoading] = useState<boolean>(() => getCachedHomeFeed(settings).length === 0);
  const [refreshing, setRefreshing] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [madeForYou, setMadeForYou] = useState<MadeForYouMix | null>(() => getCachedMadeForYou());
  const [wrappedOpen, setWrappedOpen] = useState(false);
  const [aiDjOpen, setAiDjOpen] = useState(false);
  const [dialPage, setDialPage] = useState(0);
  const [niRev, setNiRev] = useState<number>(() => getNotInterestedRevision());
  const [selectedChipId, setSelectedChipId] = useState<string>('all');
  const [chipTracks, setChipTracks] = useState<Track[]>([]);
  const [chipLoading, setChipLoading] = useState(false);
  const [chipError, setChipError] = useState<string | null>(null);
  const chipRequestSeqRef = useRef(0);

  // Pull-down-to-refresh direct DOM refs (zero React re-renders per pixel for 60 FPS)
  const containerRef = useRef<HTMLDivElement | null>(null);
  const ptrBadgeRef = useRef<HTMLDivElement | null>(null);
  const ptrIconRef = useRef<SVGSVGElement | null>(null);
  const ptrStateRef = useRef({
    armed: false,
    dragging: false,
    startX: 0,
    startY: 0,
    pullPx: 0,
    crossedThreshold: false,
    refreshing: false,
  });
  const ptrSafetyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (ptrSafetyTimerRef.current !== null) {
        window.clearTimeout(ptrSafetyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => subscribeNotInterested(setNiRev), []);

  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);

  const selectedChip = useMemo(
    () =>
      selectedChipId !== 'all'
        ? (ENGLISH_CAPSULES.find((c) => c.id === selectedChipId) as MoodChipConfig | undefined) ||
          null
        : null,
    [selectedChipId],
  );
  const visibleChipTracks = useMemo(
    () => filterAndRankTracks(chipTracks),
    [chipTracks, niRev],
  );

  const loadChipFeed = (chip: MoodChipConfig, forceRefresh = false): Promise<void> => {
    const reqId = ++chipRequestSeqRef.current;
    if (!forceRefresh) {
      const cached = getCachedMoodChipTracks(chip.id, sourceMode);
      if (cached) {
        setChipTracks(cached);
        setChipLoading(false);
        setChipError(null);
        return Promise.resolve();
      }
      setChipTracks([]);
    }
    setChipLoading(true);
    setChipError(null);
    return fetchMoodChipTracks(chip, settings, { forceRefresh })
      .then((tracks) => {
        if (chipRequestSeqRef.current !== reqId) return;
        if (tracks.length === 0) {
          setChipError('No songs found for this mood. Try again.');
        } else {
          setChipTracks(tracks);
        }
      })
      .catch((err) => {
        if (chipRequestSeqRef.current !== reqId) return;
        setChipError(err instanceof Error ? err.message : 'Failed to load picks.');
      })
      .finally(() => {
        if (chipRequestSeqRef.current === reqId) {
          setChipLoading(false);
        }
      });
  };

  const handleSelectChip = (chip: (typeof ENGLISH_CAPSULES)[number]) => {
    triggerHaptic('light');
    if (chip.id === 'all' || selectedChipId === chip.id) {
      // Returning to All Home never refetches it
      chipRequestSeqRef.current += 1;
      setSelectedChipId('all');
      setChipLoading(false);
      setChipError(null);
      return;
    }
    setSelectedChipId(chip.id);
    loadChipFeed(chip as MoodChipConfig);
  };

  // Re-load active chip automatically if sourceMode changes while a chip is active
  useEffect(() => {
    if (!selectedChip) return;
    loadChipFeed(selectedChip);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceMode]);

  const handlePlayChipRadio = () => {
    if (visibleChipTracks.length === 0) return;
    triggerHaptic('medium');
    playTrack(visibleChipTracks[0], visibleChipTracks);
  };

  const hasPersonalData = useMemo(
    () => hasPersonalHistory(pinnedTracks, likedSongs, recentlyPlayed),
    [pinnedTracks, likedSongs, recentlyPlayed, statsRevision],
  );

  const favoriteStat = useMemo(() => {
    const top = getFavoriteSong();
    return top && !isTrackDismissed(top.track) ? top : null;
  }, [statsRevision, niRev]);
  const topTracks = useMemo(
    () => filterAndRankTracks(getTopTracks(20).map((s) => s.track)),
    [statsRevision, niRev],
  );

  const fetchFeed = async (isRefresh = false) => {
    const cachedNow = getCachedHomeFeed(settings);
    if (isRefresh) {
      triggerHaptic('light');
      setRefreshing(true);
    } else if (cachedNow.length === 0) {
      setLoading(true);
    }
    try {
      const result = await loadHomeFeed(settings, { forceRefresh: isRefresh });
      if (result.sections.length > 0) {
        setSections(
          result.sections.map((sec) => ({ ...sec, tracks: dedupeTracks(sec.tracks) })),
        );
        setFeedError(null);
      } else {
        setSections((prev) => (prev.length > 0 && (isRefresh || cachedNow.length > 0) ? prev : []));
        setFeedError(result.error || 'Could not load songs right now');
      }
    } catch (err) {
      if (cachedNow.length === 0) {
        setFeedError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchFeed();
  }, [sourceMode, settings.preferredQuality, settings.saavnApiOverride, settings.pipedInstances]);

  useEffect(() => {
    const seedTracks = hasPersonalData ? [...topTracks, ...likedSongs, ...recentlyPlayed] : [];
    loadEnglishPicksShelf(settings, seedTracks, { forceRefresh: refreshing })
      .then((sec) => {
        if (sec && sec.tracks.length > 0) setEnglishPicks(sec);
      })
      .catch(() => {});
  }, [sourceMode, hasPersonalData, statsRevision, refreshing]);

  useEffect(() => {
    if (sections.length === 0) return;
    const fallbackPool = sections.flatMap((s) => s.tracks);
    buildMadeForYouMix(settings, { fallbackTracks: fallbackPool })
      .then((mix) => {
        if (mix.tracks.length > 0) setMadeForYou(mix);
      })
      .catch(() => {});
  }, [sections.length, sourceMode, settings.preferredQuality, settings.saavnApiOverride, settings.pipedInstances]);

  const visibleSections = useMemo(
    () =>
      sections
        .map((sec) => ({ ...sec, tracks: filterAndRankTracks(sec.tracks) }))
        .filter((sec) => sec.tracks.length > 0),
    [sections, niRev],
  );

  const visibleEnglishPicks = useMemo(() => {
    if (!englishPicks) return null;
    const tracks = filterAndRankTracks(englishPicks.tracks);
    return tracks.length > 0 ? { ...englishPicks, tracks } : null;
  }, [englishPicks, niRev]);

  const visibleMadeForYouTracks = useMemo(
    () => filterAndRankTracks(madeForYou?.tracks || []),
    [madeForYou, niRev],
  );

  const allFeedTracks = useMemo(
    () => visibleSections.flatMap((s) => s.tracks),
    [visibleSections],
  );

  // Deduplicate bottom "Recommended for you" shelves against tracks already shown above
  const shownAboveIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of visibleSections) for (const t of s.tracks) ids.add(t.id);
    if (visibleEnglishPicks) for (const t of visibleEnglishPicks.tracks) ids.add(t.id);
    return ids;
  }, [visibleSections, visibleEnglishPicks]);

  useEffect(() => {
    if (sections.length === 0) return;
    buildBottomRecommendationShelves(settings, {
      excludeIds: shownAboveIds,
      fallbackTracks: allFeedTracks,
      forceRefresh: refreshing,
    })
      .then((list) => {
        if (list.length > 0) setBottomShelves(list);
      })
      .catch(() => {});
  }, [sections.length, sourceMode, hasPersonalData, statsRevision, refreshing]);

  const visibleBottomShelves = useMemo(
    () =>
      bottomShelves
        .map((s) => ({
          ...s,
          tracks: filterAndRankTracks(s.tracks).filter((t) => !shownAboveIds.has(t.id)),
        }))
        .filter((s) => s.tracks.length > 0),
    [bottomShelves, shownAboveIds, niRev],
  );

  // Cold-start Explore mode: only build/show personal Speed Dial when real user history/pins/likes exist
  const speedDialTracks = useMemo(() => {
    if (!hasPersonalData) return [];
    const allowed = (t: Track) =>
      !isTrackDismissed(t) &&
      (sourceMode === 'both' ||
        t.source === 'local' ||
        (sourceMode === 'youtube' ? t.source === 'youtube' : t.source === 'saavn'));
    return dedupeTracks(
      buildSmartSpeedDialTracks({
        pinnedTracks: pinnedTracks.filter(allowed),
        likedSongs: likedSongs.filter(allowed),
        recentlyPlayed: recentlyPlayed.filter(allowed),
        fallbackTracks: [],
        limit: 27,
      }),
    );
  }, [hasPersonalData, pinnedTracks, likedSongs, recentlyPlayed, statsRevision, sourceMode, niRev]);

  // Split into up to 3 pages of 9 tiles (3×3)
  const speedDialPages = useMemo(() => {
    const pages: Track[][] = [];
    for (let i = 0; i < speedDialTracks.length && pages.length < 3; i += 9) {
      pages.push(speedDialTracks.slice(i, i + 9));
    }
    return pages;
  }, [speedDialTracks]);

  const favoriteMinutes = favoriteStat
    ? Math.max(1, Math.round(favoriteStat.totalListenSec / 60))
    : 0;

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleTileTouchStart = (track: Track) => {
    longPressTriggeredRef.current = false;
    cancelLongPress();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      triggerHaptic('medium');
      openActionSheet(track);
    }, 450);
  };

  const handleTileClick = (track: Track) => {
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      return;
    }
    playTrack(track);
  };

  const collapsePtrBadge = () => {
    const st = ptrStateRef.current;
    st.armed = false;
    st.dragging = false;
    st.pullPx = 0;
    st.crossedThreshold = false;
    st.refreshing = false;
    if (ptrSafetyTimerRef.current !== null) {
      window.clearTimeout(ptrSafetyTimerRef.current);
      ptrSafetyTimerRef.current = null;
    }
    const badge = ptrBadgeRef.current;
    if (badge) {
      badge.style.transition = 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease';
      badge.style.transform = 'translate3d(-50%, -18px, 0) scale(0.75)';
      badge.style.opacity = '0';
    }
  };

  const runPullRefresh = async () => {
    const st = ptrStateRef.current;
    if (st.refreshing) return;
    st.refreshing = true;
    const badge = ptrBadgeRef.current;
    if (badge) {
      badge.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease';
      badge.style.transform = 'translate3d(-50%, 64px, 0) scale(1)';
      badge.style.opacity = '1';
    }

    // Safety cap: spinner can never get stuck longer than 10s
    if (ptrSafetyTimerRef.current !== null) {
      window.clearTimeout(ptrSafetyTimerRef.current);
    }
    ptrSafetyTimerRef.current = window.setTimeout(() => {
      collapsePtrBadge();
      setRefreshing(false);
    }, 10000);

    triggerGlobalArtworkRetry();
    try {
      const tasks: Promise<unknown>[] = [fetchFeed(true)];
      if (selectedChip) {
        tasks.push(loadChipFeed(selectedChip, true));
      }
      await Promise.allSettled(tasks);
    } finally {
      collapsePtrBadge();
    }
  };

  const handlePtrTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const st = ptrStateRef.current;
    if (st.refreshing || isNowPlayingOpen) {
      st.armed = false;
      return;
    }
    const scrollEl = containerRef.current;
    const atTop =
      (window.scrollY || document.documentElement.scrollTop || 0) <= 0 &&
      (!scrollEl || scrollEl.scrollTop <= 0);
    if (!atTop || e.touches.length !== 1) {
      st.armed = false;
      return;
    }
    const t = e.touches[0];
    st.armed = true;
    st.dragging = false;
    st.startX = t.clientX;
    st.startY = t.clientY;
    st.pullPx = 0;
    st.crossedThreshold = false;
  };

  const handlePtrTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const st = ptrStateRef.current;
    if (!st.armed || st.refreshing || isNowPlayingOpen || e.touches.length !== 1) return;
    const t = e.touches[0];
    const deltaX = t.clientX - st.startX;
    const deltaY = t.clientY - st.startY;

    if (!st.dragging) {
      // Cancel cleanly if user is scrolling horizontally (carousels, Taste Chips, Speed Dial) or scrolling up
      if (Math.abs(deltaX) > 10 && Math.abs(deltaX) >= deltaY) {
        st.armed = false;
        return;
      }
      if (deltaY < -6) {
        st.armed = false;
        return;
      }
      if (deltaY > 10 && deltaY > Math.abs(deltaX) * 1.5) {
        const atTop = (window.scrollY || document.documentElement.scrollTop || 0) <= 0;
        if (!atTop) {
          st.armed = false;
          return;
        }
        st.dragging = true;
      } else {
        return;
      }
    }

    if (deltaY <= 0) {
      st.pullPx = 0;
      const badge = ptrBadgeRef.current;
      if (badge) {
        badge.style.transition = 'none';
        badge.style.transform = 'translate3d(-50%, -18px, 0) scale(0.75)';
        badge.style.opacity = '0';
      }
      return;
    }

    // Damped rubber-band resistance directly on DOM transform (zero React setState per pixel)
    const pull = Math.min(88, deltaY * 0.45);
    st.pullPx = pull;
    const progress = Math.min(1, pull / 64);
    const crossed = pull >= 64;
    if (crossed && !st.crossedThreshold) {
      st.crossedThreshold = true;
      try {
        navigator.vibrate?.(10);
      } catch {
        // ignore unsupported vibration
      }
    } else if (!crossed && st.crossedThreshold) {
      st.crossedThreshold = false;
    }

    const badge = ptrBadgeRef.current;
    if (badge) {
      const scale = crossed ? 1.12 : 0.78 + progress * 0.24;
      badge.style.transition = 'none';
      badge.style.transform = `translate3d(-50%, ${Math.round(pull - 10)}px, 0) scale(${scale.toFixed(3)})`;
      badge.style.opacity = String(Math.min(1, progress * 1.25));
    }
    const icon = ptrIconRef.current;
    if (icon) {
      icon.style.transform = `rotate(${Math.round(progress * 300)}deg)`;
    }
  };

  const handlePtrTouchEnd = () => {
    const st = ptrStateRef.current;
    if (!st.armed && !st.dragging) return;
    if (st.dragging && st.pullPx >= 64 && !st.refreshing) {
      void runPullRefresh();
      return;
    }
    if (!st.refreshing) {
      collapsePtrBadge();
    }
  };

  const isSpotifyStyle = appStyle === 'spotify';
  const isYtmStyle = appStyle === 'youtube_music';
  const isVinylStyle = appStyle === 'vinyl_studio';

  return (
    <div
      ref={containerRef}
      onTouchStart={handlePtrTouchStart}
      onTouchMove={handlePtrTouchMove}
      onTouchEnd={handlePtrTouchEnd}
      onTouchCancel={handlePtrTouchEnd}
      style={{ overscrollBehaviorY: 'contain' }}
      className="relative pt-safe px-4 pb-dock space-y-6"
    >
      {/* Floating YouTube Music-style Material Pull-to-Refresh Spinner Badge */}
      <div
        ref={ptrBadgeRef}
        aria-hidden={!refreshing}
        style={{
          top: 'calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 0.5rem)',
          transform: 'translate3d(-50%, -18px, 0) scale(0.75)',
          opacity: 0,
        }}
        className="pointer-events-none fixed left-1/2 z-[60] w-10 h-10 rounded-full bg-[#1a1a22]/95 border border-white/15 shadow-2xl flex items-center justify-center will-change-transform"
      >
        <RefreshCw
          ref={ptrIconRef}
          className={`w-4 h-4 text-[var(--accent-primary)] ${refreshing ? 'animate-spin' : ''}`}
        />
      </div>

      {/* Compact Single-Line Header Row */}
      <header className="flex items-center justify-between gap-2 pt-2">
        <div className="flex items-center gap-2 min-w-0">
          <AuralisLogo size="sm" />
          <h1 className="font-display text-[20px] font-extrabold tracking-tight text-white leading-none whitespace-nowrap">
            Auralis
          </h1>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setAiDjOpen(true)}
            aria-label="Ask AI DJ"
            className="ios-glass-tile inline-flex items-center gap-1.5 whitespace-nowrap h-9 px-3 rounded-full text-xs font-semibold text-white/95 hover:text-white active:scale-95 transition-transform shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent-primary)] shrink-0" />
            <span>AI DJ</span>
          </button>
          <button
            type="button"
            onClick={() => {
              triggerGlobalArtworkRetry();
              void fetchFeed(true);
              if (selectedChip) void loadChipFeed(selectedChip, true);
            }}
            aria-label="Refresh home feed"
            className="ios-glass-tile h-9 w-9 min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center text-white/80 hover:text-white active:scale-95 transition-transform shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              if (currentUser && onGoToSettings) onGoToSettings();
              else openAccountModal();
            }}
            aria-label={currentUser ? 'Account & sync settings' : 'Sign in for cloud sync'}
            title={currentUser ? currentUser.displayName || currentUser.email || 'Account' : 'Sign in'}
            className="p-0 h-9 w-9 min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center active:scale-95 transition-transform shrink-0"
          >
            <UserAvatar user={currentUser} size={36} />
          </button>
        </div>
      </header>

      {/* English Mood & Genre Capsules (no backdrop-filter, smooth horizontal touch scroll) */}
      <div
        className="flex items-center gap-2 overflow-x-auto no-scrollbar -mx-4 px-4 py-0.5 min-h-[38px]"
        style={{
          overflowX: 'auto',
          scrollbarWidth: 'none',
          WebkitOverflowScrolling: 'touch',
          touchAction: 'manipulation',
        }}
        onTouchStart={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
        role="tablist"
        aria-label="English mood and genre filters"
      >
        {ENGLISH_CAPSULES.map((chip) => {
          const active = selectedChipId === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => handleSelectChip(chip)}
              style={{ touchAction: 'manipulation' }}
              className={`h-[34px] shrink-0 whitespace-nowrap rounded-full px-3.5 text-[12.5px] transition-colors active:scale-95 border ${
                active
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)] border-transparent font-semibold'
                  : 'bg-white/[0.08] border-white/[0.10] text-white/90 font-medium hover:bg-white/[0.13]'
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {selectedChip ? (
        <section aria-label={`Top Picks for ${selectedChip.label}`} className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-[19px] font-extrabold tracking-tight text-white truncate">
              Top Picks for {selectedChip.label}
            </h2>
            <button
              type="button"
              disabled={visibleChipTracks.length === 0}
              onClick={handlePlayChipRadio}
              className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-accent px-3.5 h-9 text-[12px] font-bold active:scale-95 transition-transform disabled:opacity-45 whitespace-nowrap"
            >
              <Radio className="w-3.5 h-3.5 shrink-0" />
              <span>Play {selectedChip.label} Radio</span>
            </button>
          </div>

          {chipLoading ? (
            <div className="space-y-2.5">
              {Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={i}
                  className="flex items-center gap-3 rounded-2xl bg-white/[0.05] p-2.5 animate-pulse"
                >
                  <div className="w-12 h-12 rounded-xl bg-white/10 shrink-0" />
                  <div className="flex-1 space-y-2 min-w-0">
                    <div className="h-3.5 w-3/4 rounded-full bg-white/12" />
                    <div className="h-3 w-1/2 rounded-full bg-white/8" />
                  </div>
                </div>
              ))}
            </div>
          ) : chipError ? (
            <div className="ios-surface rounded-2xl p-5 text-center space-y-3">
              <p className="text-[13px] text-white/75">{chipError}</p>
              <button
                type="button"
                onClick={() => loadChipFeed(selectedChip)}
                className="inline-flex items-center gap-1.5 rounded-full bg-white/12 hover:bg-white/20 px-4 py-2 text-[12.5px] font-bold text-white active:scale-95 transition-transform"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          ) : visibleChipTracks.length === 0 ? (
            <div className="ios-surface rounded-2xl p-5 text-center text-[13px] text-white/65">
              No songs available after filtering hidden tracks.
            </div>
          ) : (
            <div className="space-y-1">
              {visibleChipTracks.map((track) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  isActive={currentTrack?.id === track.id}
                  isPlaying={isPlaying}
                  onPlay={() => void playTrack(track, visibleChipTracks)}
                  onMore={() => openActionSheet(track)}
                />
              ))}
            </div>
          )}
        </section>
      ) : (
      <>
      {/* Personal Speed Dial / Quick Picks: hidden on fresh install (Explore mode) until user history exists */}
      {hasPersonalData && speedDialTracks.length > 0 && (
        <section aria-label="Speed dial">
          <div className="flex items-center justify-between mb-2.5">
            <h2 className="font-display text-[17px] font-bold tracking-tight text-white">
              {isSpotifyStyle ? 'Quick picks' : 'Speed dial'}
            </h2>
            {!isSpotifyStyle && speedDialPages.length > 1 && (
              <span className="text-[11px] text-white/65 font-medium">Hold to pin</span>
            )}
          </div>

          {isSpotifyStyle ? (
            <div className="grid grid-cols-2 gap-2">
              {likedSongs.length > 0 && (
                <button
                  type="button"
                  onClick={() => playTrack(likedSongs[0], likedSongs)}
                  className="ios-glass-tile rounded-lg overflow-hidden flex items-center gap-2.5 pr-2 text-left h-[54px]"
                >
                  <div
                    className="h-full w-[54px] shrink-0 flex items-center justify-center"
                    style={{
                      background:
                        'linear-gradient(135deg, var(--accent-primary), rgba(var(--accent-tertiary-rgb), 0.9))',
                    }}
                  >
                    <Heart className="w-4 h-4 text-white" fill="currentColor" />
                  </div>
                  <p className="truncate text-[12px] font-semibold text-white leading-tight flex-1">
                    Liked Songs
                  </p>
                </button>
              )}

              {loading && speedDialTracks.length === 0
                ? Array.from({ length: 6 }).map((_, i) => (
                    <div
                      key={i}
                      className="ios-glass-tile h-[54px] rounded-lg animate-pulse bg-white/[0.05]"
                    />
                  ))
                : speedDialTracks
                    .slice(0, likedSongs.length > 0 ? 5 : 6)
                    .map((track) => {
                      const active = currentTrack?.id === track.id;
                      const pinned = isPinned(track.id);
                      return (
                        <button
                          key={track.id}
                          type="button"
                          onClick={() => handleTileClick(track)}
                          onTouchStart={() => handleTileTouchStart(track)}
                          onTouchEnd={cancelLongPress}
                          onTouchMove={cancelLongPress}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            openActionSheet(track);
                          }}
                          className={`ios-glass-tile rounded-lg overflow-hidden flex items-center gap-2.5 pr-2 text-left h-[54px] relative ${
                            active ? 'speed-dial-active' : ''
                          }`}
                        >
                          <TrackArtwork
                            src={track.localArtwork || track.artworkUrl}
                            fallbackSrc={track.localArtwork ? track.artworkUrl : track.originalArtworkUrl}
                            trackId={track.id}
                            source={track.source}
                            alt={track.title}
                            className="h-full w-[54px] rounded-none shrink-0"
                            isActive={active}
                            isPlaying={isPlaying}
                          />
                          <p
                            className={`truncate text-[12px] font-semibold leading-tight flex-1 ${
                              active ? 'text-[var(--accent-primary)]' : 'text-white/95'
                            }`}
                          >
                            {track.title}
                          </p>
                          {pinned && (
                            <Pin className="w-3 h-3 text-white/85 rotate-45 shrink-0" fill="currentColor" />
                          )}
                        </button>
                      );
                    })}
            </div>
          ) : (
            <div>
              {loading && speedDialPages.length === 0 ? (
                <div className="grid grid-cols-3 gap-2.5">
                  {Array.from({ length: 9 }).map((_, i) => (
                    <div
                      key={i}
                      className="aspect-square rounded-xl bg-white/[0.07] animate-pulse"
                    />
                  ))}
                </div>
              ) : (
                <div
                  className="flex overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 py-2 -my-2 gap-3"
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    if (el.clientWidth > 0) {
                      const nextPage = Math.round(el.scrollLeft / el.clientWidth);
                      if (nextPage !== dialPage) setDialPage(nextPage);
                    }
                  }}
                >
                  {speedDialPages.map((pageTracks, pIdx) => (
                    <div
                      key={pIdx}
                      className="w-full shrink-0 snap-center grid grid-cols-3 gap-2.5"
                    >
                      {pageTracks.map((track) => (
                        <SpeedDialTile
                          key={track.id}
                          track={track}
                          active={currentTrack?.id === track.id}
                          isPlaying={isPlaying}
                          pinned={isPinned(track.id)}
                          onClick={handleTileClick}
                          onTouchStart={handleTileTouchStart}
                          onTouchEnd={cancelLongPress}
                          onContextMenu={openActionSheet}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              )}

              {/* Pagination Dots */}
              {speedDialPages.length > 1 && (
                <div className="flex items-center justify-center gap-1.5 mt-3">
                  {speedDialPages.map((_, i) => (
                    <span
                      key={i}
                      className={`h-1.5 rounded-full transition-[width,background-color] duration-200 ${
                        i === dialPage ? 'w-4 bg-white' : 'w-1.5 bg-white/30'
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Your Top Rotation: #1 Favorite + Side-by-Side Made For You & Auralis Wrapped */}
      <section aria-label="Your Top Rotation" className="space-y-2.5">
        {favoriteStat && (
          <div
            className="ios-surface rounded-2xl p-3 flex items-center gap-3"
            style={{
              background: isYtmStyle
                ? '#141414'
                : 'linear-gradient(125deg, rgba(var(--accent-rgb), 0.20) 0%, rgba(255,255,255,0.03) 72%)',
            }}
          >
            <TrackArtwork
              src={favoriteStat.track.localArtwork || favoriteStat.track.artworkUrl}
              fallbackSrc={favoriteStat.track.localArtwork ? favoriteStat.track.artworkUrl : favoriteStat.track.originalArtworkUrl}
              trackId={favoriteStat.track.id}
              source={favoriteStat.track.source}
              alt={favoriteStat.track.title}
              className="w-12 h-12 rounded-xl shadow-lg border border-white/10 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--accent-primary)]">
                <Flame className="w-3 h-3" />
                #1 On Repeat
              </span>
              <p className="truncate text-[14px] font-bold text-white leading-tight mt-0.5">
                {favoriteStat.track.title}
              </p>
              <p className="truncate text-[11px] text-white/60">
                {favoriteStat.playCount} {favoriteStat.playCount === 1 ? 'play' : 'plays'} · {favoriteMinutes} min
              </p>
            </div>
            <button
              type="button"
              aria-label={`Play favorite song ${favoriteStat.track.title}`}
              onClick={() => playTrack(favoriteStat.track)}
              className="w-9 h-9 rounded-full flex items-center justify-center bg-accent shadow-md active:scale-90 transition-transform shrink-0"
            >
              <Play className="w-4 h-4 translate-x-[1px]" fill="currentColor" />
            </button>
          </div>
        )}

        {/* Balanced 2-Column Side-by-Side Row: Made For You | Auralis Wrapped */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => {
              const pool = visibleMadeForYouTracks.length
                ? visibleMadeForYouTracks
                : topTracks.length
                  ? topTracks
                  : allFeedTracks;
              if (pool.length > 0) playTrack(pool[0], pool);
            }}
            className="ios-glass-tile rounded-2xl p-3 text-left flex items-center gap-2.5 active:scale-[0.97] transition-transform min-w-0"
          >
            <div className="w-9 h-9 rounded-xl bg-[rgba(var(--accent-rgb),0.18)] flex items-center justify-center text-[var(--accent-primary)] shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-[13px] font-bold text-white leading-tight">
                Made For You
              </p>
              <p className="truncate text-[11px] text-white/65 mt-0.5">
                {visibleMadeForYouTracks.length
                  ? `${visibleMadeForYouTracks.length} mix`
                  : 'Smart mix'}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setWrappedOpen(true)}
            className="ios-glass-tile rounded-2xl p-3 text-left flex items-center gap-2.5 active:scale-[0.97] transition-transform min-w-0"
            style={{
              background: isYtmStyle
                ? '#141414'
                : 'linear-gradient(125deg, rgba(var(--accent-secondary-rgb), 0.16) 0%, rgba(255,255,255,0.03) 75%)',
            }}
          >
            <div className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center text-white shrink-0">
              <Flame className="w-4 h-4 text-[var(--accent-primary)]" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-[13px] font-bold text-white leading-tight">
                Wrapped
              </p>
              <p className="truncate text-[11px] text-white/65 mt-0.5">
                Your recap
              </p>
            </div>
          </button>
        </div>
      </section>

      {/* Loading Skeleton Carousels */}
      {loading && visibleSections.length === 0 && (
        <div className="space-y-6">
          {[0, 1].map((idx) => (
            <div key={idx}>
              <div className="h-5 w-40 rounded-lg bg-white/10 animate-pulse mb-3" />
              <div className="flex gap-3 overflow-hidden">
                {[0, 1, 2].map((card) => (
                  <div key={card} className="w-[128px] shrink-0 space-y-2">
                    <div className="w-[128px] h-[128px] rounded-xl bg-white/[0.07] animate-pulse" />
                    <div className="h-3.5 w-24 rounded bg-white/10 animate-pulse" />
                    <div className="h-3 w-16 rounded bg-white/[0.06] animate-pulse" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* API Unreachable State */}
      {!loading && visibleSections.length === 0 && (
        <div className="ios-surface rounded-2xl p-6 text-center">
          <p className="font-display text-base font-bold text-white mb-1">
            Feed unreachable — Retry
          </p>
          <p className="text-xs text-white/60 mb-4">
            {feedError || 'Could not load music right now.'}
          </p>
          <div className="flex items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => fetchFeed(true)}
              className="ios-glass-tile rounded-full px-4 py-2 text-xs font-semibold text-white"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={onGoToSearch}
              className="rounded-full px-4 py-2 text-xs font-semibold bg-accent active:scale-95 transition-transform"
            >
              Search Music
            </button>
          </div>
        </div>
      )}

      {/* Compact Premium Horizontal Carousels (~2.7 cards visible, zero backdrop-filter) */}
      <div className="space-y-6">
        {visibleSections.map((section) => (
          <section key={section.id} aria-labelledby={`sec-${section.id}`}>
            <div className="flex items-baseline justify-between mb-2.5">
              <div className="min-w-0">
                <h2
                  id={`sec-${section.id}`}
                  className={`font-display font-bold tracking-tight text-white leading-tight truncate ${
                    isYtmStyle ? 'text-[19px]' : 'text-[17px]'
                  }`}
                >
                  {section.title}
                </h2>
                {section.subtitle && (
                  <p className="text-[11px] text-white/65 mt-0.5 truncate">{section.subtitle}</p>
                )}
              </div>
            </div>

            <div
              className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1 min-h-[178px]"
              style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
            >
              {section.tracks.map((track) => (
                <CarouselCard
                  key={track.id}
                  track={track}
                  active={currentTrack?.id === track.id}
                  isPlaying={isPlaying}
                  isVinylStyle={isVinylStyle}
                  onPlay={playTrack}
                  onOptions={openActionSheet}
                />
              ))}
            </div>
          </section>
        ))}

        {/* Dedicated English Picks Shelf (neutral on fresh install, adapts to English plays/likes) */}
        {visibleEnglishPicks && (
          <section key={visibleEnglishPicks.id} aria-labelledby="sec-english-picks">
            <div className="flex items-baseline justify-between mb-2.5">
              <div className="min-w-0">
                <h2
                  id="sec-english-picks"
                  className={`font-display font-bold tracking-tight text-white leading-tight truncate ${
                    isYtmStyle ? 'text-[19px]' : 'text-[17px]'
                  }`}
                >
                  {visibleEnglishPicks.title}
                </h2>
                {visibleEnglishPicks.subtitle && (
                  <p className="text-[11px] text-white/65 mt-0.5 truncate">
                    {visibleEnglishPicks.subtitle}
                  </p>
                )}
              </div>
            </div>

            <div
              className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1 min-h-[178px]"
              style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
            >
              {visibleEnglishPicks.tracks.map((track) => (
                <CarouselCard
                  key={track.id}
                  track={track}
                  active={currentTrack?.id === track.id}
                  isPlaying={isPlaying}
                  isVinylStyle={isVinylStyle}
                  onPlay={playTrack}
                  onOptions={openActionSheet}
                />
              ))}
            </div>
          </section>
        )}

        {/* Spotify-Style Lower Recommendations Feed */}
        {visibleBottomShelves.length > 0 && (
          <div className="space-y-6 pt-2">
            <h2 className="font-display text-[19px] font-extrabold tracking-tight text-white">
              {hasPersonalData ? 'Recommended for you' : 'More to explore'}
            </h2>
            {visibleBottomShelves.map((shelf) => (
              <section key={shelf.id} aria-labelledby={`sec-rec-${shelf.id}`}>
                <div className="flex items-baseline justify-between mb-2.5">
                  <div className="min-w-0">
                    <h3
                      id={`sec-rec-${shelf.id}`}
                      className="font-display text-[16px] font-bold tracking-tight text-white leading-tight truncate"
                    >
                      {shelf.title}
                    </h3>
                    {shelf.subtitle && (
                      <p className="text-[11px] text-white/65 mt-0.5 truncate">{shelf.subtitle}</p>
                    )}
                  </div>
                </div>

                <div
                  className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1 min-h-[178px]"
                  style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
                >
                  {shelf.tracks.map((track) => (
                    <CarouselCard
                      key={track.id}
                      track={track}
                      active={currentTrack?.id === track.id}
                      isPlaying={isPlaying}
                      isVinylStyle={isVinylStyle}
                      onPlay={playTrack}
                      onOptions={openActionSheet}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
      </>
      )}

      <WrappedModal isOpen={wrappedOpen} onClose={() => setWrappedOpen(false)} />
      <AiDjModal
        isOpen={aiDjOpen}
        onClose={() => setAiDjOpen(false)}
        onGoToSettings={onGoToSettings}
      />
    </div>
  );
}
