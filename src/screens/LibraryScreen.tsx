import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  CheckCircle2,
  ChevronLeft,
  Download,
  Flame,
  FolderOpen,
  Heart,
  Link2,
  ListMusic,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shuffle,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { Playlist, Track } from '../types/music';
import { formatBytes } from '../services/downloadStore';
import { LocalAudio } from '../services/nativePlugins';
import { deviceAudioToTrack, setScannedDeviceTracks } from '../utils/localAudioTrack';
import {
  buildMadeForYouMix,
  getCachedMadeForYou,
  getFavoriteArtists,
  getTopTracks,
  type MadeForYouMix,
} from '../services/statsStore';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useBackHandler } from '../utils/backNavigation';
import { scrollActiveViewToTop } from '../utils/scrollToTop';
import { TrackArtwork } from '../components/TrackArtwork';
import { TrackRow } from '../components/TrackRow';
import { WrappedModal } from '../components/WrappedModal';
import { AiOrganizeModal } from '../components/AiOrganizeModal';
import { ImportPlaylistModal } from '../components/ImportPlaylistModal';
import type { BrowseCard } from '../services/ytMusicBrowse';
import {
  fetchYouTubePlaylistTracksDetailed,
  getCachedYouTubeLibrary,
  getYouTubeAuthSnapshot,
  loadMoreYouTubeLikedSongs,
  subscribeYouTubeAuth,
  syncYouTubeLibraryNow,
  type YouTubeLibraryCache,
} from '../services/youtubeAuth';

function parseExpectedTrackCount(subtitle?: string): number | undefined {
  if (!subtitle) return undefined;
  const match = subtitle.match(/(\d[\d,]*)\s*(?:tracks?|songs?|videos?)/i);
  if (!match) return undefined;
  const num = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

type LibraryTab = 'collections' | 'foryou' | 'downloads' | 'local';
type LibraryView =
  | { type: 'root' }
  | { type: 'liked' }
  | { type: 'playlist'; id: string }
  | { type: 'ytPlaylist'; card: BrowseCard };

function formatYtSyncTime(ts?: number | null): string {
  if (!ts) return 'Not synced yet';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Synced just now';
  if (diffSec < 3600) return `Synced ${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `Synced ${Math.floor(diffSec / 3600)}h ago`;
  return `Synced ${new Date(ts).toLocaleDateString()}`;
}

interface LibraryScreenProps {
  onGoToSearch?: () => void;
  onGoToSettings?: () => void;
}

export function LibraryScreen({ onGoToSearch, onGoToSettings }: LibraryScreenProps) {
  const {
    likedSongs,
    playlists,
    downloads,
    removeDownload,
    saveExistingDownloadToPhone,
    totalDownloadBytes,
    localTracks,
    importLocalFiles,
    removeLocalTrack,
    createPlaylist,
    saveTracksAsPlaylist,
    renamePlaylist,
    deletePlaylist,
    removeTrackFromPlaylist,
    statsRevision,
    settings,
    triggerSearchQuery,
    pendingPlaylistId,
    clearPendingPlaylistId,
    pendingLibraryTab,
    clearPendingLibraryTab,
    openActionSheet,
    showToast,
  } = useLibrary();
  const { playTrack, playCollection, currentTrack, isPlaying } = usePlayer();

  const [tab, setTab] = useState<LibraryTab>('collections');
  const [view, setView] = useState<LibraryView>({ type: 'root' });
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingPlaylist, setEditingPlaylist] = useState<Playlist | null>(null);
  const [editName, setEditName] = useState('');
  const [wrappedOpen, setWrappedOpen] = useState(false);
  const [aiOrganizeOpen, setAiOrganizeOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [ytSnap, setYtSnap] = useState(() => getYouTubeAuthSnapshot());
  const [ytCache, setYtCache] = useState<YouTubeLibraryCache | null>(() =>
    getCachedYouTubeLibrary(),
  );
  const [ytRefreshing, setYtRefreshing] = useState(false);
  const [ytLoadingMoreLiked, setYtLoadingMoreLiked] = useState(false);
  const [ytPlaylistTracks, setYtPlaylistTracks] = useState<Track[]>([]);
  const [ytPlaylistLoading, setYtPlaylistLoading] = useState(false);
  const [ytPlaylistDiag, setYtPlaylistDiag] = useState<string | undefined>(undefined);

  const ytConnected = ytSnap.connected;

  useEffect(() => {
    return subscribeYouTubeAuth((snap) => {
      setYtSnap(snap);
      if (snap.connected) {
        setYtCache(getCachedYouTubeLibrary());
      } else {
        setYtCache(null);
        setView((prev) => (prev.type === 'ytPlaylist' ? { type: 'root' } : prev));
        setYtPlaylistTracks([]);
        setYtPlaylistDiag(undefined);
      }
    });
  }, []);

  const refreshYouTubeLibrary = useCallback(
    async (silent = false) => {
      if (!ytConnected || ytRefreshing) return;
      setYtRefreshing(true);
      try {
        const next = await syncYouTubeLibraryNow();
        setYtCache(next);
        if (!silent && next) {
          showToast(
            `Synced ${next.likedTracks.length} liked · ${next.playlists.length} playlists`,
          );
        }
      } finally {
        setYtRefreshing(false);
      }
    },
    [ytConnected, ytRefreshing, showToast],
  );

  // Auto-sync once if connected with an empty cache
  useEffect(() => {
    if (ytConnected && !ytCache && !ytRefreshing) {
      void refreshYouTubeLibrary(true);
    }
  }, [ytConnected, ytCache, ytRefreshing, refreshYouTubeLibrary]);

  const handleLoadMoreYtLiked = async () => {
    if (!ytCache?.likedContinuation || ytLoadingMoreLiked) return;
    setYtLoadingMoreLiked(true);
    try {
      const next = await loadMoreYouTubeLikedSongs();
      if (next) setYtCache(next);
    } finally {
      setYtLoadingMoreLiked(false);
    }
  };

  const handleOpenYtPlaylist = async (card: BrowseCard) => {
    setView({ type: 'ytPlaylist', card });
    setYtPlaylistTracks([]);
    setYtPlaylistDiag(undefined);
    setYtPlaylistLoading(true);
    try {
      const res = await fetchYouTubePlaylistTracksDetailed(card.browseId);
      setYtPlaylistTracks(res.tracks);
      setYtPlaylistDiag(res.diagNote);
    } finally {
      setYtPlaylistLoading(false);
    }
  };

  const activeLikedSongs = ytConnected ? ytCache?.likedTracks || [] : likedSongs;
  const ytPlaylists = ytConnected ? ytCache?.playlists || [] : [];

  useEffect(() => {
    if (!pendingPlaylistId) return;
    setTab('collections');
    setView({ type: 'playlist', id: pendingPlaylistId });
    clearPendingPlaylistId();
  }, [pendingPlaylistId, clearPendingPlaylistId]);

  useEffect(() => {
    if (!pendingLibraryTab) return;
    setTab(pendingLibraryTab);
    setView({ type: 'root' });
    scrollActiveViewToTop('instant');
    clearPendingLibraryTab();
  }, [pendingLibraryTab, clearPendingLibraryTab]);

  // Priority 100 — Create / Rename modals
  useBackHandler(showCreateModal, 100, () => {
    setShowCreateModal(false);
    return true;
  });
  useBackHandler(Boolean(editingPlaylist), 100, () => {
    setEditingPlaylist(null);
    return true;
  });

  // Priority 40 — Opened Liked Songs / Playlist detail view or non-default Library sub-tab
  useBackHandler(view.type !== 'root', 40, () => {
    setView({ type: 'root' });
    return true;
  });
  useBackHandler(view.type === 'root' && tab !== 'collections', 40, () => {
    setTab('collections');
    return true;
  });

  // Re-tapping active Library bottom-nav icon closes detail view & smoothly scrolls to top
  useEffect(() => {
    const onTabReselect = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tab?: string }>).detail;
      if (detail?.tab !== 'library') return;
      setView({ type: 'root' });
      scrollActiveViewToTop('smooth');
    };
    window.addEventListener('auralis:tab-reselect', onTabReselect);
    return () => window.removeEventListener('auralis:tab-reselect', onTabReselect);
  }, []);

  const [madeForYou, setMadeForYou] = useState<MadeForYouMix | null>(() => getCachedMadeForYou());
  const [refreshingMix, setRefreshingMix] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Native Android MediaStore local music state
  const isNative = Capacitor.isNativePlatform();
  const [deviceTracks, setDeviceTracks] = useState<Track[]>([]);
  const [scanningDevice, setScanningDevice] = useState(false);
  const [hasScannedDevice, setHasScannedDevice] = useState(false);
  const [devicePermissionDenied, setDevicePermissionDenied] = useState(false);
  const [showShortClips, setShowShortClips] = useState(false);
  const [localFilter, setLocalFilter] = useState('');

  const scanDeviceMusic = useCallback(
    async (includeShort: boolean, silent = false) => {
      if (!isNative) return;
      setScanningDevice(true);
      try {
        const res = await LocalAudio.scanLocalAudio({ minDurationSec: includeShort ? 0 : 15 });
        setHasScannedDevice(true);
        if (!res.permissionGranted) {
          setDevicePermissionDenied(true);
          setDeviceTracks([]);
          setScannedDeviceTracks([]);
          return;
        }
        setDevicePermissionDenied(false);
        const mapped = (res.tracks || []).map(deviceAudioToTrack);
        setScannedDeviceTracks(mapped);
        setDeviceTracks(mapped);
        if (!silent) {
          showToast(
            mapped.length > 0
              ? `Found ${mapped.length} song${mapped.length === 1 ? '' : 's'} on phone`
              : 'No audio files found on phone',
          );
        }
      } catch (err) {
        if (!silent) {
          showToast(
            `Scan failed: ${err instanceof Error ? err.message : 'unavailable'}`,
            { variant: 'error' },
          );
        }
      } finally {
        setScanningDevice(false);
      }
    },
    [isNative, showToast],
  );

  // Auto-load phone music silently when opening Local tab if permission is already granted
  useEffect(() => {
    if (!isNative || tab !== 'local' || hasScannedDevice || scanningDevice) return;
    let active = true;
    LocalAudio.checkPermission()
      .then((perm) => {
        if (active && perm.granted) {
          void scanDeviceMusic(showShortClips, true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isNative, tab, hasScannedDevice, scanningDevice, showShortClips, scanDeviceMusic]);

  const filteredDeviceTracks = useMemo(() => {
    const q = localFilter.trim().toLowerCase();
    if (!q) return deviceTracks;
    return deviceTracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        (t.album || '').toLowerCase().includes(q) ||
        (t.sourceDetail || '').toLowerCase().includes(q),
    );
  }, [deviceTracks, localFilter]);

  const topStats = useMemo(() => getTopTracks(25), [statsRevision]);
  const favoriteArtists = useMemo(() => getFavoriteArtists(6), [statsRevision]);
  const topTracks = useMemo(() => topStats.map((s) => s.track), [topStats]);

  useEffect(() => {
    if (tab !== 'foryou') return;
    if (madeForYou && madeForYou.tracks.length > 0) return;
    setRefreshingMix(true);
    buildMadeForYouMix(settings, { fallbackTracks: likedSongs })
      .then(setMadeForYou)
      .finally(() => setRefreshingMix(false));
  }, [tab]);

  const handleRefreshMix = async () => {
    setRefreshingMix(true);
    try {
      const mix = await buildMadeForYouMix(settings, { forceRefresh: true, fallbackTracks: likedSongs });
      setMadeForYou(mix);
    } finally {
      setRefreshingMix(false);
    }
  };

  const handleShuffleTop = () => {
    if (topTracks.length === 0) return;
    const shuffled = [...topTracks].sort(() => Math.random() - 0.5);
    playTrack(shuffled[0], shuffled);
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    createPlaylist(newName.trim());
    setNewName('');
    setShowCreateModal(false);
  };

  const handleRename = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlaylist || !editName.trim()) return;
    renamePlaylist(editingPlaylist.id, editName.trim());
    setEditingPlaylist(null);
    setEditName('');
  };

  if (view.type === 'liked') {
    return (
      <div className="pt-safe px-4 pb-dock">
        <header className="pt-2 pb-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setView({ type: 'root' })}
            className="ios-glass-tile h-10 w-10 rounded-full flex items-center justify-center text-white"
            aria-label="Back to library"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="font-display text-2xl font-extrabold text-white truncate">
                Liked Songs
              </h1>
              {ytConnected && (
                <span className="shrink-0 rounded-full bg-rose-500/20 border border-rose-400/35 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                  YT
                </span>
              )}
            </div>
            <p className="text-xs text-white/65">
              {activeLikedSongs.length} {activeLikedSongs.length === 1 ? 'track' : 'tracks'}
              {ytConnected ? ` · ${formatYtSyncTime(ytCache?.fetchedAt || ytSnap.lastSyncedAt)}` : ''}
            </p>
          </div>
          {ytConnected && (
            <button
              type="button"
              disabled={ytRefreshing}
              onClick={() => void refreshYouTubeLibrary(false)}
              className="ios-glass-tile h-10 w-10 rounded-full flex items-center justify-center text-white/80 hover:text-white disabled:opacity-50"
              aria-label="Refresh YouTube Music liked songs"
            >
              <RefreshCw className={`w-4 h-4 ${ytRefreshing ? 'animate-spin' : ''}`} />
            </button>
          )}
          {activeLikedSongs.length > 0 && (
            <button
              type="button"
              onClick={() => playTrack(activeLikedSongs[0], activeLikedSongs)}
              className="rounded-full h-11 w-11 flex items-center justify-center bg-accent shadow-lg active:scale-95 transition-transform"
              aria-label="Play liked songs"
            >
              <Play className="w-5 h-5 translate-x-[1px]" fill="currentColor" />
            </button>
          )}
        </header>

        {activeLikedSongs.length === 0 ? (
          <div className="ios-surface rounded-[28px] p-8 text-center mt-6">
            {ytRefreshing ? (
              <Loader2 className="w-8 h-8 mx-auto text-[var(--accent-primary)] animate-spin mb-3" />
            ) : (
              <Heart className="w-10 h-10 mx-auto text-white/30 mb-3" />
            )}
            <p className="font-display text-base font-bold text-white">
              {ytRefreshing ? 'Syncing YouTube Music…' : 'No liked songs yet'}
            </p>
            <p className="text-sm text-white/65 mt-1">
              {ytConnected
                ? 'Like songs on Auralis or YouTube Music and tap refresh.'
                : 'Tap the heart icon on any track to save it here.'}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {activeLikedSongs.map((track) => (
              <TrackRow
                key={track.id}
                track={track}
                isActive={currentTrack?.id === track.id}
                isPlaying={isPlaying}
                onPlay={() => playTrack(track, activeLikedSongs)}
                onMore={() => openActionSheet(track)}
              />
            ))}
            {ytConnected && ytCache?.likedContinuation && (
              <button
                type="button"
                disabled={ytLoadingMoreLiked}
                onClick={() => void handleLoadMoreYtLiked()}
                className="mt-3 w-full rounded-2xl ios-glass-tile py-2.5 text-[12.5px] font-bold text-white/85 flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {ytLoadingMoreLiked && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {ytLoadingMoreLiked ? 'Loading more…' : 'Load more liked songs'}
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  if (view.type === 'ytPlaylist') {
    const { card } = view;
    const expectedCount = parseExpectedTrackCount(card.subtitle);
    const isTruncated =
      !ytPlaylistLoading &&
      typeof expectedCount === 'number' &&
      expectedCount - ytPlaylistTracks.length > 5;
    return (
      <div className="pt-safe px-4 pb-dock">
        <header className="pt-2 pb-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setView({ type: 'root' });
              setYtPlaylistTracks([]);
              setYtPlaylistDiag(undefined);
            }}
            className="ios-glass-tile h-10 w-10 rounded-full flex items-center justify-center text-white"
            aria-label="Back to library"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="font-display text-2xl font-extrabold text-white truncate">
                {card.title}
              </h1>
              <span className="shrink-0 rounded-full bg-rose-500/20 border border-rose-400/35 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                YT
              </span>
            </div>
            <p className="text-xs text-white/65 truncate">
              {ytPlaylistLoading
                ? 'Loading tracks…'
                : `${ytPlaylistTracks.length} ${ytPlaylistTracks.length === 1 ? 'track' : 'tracks'}`}
            </p>
            {isTruncated && (
              <p className="text-[10.5px] text-amber-200/75 truncate mt-0.5">
                {ytPlaylistTracks.length} of {expectedCount} loaded •{' '}
                {ytPlaylistDiag || 'unavailable tracks hidden by YT'}
              </p>
            )}
          </div>
        </header>

        <div className="mb-4 flex items-center gap-2.5">
          <button
            type="button"
            disabled={ytPlaylistTracks.length === 0}
            onClick={() => void playCollection(ytPlaylistTracks, 0, { shuffle: false })}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold bg-accent shadow-lg active:scale-95 transition-transform disabled:opacity-40"
          >
            <Play className="w-4 h-4 translate-x-[0.5px]" fill="currentColor" />
            Play
          </button>
          <button
            type="button"
            disabled={ytPlaylistTracks.length === 0}
            onClick={() => void playCollection(ytPlaylistTracks, 0, { shuffle: true })}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold ios-glass-tile text-white hover:bg-white/15 active:scale-95 transition-transform disabled:opacity-40"
          >
            <Shuffle className="w-4 h-4 text-[var(--accent-primary)]" />
            Shuffle
          </button>
        </div>

        {ytPlaylistLoading ? (
          <div className="ios-surface rounded-[28px] p-8 text-center mt-4">
            <Loader2 className="w-8 h-8 mx-auto text-[var(--accent-primary)] animate-spin mb-3" />
            <p className="text-sm text-white/70">Loading playlist from YouTube Music…</p>
          </div>
        ) : ytPlaylistTracks.length === 0 ? (
          <div className="ios-surface rounded-[28px] p-8 text-center mt-4">
            <ListMusic className="w-10 h-10 mx-auto text-white/30 mb-3" />
            <p className="font-display text-base font-bold text-white">No tracks loaded</p>
            <p className="text-sm text-white/65 mt-1">
              This playlist may be empty or temporarily unavailable.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {ytPlaylistTracks.map((track, idx) => (
              <TrackRow
                key={`${track.id}_${idx}`}
                track={track}
                isActive={currentTrack?.id === track.id}
                isPlaying={isPlaying}
                onPlay={() => playTrack(track, ytPlaylistTracks)}
                onMore={() => openActionSheet(track)}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  if (view.type === 'playlist') {
    const playlist = playlists.find((p) => p.id === view.id);
    if (!playlist) {
      return (
        <div className="pt-safe px-4 pb-dock">
          <button
            type="button"
            onClick={() => setView({ type: 'root' })}
            className="ios-glass-tile rounded-full px-4 py-2 text-sm text-white mt-4"
          >
            Back to Library
          </button>
        </div>
      );
    }

    return (
      <div className="pt-safe px-4 pb-dock">
        <header className="pt-2 pb-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setView({ type: 'root' })}
            className="ios-glass-tile h-10 w-10 rounded-full flex items-center justify-center text-white"
            aria-label="Back to library"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-2xl font-extrabold text-white truncate">
              {playlist.name}
            </h1>
            <p className="text-xs text-white/65">
              {playlist.tracks.length} {playlist.tracks.length === 1 ? 'track' : 'tracks'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setEditingPlaylist(playlist);
              setEditName(playlist.name);
            }}
            aria-label="Rename playlist"
            className="ios-glass-tile h-9 w-9 rounded-full flex items-center justify-center text-white/80 hover:text-white"
          >
            <Pencil className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              deletePlaylist(playlist.id);
              setView({ type: 'root' });
            }}
            aria-label="Delete playlist"
            className="ios-glass-tile h-9 w-9 rounded-full flex items-center justify-center text-rose-300 hover:bg-rose-500/20"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </header>

        <div className="mb-4 flex items-center gap-2.5">
          <button
            type="button"
            disabled={playlist.tracks.length === 0}
            onClick={() => void playCollection(playlist.tracks, 0, { shuffle: false })}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold bg-accent shadow-lg active:scale-95 transition-transform disabled:opacity-40"
          >
            <Play className="w-4 h-4 translate-x-[0.5px]" fill="currentColor" />
            Play
          </button>
          <button
            type="button"
            disabled={playlist.tracks.length === 0}
            onClick={() => void playCollection(playlist.tracks, 0, { shuffle: true })}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold ios-glass-tile text-white hover:bg-white/15 active:scale-95 transition-transform disabled:opacity-40"
          >
            <Shuffle className="w-4 h-4 text-[var(--accent-primary)]" />
            Shuffle
          </button>
        </div>

        {playlist.tracks.length === 0 ? (
          <div className="ios-surface rounded-[28px] p-8 text-center mt-4">
            <ListMusic className="w-10 h-10 mx-auto text-white/30 mb-3" />
            <p className="font-display text-base font-bold text-white">Playlist is empty</p>
            <p className="text-sm text-white/65 mt-1">
              Use the ⋮ menu on any song to add tracks here.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {playlist.tracks.map((track) => (
              <div key={track.id} className="flex items-center gap-1">
                <div className="flex-1 min-w-0">
                  <TrackRow
                    track={track}
                    isActive={currentTrack?.id === track.id}
                    isPlaying={isPlaying}
                    onPlay={() => playTrack(track, playlist.tracks)}
                    onMore={() => openActionSheet(track)}
                  />
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${track.title} from playlist`}
                  onClick={() => removeTrackFromPlaylist(playlist.id, track.id)}
                  className="p-2 rounded-full text-white/40 hover:text-rose-300 hover:bg-rose-500/15 transition-colors shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}

        {editingPlaylist && (
          <div
            className="fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-4 pb-[calc(env(safe-area-inset-bottom)+1.25rem)]"
            onClick={() => setEditingPlaylist(null)}
          >
            <form
              onSubmit={handleRename}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[380px] max-h-[88dvh] overflow-y-auto overscroll-contain ios-glass-strong rounded-[28px] p-5"
            >
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-display text-lg font-bold text-white">Rename Playlist</h2>
                <button
                  type="button"
                  onClick={() => setEditingPlaylist(null)}
                  className="p-1.5 rounded-full bg-white/10 text-white/70"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <input
                type="text"
                autoFocus
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full rounded-2xl bg-white/[0.08] border border-white/15 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[var(--accent-primary)] mb-4"
              />
              <button
                type="submit"
                disabled={!editName.trim()}
                className="w-full rounded-2xl py-2.5 text-sm font-bold bg-accent disabled:opacity-40"
              >
                Save Name
              </button>
            </form>
          </div>
        )}
      </div>
    );
  }

  const downloadTracks = downloads.map((d) => d.track);
  const localTrackList = localTracks.map((l) => l.track);

  return (
    <div className="pt-safe px-4 pb-dock">
      <header className="pt-2 pb-4 flex items-center justify-between">
        <div>
          <h1 className="font-display text-[28px] sm:text-[32px] font-extrabold tracking-tight text-white">
            Your Library
          </h1>
          <p className="text-[13px] text-white/65 mt-0.5">
            Playlists, For You mix, offline & local files
          </p>
        </div>

        {tab === 'collections' && (
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-bold bg-accent shadow-lg active:scale-95 transition-transform"
          >
            <Plus className="w-4 h-4" strokeWidth={2.6} />
            New
          </button>
        )}

        {tab === 'local' && (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12.5px] font-bold bg-accent shadow-lg active:scale-95 transition-transform"
          >
            <Plus className="w-4 h-4" strokeWidth={2.6} />
            Import
          </button>
        )}
      </header>

      {/* Sub-Tabs */}
      <div className="flex items-center gap-2 mb-5 overflow-x-auto no-scrollbar">
        {[
          { id: 'collections' as LibraryTab, label: 'Playlists' },
          { id: 'foryou' as LibraryTab, label: 'For You' },
          { id: 'downloads' as LibraryTab, label: `Downloads (${downloads.length})` },
          { id: 'local' as LibraryTab, label: `Local (${localTracks.length})` },
        ].map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`shrink-0 rounded-full px-4 py-1.5 text-[12.5px] font-semibold transition-colors transition-transform active:scale-95 ${
                active ? 'bg-accent shadow-md' : 'ios-glass-tile text-white/75 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            importLocalFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      {/* TAB 1: Playlists & Liked Songs */}
      {tab === 'collections' && (
        <>
          <button
            type="button"
            onClick={() => setView({ type: 'liked' })}
            className="w-full ios-surface rounded-[26px] p-4 flex items-center gap-4 text-left mb-6 active:scale-[0.985] transition-transform"
            style={{
              background:
                'linear-gradient(125deg, rgba(var(--accent-rgb), 0.26) 0%, rgba(255,255,255,0.03) 72%)',
            }}
          >
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center shrink-0 shadow-xl"
              style={{
                background:
                  'linear-gradient(135deg, var(--accent-primary), rgba(var(--accent-tertiary-rgb), 0.9))',
              }}
            >
              <Heart className="w-8 h-8 text-white" fill="currentColor" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="font-display text-[19px] font-extrabold text-white">Liked Songs</p>
                {ytConnected && (
                  <span className="shrink-0 rounded-full bg-rose-500/20 border border-rose-400/35 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                    YT
                  </span>
                )}
              </div>
              <p className="text-[13px] text-white/65 mt-0.5">
                {activeLikedSongs.length} {activeLikedSongs.length === 1 ? 'song' : 'songs'}
                {ytConnected ? ` · ${formatYtSyncTime(ytCache?.fetchedAt || ytSnap.lastSyncedAt)}` : ' saved'}
              </p>
            </div>
          </button>

          <section>
            <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-[17px] font-bold text-white">
                    Playlists ({ytConnected ? ytPlaylists.length : playlists.length})
                  </h2>
                  {ytConnected && (
                    <span className="shrink-0 rounded-full bg-rose-500/20 border border-rose-400/35 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                      YT
                    </span>
                  )}
                </div>
                {ytConnected && (
                  <p className="text-[11px] text-white/50 mt-0.5">
                    {formatYtSyncTime(ytCache?.fetchedAt || ytSnap.lastSyncedAt)}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {ytConnected && (
                  <button
                    type="button"
                    disabled={ytRefreshing}
                    onClick={() => void refreshYouTubeLibrary(false)}
                    aria-label="Refresh YouTube Music library"
                    className="inline-flex items-center justify-center rounded-full h-8 w-8 ios-glass-tile text-white/80 hover:text-white active:scale-95 transition-transform disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${ytRefreshing ? 'animate-spin' : ''}`} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setImportModalOpen(true)}
                  className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11.5px] font-bold ios-glass-tile text-white hover:bg-white/15 active:scale-95 transition-transform"
                >
                  <Link2 className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                  Import Link
                </button>
                <button
                  type="button"
                  onClick={() => setAiOrganizeOpen(true)}
                  className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11.5px] font-bold ios-glass-tile text-[var(--accent-primary)] hover:text-white active:scale-95 transition-transform"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Organize with AI
                </button>
              </div>
            </div>

            {ytConnected && (
              <div className="mb-5">
                {ytRefreshing && ytPlaylists.length === 0 ? (
                  <div className="ios-surface rounded-[26px] p-6 text-center">
                    <Loader2 className="w-7 h-7 mx-auto text-[var(--accent-primary)] animate-spin mb-2" />
                    <p className="text-sm text-white/70">Syncing playlists from YouTube Music…</p>
                  </div>
                ) : ytPlaylists.length === 0 ? (
                  <div className="ios-surface rounded-[26px] p-6 text-center">
                    <ListMusic className="w-8 h-8 mx-auto text-white/30 mb-2" />
                    <p className="font-display text-sm font-bold text-white">
                      No YouTube Music playlists synced yet
                    </p>
                    <p className="text-xs text-white/60 mt-1 mb-3">
                      Tap Refresh to fetch your YouTube Music playlists.
                    </p>
                    <button
                      type="button"
                      disabled={ytRefreshing}
                      onClick={() => void refreshYouTubeLibrary(false)}
                      className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold bg-accent disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${ytRefreshing ? 'animate-spin' : ''}`} />
                      Sync Now
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {ytPlaylists.map((card) => (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => void handleOpenYtPlaylist(card)}
                        className="w-full ios-glass-tile rounded-[22px] p-3 flex items-center gap-3.5 text-left active:scale-[0.985] transition-transform"
                      >
                        {card.artworkUrl ? (
                          <TrackArtwork
                            src={card.artworkUrl}
                            alt={card.title}
                            className="w-14 h-14 rounded-xl shadow-md shrink-0"
                          />
                        ) : (
                          <div className="w-14 h-14 rounded-xl bg-white/[0.07] border border-white/10 flex items-center justify-center shrink-0">
                            <ListMusic className="w-6 h-6 text-white/50" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <p className="truncate text-[15px] font-bold text-white">{card.title}</p>
                            <span className="shrink-0 rounded-full bg-rose-500/20 border border-rose-400/35 px-1.5 py-0.5 text-[9px] font-bold text-rose-200 leading-none">
                              YT
                            </span>
                          </div>
                          <p className="text-[12.5px] text-white/65 truncate mt-0.5">
                            {card.subtitle || 'YouTube Music playlist'}
                          </p>
                        </div>
                        <span className="p-2 rounded-full text-[var(--accent-primary)] shrink-0">
                          <Play className="w-4 h-4 translate-x-[0.5px]" fill="currentColor" />
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {ytConnected && playlists.length > 0 && (
              <p className="text-[11.5px] font-bold uppercase tracking-wider text-white/50 mb-2.5 px-1">
                Device Playlists ({playlists.length})
              </p>
            )}

            {!ytConnected && playlists.length === 0 ? (
              <div className="ios-surface rounded-[26px] p-7 text-center">
                <ListMusic className="w-9 h-9 mx-auto text-white/30 mb-2.5" />
                <p className="font-display text-base font-bold text-white">
                  Build your first playlist
                </p>
                <p className="text-sm text-white/65 mt-1 mb-4">
                  Organize favorite studio masters and YouTube lo-fi gems.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(true)}
                    className="rounded-full px-5 py-2.5 text-sm font-semibold ios-glass-tile text-white"
                  >
                    Create Playlist
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportModalOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-sm font-bold bg-accent"
                  >
                    <Link2 className="w-4 h-4" />
                    Import Link
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {playlists.map((pl) => {
                  const cover = pl.tracks[0]?.artworkUrl;
                  return (
                    <div
                      key={pl.id}
                      onClick={() => setView({ type: 'playlist', id: pl.id })}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          setView({ type: 'playlist', id: pl.id });
                        }
                      }}
                      className="ios-glass-tile rounded-[22px] p-3 flex items-center gap-3.5 cursor-pointer"
                    >
                      {cover ? (
                        <TrackArtwork
                          src={cover}
                          fallbackSrc={pl.tracks[0]?.originalArtworkUrl}
                          alt={pl.name}
                          className="w-14 h-14 rounded-xl shadow-md"
                        />
                      ) : (
                        <div className="w-14 h-14 rounded-xl bg-white/[0.07] border border-white/10 flex items-center justify-center shrink-0">
                          <ListMusic className="w-6 h-6 text-white/50" />
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px] font-bold text-white">{pl.name}</p>
                        <p className="text-[12.5px] text-white/65 mt-0.5">
                          {pl.tracks.length} {pl.tracks.length === 1 ? 'track' : 'tracks'}
                        </p>
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={pl.tracks.length === 0}
                          aria-label={`Play ${pl.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void playCollection(pl.tracks, 0, { shuffle: false });
                          }}
                          className="p-2 rounded-full text-[var(--accent-primary)] hover:bg-white/10 active:scale-90 transition-transform disabled:opacity-30"
                        >
                          <Play className="w-4 h-4 translate-x-[0.5px]" fill="currentColor" />
                        </button>
                        <button
                          type="button"
                          disabled={pl.tracks.length === 0}
                          aria-label={`Shuffle ${pl.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void playCollection(pl.tracks, 0, { shuffle: true });
                          }}
                          className="p-2 rounded-full text-white/75 hover:text-white hover:bg-white/10 active:scale-90 transition-transform disabled:opacity-30"
                        >
                          <Shuffle className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Rename ${pl.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingPlaylist(pl);
                            setEditName(pl.name);
                          }}
                          className="p-2 rounded-full text-white/50 hover:text-white hover:bg-white/10"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${pl.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            deletePlaylist(pl.id);
                          }}
                          className="p-2 rounded-full text-white/50 hover:text-rose-300 hover:bg-rose-500/15"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* TAB 2: For You / Top Played */}
      {tab === 'foryou' && (
        <div className="space-y-7">
          <button
            type="button"
            onClick={() => setWrappedOpen(true)}
            className="w-full ios-surface rounded-[24px] p-4 flex items-center justify-between gap-3 text-left active:scale-[0.985] transition-transform"
            style={{
              background:
                'linear-gradient(115deg, rgba(var(--accent-rgb), 0.28) 0%, rgba(var(--accent-secondary-rgb), 0.14) 60%, rgba(255,255,255,0.03) 100%)',
            }}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-2xl bg-white/12 flex items-center justify-center text-[var(--accent-primary)] shrink-0">
                <Sparkles className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="font-display text-[16px] font-extrabold text-white leading-tight">
                  Auralis Wrapped
                </p>
                <p className="text-[12px] text-white/65 truncate">
                  Monthly & Yearly stories + shareable card
                </p>
              </div>
            </div>
            <span className="shrink-0 rounded-full bg-white/15 px-3.5 py-1.5 text-[11.5px] font-bold text-white">
              Open
            </span>
          </button>

          {/* Made For You Smart Auto-Playlist */}
          <section className="ios-surface rounded-[26px] p-4 space-y-3.5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--accent-primary)]">
                  <Sparkles className="w-3.5 h-3.5" />
                  Made For You
                </div>
                <h2 className="font-display text-[19px] font-extrabold text-white mt-0.5">
                  Smart Auto Mix
                </h2>
                <p className="text-[12px] text-white/65 mt-0.5">
                  {madeForYou?.seedArtists?.length
                    ? `Inspired by ${madeForYou.seedArtists.slice(0, 3).join(', ')}`
                    : 'Blends your favorites with fresh recommendations'}
                </p>
              </div>
              {refreshingMix && (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-primary)] shrink-0 mt-1" />
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              {madeForYou && madeForYou.tracks.length > 0 && (
                <button
                  type="button"
                  onClick={() => playTrack(madeForYou.tracks[0], madeForYou.tracks)}
                  className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[12.5px] font-bold bg-accent active:scale-95 transition-transform"
                >
                  <Play className="w-3.5 h-3.5" fill="currentColor" />
                  Play Mix
                </button>
              )}
              <button
                type="button"
                disabled={refreshingMix}
                onClick={handleRefreshMix}
                className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12.5px] font-semibold ios-glass-tile text-white disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshingMix ? 'animate-spin' : ''}`} />
                Refresh Mix
              </button>
              {madeForYou && madeForYou.tracks.length > 0 && (
                <button
                  type="button"
                  onClick={() => saveTracksAsPlaylist('Made For You Mix', madeForYou.tracks)}
                  className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12.5px] font-semibold ios-glass-tile text-white"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Save as Playlist
                </button>
              )}
            </div>

            {madeForYou && madeForYou.tracks.length > 0 && (
              <div className="flex flex-col gap-0.5 pt-1">
                {madeForYou.tracks.slice(0, 6).map((track) => (
                  <TrackRow
                    key={track.id}
                    track={track}
                    isActive={currentTrack?.id === track.id}
                    isPlaying={isPlaying}
                    onPlay={() => playTrack(track, madeForYou.tracks)}
                    onMore={() => openActionSheet(track)}
                  />
                ))}
              </div>
            )}
          </section>

          {/* Favorite Artists (Top 6) */}
          {favoriteArtists.length > 0 && (
            <section>
              <h2 className="font-display text-[17px] font-bold text-white mb-3">
                Your Favorite Artists
              </h2>
              <div className="grid grid-cols-2 gap-2.5">
                {favoriteArtists.map((artist) => (
                  <button
                    key={artist.artist}
                    type="button"
                    onClick={() => {
                      triggerSearchQuery(artist.artist);
                      onGoToSearch?.();
                    }}
                    className="ios-glass-tile rounded-2xl p-2.5 flex items-center gap-2.5 text-left"
                  >
                    <TrackArtwork
                      src={artist.artworkUrl}
                      fallbackSrc={artist.originalArtworkUrl}
                      alt={artist.artist}
                      className="w-11 h-11 rounded-full border border-white/15"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-bold text-white">{artist.artist}</p>
                      <p className="text-[11px] text-white/65">
                        {artist.playCount} {artist.playCount === 1 ? 'play' : 'plays'}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Most Played / On Repeat (Top 25) */}
          <section>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-[17px] font-bold text-white flex items-center gap-1.5">
                <Flame className="w-4 h-4 text-[var(--accent-primary)]" />
                Most Played (On Repeat)
              </h2>
              {topTracks.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => playTrack(topTracks[0], topTracks)}
                    className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11.5px] font-bold bg-accent active:scale-95 transition-transform"
                  >
                    <Play className="w-3 h-3" fill="currentColor" />
                    Play All
                  </button>
                  <button
                    type="button"
                    onClick={handleShuffleTop}
                    aria-label="Shuffle most played"
                    className="ios-glass-tile h-8 w-8 rounded-full flex items-center justify-center text-white/80"
                  >
                    <Shuffle className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            {topStats.length === 0 ? (
              <div className="ios-surface rounded-[24px] p-7 text-center">
                <Flame className="w-9 h-9 mx-auto text-white/25 mb-2.5" />
                <p className="font-display text-base font-bold text-white">No listening stats yet</p>
                <p className="text-sm text-white/65 mt-1">
                  Listen to songs for 25+ seconds and your On Repeat chart builds automatically.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {topStats.map((stat, idx) => (
                  <div key={stat.track.id} className="flex items-center gap-1.5">
                    <span className="w-6 text-center text-[12px] font-bold text-white/45 tabular-nums shrink-0">
                      {idx + 1}
                    </span>
                    <div className="flex-1 min-w-0">
                      <TrackRow
                        track={stat.track}
                        isActive={currentTrack?.id === stat.track.id}
                        isPlaying={isPlaying}
                        onPlay={() => playTrack(stat.track, topTracks)}
                        onMore={() => openActionSheet(stat.track)}
                      />
                    </div>
                    <span className="shrink-0 rounded-md bg-white/[0.07] px-2 py-0.5 text-[10.5px] font-bold text-white/70 tabular-nums">
                      {stat.playCount}×
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: Offline Downloads */}
      {tab === 'downloads' && (
        <section className="space-y-4">
          <div className="ios-surface rounded-[22px] p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-emerald-500/20 border border-emerald-400/25 flex items-center justify-center text-emerald-300">
                <Download className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[14px] font-bold text-white">Offline Storage</p>
                <p className="text-[12px] text-white/65">
                  {downloads.length} {downloads.length === 1 ? 'song' : 'songs'} · {formatBytes(totalDownloadBytes)}
                </p>
              </div>
            </div>
            {downloadTracks.length > 0 && (
              <button
                type="button"
                onClick={() => playTrack(downloadTracks[0], downloadTracks)}
                className="rounded-full h-10 w-10 flex items-center justify-center bg-accent shadow-md active:scale-95 transition-transform"
                aria-label="Play offline downloads"
              >
                <Play className="w-4 h-4 translate-x-[1px]" fill="currentColor" />
              </button>
            )}
          </div>

          {downloads.length === 0 ? (
            <div className="ios-surface rounded-[26px] p-8 text-center">
              <Download className="w-10 h-10 mx-auto text-white/25 mb-3" />
              <p className="font-display text-base font-bold text-white">No offline downloads</p>
              <p className="text-sm text-white/65 mt-1">
                Tap Download in Now Playing or the ⋮ track menu to save songs offline and into Music/Auralis.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {downloads.map((item) => (
                <div key={item.trackId} className="rounded-2xl bg-white/[0.03] pr-1">
                  <div className="flex items-center gap-1">
                    <div className="flex-1 min-w-0">
                      <TrackRow
                        track={item.track}
                        isActive={currentTrack?.id === item.trackId}
                        isPlaying={isPlaying}
                        onPlay={() => playTrack(item.track, downloadTracks)}
                        onMore={() => openActionSheet(item.track)}
                      />
                    </div>
                    <button
                      type="button"
                      aria-label={`Delete download ${item.track.title}`}
                      onClick={() => removeDownload(item.trackId)}
                      className="p-2 rounded-full text-white/40 hover:text-rose-300 hover:bg-rose-500/15 transition-colors shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="flex items-center justify-between px-3 pb-2 -mt-0.5">
                    {item.savedToPhonePath ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-300">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Saved in {item.savedToPhonePath}
                      </span>
                    ) : (
                      <>
                        <span className="text-[11px] text-white/45">In-app offline cache only</span>
                        <button
                          type="button"
                          onClick={() => saveExistingDownloadToPhone(item.trackId)}
                          className="rounded-full bg-white/10 hover:bg-white/18 px-2.5 py-1 text-[11px] font-semibold text-white transition-colors"
                        >
                          Save to Phone
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 4: Local Device Music */}
      {tab === 'local' && (
        <section className="space-y-4">
          {/* Primary Action Buttons */}
          <div className={`grid gap-2.5 ${isNative ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {isNative && (
              <button
                type="button"
                disabled={scanningDevice}
                onClick={() => void scanDeviceMusic(showShortClips, false)}
                className="ios-surface rounded-[22px] p-3.5 flex items-center justify-center gap-2 text-[13px] font-bold text-white hover:bg-white/10 active:scale-[0.985] transition-transform disabled:opacity-60"
              >
                {scanningDevice ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-primary)]" />
                ) : (
                  <Smartphone className="w-4 h-4 text-[var(--accent-primary)]" />
                )}
                {scanningDevice ? 'Scanning…' : 'Scan Device Music'}
              </button>
            )}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="ios-surface rounded-[22px] p-3.5 flex items-center justify-center gap-2 text-[13px] font-bold text-white hover:bg-white/10 active:scale-[0.985] transition-transform"
            >
              <FolderOpen className="w-4 h-4 text-[var(--accent-primary)]" />
              Pick Audio Files
            </button>
          </div>

          {/* Native Android MediaStore Device Songs */}
          {isNative && (
            <div className="space-y-3">
              {devicePermissionDenied && (
                <div className="ios-surface rounded-[24px] p-5 text-center space-y-3 border border-amber-400/20">
                  <p className="font-display text-[15px] font-bold text-white">
                    Audio access needed
                  </p>
                  <p className="text-xs text-white/65">
                    Allow music & audio permission so Auralis can list songs stored on your phone.
                  </p>
                  <div className="flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void scanDeviceMusic(showShortClips, false)}
                      className="rounded-full px-4 py-2 text-xs font-bold bg-accent active:scale-95 transition-transform"
                    >
                      Allow & Scan
                    </button>
                    <button
                      type="button"
                      onClick={() => void LocalAudio.openAppSettings().catch(() => {})}
                      className="rounded-full px-4 py-2 text-xs font-semibold ios-glass-tile text-white active:scale-95 transition-transform"
                    >
                      Open Settings
                    </button>
                  </div>
                </div>
              )}

              {(hasScannedDevice || deviceTracks.length > 0) && !devicePermissionDenied && (
                <>
                  {/* Controls Row: Filter, Count, Short-clip Toggle, Play All & Shuffle */}
                  <div className="ios-surface rounded-[22px] p-3 space-y-2.5">
                    <div className="flex items-center gap-2 rounded-xl bg-white/[0.06] border border-white/10 px-3 py-1.5">
                      <Search className="w-4 h-4 text-white/50 shrink-0" />
                      <input
                        type="search"
                        value={localFilter}
                        onChange={(e) => setLocalFilter(e.target.value)}
                        placeholder="Filter by title, artist, or folder…"
                        className="w-full bg-transparent text-[13.5px] text-white placeholder:text-white/40 focus:outline-none [&::-webkit-search-cancel-button]:hidden"
                      />
                      {localFilter && (
                        <button
                          type="button"
                          onClick={() => setLocalFilter('')}
                          aria-label="Clear filter"
                          className="p-0.5 text-white/55 hover:text-white"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[12px] font-medium text-white/65 px-1">
                        {filteredDeviceTracks.length} song{filteredDeviceTracks.length === 1 ? '' : 's'} on phone
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const next = !showShortClips;
                          setShowShortClips(next);
                          void scanDeviceMusic(next, true);
                        }}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-semibold border transition-colors ${
                          showShortClips
                            ? 'bg-[rgba(var(--accent-rgb),0.2)] border-[var(--accent-primary)]/45 text-[var(--accent-primary)]'
                            : 'bg-white/[0.05] border-white/12 text-white/65'
                        }`}
                      >
                        {showShortClips ? 'Showing short clips' : 'Hide clips <15s'}
                      </button>
                    </div>

                    {filteredDeviceTracks.length > 0 && (
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => playTrack(filteredDeviceTracks[0], filteredDeviceTracks)}
                          className="inline-flex items-center justify-center gap-1.5 rounded-full py-2 text-[12.5px] font-bold bg-accent active:scale-95 transition-transform"
                        >
                          <Play className="w-3.5 h-3.5" fill="currentColor" />
                          Play All
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const shuffled = [...filteredDeviceTracks].sort(() => Math.random() - 0.5);
                            playTrack(shuffled[0], shuffled);
                          }}
                          className="inline-flex items-center justify-center gap-1.5 rounded-full py-2 text-[12.5px] font-semibold ios-glass-tile text-white active:scale-95 transition-transform"
                        >
                          <Shuffle className="w-3.5 h-3.5" />
                          Shuffle
                        </button>
                      </div>
                    )}
                  </div>

                  {filteredDeviceTracks.length === 0 ? (
                    <div className="ios-surface rounded-[24px] p-6 text-center">
                      <p className="font-display text-[15px] font-bold text-white">
                        {localFilter.trim() ? 'No matching songs' : 'No audio files found'}
                      </p>
                      <p className="text-xs text-white/60 mt-1">
                        {localFilter.trim()
                          ? 'Try a different title, artist, or folder name.'
                          : 'Add MP3/M4A/FLAC files to your phone or toggle short clips above.'}
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      {filteredDeviceTracks.map((track) => {
                        const displayTrack: Track = track.sourceDetail
                          ? { ...track, artist: `${track.artist} • ${track.sourceDetail}` }
                          : track;
                        return (
                          <TrackRow
                            key={track.id}
                            track={displayTrack}
                            isActive={currentTrack?.id === track.id}
                            isPlaying={isPlaying}
                            onPlay={() => playTrack(track, filteredDeviceTracks)}
                            onMore={() => openActionSheet(track)}
                          />
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Manually Imported / Picked Files (SD cards / custom folders / Web fallback) */}
          {localTracks.length > 0 && (
            <div className="space-y-1.5 pt-2">
              <p className="text-[12px] font-bold uppercase tracking-wider text-white/50 px-2">
                Imported Files ({localTracks.length})
              </p>
              <div className="flex flex-col gap-0.5">
                {localTracks.map((item) => (
                  <div key={item.trackId} className="flex items-center gap-1">
                    <div className="flex-1 min-w-0">
                      <TrackRow
                        track={item.track}
                        isActive={currentTrack?.id === item.trackId}
                        isPlaying={isPlaying}
                        onPlay={() => playTrack(item.track, localTrackList)}
                        onMore={() => openActionSheet(item.track)}
                      />
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove local track ${item.track.title}`}
                      onClick={() => removeLocalTrack(item.trackId)}
                      className="p-2 rounded-full text-white/40 hover:text-rose-300 hover:bg-rose-500/15 transition-colors shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {!isNative && localTracks.length === 0 && (
            <div className="ios-surface rounded-[26px] p-8 text-center">
              <FolderOpen className="w-10 h-10 mx-auto text-white/25 mb-3" />
              <p className="font-display text-base font-bold text-white">No local files imported</p>
              <p className="text-sm text-white/65 mt-1">
                Pick MP3, M4A, or FLAC files stored on your device to play them right inside Auralis.
              </p>
            </div>
          )}

          {isNative && !hasScannedDevice && !devicePermissionDenied && localTracks.length === 0 && (
            <div className="ios-surface rounded-[26px] p-7 text-center">
              <Smartphone className="w-10 h-10 mx-auto text-white/25 mb-3" />
              <p className="font-display text-base font-bold text-white">Play music on your phone</p>
              <p className="text-sm text-white/65 mt-1">
                Tap <strong>Scan Device Music</strong> to load offline MP3, M4A, FLAC & WhatsApp audio files, or open any song directly with Auralis.
              </p>
            </div>
          )}
        </section>
      )}

      {/* Create Playlist Modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-4 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] animate-fade-in"
          onClick={() => setShowCreateModal(false)}
        >
          <form
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[380px] max-h-[88dvh] overflow-y-auto overscroll-contain ios-glass-strong rounded-[28px] p-5"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-lg font-bold text-white">New Playlist</h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 rounded-full bg-white/10 text-white/70"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Midnight Drives, Gym Heat…"
              className="w-full rounded-2xl bg-white/[0.08] border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder:text-white/40 focus:outline-none focus:border-[var(--accent-primary)] mb-4"
            />
            <button
              type="submit"
              disabled={!newName.trim()}
              className="w-full rounded-2xl py-2.5 text-sm font-bold bg-accent disabled:opacity-40 active:scale-[0.98] transition-transform"
            >
              Create Playlist
            </button>
          </form>
        </div>
      )}

      {/* Rename Modal */}
      {editingPlaylist && (
        <div
          className="fixed inset-0 z-[130] flex items-center justify-center bg-black/70 p-4 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] animate-fade-in"
          onClick={() => setEditingPlaylist(null)}
        >
          <form
            onSubmit={handleRename}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[380px] max-h-[88dvh] overflow-y-auto overscroll-contain ios-glass-strong rounded-[28px] p-5"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-lg font-bold text-white">Rename Playlist</h2>
              <button
                type="button"
                onClick={() => setEditingPlaylist(null)}
                className="p-1.5 rounded-full bg-white/10 text-white/70"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              autoFocus
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full rounded-2xl bg-white/[0.08] border border-white/15 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[var(--accent-primary)] mb-4"
            />
            <button
              type="submit"
              disabled={!editName.trim()}
              className="w-full rounded-2xl py-2.5 text-sm font-bold bg-accent disabled:opacity-40"
            >
              Save Name
            </button>
          </form>
        </div>
      )}
      <WrappedModal isOpen={wrappedOpen} onClose={() => setWrappedOpen(false)} />
      <AiOrganizeModal
        isOpen={aiOrganizeOpen}
        onClose={() => setAiOrganizeOpen(false)}
        onGoToSettings={onGoToSettings}
      />
      <ImportPlaylistModal
        isOpen={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImported={(playlistId) => setView({ type: 'playlist', id: playlistId })}
      />
    </div>
  );
}
