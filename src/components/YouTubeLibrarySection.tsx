import { useCallback, useEffect, useState } from 'react';
import {
  ChevronLeft,
  Heart,
  ListMusic,
  Loader2,
  Play,
  RefreshCw,
} from 'lucide-react';
import type { Track } from '../types/music';
import type { BrowseCard } from '../services/ytMusicBrowse';
import {
  fetchYouTubePlaylistTracks,
  getCachedYouTubeLibrary,
  loadMoreYouTubeLikedSongs,
  syncYouTubeLibraryNow,
  type YouTubeLibraryCache,
} from '../services/youtubeAuth';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useBackHandler } from '../utils/backNavigation';
import { TrackArtwork } from './TrackArtwork';
import { TrackRow } from './TrackRow';

/**
 * Isolated Library section rendered ONLY when the user has connected their optional
 * device-local YouTube Music account in Settings.
 */
export function YouTubeLibrarySection() {
  const { openActionSheet, showToast } = useLibrary();
  const { playTrack, currentTrack, isPlaying } = usePlayer();

  const [cache, setCache] = useState<YouTubeLibraryCache | null>(() => getCachedYouTubeLibrary());
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const [openPlaylist, setOpenPlaylist] = useState<BrowseCard | null>(null);
  const [playlistTracks, setPlaylistTracks] = useState<Track[]>([]);
  const [playlistLoading, setPlaylistLoading] = useState(false);

  useBackHandler(Boolean(openPlaylist), 45, () => {
    setOpenPlaylist(null);
    setPlaylistTracks([]);
    return true;
  });

  const refreshAll = useCallback(async (silent = false) => {
    setLoading(true);
    try {
      const next = await syncYouTubeLibraryNow();
      setCache(next);
      if (!silent && next) {
        showToast(`Synced ${next.likedTracks.length} liked · ${next.playlists.length} playlists`);
      }
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (!cache) {
      void refreshAll(true);
    }
  }, []);

  const handleLoadMoreLiked = async () => {
    if (!cache?.likedContinuation || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await loadMoreYouTubeLikedSongs();
      if (next) setCache(next);
    } finally {
      setLoadingMore(false);
    }
  };

  const handleOpenPlaylist = async (card: BrowseCard) => {
    setOpenPlaylist(card);
    setPlaylistTracks([]);
    setPlaylistLoading(true);
    try {
      const tracks = await fetchYouTubePlaylistTracks(card.browseId);
      setPlaylistTracks(tracks);
    } finally {
      setPlaylistLoading(false);
    }
  };

  if (openPlaylist) {
    return (
      <section className="space-y-4 animate-fade-in">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              setOpenPlaylist(null);
              setPlaylistTracks([]);
            }}
            aria-label="Back to YouTube Music"
            className="w-9 h-9 rounded-full ios-glass-tile flex items-center justify-center text-white shrink-0"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-lg font-bold text-white truncate">
              {openPlaylist.title}
            </h2>
            <p className="text-[11.5px] text-white/60 truncate">
              {playlistLoading
                ? 'Loading tracks…'
                : `${playlistTracks.length} track${playlistTracks.length === 1 ? '' : 's'}`}
            </p>
          </div>
          {playlistTracks.length > 0 && (
            <button
              type="button"
              onClick={() => void playTrack(playlistTracks[0], playlistTracks)}
              className="w-10 h-10 rounded-full bg-accent flex items-center justify-center shrink-0 active:scale-95 transition-transform"
              aria-label={`Play ${openPlaylist.title}`}
            >
              <Play className="w-4 h-4 translate-x-[1px]" fill="currentColor" />
            </button>
          )}
        </div>

        {playlistLoading ? (
          <div className="ios-surface rounded-2xl p-8 flex items-center justify-center gap-2 text-white/70 text-sm">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading playlist…
          </div>
        ) : playlistTracks.length === 0 ? (
          <div className="ios-surface rounded-2xl p-6 text-center text-sm text-white/65">
            No playable tracks found in this playlist.
          </div>
        ) : (
          <div className="space-y-1">
            {playlistTracks.map((track) => (
              <TrackRow
                key={`${openPlaylist.browseId}-${track.id}`}
                track={track}
                isActive={currentTrack?.id === track.id}
                isPlaying={isPlaying}
                onPlay={() => void playTrack(track, playlistTracks)}
                onMore={() => openActionSheet(track)}
              />
            ))}
          </div>
        )}
      </section>
    );
  }

  const likedTracks = cache?.likedTracks || [];
  const playlists = cache?.playlists || [];

  return (
    <section className="space-y-6 animate-fade-in">
      {/* Top sync strip */}
      <div className="flex items-center justify-between gap-2">
        <p className="text-[12px] text-white/60">
          Device-local YouTube Music library
        </p>
        <button
          type="button"
          disabled={loading}
          onClick={() => void refreshAll(false)}
          className="inline-flex items-center gap-1.5 rounded-full ios-glass-tile px-3 py-1.5 text-[11.5px] font-semibold text-white/90 active:scale-95 transition-transform disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Your YouTube Playlists */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <ListMusic className="w-4 h-4 text-[var(--accent-primary)]" />
          <h2 className="font-display text-[16px] font-bold text-white">
            Your YouTube Playlists ({playlists.length})
          </h2>
        </div>

        {loading && playlists.length === 0 ? (
          <div className="ios-surface rounded-2xl p-6 flex items-center justify-center gap-2 text-xs text-white/65">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading YouTube playlists…
          </div>
        ) : playlists.length === 0 ? (
          <div className="ios-surface rounded-2xl p-5 text-xs text-white/60">
            No YouTube playlists returned yet. Tap Refresh to try again.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2.5">
            {playlists.map((card) => (
              <button
                key={card.browseId}
                type="button"
                onClick={() => void handleOpenPlaylist(card)}
                className="ios-surface rounded-2xl p-2 text-left flex items-center gap-2.5 active:scale-[0.98] transition-transform"
              >
                <TrackArtwork
                  src={card.artworkUrl}
                  alt={card.title}
                  className="w-11 h-11 rounded-xl shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[12.5px] font-semibold text-white truncate leading-snug">
                    {card.title}
                  </p>
                  <p className="text-[10.5px] text-white/55 truncate mt-0.5">
                    {card.subtitle}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* YT Liked Music (VLLM with continuation pagination) */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Heart className="w-4 h-4 text-[var(--accent-primary)] shrink-0" fill="currentColor" />
            <h2 className="font-display text-[16px] font-bold text-white truncate">
              YT Liked Music ({likedTracks.length})
            </h2>
          </div>
          {likedTracks.length > 0 && (
            <button
              type="button"
              onClick={() => void playTrack(likedTracks[0], likedTracks)}
              className="shrink-0 inline-flex items-center gap-1 rounded-full bg-accent px-3 py-1 text-[11.5px] font-bold active:scale-95 transition-transform"
            >
              <Play className="w-3 h-3" fill="currentColor" />
              Play all
            </button>
          )}
        </div>

        {loading && likedTracks.length === 0 ? (
          <div className="ios-surface rounded-2xl p-6 flex items-center justify-center gap-2 text-xs text-white/65">
            <Loader2 className="w-4 h-4 animate-spin" />
            Loading Liked Music…
          </div>
        ) : likedTracks.length === 0 ? (
          <div className="ios-surface rounded-2xl p-5 text-xs text-white/60">
            No liked tracks found yet.
          </div>
        ) : (
          <div className="space-y-1">
            {likedTracks.map((track) => (
              <TrackRow
                key={`vllm-${track.id}`}
                track={track}
                isActive={currentTrack?.id === track.id}
                isPlaying={isPlaying}
                onPlay={() => void playTrack(track, likedTracks)}
                onMore={() => openActionSheet(track)}
              />
            ))}

            {cache?.likedContinuation && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void handleLoadMoreLiked()}
                className="mt-2 w-full min-h-[42px] rounded-2xl ios-glass-tile text-[12.5px] font-semibold text-white/90 flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-60"
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Loading more…
                  </>
                ) : (
                  'Load more liked songs'
                )}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
