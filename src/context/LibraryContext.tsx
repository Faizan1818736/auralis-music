import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { AppSettings, Playlist, Track } from '../types/music';
import {
  deleteDownload,
  deleteLocalTrack,
  downloadTrackOffline,
  importLocalAudioFile,
  listDownloads,
  listLocalTracks,
  type StoredDownload,
  type StoredLocalTrack,
} from '../services/downloadStore';
import { ensurePlayableTrack } from '../services/musicProvider';
import { fetchSyncedLyrics } from '../services/lyricsApi';
import { generateId, safeStorageGet, safeStorageSet } from '../utils/format';

const LIKED_KEY = 'auralis_liked_songs';
const PLAYLISTS_KEY = 'auralis_playlists';
const RECENTS_KEY = 'auralis_recently_played';
const SEARCHES_KEY = 'auralis_recent_searches';
const SETTINGS_KEY = 'auralis_settings';

export const DEFAULT_SETTINGS: AppSettings = {
  preferredQuality: '320k',
  saavnApiOverride: '',
  pipedInstances: '',
  autoFallback: true,
};

interface LibraryContextValue {
  likedSongs: Track[];
  isLiked: (trackId: string) => boolean;
  toggleLike: (track: Track) => void;
  playlists: Playlist[];
  createPlaylist: (name: string, description?: string) => Playlist;
  renamePlaylist: (id: string, name: string) => void;
  deletePlaylist: (id: string) => void;
  addTrackToPlaylist: (playlistId: string, track: Track) => void;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  recentlyPlayed: Track[];
  recordRecentPlay: (track: Track) => void;
  recentSearches: string[];
  addRecentSearch: (query: string) => void;
  removeRecentSearch: (query: string) => void;
  clearRecentSearches: () => void;
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => void;
  toast: string | null;
  showToast: (message: string) => void;
  // Offline downloads
  downloads: StoredDownload[];
  downloadingIds: Set<string>;
  isDownloaded: (trackId: string) => boolean;
  downloadTrack: (track: Track) => Promise<void>;
  removeDownload: (trackId: string) => Promise<void>;
  totalDownloadBytes: number;
  // Local device music
  localTracks: StoredLocalTrack[];
  importLocalFiles: (files: FileList | File[]) => Promise<void>;
  removeLocalTrack: (trackId: string) => Promise<void>;
  // Action sheets
  actionSheetTrack: Track | null;
  openActionSheet: (track: Track) => void;
  closeActionSheet: () => void;
  playlistPickerTrack: Track | null;
  openPlaylistPicker: (track: Track) => void;
  closePlaylistPicker: () => void;
}

const LibraryContext = createContext<LibraryContextValue | null>(null);

export function LibraryProvider({ children }: { children: ReactNode }) {
  const [likedSongs, setLikedSongs] = useState<Track[]>(() => safeStorageGet<Track[]>(LIKED_KEY, []));
  const [playlists, setPlaylists] = useState<Playlist[]>(() => safeStorageGet<Playlist[]>(PLAYLISTS_KEY, []));
  const [recentlyPlayed, setRecentlyPlayed] = useState<Track[]>(() => safeStorageGet<Track[]>(RECENTS_KEY, []));
  const [recentSearches, setRecentSearches] = useState<string[]>(() =>
    safeStorageGet<string[]>(SEARCHES_KEY, ['Arijit Singh', 'Blinding Lights', 'Darshan Raval', 'Lo-fi Chill']),
  );
  const [settings, setSettings] = useState<AppSettings>(() => {
    const stored = safeStorageGet<Partial<AppSettings>>(SETTINGS_KEY, {});
    let saavnOverride = stored.saavnApiOverride || '';
    try {
      const direct = localStorage.getItem('saavn_api_url');
      if (direct !== null) saavnOverride = direct;
    } catch {
      // ignore
    }
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      saavnApiOverride: saavnOverride,
    };
  });

  const [downloads, setDownloads] = useState<StoredDownload[]>([]);
  const [downloadingIds, setDownloadingIds] = useState<Set<string>>(new Set());
  const [localTracks, setLocalTracks] = useState<StoredLocalTrack[]>([]);

  const [toast, setToast] = useState<string | null>(null);
  const [actionSheetTrack, setActionSheetTrack] = useState<Track | null>(null);
  const [playlistPickerTrack, setPlaylistPickerTrack] = useState<Track | null>(null);

  useEffect(() => safeStorageSet(LIKED_KEY, likedSongs), [likedSongs]);
  useEffect(() => safeStorageSet(PLAYLISTS_KEY, playlists), [playlists]);
  useEffect(() => safeStorageSet(RECENTS_KEY, recentlyPlayed), [recentlyPlayed]);
  useEffect(() => safeStorageSet(SEARCHES_KEY, recentSearches), [recentSearches]);
  useEffect(() => {
    safeStorageSet(SETTINGS_KEY, settings);
    try {
      if (settings.saavnApiOverride.trim()) {
        localStorage.setItem('saavn_api_url', settings.saavnApiOverride.trim());
      } else {
        localStorage.removeItem('saavn_api_url');
      }
    } catch {
      // ignore
    }
  }, [settings]);

  // Hydrate offline downloads and imported local music from IndexedDB
  useEffect(() => {
    listDownloads().then(setDownloads);
    listLocalTracks().then(setLocalTracks);
  }, []);

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2800);
    return () => window.clearTimeout(t);
  }, [toast]);

  const likedIds = useMemo(() => new Set(likedSongs.map((t) => t.id)), [likedSongs]);
  const downloadedIds = useMemo(() => new Set(downloads.map((d) => d.trackId)), [downloads]);
  const totalDownloadBytes = useMemo(
    () => downloads.reduce((sum, item) => sum + (item.blob?.size || 0), 0),
    [downloads],
  );

  const isLiked = useCallback((trackId: string) => likedIds.has(trackId), [likedIds]);
  const isDownloaded = useCallback((trackId: string) => downloadedIds.has(trackId), [downloadedIds]);

  const toggleLike = useCallback(
    (track: Track) => {
      setLikedSongs((prev) => {
        const exists = prev.some((t) => t.id === track.id);
        if (exists) {
          showToast('Removed from Liked Songs');
          return prev.filter((t) => t.id !== track.id);
        }
        showToast('Added to Liked Songs');
        return [track, ...prev];
      });
    },
    [showToast],
  );

  const downloadTrack = useCallback(
    async (track: Track) => {
      if (track.source === 'local') {
        showToast('Already stored locally on device');
        return;
      }
      if (downloadedIds.has(track.id)) {
        showToast('Already downloaded for offline play');
        return;
      }
      setDownloadingIds((prev) => {
        const next = new Set(prev);
        next.add(track.id);
        return next;
      });
      showToast(`Downloading "${track.title}"…`);
      try {
        const playable = await ensurePlayableTrack(track, settings);
        if (!playable.streamUrl) {
          throw new Error('Could not resolve audio stream for download');
        }
        // Best-effort offline lyrics bundle
        let lyricsData;
        try {
          lyricsData = await fetchSyncedLyrics(track);
        } catch {
          lyricsData = undefined;
        }
        const saved = await downloadTrackOffline(playable, playable.streamUrl, lyricsData);
        setDownloads((prev) => [saved, ...prev.filter((d) => d.trackId !== saved.trackId)]);
        showToast(`Saved "${track.title}" offline`);
      } catch (err) {
        showToast(`Download failed: ${err instanceof Error ? err.message : 'network error'}`);
      } finally {
        setDownloadingIds((prev) => {
          const next = new Set(prev);
          next.delete(track.id);
          return next;
        });
      }
    },
    [downloadedIds, settings, showToast],
  );

  const removeDownload = useCallback(
    async (trackId: string) => {
      await deleteDownload(trackId);
      setDownloads((prev) => prev.filter((d) => d.trackId !== trackId));
      showToast('Removed offline download');
    },
    [showToast],
  );

  const importLocalFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      let imported = 0;
      const added: StoredLocalTrack[] = [];
      for (const file of list) {
        try {
          const saved = await importLocalAudioFile(file);
          added.push(saved);
          imported += 1;
        } catch {
          // continue importing remaining files
        }
      }
      if (added.length > 0) {
        setLocalTracks((prev) => [...added, ...prev]);
        showToast(`Imported ${imported} local ${imported === 1 ? 'song' : 'songs'}`);
      } else {
        showToast('Could not import selected audio files');
      }
    },
    [showToast],
  );

  const removeLocalTrack = useCallback(
    async (trackId: string) => {
      await deleteLocalTrack(trackId);
      setLocalTracks((prev) => prev.filter((t) => t.trackId !== trackId));
      showToast('Removed local track');
    },
    [showToast],
  );

  const createPlaylist = useCallback(
    (name: string, description?: string): Playlist => {
      const now = Date.now();
      const playlist: Playlist = {
        id: generateId('pl'),
        name: name.trim() || 'New Playlist',
        description: description?.trim() || undefined,
        tracks: [],
        createdAt: now,
        updatedAt: now,
      };
      setPlaylists((prev) => [playlist, ...prev]);
      showToast(`Created "${playlist.name}"`);
      return playlist;
    },
    [showToast],
  );

  const renamePlaylist = useCallback(
    (id: string, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      setPlaylists((prev) =>
        prev.map((p) => (p.id === id ? { ...p, name: trimmed, updatedAt: Date.now() } : p)),
      );
      showToast('Playlist renamed');
    },
    [showToast],
  );

  const deletePlaylist = useCallback(
    (id: string) => {
      setPlaylists((prev) => prev.filter((p) => p.id !== id));
      showToast('Playlist deleted');
    },
    [showToast],
  );

  const addTrackToPlaylist = useCallback(
    (playlistId: string, track: Track) => {
      setPlaylists((prev) =>
        prev.map((p) => {
          if (p.id !== playlistId) return p;
          if (p.tracks.some((t) => t.id === track.id)) {
            showToast(`Already in "${p.name}"`);
            return p;
          }
          showToast(`Added to "${p.name}"`);
          return {
            ...p,
            tracks: [...p.tracks, track],
            updatedAt: Date.now(),
          };
        }),
      );
    },
    [showToast],
  );

  const removeTrackFromPlaylist = useCallback(
    (playlistId: string, trackId: string) => {
      setPlaylists((prev) =>
        prev.map((p) =>
          p.id === playlistId
            ? { ...p, tracks: p.tracks.filter((t) => t.id !== trackId), updatedAt: Date.now() }
            : p,
        ),
      );
      showToast('Removed from playlist');
    },
    [showToast],
  );

  const recordRecentPlay = useCallback((track: Track) => {
    setRecentlyPlayed((prev) => {
      const filtered = prev.filter((t) => t.id !== track.id);
      return [track, ...filtered].slice(0, 20);
    });
  }, []);

  const addRecentSearch = useCallback((query: string) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    setRecentSearches((prev) =>
      [trimmed, ...prev.filter((q) => q.toLowerCase() !== trimmed.toLowerCase())].slice(0, 8),
    );
  }, []);

  const removeRecentSearch = useCallback((query: string) => {
    setRecentSearches((prev) => prev.filter((q) => q !== query));
  }, []);

  const clearRecentSearches = useCallback(() => {
    setRecentSearches([]);
  }, []);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const openActionSheet = useCallback((track: Track) => setActionSheetTrack(track), []);
  const closeActionSheet = useCallback(() => setActionSheetTrack(null), []);
  const openPlaylistPicker = useCallback((track: Track) => setPlaylistPickerTrack(track), []);
  const closePlaylistPicker = useCallback(() => setPlaylistPickerTrack(null), []);

  const value = useMemo(
    () => ({
      likedSongs,
      isLiked,
      toggleLike,
      playlists,
      createPlaylist,
      renamePlaylist,
      deletePlaylist,
      addTrackToPlaylist,
      removeTrackFromPlaylist,
      recentlyPlayed,
      recordRecentPlay,
      recentSearches,
      addRecentSearch,
      removeRecentSearch,
      clearRecentSearches,
      settings,
      updateSettings,
      toast,
      showToast,
      downloads,
      downloadingIds,
      isDownloaded,
      downloadTrack,
      removeDownload,
      totalDownloadBytes,
      localTracks,
      importLocalFiles,
      removeLocalTrack,
      actionSheetTrack,
      openActionSheet,
      closeActionSheet,
      playlistPickerTrack,
      openPlaylistPicker,
      closePlaylistPicker,
    }),
    [
      likedSongs,
      isLiked,
      toggleLike,
      playlists,
      createPlaylist,
      renamePlaylist,
      deletePlaylist,
      addTrackToPlaylist,
      removeTrackFromPlaylist,
      recentlyPlayed,
      recordRecentPlay,
      recentSearches,
      addRecentSearch,
      removeRecentSearch,
      clearRecentSearches,
      settings,
      updateSettings,
      toast,
      showToast,
      downloads,
      downloadingIds,
      isDownloaded,
      downloadTrack,
      removeDownload,
      totalDownloadBytes,
      localTracks,
      importLocalFiles,
      removeLocalTrack,
      actionSheetTrack,
      openActionSheet,
      closeActionSheet,
      playlistPickerTrack,
      openPlaylistPicker,
      closePlaylistPicker,
    ],
  );

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}

export function useLibrary(): LibraryContextValue {
  const ctx = useContext(LibraryContext);
  if (!ctx) throw new Error('useLibrary must be used inside LibraryProvider');
  return ctx;
}
