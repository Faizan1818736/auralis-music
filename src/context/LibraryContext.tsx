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
import type { AppSettings, Playlist, SourceMode, Track } from '../types/music';
import {
  deleteDownload,
  deleteLocalTrack,
  downloadTrackOffline,
  importLocalAudioFile,
  isMediaStoreSupportedMime,
  listDownloads,
  listLocalTracks,
  stripMimeParams,
  tagAndSaveExistingDownload,
  type StoredDownload,
  type StoredLocalTrack,
} from '../services/downloadStore';
import { ensurePlayableTrack } from '../services/musicProvider';
import { fetchSyncedLyrics } from '../services/lyricsApi';
import type { ArtistProfileTarget } from '../services/artistProfileService';
import type { User } from 'firebase/auth';
import { subscribeAuthState } from '../services/authService';
import {
  CLOUD_SYNC_EVENT,
  getCloudSyncStatus,
  scheduleCloudPush,
  setCloudSyncUser,
  subscribeCloudSync,
  type CloudSyncStatus,
} from '../services/cloudSyncService';
import { clearListeningStats, recordTrackSignal } from '../services/statsStore';
import { clearHomeFeedCache } from '../services/musicProvider';
import { syncLikeToYouTube } from '../services/youtubeAuth';
import { generateId, safeStorageGet, safeStorageSet } from '../utils/format';
import { setHapticsEnabledCache, triggerHaptic } from '../utils/haptics';

const LIKED_KEY = 'auralis_liked_songs';
const PINNED_KEY = 'auralis_pinned_tracks';
const PINNED_SPEED_DIAL_KEY = 'auralis_pinned_speed_dial';
const PLAYLISTS_KEY = 'auralis_playlists';
const RECENTS_KEY = 'auralis_recently_played';
const SEARCHES_KEY = 'auralis_recent_searches';
const SETTINGS_KEY = 'auralis_settings';
const SOURCE_MODE_KEY = 'auralis_source_mode';
const AUTOFALLBACK_MIGRATION_KEY = 'auralis_autofallback_v2_migrated';

export const DEFAULT_SETTINGS: AppSettings = {
  sourceMode: 'both',
  preferredQuality: '320k',
  saavnApiOverride: '',
  pipedInstances: '',
  autoFallback: false,
  saveToPhoneStorage: true,
  reduceBlur: false,
  preferredRefreshHz: 0,
  hapticsEnabled: true,
  normalizeVolume: true,
  volumeLevel: 'normal',
  audioOffloadEnabled: true,
};

export interface ToastPayload {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
  variant?: 'default' | 'error' | 'offline';
  dismissable?: boolean;
}

export type LibraryTabTarget = 'collections' | 'foryou' | 'downloads' | 'local';

interface LibraryContextValue {
  likedSongs: Track[];
  isLiked: (trackId: string) => boolean;
  toggleLike: (track: Track) => void;
  pinnedTracks: Track[];
  isPinned: (trackId: string) => boolean;
  togglePin: (track: Track) => void;
  playlists: Playlist[];
  createPlaylist: (name: string, description?: string) => Playlist;
  saveTracksAsPlaylist: (name: string, tracks: Track[]) => Playlist;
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
  clearAllHistory: () => void;
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => void;
  toast: string | null;
  toastPayload: ToastPayload | null;
  showToast: (
    message: string,
    options?: {
      actionLabel?: string;
      onAction?: () => void;
      durationMs?: number;
      variant?: 'default' | 'error' | 'offline';
      dismissable?: boolean;
    },
  ) => void;
  clearToast: () => void;
  clearOfflineToast: () => void;
  // Listening stats live revision signal
  statsRevision: number;
  notifyStatsChanged: () => void;
  // Quick artist jump to Search
  pendingSearchQuery: string | null;
  triggerSearchQuery: (query: string) => void;
  clearPendingSearchQuery: () => void;
  // Quick playlist / tab jump to Library
  pendingPlaylistId: string | null;
  triggerOpenPlaylist: (playlistId: string) => void;
  clearPendingPlaylistId: () => void;
  pendingLibraryTab: LibraryTabTarget | null;
  triggerOpenLibraryTab: (tab: LibraryTabTarget) => void;
  clearPendingLibraryTab: () => void;
  // Offline downloads
  downloads: StoredDownload[];
  downloadingIds: Set<string>;
  isDownloaded: (trackId: string) => boolean;
  downloadTrack: (track: Track) => Promise<void>;
  saveExistingDownloadToPhone: (trackId: string) => Promise<void>;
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
  // Equalizer modal
  isEqOpen: boolean;
  openEq: () => void;
  closeEq: () => void;
  // Sleep timer modal
  isSleepTimerOpen: boolean;
  openSleepTimer: () => void;
  closeSleepTimer: () => void;
  // Cloud account & sync
  currentUser: User | null;
  cloudSync: CloudSyncStatus;
  isAccountModalOpen: boolean;
  openAccountModal: () => void;
  closeAccountModal: () => void;
  // Artist profile overlay
  artistProfileTarget: ArtistProfileTarget | null;
  openArtistProfile: (target: ArtistProfileTarget) => void;
  closeArtistProfile: () => void;
}

const LibraryContext = createContext<LibraryContextValue | null>(null);

export function LibraryProvider({ children }: { children: ReactNode }) {
  const [likedSongs, setLikedSongs] = useState<Track[]>(() => safeStorageGet<Track[]>(LIKED_KEY, []));
  const [pinnedTracks, setPinnedTracks] = useState<Track[]>(() => {
    const primary = safeStorageGet<Track[]>(PINNED_KEY, []);
    if (primary.length > 0) return primary;
    return safeStorageGet<Track[]>(PINNED_SPEED_DIAL_KEY, []);
  });
  const [playlists, setPlaylists] = useState<Playlist[]>(() => safeStorageGet<Playlist[]>(PLAYLISTS_KEY, []));
  const [recentlyPlayed, setRecentlyPlayed] = useState<Track[]>(() => safeStorageGet<Track[]>(RECENTS_KEY, []));
  const [recentSearches, setRecentSearches] = useState<string[]>(() =>
    safeStorageGet<string[]>(SEARCHES_KEY, []),
  );
  const [settings, setSettings] = useState<AppSettings>(() => {
    const stored = safeStorageGet<Partial<AppSettings>>(SETTINGS_KEY, {});
    let saavnOverride = stored.saavnApiOverride || '';
    let autoFallback = stored.autoFallback ?? false;
    let sourceMode: SourceMode =
      stored.sourceMode === 'youtube' || stored.sourceMode === 'jiosaavn' || stored.sourceMode === 'both'
        ? stored.sourceMode
        : 'both';
    try {
      const direct = localStorage.getItem('saavn_api_url');
      if (direct !== null) saavnOverride = direct;
      const storedMode = localStorage.getItem(SOURCE_MODE_KEY);
      if (storedMode === 'youtube' || storedMode === 'jiosaavn' || storedMode === 'both') {
        sourceMode = storedMode;
      }
      if (!localStorage.getItem(AUTOFALLBACK_MIGRATION_KEY)) {
        autoFallback = false;
        localStorage.setItem(AUTOFALLBACK_MIGRATION_KEY, '1');
      }
    } catch {
      // ignore
    }
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      sourceMode,
      autoFallback,
      saavnApiOverride: saavnOverride,
    };
  });

  const [downloads, setDownloads] = useState<StoredDownload[]>([]);
  const [downloadingIds, setDownloadingIds] = useState<Set<string>>(new Set());
  const [localTracks, setLocalTracks] = useState<StoredLocalTrack[]>([]);
  const [statsRevision, setStatsRevision] = useState(0);
  const [pendingSearchQuery, setPendingSearchQuery] = useState<string | null>(null);
  const [pendingPlaylistId, setPendingPlaylistId] = useState<string | null>(null);
  const [pendingLibraryTab, setPendingLibraryTab] = useState<LibraryTabTarget | null>(null);

  const [toastPayload, setToastPayload] = useState<ToastPayload | null>(null);
  const [actionSheetTrack, setActionSheetTrack] = useState<Track | null>(null);
  const [playlistPickerTrack, setPlaylistPickerTrack] = useState<Track | null>(null);
  const [isEqOpen, setIsEqOpen] = useState(false);
  const [isSleepTimerOpen, setIsSleepTimerOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [cloudSync, setCloudSync] = useState<CloudSyncStatus>(() => getCloudSyncStatus());
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const [artistProfileTarget, setArtistProfileTarget] = useState<ArtistProfileTarget | null>(null);

  // Subscribe to Firebase Auth & Cloud Sync status once at app root
  useEffect(() => {
    const unsubSync = subscribeCloudSync(setCloudSync);
    const unsubAuth = subscribeAuthState((user) => {
      setCurrentUser(user);
      setCloudSyncUser(user);
    });
    return () => {
      unsubSync();
      unsubAuth();
    };
  }, []);

  // Reload live React state whenever cloud merge or Sign-Out wipe updates localStorage
  useEffect(() => {
    const onCloudSyncApplied = () => {
      setLikedSongs(safeStorageGet<Track[]>(LIKED_KEY, []));
      setPinnedTracks(safeStorageGet<Track[]>(PINNED_KEY, []));
      setPlaylists(safeStorageGet<Playlist[]>(PLAYLISTS_KEY, []));
      setRecentlyPlayed(safeStorageGet<Track[]>(RECENTS_KEY, []));
      setRecentSearches(
        safeStorageGet<string[]>(SEARCHES_KEY, [
          'Arijit Singh',
          'Blinding Lights',
          'Darshan Raval',
          'Lo-fi Chill',
        ]),
      );
      const stored = safeStorageGet<Partial<AppSettings>>(SETTINGS_KEY, {});
      let storedMode: SourceMode =
        stored.sourceMode === 'youtube' ||
        stored.sourceMode === 'jiosaavn' ||
        stored.sourceMode === 'both'
          ? stored.sourceMode
          : 'both';
      try {
        const directMode = localStorage.getItem(SOURCE_MODE_KEY);
        if (directMode === 'youtube' || directMode === 'jiosaavn' || directMode === 'both') {
          storedMode = directMode;
        }
      } catch {
        // ignore
      }
      setSettings((prev) => ({
        ...DEFAULT_SETTINGS,
        ...prev,
        ...stored,
        sourceMode: storedMode,
      }));
      setStatsRevision((n) => n + 1);
    };
    window.addEventListener(CLOUD_SYNC_EVENT, onCloudSyncApplied);
    return () => window.removeEventListener(CLOUD_SYNC_EVENT, onCloudSyncApplied);
  }, []);

  const didHydrateLikedRef = useRef(false);
  const didHydratePinnedRef = useRef(false);
  const didHydratePlaylistsRef = useRef(false);
  const didHydrateRecentsRef = useRef(false);
  const didHydrateSearchesRef = useRef(false);
  const didHydrateSettingsRef = useRef(false);

  useEffect(() => {
    safeStorageSet(LIKED_KEY, likedSongs);
    if (!didHydrateLikedRef.current) {
      didHydrateLikedRef.current = true;
      return;
    }
    scheduleCloudPush();
  }, [likedSongs]);
  useEffect(() => {
    safeStorageSet(PINNED_KEY, pinnedTracks);
    safeStorageSet(PINNED_SPEED_DIAL_KEY, pinnedTracks);
    if (!didHydratePinnedRef.current) {
      didHydratePinnedRef.current = true;
      return;
    }
    scheduleCloudPush();
  }, [pinnedTracks]);
  useEffect(() => {
    safeStorageSet(PLAYLISTS_KEY, playlists);
    if (!didHydratePlaylistsRef.current) {
      didHydratePlaylistsRef.current = true;
      return;
    }
    scheduleCloudPush();
  }, [playlists]);
  useEffect(() => {
    safeStorageSet(RECENTS_KEY, recentlyPlayed);
    if (!didHydrateRecentsRef.current) {
      didHydrateRecentsRef.current = true;
      return;
    }
    scheduleCloudPush();
  }, [recentlyPlayed]);
  useEffect(() => {
    safeStorageSet(SEARCHES_KEY, recentSearches);
    if (!didHydrateSearchesRef.current) {
      didHydrateSearchesRef.current = true;
      return;
    }
    scheduleCloudPush();
  }, [recentSearches]);
  useEffect(() => {
    safeStorageSet(SETTINGS_KEY, settings);
    setHapticsEnabledCache(settings.hapticsEnabled ?? true);
    document.documentElement.setAttribute('data-reduce-blur', settings.reduceBlur ? 'true' : 'false');
    try {
      localStorage.setItem(SOURCE_MODE_KEY, settings.sourceMode);
      if (settings.saavnApiOverride.trim()) {
        localStorage.setItem('saavn_api_url', settings.saavnApiOverride.trim());
      } else {
        localStorage.removeItem('saavn_api_url');
      }
    } catch {
      // ignore
    }
    if (!didHydrateSettingsRef.current) {
      didHydrateSettingsRef.current = true;
      return;
    }
    scheduleCloudPush({ prefsChanged: true });
  }, [settings]);

  useEffect(() => {
    listDownloads().then(setDownloads);
    listLocalTracks().then(setLocalTracks);
  }, []);

  const showToast = useCallback(
    (
      message: string,
      options?: {
        actionLabel?: string;
        onAction?: () => void;
        durationMs?: number;
        variant?: 'default' | 'error' | 'offline';
        dismissable?: boolean;
      },
    ) => {
      setToastPayload({
        message,
        actionLabel: options?.actionLabel,
        onAction: options?.onAction,
        durationMs: options?.durationMs,
        variant: options?.variant,
        dismissable: options?.dismissable,
      });
    },
    [],
  );

  const clearToast = useCallback(() => setToastPayload(null), []);
  const clearOfflineToast = useCallback(
    () => setToastPayload((prev) => (prev?.variant === 'offline' ? null : prev)),
    [],
  );
  const toast = toastPayload?.message ?? null;

  useEffect(() => {
    if (!toastPayload) return;
    const ms = toastPayload.durationMs ?? 3000;
    const t = window.setTimeout(() => setToastPayload(null), ms);
    return () => window.clearTimeout(t);
  }, [toastPayload]);

  const notifyStatsChanged = useCallback(() => setStatsRevision((n) => n + 1), []);
  const triggerSearchQuery = useCallback((query: string) => setPendingSearchQuery(query), []);
  const clearPendingSearchQuery = useCallback(() => setPendingSearchQuery(null), []);
  const triggerOpenPlaylist = useCallback((playlistId: string) => setPendingPlaylistId(playlistId), []);
  const clearPendingPlaylistId = useCallback(() => setPendingPlaylistId(null), []);
  const triggerOpenLibraryTab = useCallback(
    (tab: LibraryTabTarget) => setPendingLibraryTab(tab),
    [],
  );
  const clearPendingLibraryTab = useCallback(() => setPendingLibraryTab(null), []);

  const likedIds = useMemo(() => new Set(likedSongs.map((t) => t.id)), [likedSongs]);
  const pinnedIds = useMemo(() => new Set(pinnedTracks.map((t) => t.id)), [pinnedTracks]);
  const downloadedIds = useMemo(() => new Set(downloads.map((d) => d.trackId)), [downloads]);
  const totalDownloadBytes = useMemo(
    () => downloads.reduce((sum, item) => sum + (item.blob?.size || 0), 0),
    [downloads],
  );

  const isLiked = useCallback((trackId: string) => likedIds.has(trackId), [likedIds]);
  const isPinned = useCallback((trackId: string) => pinnedIds.has(trackId), [pinnedIds]);
  const isDownloaded = useCallback((trackId: string) => downloadedIds.has(trackId), [downloadedIds]);

  const toggleLike = useCallback(
    (track: Track) => {
      triggerHaptic('light');
      const nextLiked = !likedIds.has(track.id);
      setLikedSongs((prev) => {
        const exists = prev.some((t) => t.id === track.id);
        recordTrackSignal(track, { liked: !exists });
        if (exists) {
          showToast('Removed from Liked Songs');
          return prev.filter((t) => t.id !== track.id);
        }
        showToast('Added to Liked Songs');
        return [track, ...prev];
      });
      syncLikeToYouTube(track, nextLiked);
    },
    [likedIds, showToast],
  );

  const togglePin = useCallback(
    (track: Track) => {
      triggerHaptic('medium');
      setPinnedTracks((prev) => {
        const exists = prev.some((t) => t.id === track.id);
        if (exists) {
          showToast(`Unpinned "${track.title}"`);
          return prev.filter((t) => t.id !== track.id);
        }
        showToast(`Pinned to Speed Dial`);
        return [track, ...prev].slice(0, 27);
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
        showToast('Already downloaded offline');
        return;
      }
      setDownloadingIds((prev) => {
        const next = new Set(prev);
        next.add(track.id);
        return next;
      });
      showToast(`Downloading "${track.title}"…`);
      try {
        const makeYtRefresher = (sourceTrack: Track) =>
          sourceTrack.source === 'youtube'
            ? async (opts?: {
                skipResolvers?: string[];
                forceRefreshPoToken?: boolean;
                forceRefreshConfig?: boolean;
              }) => {
                const fresh = await ensurePlayableTrack(sourceTrack, settings, {
                  forceFreshYouTube: true,
                  preferContainer: 'mp4',
                  forceRefreshPoToken: opts?.forceRefreshPoToken ?? true,
                  forceRefreshConfig: opts?.forceRefreshConfig ?? true,
                  skipResolvers: opts?.skipResolvers,
                });
                return fresh.streamUrl ? fresh : null;
              }
            : undefined;

        const playable = await ensurePlayableTrack(track, settings, {
          forceFreshYouTube: track.source === 'youtube',
          preferContainer: track.source === 'youtube' ? 'mp4' : 'auto',
        });
        if (!playable.streamUrl) {
          throw new Error(
            track.source === 'youtube'
              ? 'Could not resolve an audio/mp4 (itag 140) stream via WEB_REMIX/WEB'
              : 'Could not resolve audio stream for download',
          );
        }
        let lyricsData;
        try {
          lyricsData = await fetchSyncedLyrics(track);
        } catch {
          lyricsData = undefined;
        }
        const { record, phonePath, phoneError } = await downloadTrackOffline(
          playable,
          playable.streamUrl,
          lyricsData,
          settings.saveToPhoneStorage,
          makeYtRefresher(playable),
        );
        setDownloads((prev) => [record, ...prev.filter((d) => d.trackId !== record.trackId)]);
        if (phonePath) {
          showToast(`Saved to ${phonePath}`);
        } else if (phoneError) {
          showToast(`Saved in-app · Phone save failed: ${phoneError}`);
        } else {
          showToast(`Saved "${track.title}" offline`);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err || 'network error');
        showToast(`Download failed: ${message}`);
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

  const saveExistingDownloadToPhone = useCallback(
    async (trackId: string) => {
      const target = downloads.find((d) => d.trackId === trackId);
      if (!target) return;

      const cleanCachedMime = stripMimeParams(target.mimeType || target.blob?.type);

      // Cached YouTube audio/webm (or any unsupported container) -> re-fetch audio/mp4 (itag 140),
      // update the IndexedDB cache to audio/mp4, and export as .m4a to Music/Auralis.
      if (target.track.source === 'youtube' && !isMediaStoreSupportedMime(cleanCachedMime)) {
        try {
          showToast(`Fetching M4A for "${target.track.title}"…`);
          const makeYtRefresher = (sourceTrack: Track) => async (opts?: {
            skipResolvers?: string[];
            forceRefreshPoToken?: boolean;
            forceRefreshConfig?: boolean;
          }) => {
            const fresh = await ensurePlayableTrack(sourceTrack, settings, {
              forceFreshYouTube: true,
              preferContainer: 'mp4',
              forceRefreshPoToken: opts?.forceRefreshPoToken ?? true,
              forceRefreshConfig: opts?.forceRefreshConfig ?? true,
              skipResolvers: opts?.skipResolvers,
            });
            return fresh.streamUrl ? fresh : null;
          };

          const playable = await ensurePlayableTrack(target.track, settings, {
            forceFreshYouTube: true,
            preferContainer: 'mp4',
          });
          if (!playable.streamUrl) {
            throw new Error(
              'Could not resolve an audio/mp4 (itag 140) stream via WEB_REMIX/WEB',
            );
          }
          const resolvedCleanMime = stripMimeParams(playable.streamMimeType);
          if (resolvedCleanMime && !isMediaStoreSupportedMime(resolvedCleanMime)) {
            throw new Error(
              `YouTube returned ${resolvedCleanMime} (${playable.streamResolver || 'unknown'} · ${playable.streamPoTokenApplied ? 'pot=yes' : 'pot=no'}); Music/Auralis requires audio/mp4`,
            );
          }

          const { record, phonePath, phoneError } = await downloadTrackOffline(
            playable,
            playable.streamUrl,
            target.lyrics,
            true,
            makeYtRefresher(playable),
          );
          setDownloads((prev) => [record, ...prev.filter((d) => d.trackId !== record.trackId)]);
          recordTrackSignal(record.track, { downloaded: true });

          if (phonePath) {
            showToast(`Saved to ${phonePath}`);
          } else {
            showToast(`Phone save failed: ${phoneError || 'Unsupported MIME type'}`);
          }
        } catch (err) {
          showToast(`Phone save failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }

      try {
        showToast(`Saving "${target.track.title}" to Music/Auralis…`);
        const { path, record } = await tagAndSaveExistingDownload(target);
        setDownloads((prev) =>
          prev.map((d) => (d.trackId === trackId ? record : d)),
        );
        showToast(`Saved to ${path}`);
      } catch (err) {
        showToast(`Phone save failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [downloads, settings, showToast],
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

  const saveTracksAsPlaylist = useCallback(
    (name: string, tracks: Track[]): Playlist => {
      const now = Date.now();
      const playlist: Playlist = {
        id: generateId('pl'),
        name: name.trim() || 'Made For You',
        description: 'Saved auto-mix playlist',
        tracks: [...tracks],
        createdAt: now,
        updatedAt: now,
      };
      setPlaylists((prev) => [playlist, ...prev]);
      showToast(`Saved "${playlist.name}" (${tracks.length} tracks)`);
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
          recordTrackSignal(track, { playlistAdded: true });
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
      const { localArtwork: _drop, ...safeTrack } = track;
      const cleanedTrack: Track =
        safeTrack.artworkUrl?.startsWith('data:image/jpeg') && track.originalArtworkUrl
          ? { ...safeTrack, artworkUrl: track.originalArtworkUrl }
          : safeTrack;
      const filtered = prev.filter((t) => t.id !== track.id);
      return [cleanedTrack, ...filtered].slice(0, 20);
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

  const clearAllHistory = useCallback(() => {
    triggerHaptic('medium');
    setRecentSearches([]);
    setRecentlyPlayed([]);
    setPinnedTracks([]);
    try {
      localStorage.removeItem(SEARCHES_KEY);
      localStorage.removeItem(RECENTS_KEY);
      localStorage.removeItem(PINNED_KEY);
      localStorage.removeItem(PINNED_SPEED_DIAL_KEY);
    } catch {
      // ignore
    }
    clearListeningStats();
    clearHomeFeedCache();
    notifyStatsChanged();
    scheduleCloudPush();
    showToast('Cleared search & listening history');
  }, [notifyStatsChanged, showToast]);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const openActionSheet = useCallback((track: Track) => setActionSheetTrack(track), []);
  const closeActionSheet = useCallback(() => setActionSheetTrack(null), []);
  const openPlaylistPicker = useCallback((track: Track) => setPlaylistPickerTrack(track), []);
  const closePlaylistPicker = useCallback(() => setPlaylistPickerTrack(null), []);
  const openEq = useCallback(() => setIsEqOpen(true), []);
  const closeEq = useCallback(() => setIsEqOpen(false), []);
  const openSleepTimer = useCallback(() => setIsSleepTimerOpen(true), []);
  const closeSleepTimer = useCallback(() => setIsSleepTimerOpen(false), []);
  const openAccountModal = useCallback(() => setIsAccountModalOpen(true), []);
  const closeAccountModal = useCallback(() => setIsAccountModalOpen(false), []);
  const openArtistProfile = useCallback(
    (target: ArtistProfileTarget) => setArtistProfileTarget(target),
    [],
  );
  const closeArtistProfile = useCallback(() => setArtistProfileTarget(null), []);

  const value = useMemo(
    () => ({
      likedSongs,
      isLiked,
      toggleLike,
      pinnedTracks,
      isPinned,
      togglePin,
      playlists,
      createPlaylist,
      saveTracksAsPlaylist,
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
      clearAllHistory,
      settings,
      updateSettings,
      toast,
      toastPayload,
      showToast,
      clearToast,
      clearOfflineToast,
      statsRevision,
      notifyStatsChanged,
      pendingSearchQuery,
      triggerSearchQuery,
      clearPendingSearchQuery,
      pendingPlaylistId,
      triggerOpenPlaylist,
      clearPendingPlaylistId,
      pendingLibraryTab,
      triggerOpenLibraryTab,
      clearPendingLibraryTab,
      downloads,
      downloadingIds,
      isDownloaded,
      downloadTrack,
      saveExistingDownloadToPhone,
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
      isEqOpen,
      openEq,
      closeEq,
      isSleepTimerOpen,
      openSleepTimer,
      closeSleepTimer,
      currentUser,
      cloudSync,
      isAccountModalOpen,
      openAccountModal,
      closeAccountModal,
      artistProfileTarget,
      openArtistProfile,
      closeArtistProfile,
    }),
    [
      likedSongs,
      isLiked,
      toggleLike,
      pinnedTracks,
      isPinned,
      togglePin,
      playlists,
      createPlaylist,
      saveTracksAsPlaylist,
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
      clearAllHistory,
      settings,
      updateSettings,
      toast,
      toastPayload,
      showToast,
      clearToast,
      clearOfflineToast,
      statsRevision,
      notifyStatsChanged,
      pendingSearchQuery,
      triggerSearchQuery,
      clearPendingSearchQuery,
      pendingPlaylistId,
      triggerOpenPlaylist,
      clearPendingPlaylistId,
      pendingLibraryTab,
      triggerOpenLibraryTab,
      clearPendingLibraryTab,
      downloads,
      downloadingIds,
      isDownloaded,
      downloadTrack,
      saveExistingDownloadToPhone,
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
      isEqOpen,
      openEq,
      closeEq,
      isSleepTimerOpen,
      openSleepTimer,
      closeSleepTimer,
      currentUser,
      cloudSync,
      isAccountModalOpen,
      openAccountModal,
      closeAccountModal,
      artistProfileTarget,
      openArtistProfile,
      closeArtistProfile,
    ],
  );

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}

export function useLibrary(): LibraryContextValue {
  const ctx = useContext(LibraryContext);
  if (!ctx) throw new Error('useLibrary must be used inside LibraryProvider');
  return ctx;
}
