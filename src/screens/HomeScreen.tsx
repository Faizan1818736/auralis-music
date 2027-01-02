import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Flame,
  Heart,
  Pin,
  Play,
  Radio,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type { Track } from '../types/music';
import {
  fetchCapsuleShelves,
  fetchHomeDiscovery,
  fetchHomeSongShelves,
  getCachedCapsuleShelves,
  getCachedHomeDiscovery,
  getCachedHomeSongShelves,
  HOME_CAPSULES,
  type BrowseCard,
  type BrowseShelf,
  type HomeCapsuleId,
  type HomeDiscoveryBundle,
  type HomeSongShelvesBundle,
} from '../services/ytMusicBrowse';
import {
  filterAndRankTracks,
  getNotInterestedRevision,
  isTrackDismissed,
  subscribeNotInterested,
} from '../services/notInterestedStore';
import {
  buildSmartSpeedDialTracks,
  getFavoriteArtists,
  getFavoriteSong,
  getTopTracks,
  hasPersonalHistory,
} from '../services/statsStore';
import {
  fetchAuthenticatedHomeChipShelves,
  fetchAuthenticatedHomePicks,
  getCachedYouTubeLibrary,
  getYouTubeAuthSnapshot,
  isYouTubeConnected,
  subscribeYouTubeAuth,
  syncYouTubeLibraryNow,
  type YouTubeHomeChip,
  type YouTubeHomeShelf,
  type YouTubeLibraryCache,
} from '../services/youtubeAuth';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useTheme } from '../context/ThemeContext';
import { dedupeTracks } from '../utils/dedupe';
import { triggerHaptic } from '../utils/haptics';
import { TrackArtwork, triggerGlobalArtworkRetry } from '../components/TrackArtwork';
import { TrackRow } from '../components/TrackRow';
import { HomeSongPagerShelf } from '../components/HomeSongPagerShelf';
import { AuralisLogo } from '../components/AuralisLogo';
import { UserAvatar } from '../components/UserAvatar';
import { WrappedModal } from '../components/WrappedModal';
import { AiDjModal } from '../components/AiDjModal';
import { HomeCollectionView } from '../components/HomeCollectionView';

const MIX_GRADIENTS = [
  'linear-gradient(135deg, #2563eb 0%, #4f46e5 55%, #0f172a 100%)',
  'linear-gradient(135deg, #db2777 0%, #9333ea 55%, #111827 100%)',
  'linear-gradient(135deg, #059669 0%, #0d9488 55%, #0f172a 100%)',
  'linear-gradient(135deg, #ea580c 0%, #d97706 55%, #111827 100%)',
];

const SquareBrowseCard = memo(function SquareBrowseCard({
  card,
  onOpen,
  isVinylStyle,
}: {
  card: BrowseCard;
  onOpen: (c: BrowseCard) => void;
  isVinylStyle?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(card)}
      className="w-[144px] shrink-0 snap-start text-left active:scale-[0.97] transition-transform"
    >
      <div
        className={`relative w-[144px] h-[144px] aspect-square rounded-xl overflow-hidden bg-white/[0.06] border border-white/[0.08] mb-2 ${
          isVinylStyle ? 'vinyl-sleeve-card mr-1.5' : ''
        }`}
      >
        <img
          src={card.artworkUrl}
          alt={card.title}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover"
        />
        {card.badge && (
          <span
            className="absolute top-2 left-2 rounded-md px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-white bg-black/70"
          >
            {card.badge}
          </span>
        )}
      </div>
      <p className="text-[13px] font-bold text-white leading-snug truncate">{card.title}</p>
      <p className="text-[11.5px] text-white/60 leading-snug line-clamp-2 min-h-[30px] mt-0.5">
        {card.subtitle || 'Curated playlist'}
      </p>
    </button>
  );
});

const MixBrowseCard = memo(function MixBrowseCard({
  card,
  gradient,
  onOpen,
}: {
  card: BrowseCard;
  gradient: string;
  onOpen: (c: BrowseCard) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(card)}
      className="w-[144px] shrink-0 snap-start text-left active:scale-[0.97] transition-transform"
    >
      <div
        className="relative w-[144px] h-[144px] aspect-square rounded-xl overflow-hidden border border-white/10 mb-2"
        style={{ background: gradient }}
      >
        {card.artworkUrl && (
          <img
            src={card.artworkUrl}
            alt={card.title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover opacity-80"
          />
        )}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'linear-gradient(to top, rgba(0,0,0,0.82) 0%, rgba(0,0,0,0.18) 55%, rgba(0,0,0,0.35) 100%)',
          }}
        />
        <span className="absolute top-2 left-2 rounded-md px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-white bg-black/65">
          {card.badge || 'Mix'}
        </span>
        <p className="absolute inset-x-2.5 bottom-2.5 font-display text-[15px] font-extrabold text-white leading-tight drop-shadow">
          {card.title}
        </p>
      </div>
      <p className="text-[11.5px] text-white/65 leading-snug line-clamp-2 min-h-[30px]">
        {card.subtitle}
      </p>
    </button>
  );
});

const StationBrowseCard = memo(function StationBrowseCard({
  card,
  onOpen,
}: {
  card: BrowseCard;
  onOpen: (c: BrowseCard) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(card)}
      className="w-[144px] shrink-0 snap-start text-left active:scale-[0.97] transition-transform"
    >
      <div className="relative w-[144px] h-[144px] mb-2">
        {/* Layered backing plates for Spotify Radio / Station look */}
        <div className="absolute inset-x-3 top-0 bottom-3 rounded-xl bg-white/[0.08]" />
        <div className="absolute inset-x-1.5 top-1.5 bottom-1.5 rounded-xl bg-white/[0.12]" />
        <div className="relative w-full h-full top-3 aspect-square rounded-xl overflow-hidden bg-white/[0.06] border border-white/10">
          <img
            src={card.artworkUrl}
            alt={card.title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'linear-gradient(to top, rgba(0,0,0,0.80) 0%, transparent 60%)',
            }}
          />
          <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-bold text-white">
            <Radio className="w-2.5 h-2.5 text-[var(--accent-primary)]" />
            Radio
          </span>
        </div>
      </div>
      <p className="text-[13px] font-bold text-white truncate mt-3">{card.title}</p>
      <p className="text-[11.5px] text-white/60 truncate mt-0.5">{card.subtitle}</p>
    </button>
  );
});

const CircularArtistCard = memo(function CircularArtistCard({
  card,
  onOpen,
}: {
  card: BrowseCard;
  onOpen: (c: BrowseCard) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(card)}
      className="w-[104px] shrink-0 snap-start flex flex-col items-center text-center active:scale-[0.96] transition-transform"
    >
      <div className="w-[96px] h-[96px] aspect-square rounded-full overflow-hidden bg-white/[0.07] border border-white/10 mb-2">
        <img
          src={card.artworkUrl}
          alt={card.title}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover"
        />
      </div>
      <p className="w-full text-[12px] font-semibold text-white truncate leading-tight">
        {card.title}
      </p>
    </button>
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
          className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-black/60 flex items-center justify-center"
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

const PTR_THRESHOLD_PX = 72;
const PTR_MAX_PULL_PX = 128;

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
  const [discovery, setDiscovery] = useState<HomeDiscoveryBundle | null>(() =>
    getCachedHomeDiscovery(),
  );
  const [songShelves, setSongShelves] = useState<HomeSongShelvesBundle | null>(() =>
    getCachedHomeSongShelves(),
  );
  const [loading, setLoading] = useState<boolean>(() => !getCachedHomeDiscovery());
  const [refreshing, setRefreshing] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);

  const [selectedCapsule, setSelectedCapsule] = useState<HomeCapsuleId>('all');
  const [capsuleShelves, setCapsuleShelves] = useState<BrowseShelf[]>([]);
  const [capsuleLoading, setCapsuleLoading] = useState(false);
  const [capsuleError, setCapsuleError] = useState<string | null>(null);
  const capsuleSeqRef = useRef(0);

  const [openCard, setOpenCard] = useState<BrowseCard | null>(null);
  const [wrappedOpen, setWrappedOpen] = useState(false);
  const [aiDjOpen, setAiDjOpen] = useState(false);
  const [dialPage, setDialPage] = useState(0);
  const [niRev, setNiRev] = useState<number>(() => getNotInterestedRevision());
  const [ytSnap, setYtSnap] = useState(() => getYouTubeAuthSnapshot());
  const [ytCache, setYtCache] = useState<YouTubeLibraryCache | null>(() =>
    getCachedYouTubeLibrary(),
  );
  const [selectedYtChip, setSelectedYtChip] = useState<YouTubeHomeChip | null>(null);
  const [ytChipShelves, setYtChipShelves] = useState<YouTubeHomeShelf[]>([]);
  const [ytChipLoading, setYtChipLoading] = useState(false);

  // Pull-to-refresh refs (zero React re-renders during drag)
  const containerRef = useRef<HTMLDivElement | null>(null);
  const ptrBadgeRef = useRef<HTMLDivElement | null>(null);
  const ptrIconRef = useRef<HTMLDivElement | null>(null);
  const ptrSafetyTimerRef = useRef<number | null>(null);
  const ptrStateRef = useRef({
    armed: false,
    dragging: false,
    startX: 0,
    startY: 0,
    pullPx: 0,
    crossedThreshold: false,
    refreshing: false,
  });

  useEffect(() => subscribeNotInterested(setNiRev), []);
  useEffect(() => {
    return subscribeYouTubeAuth((snap) => {
      setYtSnap(snap);
      setYtCache(snap.connected ? getCachedYouTubeLibrary() : null);
      if (!snap.connected) {
        setSelectedYtChip(null);
        setYtChipShelves([]);
      }
    });
  }, []);

  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);

  const songSeedsRef = useRef<{
    pinned: Track[];
    liked: Track[];
    recent: Track[];
    fallback: Track[];
  }>({
    pinned: pinnedTracks,
    liked: likedSongs,
    recent: recentlyPlayed,
    fallback: discovery?.indiaTopSongs || [],
  });
  songSeedsRef.current = {
    pinned: pinnedTracks,
    liked: likedSongs,
    recent: recentlyPlayed,
    fallback: discovery?.indiaTopSongs || [],
  };

  const loadSongShelves = useCallback(async (isRefresh = false, fallbackSongs?: Track[]) => {
    try {
      const seeds = songSeedsRef.current;
      const topLocal = getTopTracks(12).map((s) => s.track);
      const personalSeedTracks = dedupeTracks([
        ...topLocal,
        ...seeds.pinned,
        ...seeds.liked.slice(0, 6),
        ...seeds.recent.slice(0, 8),
      ]).filter((t) => !isTrackDismissed(t));
      const favArtists = getFavoriteArtists(3).map((a) => a.artist);
      const ytHomePicksPromise =
        isYouTubeConnected() && (typeof navigator === 'undefined' || navigator.onLine !== false)
          ? fetchAuthenticatedHomePicks().catch(() => [] as Track[])
          : Promise.resolve([] as Track[]);
      const [bundle, ytHomePicks] = await Promise.all([
        fetchHomeSongShelves({
          seedTracks: personalSeedTracks,
          seedArtists: favArtists,
          fallbackSongs: fallbackSongs || seeds.fallback,
          forceRefresh: isRefresh,
        }),
        ytHomePicksPromise,
      ]);
      const enrichedBundle: HomeSongShelvesBundle =
        ytHomePicks.length > 0
          ? {
              ...bundle,
              songMixes: dedupeTracks([...ytHomePicks, ...bundle.songMixes]).slice(0, 16),
            }
          : bundle;
      if (
        enrichedBundle.songMixes.length +
          enrichedBundle.trendingForYou.length +
          enrichedBundle.heardInShorts.length >
        0
      ) {
        setSongShelves(enrichedBundle);
      }
    } catch {
      // Non-fatal: keep cached shelves if any
    }
  }, []);

  const loadDiscovery = useCallback(async (isRefresh = false) => {
    const cached = getCachedHomeDiscovery();
    if (isRefresh) {
      triggerHaptic('light');
      setRefreshing(true);
      if (isYouTubeConnected()) {
        void syncYouTubeLibraryNow();
      }
    } else if (!cached) {
      setLoading(true);
    }
    const shelvesPromise = loadSongShelves(isRefresh);
    try {
      const bundle = await fetchHomeDiscovery({ forceRefresh: isRefresh });
      const hasAny = bundle.charts.length + bundle.newReleases.length > 0;
      if (hasAny) {
        setDiscovery(bundle);
        setFeedError(null);
      } else if (!cached) {
        setFeedError('Could not reach YouTube Music right now.');
      }
    } catch (err) {
      if (!cached) {
        setFeedError(err instanceof Error ? err.message : 'Failed to load discovery.');
      }
    } finally {
      await shelvesPromise;
      setLoading(false);
      setRefreshing(false);
    }
  }, [loadSongShelves]);

  useEffect(() => {
    void loadDiscovery(false);
  }, [loadDiscovery]);

  const loadCapsule = useCallback(
    async (capsuleId: Exclude<HomeCapsuleId, 'all'>, forceRefresh = false) => {
      const seq = ++capsuleSeqRef.current;
      if (!forceRefresh) {
        const cached = getCachedCapsuleShelves(capsuleId);
        if (cached && cached.length > 0) {
          setCapsuleShelves(cached);
          setCapsuleLoading(false);
          setCapsuleError(null);
          return;
        }
      }
      setCapsuleShelves([]);
      setCapsuleLoading(true);
      setCapsuleError(null);
      try {
        const shelves = await fetchCapsuleShelves(capsuleId, { forceRefresh });
        if (capsuleSeqRef.current !== seq) return;
        if (shelves.length === 0) {
          setCapsuleError('No playlists found for this category. Try again.');
        } else {
          setCapsuleShelves(shelves);
        }
      } catch (err) {
        if (capsuleSeqRef.current !== seq) return;
        setCapsuleError(err instanceof Error ? err.message : 'Failed to load category.');
      } finally {
        if (capsuleSeqRef.current === seq) {
          setCapsuleLoading(false);
        }
      }
    },
    [],
  );

  const handleSelectCapsule = (id: HomeCapsuleId) => {
    triggerHaptic('light');
    if (id === 'all' || selectedCapsule === id) {
      capsuleSeqRef.current += 1;
      setSelectedCapsule('all');
      setCapsuleLoading(false);
      setCapsuleError(null);
      return;
    }
    setSelectedCapsule(id);
    void loadCapsule(id, false);
  };

  const handleSelectYtChip = async (chip: YouTubeHomeChip | null) => {
    triggerHaptic('light');
    if (!chip || selectedYtChip?.params === chip.params) {
      setSelectedYtChip(null);
      setYtChipShelves([]);
      setYtChipLoading(false);
      return;
    }
    setSelectedCapsule('all');
    setSelectedYtChip(chip);
    setYtChipLoading(true);
    try {
      const shelves = await fetchAuthenticatedHomeChipShelves(chip.params);
      setYtChipShelves(shelves);
    } finally {
      setYtChipLoading(false);
    }
  };

  const ytConnected = ytSnap.connected;
  const ytPinnedIdSet = useMemo(
    () => new Set(ytConnected ? ytCache?.speedDialPinnedIds || [] : []),
    [ytConnected, ytCache?.speedDialPinnedIds],
  );
  const ytHomeChips = useMemo(
    () => (ytConnected ? ytCache?.homeChips || [] : []),
    [ytConnected, ytCache?.homeChips],
  );
  const ytPersonalTracks = useMemo(() => {
    if (!ytConnected || !ytCache) return [] as Track[];
    return dedupeTracks([
      ...(ytCache.speedDialTracks || []),
      ...(ytCache.homeTracks || []),
      ...(ytCache.historyTracks || []),
      ...(ytCache.likedTracks || []),
    ]);
  }, [ytConnected, ytCache]);

  const hasPersonalData = useMemo(
    () =>
      ytConnected
        ? ytPersonalTracks.length > 0 || pinnedTracks.length > 0
        : hasPersonalHistory(pinnedTracks, likedSongs, recentlyPlayed),
    [ytConnected, ytPersonalTracks.length, pinnedTracks, likedSongs, recentlyPlayed, statsRevision],
  );

  const topTracks = useMemo(
    () => filterAndRankTracks(getTopTracks(24).map((s) => s.track)),
    [statsRevision, niRev],
  );

  const favoriteStat = useMemo(() => {
    const top = getFavoriteSong();
    return top && !isTrackDismissed(top.track) ? top : null;
  }, [statsRevision, niRev]);

  // Personal 3×3 Swipeable Speed Dial (hidden on fresh cold-start install)
  const speedDialTracks = useMemo(() => {
    if (!hasPersonalData) return [];
    const allowed = (t: Track) =>
      !isTrackDismissed(t) &&
      (sourceMode === 'both' ||
        t.source === 'local' ||
        (sourceMode === 'youtube' ? t.source === 'youtube' : t.source === 'saavn'));
    if (ytConnected && ytCache) {
      const localPins = pinnedTracks.filter(allowed);
      // 1) Native ANDROID_MUSIC Speed dial shelf in exact YT order (with pins)
      if (ytCache.speedDialSource === 'yt_mobile' && ytCache.speedDialTracks?.length) {
        return dedupeTracks([...localPins, ...ytCache.speedDialTracks.filter(allowed)]).slice(
          0,
          27,
        );
      }
      // 2) Fallback: Listen again + Quick picks + live ytHistory (NO old local plays mixed in)
      const priorityShelves = (ytCache.homeShelves || [])
        .filter((s) => /listen again|quick picks/i.test(s.title))
        .flatMap((s) => s.tracks || []);
      const ytSeed = dedupeTracks([
        ...priorityShelves,
        ...(ytCache.historyTracks || []),
        ...(ytCache.homeTracks || []),
      ]).filter(allowed);
      return dedupeTracks([...localPins, ...ytSeed]).slice(0, 27);
    }
    return dedupeTracks(
      buildSmartSpeedDialTracks({
        pinnedTracks: pinnedTracks.filter(allowed),
        likedSongs: likedSongs.filter(allowed),
        recentlyPlayed: recentlyPlayed.filter(allowed),
        fallbackTracks: [],
        limit: 27,
      }),
    );
  }, [
    hasPersonalData,
    pinnedTracks,
    likedSongs,
    recentlyPlayed,
    statsRevision,
    sourceMode,
    niRev,
    ytConnected,
    ytCache,
  ]);

  const speedDialPages = useMemo(() => {
    const pages: Track[][] = [];
    for (let i = 0; i < speedDialTracks.length && pages.length < 3; i += 9) {
      pages.push(speedDialTracks.slice(i, i + 9));
    }
    return pages;
  }, [speedDialTracks]);

  // Build "Made For You & Your Top Mixes" cards (Daily Mix 01, Daily Mix 02, Indie/Hip-Hop, On Repeat)
  const mixCards = useMemo<BrowseCard[]>(() => {
    const cards: BrowseCard[] = [];
    const indiaPool = filterAndRankTracks(discovery?.indiaTopSongs || []);
    const activeLikedPool = ytConnected && ytCache?.likedTracks?.length ? ytCache.likedTracks : likedSongs;
    const personalPool = dedupeTracks([
      ...ytPersonalTracks,
      ...topTracks,
      ...activeLikedPool,
      ...recentlyPlayed,
    ]).filter((t) => !isTrackDismissed(t));
    const joinArtists = (list: Track[], fallback: string) => {
      const names = Array.from(
        new Set(
          list
            .map((t) => (t.artist.split(',')[0] || '').trim())
            .filter((n) => n && n !== 'YouTube Music' && n !== 'Local Device Audio'),
        ),
      ).slice(0, 3);
      return names.length > 0 ? names.join(', ') : fallback;
    };

    const daily1 = personalPool.length >= 4 ? personalPool.slice(0, 15) : indiaPool.slice(0, 15);
    if (daily1.length > 0) {
      cards.push({
        id: 'mix-daily-01',
        browseId: 'mix_daily_01',
        kind: 'mix',
        title: 'Daily Mix 01',
        badge: 'Mix 01',
        subtitle: joinArtists(daily1, 'Your top hits & favorites'),
        artworkUrl: daily1[0].artworkUrl,
        inlineTracks: daily1,
      });
    }

    const daily2 = indiaPool.slice(5, 20);
    if (daily2.length > 0) {
      cards.push({
        id: 'mix-daily-02',
        browseId: 'mix_daily_02',
        kind: 'mix',
        title: 'Daily Mix 02',
        badge: 'Mix 02',
        subtitle: joinArtists(daily2, 'Fresh discoveries & hits'),
        artworkUrl: daily2[0].artworkUrl,
        inlineTracks: daily2,
      });
    }

    const indiePool = dedupeTracks([
      ...personalPool.filter((t) => /indie|hip|rap|chill|pop/i.test(`${t.title} ${t.artist} ${t.album}`)),
      ...indiaPool.slice(2, 16),
    ]);
    if (indiePool.length > 0) {
      cards.push({
        id: 'mix-indie-hiphop',
        browseId: 'mix_indie_hiphop',
        kind: 'mix',
        title: 'Indie & Hip-Hop Mix',
        badge: 'Vibe',
        subtitle: joinArtists(indiePool, 'Fresh sounds & beats'),
        artworkUrl: indiePool[0].artworkUrl,
        inlineTracks: indiePool,
      });
    }

    const repeatPool =
      ytConnected && ytCache?.historyTracks?.length
        ? dedupeTracks([...ytCache.historyTracks, ...topTracks]).slice(0, 20)
        : topTracks.length >= 3
          ? topTracks.slice(0, 20)
          : activeLikedPool.slice(0, 20);
    if (repeatPool.length > 0) {
      cards.push({
        id: 'mix-on-repeat',
        browseId: 'mix_on_repeat',
        kind: 'mix',
        title: 'On Repeat',
        badge: 'Yours',
        subtitle: joinArtists(repeatPool, 'Songs you cannot skip'),
        artworkUrl: repeatPool[0].artworkUrl,
        inlineTracks: repeatPool,
      });
    }

    return cards;
  }, [discovery, topTracks, likedSongs, recentlyPlayed, ytConnected, ytCache, ytPersonalTracks]);

  // "Your Favourite Artists" (top listened artists if history exists, else YT Music India Top Artists)
  const favouriteArtistCards = useMemo<BrowseCard[]>(() => {
    const ytmArtists = discovery?.indiaArtists || [];
    if (hasPersonalData) {
      const topArts = getFavoriteArtists(10);
      const userCards: BrowseCard[] = [];
      for (const stat of topArts) {
        if (!stat.artist || !stat.artworkUrl) continue;
        const match = ytmArtists.find(
          (a) => a.title.toLowerCase() === stat.artist.toLowerCase(),
        );
        const relatedTracks = topTracks.filter(
          (t) => t.artist.toLowerCase().includes(stat.artist.toLowerCase()),
        );
        userCards.push({
          id: `fav-art-${stat.artist.toLowerCase()}`,
          browseId: match?.browseId || `artist_${stat.artist.toLowerCase()}`,
          kind: 'artist',
          title: stat.artist,
          subtitle: `${stat.playCount} plays`,
          artworkUrl: match?.artworkUrl || stat.artworkUrl,
          inlineTracks: match ? undefined : relatedTracks.length > 0 ? relatedTracks : undefined,
        });
      }
      if (userCards.length >= 4) {
        const seen = new Set(userCards.map((c) => c.title.toLowerCase()));
        return [
          ...userCards,
          ...ytmArtists.filter((a) => !seen.has(a.title.toLowerCase())),
        ].slice(0, 14);
      }
    }
    return ytmArtists.slice(0, 14);
  }, [discovery?.indiaArtists, hasPersonalData, topTracks, statsRevision]);

  // "Recommended Stations" (Artist Radio cards using real YT Music artists)
  const stationCards = useMemo<BrowseCard[]>(() => {
    const pool = (discovery?.indiaArtists || []).slice(0, 10);
    const seen = new Set<string>();
    return pool
      .filter((a) => {
        if (seen.has(a.browseId)) return false;
        seen.add(a.browseId);
        return true;
      })
      .map((artist) => ({
        id: `station-${artist.browseId}`,
        browseId: artist.browseId,
        kind: 'station' as const,
        title: `${artist.title} Radio`,
        subtitle: `With ${artist.title} & similar artists`,
        artworkUrl: artist.artworkUrl,
        language: artist.language,
      }));
  }, [discovery?.indiaArtists]);

  const songMixesTracks = useMemo(() => {
    const base = songShelves?.songMixes || [];
    if (ytConnected && ytCache) {
      const shelfTracks = (ytCache.homeShelves || []).flatMap((s) => s.tracks || []);
      return filterAndRankTracks(
        dedupeTracks([...(ytCache.homeTracks || []), ...shelfTracks, ...base]),
      ).slice(0, 20);
    }
    return filterAndRankTracks(base);
  }, [songShelves?.songMixes, niRev, ytConnected, ytCache]);
  const trendingForYouTracks = useMemo(() => {
    const base = songShelves?.trendingForYou || [];
    if (ytConnected && ytCache?.historyTracks?.length) {
      return filterAndRankTracks(
        dedupeTracks([...ytCache.historyTracks.slice(0, 8), ...base]),
      ).slice(0, 20);
    }
    return filterAndRankTracks(base);
  }, [songShelves?.trendingForYou, niRev, ytConnected, ytCache]);
  const heardInShortsTracks = useMemo(
    () => filterAndRankTracks(songShelves?.heardInShorts || []),
    [songShelves?.heardInShorts, niRev],
  );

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
    void playTrack(track);
  };

  // Pull-to-refresh handlers (zero-state GPU transform)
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
    if (ptrSafetyTimerRef.current !== null) window.clearTimeout(ptrSafetyTimerRef.current);
    ptrSafetyTimerRef.current = window.setTimeout(() => {
      collapsePtrBadge();
      setRefreshing(false);
    }, 10000);

    triggerGlobalArtworkRetry();
    try {
      const tasks: Promise<unknown>[] = [loadDiscovery(true)];
      if (selectedCapsule !== 'all') tasks.push(loadCapsule(selectedCapsule, true));
      await Promise.allSettled(tasks);
    } finally {
      collapsePtrBadge();
    }
  };

  const handlePtrTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const st = ptrStateRef.current;
    if (st.refreshing || isNowPlayingOpen || openCard) {
      st.armed = false;
      return;
    }
    const atTop = (window.scrollY || document.documentElement.scrollTop || 0) <= 0;
    if (!atTop || e.touches.length !== 1) {
      st.armed = false;
      return;
    }
    st.armed = true;
    st.dragging = false;
    st.startX = e.touches[0].clientX;
    st.startY = e.touches[0].clientY;
    st.pullPx = 0;
    st.crossedThreshold = false;
  };

  const handlePtrTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const st = ptrStateRef.current;
    if (!st.armed || st.refreshing || e.touches.length !== 1) return;
    const deltaX = e.touches[0].clientX - st.startX;
    const deltaY = e.touches[0].clientY - st.startY;
    if (!st.dragging) {
      if (Math.abs(deltaX) > 10 && Math.abs(deltaX) >= deltaY) {
        st.armed = false;
        return;
      }
      if (deltaY > 10 && deltaY > Math.abs(deltaX) * 1.5) {
        st.dragging = true;
      } else {
        return;
      }
    }
    const damped = Math.min(PTR_MAX_PULL_PX, Math.max(0, deltaY * 0.52));
    st.pullPx = damped;
    const progress = Math.min(1, damped / PTR_THRESHOLD_PX);
    if (progress >= 1 && !st.crossedThreshold) {
      st.crossedThreshold = true;
      triggerHaptic('light');
    } else if (progress < 1 && st.crossedThreshold) {
      st.crossedThreshold = false;
    }
    const badge = ptrBadgeRef.current;
    if (badge) {
      badge.style.transition = 'none';
      badge.style.transform = `translate3d(-50%, ${-18 + damped * 0.85}px, 0) scale(${0.75 + progress * 0.25})`;
      badge.style.opacity = String(Math.min(1, progress * 1.15));
    }
    if (ptrIconRef.current) {
      ptrIconRef.current.style.transform = `rotate(${progress * 260}deg)`;
    }
  };

  const handlePtrTouchEnd = () => {
    const st = ptrStateRef.current;
    if (!st.armed && !st.dragging) return;
    if (st.dragging && st.pullPx >= PTR_THRESHOLD_PX && !st.refreshing) {
      void runPullRefresh();
    } else if (!st.refreshing) {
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
      className="pt-safe px-4 pb-dock space-y-6 relative"
    >
      {/* Floating Pull-To-Refresh Indicator */}
      <div
        ref={ptrBadgeRef}
        aria-hidden="true"
        className="pointer-events-none fixed left-1/2 top-0 z-40 h-10 w-10 rounded-full bg-[#1a1a1f] border border-white/15 shadow-xl flex items-center justify-center"
        style={{
          transform: 'translate3d(-50%, -18px, 0) scale(0.75)',
          opacity: 0,
        }}
      >
        <div ref={ptrIconRef} className="flex items-center justify-center">
          <RefreshCw
            className={`w-4 h-4 text-[var(--accent-primary)] ${refreshing ? 'animate-spin' : ''}`}
          />
        </div>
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
            onClick={() => void loadDiscovery(true)}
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
            className="p-0 h-9 w-9 min-h-[36px] min-w-[36px] rounded-full flex items-center justify-center active:scale-95 transition-transform shrink-0"
          >
            <UserAvatar user={currentUser} size={36} />
          </button>
        </div>
      </header>

      {/* Top Capsules Above Speed Dial (Exact Order, Zero backdrop-filter) */}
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
        aria-label="Language and mood filters"
      >
        {ytConnected && ytHomeChips.length > 0 ? (
          <>
            <button
              type="button"
              role="tab"
              aria-selected={!selectedYtChip}
              onClick={() => void handleSelectYtChip(null)}
              style={{ touchAction: 'manipulation' }}
              className={`h-[34px] shrink-0 whitespace-nowrap rounded-full px-3.5 text-[12.5px] transition-colors active:scale-95 border ${
                !selectedYtChip
                  ? 'bg-[var(--accent-primary)] text-[var(--accent-on-primary)] border-transparent font-semibold'
                  : 'bg-white/[0.08] border-white/[0.10] text-white/90 font-medium hover:bg-white/[0.13]'
              }`}
            >
              All
            </button>
            {ytHomeChips.map((chip) => {
              const active = selectedYtChip?.params === chip.params;
              return (
                <button
                  key={chip.params}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => void handleSelectYtChip(chip)}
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
          </>
        ) : (
          HOME_CAPSULES.map((chip) => {
            const active = selectedCapsule === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSelectCapsule(chip.id)}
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
          })
        )}
      </div>

      {/* Selected Authenticated YouTube Music Mood/Filter Chip View */}
      {selectedYtChip ? (
        <section className="space-y-6" aria-label={`${selectedYtChip.label} YouTube Music`}>
          {ytChipLoading ? (
            <div className="space-y-4">
              {[0, 1].map((idx) => (
                <div key={idx} className="space-y-2">
                  <div className="h-5 w-44 rounded-lg bg-white/10 animate-pulse" />
                  <div className="h-14 rounded-xl bg-white/[0.06] animate-pulse" />
                  <div className="h-14 rounded-xl bg-white/[0.06] animate-pulse" />
                </div>
              ))}
            </div>
          ) : ytChipShelves.length === 0 ? (
            <div className="ios-surface rounded-2xl p-6 text-center text-[13px] text-white/70">
              No shelves returned for {selectedYtChip.label}.
            </div>
          ) : (
            ytChipShelves.map((shelf) => (
              <section key={shelf.id} className="space-y-2.5">
                <h2 className="font-display text-[18px] font-bold tracking-tight text-white truncate">
                  {shelf.title}
                </h2>
                <div className="space-y-1">
                  {shelf.tracks.map((track) => (
                    <TrackRow
                      key={track.id}
                      track={track}
                      isActive={currentTrack?.id === track.id}
                      isPlaying={isPlaying}
                      onPlay={() => void playTrack(track)}
                      onMore={() => openActionSheet(track)}
                    />
                  ))}
                </div>
              </section>
            ))
          )}
        </section>
      ) : selectedCapsule !== 'all' ? (
        <section className="space-y-6" aria-label={`${selectedCapsule} discovery`}>
          {capsuleLoading ? (
            <div className="space-y-6">
              {[0, 1].map((idx) => (
                <div key={idx}>
                  <div className="h-5 w-44 rounded-lg bg-white/10 animate-pulse mb-3" />
                  <div className="flex gap-3 overflow-hidden">
                    {[0, 1, 2].map((c) => (
                      <div key={c} className="w-[144px] shrink-0 space-y-2">
                        <div className="w-[144px] h-[144px] rounded-xl bg-white/[0.07] animate-pulse" />
                        <div className="h-3.5 w-28 rounded bg-white/10 animate-pulse" />
                        <div className="h-3 w-20 rounded bg-white/[0.06] animate-pulse" />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : capsuleError ? (
            <div className="ios-surface rounded-2xl p-6 text-center space-y-3">
              <p className="text-[13px] text-white/75">{capsuleError}</p>
              <button
                type="button"
                onClick={() => void loadCapsule(selectedCapsule, true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-white/12 px-4 py-2 text-[12.5px] font-bold text-white active:scale-95 transition-transform"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          ) : (
            capsuleShelves.map((shelf) => (
              <section key={shelf.id} className="space-y-2.5">
                <div className="min-w-0">
                  <h2 className="font-display text-[18px] font-bold tracking-tight text-white truncate">
                    {shelf.title}
                  </h2>
                  {shelf.subtitle && (
                    <p className="text-[11.5px] text-white/60 mt-0.5 truncate">{shelf.subtitle}</p>
                  )}
                </div>

                {shelf.layout === 'artists' && shelf.cards ? (
                  <div
                    className="flex gap-3.5 overflow-x-auto no-scrollbar -mx-4 px-4 pb-1"
                    style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
                  >
                    {shelf.cards.map((card) => (
                      <CircularArtistCard key={card.id} card={card} onOpen={setOpenCard} />
                    ))}
                  </div>
                ) : shelf.layout === 'songs' && shelf.tracks ? (
                  <div className="space-y-1">
                    {shelf.tracks.map((track) => (
                      <TrackRow
                        key={track.id}
                        track={track}
                        isActive={currentTrack?.id === track.id}
                        isPlaying={isPlaying}
                        onPlay={() => void playTrack(track, shelf.tracks!)}
                        onMore={() => openActionSheet(track)}
                      />
                    ))}
                  </div>
                ) : shelf.cards ? (
                  <div
                    className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1"
                    style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
                  >
                    {shelf.cards.map((card) => (
                      <SquareBrowseCard
                        key={card.id}
                        card={card}
                        onOpen={setOpenCard}
                        isVinylStyle={isVinylStyle}
                      />
                    ))}
                  </div>
                ) : null}
              </section>
            ))
          )}
        </section>
      ) : (
        <>
          {/* Personal 3×3 Swipeable Speed Dial (hidden on fresh cold-start install) */}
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
                      onClick={() => void playTrack(likedSongs[0], likedSongs)}
                      className="rounded-lg overflow-hidden flex items-center gap-2.5 pr-2 text-left h-[54px] bg-white/[0.08]"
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
                  {speedDialTracks
                    .slice(0, likedSongs.length > 0 ? 5 : 6)
                    .map((track) => {
                      const active = currentTrack?.id === track.id;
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
                          className={`rounded-lg overflow-hidden flex items-center gap-2.5 pr-2 text-left h-[54px] bg-white/[0.08] relative ${
                            active ? 'speed-dial-active' : ''
                          }`}
                        >
                          <TrackArtwork
                            src={track.artworkUrl}
                            fallbackSrc={track.originalArtworkUrl}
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
                        </button>
                      );
                    })}
                </div>
              ) : (
                <div>
                  <div
                    className="flex overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 py-2 -my-2 gap-3"
                    style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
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
                            pinned={isPinned(track.id) || ytPinnedIdSet.has(track.id)}
                            onClick={handleTileClick}
                            onTouchStart={handleTileTouchStart}
                            onTouchEnd={cancelLongPress}
                            onContextMenu={openActionSheet}
                          />
                        ))}
                      </div>
                    ))}
                  </div>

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

          {/* #1 Favorite & Wrapped strip (only show #1 On Repeat when user actually has plays) */}
          {(favoriteStat || hasPersonalData) && (
            <section className="space-y-2.5">
              {favoriteStat && (
                <div
                  className="rounded-2xl p-3 flex items-center gap-3 border border-white/10"
                  style={{
                    background: isYtmStyle
                      ? '#141414'
                      : 'linear-gradient(125deg, rgba(var(--accent-rgb), 0.22) 0%, rgba(255,255,255,0.04) 72%)',
                  }}
                >
                  <TrackArtwork
                    src={favoriteStat.track.artworkUrl}
                    fallbackSrc={favoriteStat.track.originalArtworkUrl}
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
                      {favoriteStat.playCount} {favoriteStat.playCount === 1 ? 'play' : 'plays'} ·{' '}
                      {Math.max(1, Math.round(favoriteStat.totalListenSec / 60))} min
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Play ${favoriteStat.track.title}`}
                    onClick={() => void playTrack(favoriteStat.track)}
                    className="w-9 h-9 rounded-full flex items-center justify-center bg-accent shadow-md active:scale-90 transition-transform shrink-0"
                  >
                    <Play className="w-4 h-4 translate-x-[1px]" fill="currentColor" />
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => setWrappedOpen(true)}
                className="w-full rounded-2xl p-3 text-left flex items-center gap-3 bg-white/[0.06] border border-white/[0.08] active:scale-[0.98] transition-transform"
              >
                <div className="w-9 h-9 rounded-xl bg-[rgba(var(--accent-rgb),0.18)] flex items-center justify-center shrink-0">
                  <Flame className="w-4 h-4 text-[var(--accent-primary)]" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-bold text-white leading-tight">
                    Auralis Wrapped
                  </p>
                  <p className="text-[11px] text-white/60 mt-0.5">Your listening recap</p>
                </div>
              </button>
            </section>
          )}

          {/* Loading Skeleton */}
          {loading && !discovery && (
            <div className="space-y-6">
              {[0, 1].map((idx) => (
                <div key={idx}>
                  <div className="h-5 w-48 rounded-lg bg-white/10 animate-pulse mb-3" />
                  <div className="flex gap-3 overflow-hidden">
                    {[0, 1, 2].map((card) => (
                      <div key={card} className="w-[144px] shrink-0 space-y-2">
                        <div className="w-[144px] h-[144px] rounded-xl bg-white/[0.07] animate-pulse" />
                        <div className="h-3.5 w-28 rounded bg-white/10 animate-pulse" />
                        <div className="h-3 w-20 rounded bg-white/[0.06] animate-pulse" />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Error State */}
          {!loading && !discovery && feedError && (
            <div className="ios-surface rounded-2xl p-6 text-center space-y-3">
              <p className="font-display text-base font-bold text-white">
                YouTube Music unreachable
              </p>
              <p className="text-xs text-white/60">{feedError}</p>
              <div className="flex items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void loadDiscovery(true)}
                  className="rounded-full bg-white/12 px-4 py-2 text-xs font-semibold text-white"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={onGoToSearch}
                  className="rounded-full bg-accent px-4 py-2 text-xs font-semibold"
                >
                  Search Music
                </button>
              </div>
            </div>
          )}

          {/* Authenticated YouTube Music FEmusic_home Shelves (exact returned order) */}
          {ytConnected &&
            ytCache?.homeShelves &&
            ytCache.homeShelves.length > 0 &&
            ytCache.homeShelves.map((shelf) => {
              const shelfTracks = filterAndRankTracks(shelf.tracks || []);
              if (shelfTracks.length === 0) return null;
              return (
                <HomeSongPagerShelf
                  key={shelf.id}
                  id={shelf.id}
                  title={shelf.title}
                  tracks={shelfTracks}
                  currentTrackId={currentTrack?.id}
                  isPlaying={isPlaying}
                  isYtmStyle={isYtmStyle}
                  onPlayTrack={(t) => void playTrack(t)}
                  onPlayAll={() => void playTrack(shelfTracks[0], shelfTracks)}
                  onMore={(t) => openActionSheet(t)}
                />
              );
            })}

          {/* 1. Charts & Today's Biggest Hits */}
          {discovery && discovery.charts.length > 0 && (
            <section aria-labelledby="sec-charts" className="space-y-2.5">
              <div>
                <h2
                  id="sec-charts"
                  className={`font-display font-bold tracking-tight text-white leading-tight ${
                    isYtmStyle ? 'text-[19px]' : 'text-[18px]'
                  }`}
                >
                  Charts & Today&apos;s Biggest Hits
                </h2>
                <p className="text-[11.5px] text-white/60 mt-0.5">
                  Official India & global chart playlists
                </p>
              </div>
              <div
                className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1"
                style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
              >
                {discovery.charts.map((card) => (
                  <SquareBrowseCard
                    key={card.id}
                    card={card}
                    onOpen={setOpenCard}
                    isVinylStyle={isVinylStyle}
                  />
                ))}
              </div>
            </section>
          )}

          {/* 2. Made For You & Your Top Mixes */}
          {mixCards.length > 0 && (
            <section aria-labelledby="sec-mixes" className="space-y-2.5">
              <div>
                <h2
                  id="sec-mixes"
                  className={`font-display font-bold tracking-tight text-white leading-tight ${
                    isYtmStyle ? 'text-[19px]' : 'text-[18px]'
                  }`}
                >
                  Made For You & Your Top Mixes
                </h2>
                <p className="text-[11.5px] text-white/60 mt-0.5">
                  {hasPersonalData
                    ? 'Personalized blends updated as you listen'
                    : 'Starter mixes to jump right in'}
                </p>
              </div>
              <div
                className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1"
                style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
              >
                {mixCards.map((card, i) => (
                  <MixBrowseCard
                    key={card.id}
                    card={card}
                    gradient={MIX_GRADIENTS[i % MIX_GRADIENTS.length]}
                    onOpen={setOpenCard}
                  />
                ))}
              </div>
            </section>
          )}

          {/* YouTube Music-Style Shelf 1: Song mixes */}
          {songMixesTracks.length > 0 && (
            <HomeSongPagerShelf
              id="sec-song-mixes"
              title="Song mixes"
              subtitle={
                hasPersonalData
                  ? 'Personalized mix based on your listening'
                  : 'Curated mix to get started'
              }
              tracks={songMixesTracks}
              currentTrackId={currentTrack?.id}
              isPlaying={isPlaying}
              isYtmStyle={isYtmStyle}
              onPlayTrack={(track) => void playTrack(track)}
              onPlayAll={(list) => void playTrack(list[0], list)}
              onMore={openActionSheet}
            />
          )}

          {/* YouTube Music-Style Shelf 2: Trending songs for you */}
          {trendingForYouTracks.length > 0 && (
            <HomeSongPagerShelf
              id="sec-trending-for-you"
              title="Trending songs for you"
              subtitle="Tailored Indian & regional hits"
              tracks={trendingForYouTracks}
              currentTrackId={currentTrack?.id}
              isPlaying={isPlaying}
              isYtmStyle={isYtmStyle}
              onPlayTrack={(track) => void playTrack(track)}
              onPlayAll={(list) => void playTrack(list[0], list)}
              onMore={openActionSheet}
            />
          )}

          {/* YouTube Music-Style Shelf 3: Heard in Shorts */}
          {heardInShortsTracks.length > 0 && (
            <HomeSongPagerShelf
              id="sec-heard-in-shorts"
              title="Heard in Shorts"
              subtitle="Viral tracks trending on Shorts & Reels"
              tracks={heardInShortsTracks}
              currentTrackId={currentTrack?.id}
              isPlaying={isPlaying}
              isYtmStyle={isYtmStyle}
              onPlayTrack={(track) => void playTrack(track)}
              onPlayAll={(list) => void playTrack(list[0], list)}
              onMore={openActionSheet}
            />
          )}

          {/* 3. Your Favourite Artists (Circular Portraits) */}
          {favouriteArtistCards.length > 0 && (
            <section aria-labelledby="sec-artists" className="space-y-2.5">
              <div>
                <h2
                  id="sec-artists"
                  className={`font-display font-bold tracking-tight text-white leading-tight ${
                    isYtmStyle ? 'text-[19px]' : 'text-[18px]'
                  }`}
                >
                  {hasPersonalData ? 'Your Favourite Artists' : 'Top Artists on Charts'}
                </h2>
                <p className="text-[11.5px] text-white/60 mt-0.5">
                  Tap an artist to explore top songs & releases
                </p>
              </div>
              <div
                className="flex gap-3.5 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1"
                style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
              >
                {favouriteArtistCards.map((card) => (
                  <CircularArtistCard key={card.id} card={card} onOpen={setOpenCard} />
                ))}
              </div>
            </section>
          )}

          {/* 4. Recommended Stations */}
          {stationCards.length > 0 && (
            <section aria-labelledby="sec-stations" className="space-y-2.5">
              <div>
                <h2
                  id="sec-stations"
                  className={`font-display font-bold tracking-tight text-white leading-tight ${
                    isYtmStyle ? 'text-[19px]' : 'text-[18px]'
                  }`}
                >
                  Recommended Stations
                </h2>
                <p className="text-[11.5px] text-white/60 mt-0.5">
                  Artist radio mixes ready to play
                </p>
              </div>
              <div
                className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1"
                style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
              >
                {stationCards.map((card) => (
                  <StationBrowseCard key={card.id} card={card} onOpen={setOpenCard} />
                ))}
              </div>
            </section>
          )}

          {discovery && discovery.newReleases.length > 0 && (
            <section aria-labelledby="sec-releases" className="space-y-2.5">
              <div>
                <h2
                  id="sec-releases"
                  className={`font-display font-bold tracking-tight text-white leading-tight ${
                    isYtmStyle ? 'text-[19px]' : 'text-[18px]'
                  }`}
                >
                  Fresh Releases
                </h2>
                <p className="text-[11.5px] text-white/60 mt-0.5">
                  Latest albums & singles
                </p>
              </div>
              <div
                className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1"
                style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
              >
                {discovery.newReleases.map((card) => (
                  <SquareBrowseCard
                    key={card.id}
                    card={card}
                    onOpen={setOpenCard}
                    isVinylStyle={isVinylStyle}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {/* In-Home Detail View (Priority 40 Back Handler) */}
      <HomeCollectionView
        card={openCard}
        onClose={() => setOpenCard(null)}
        onOpenCard={(next) => setOpenCard(next)}
      />

      <WrappedModal isOpen={wrappedOpen} onClose={() => setWrappedOpen(false)} />
      <AiDjModal
        isOpen={aiDjOpen}
        onClose={() => setAiDjOpen(false)}
        onGoToSettings={onGoToSettings}
      />
    </div>
  );
}
