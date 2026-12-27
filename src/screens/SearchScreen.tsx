import { useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  BookmarkPlus,
  Clock,
  Disc3,
  Heart,
  Loader2,
  Play,
  Search,
  Sparkles,
  UserRound,
  X,
} from 'lucide-react';
import type {
  CatalogAlbum,
  CatalogArtist,
  CatalogPlaylist,
  CatalogSearchResult,
  SearchCategory,
  TopResultItem,
  Track,
} from '../types/music';
import { fetchCollectionDetail, unifiedCatalogSearch } from '../services/musicProvider';
import { dedupeTracks } from '../utils/dedupe';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useBackHandler } from '../utils/backNavigation';
import { TrackArtwork } from '../components/TrackArtwork';
import { TrackRow } from '../components/TrackRow';
import { AiDjModal } from '../components/AiDjModal';
import { CatalogDetailModal, type CatalogDetailTarget } from '../components/CatalogDetailModal';

/**
 * Synchronously scroll Search to top, focus #search-input within the caller's
 * user-gesture activation chain (required by Android WebView to open the soft
 * keyboard), and invoke Capacitor Keyboard.show() if registered natively.
 */
export function focusSearchInput(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    window.scrollTo({ top: 0, behavior: 'auto' });
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  } catch {
    // ignore scroll errors
  }

  const input = document.getElementById('search-input') as HTMLInputElement | null;
  if (!input || input.disabled || input.readOnly) return;

  try {
    input.focus({ preventScroll: true });
    input.click();
  } catch {
    input.focus();
  }

  try {
    const capPlugins = (
      Capacitor as unknown as {
        Plugins?: { Keyboard?: { show?: () => Promise<void> } };
      }
    ).Plugins;
    const maybePromise = capPlugins?.Keyboard?.show?.();
    if (maybePromise && typeof maybePromise.catch === 'function') {
      maybePromise.catch(() => {});
    }
  } catch {
    // Keyboard plugin not registered — native WebView focus handles it
  }
}

const CATEGORY_OPTIONS: { id: SearchCategory; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'songs', label: 'Songs' },
  { id: 'videos', label: 'Videos' },
  { id: 'artists', label: 'Artists' },
  { id: 'albums', label: 'Albums' },
  { id: 'playlists', label: 'Playlists' },
];

const DISCOVER_MOODS = [
  { label: 'Bollywood 2025', query: 'Bollywood hits 2025', tint: 'from-rose-500/35 to-orange-500/20' },
  { label: 'Lo-fi Acoustic', query: 'Hindi acoustic lofi', tint: 'from-sky-500/35 to-indigo-500/20' },
  { label: 'Late Night R&B', query: 'Late night R&B chill', tint: 'from-emerald-500/35 to-teal-500/20' },
  { label: 'Covers & Remixes', query: 'unplugged cover remix', tint: 'from-amber-500/35 to-yellow-500/20' },
  { label: 'Global Pop', query: 'Top English pop hits', tint: 'from-fuchsia-500/35 to-purple-500/20' },
  { label: 'Workout Drive', query: 'Phonk workout high energy', tint: 'from-red-500/35 to-rose-500/20' },
];

const EMPTY_RESULT: CatalogSearchResult = {
  topResult: null,
  songs: [],
  videos: [],
  artists: [],
  albums: [],
  playlists: [],
  chipParams: {},
};

interface SearchScreenProps {
  onGoToSettings?: () => void;
}

export function SearchScreen({ onGoToSettings }: SearchScreenProps) {
  const {
    settings,
    recentSearches,
    addRecentSearch,
    removeRecentSearch,
    clearRecentSearches,
    openActionSheet,
    pendingSearchQuery,
    clearPendingSearchQuery,
    isLiked,
    toggleLike,
    showToast,
  } = useLibrary();
  const { playSingleWithRadio, playCollection, currentTrack, isPlaying } = usePlayer();

  const sourceMode = settings.sourceMode || 'both';
  const visibleCategories = useMemo(() => {
    if (sourceMode === 'jiosaavn') {
      return CATEGORY_OPTIONS.filter((opt) => opt.id !== 'videos');
    }
    return CATEGORY_OPTIONS;
  }, [sourceMode]);

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<SearchCategory>('all');
  const [catalog, setCatalog] = useState<CatalogSearchResult>(EMPTY_RESULT);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [aiDjOpen, setAiDjOpen] = useState(false);
  const [detailTarget, setDetailTarget] = useState<CatalogDetailTarget | null>(null);
  const [playingTopCollection, setPlayingTopCollection] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchSeqRef = useRef(0);
  const chipCacheRef = useRef<{
    query: string;
    chips: Partial<Record<Exclude<SearchCategory, 'all'>, string>>;
  }>({ query: '', chips: {} });

  // Reset from Videos if user switches to JioSaavn-only mode
  useEffect(() => {
    if (sourceMode === 'jiosaavn' && category === 'videos') {
      setCategory('all');
    }
  }, [sourceMode, category]);

  // Priority 40 — Clear active search query before leaving Search tab
  useBackHandler(!detailTarget && query.trim().length > 0, 40, () => {
    setQuery('');
    return true;
  });

  useEffect(() => {
    if (pendingSearchQuery) {
      setQuery(pendingSearchQuery);
      setCategory('all');
      clearPendingSearchQuery();
    }
  }, [pendingSearchQuery, clearPendingSearchQuery]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setCatalog(EMPTY_RESULT);
      setLoading(false);
      setHasSearched(false);
      setSearchError(null);
      return;
    }

    if (chipCacheRef.current.query.toLowerCase() !== trimmed.toLowerCase()) {
      chipCacheRef.current = { query: trimmed, chips: {} };
    }

    const seq = ++searchSeqRef.current;
    setLoading(true);
    setSearchError(null);

    const timer = window.setTimeout(async () => {
      try {
        const res = await unifiedCatalogSearch(
          trimmed,
          category,
          settings,
          chipCacheRef.current.chips,
        );
        if (seq === searchSeqRef.current) {
          if (res.chipParams && Object.keys(res.chipParams).length > 0) {
            chipCacheRef.current = {
              query: trimmed,
              chips: { ...chipCacheRef.current.chips, ...res.chipParams },
            };
          }
          setCatalog(res);
          setHasSearched(true);
          const hasAny =
            Boolean(res.topResult) ||
            res.songs.length > 0 ||
            res.videos.length > 0 ||
            res.artists.length > 0 ||
            res.albums.length > 0 ||
            res.playlists.length > 0;
          if (hasAny) addRecentSearch(trimmed);
        }
      } catch (err) {
        if (seq === searchSeqRef.current) {
          setCatalog(EMPTY_RESULT);
          setHasSearched(true);
          setSearchError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (seq === searchSeqRef.current) setLoading(false);
      }
    }, 340);

    return () => window.clearTimeout(timer);
  }, [
    query,
    category,
    sourceMode,
    settings.preferredQuality,
    settings.saavnApiOverride,
    settings.pipedInstances,
  ]);

  const runQuickSearch = (term: string) => {
    setQuery(term);
    addRecentSearch(term);
    inputRef.current?.blur();
  };

  const openArtist = (artist: CatalogArtist) => {
    setDetailTarget({
      kind: 'artist',
      provider: artist.provider,
      browseId: artist.browseId,
      title: artist.name,
      subtitle: artist.subtitle,
      artworkUrl: artist.artworkUrl,
    });
  };

  const openAlbum = (album: CatalogAlbum) => {
    setDetailTarget({
      kind: 'album',
      provider: album.provider,
      browseId: album.browseId,
      title: album.title,
      subtitle: album.subtitle || album.artist,
      artworkUrl: album.artworkUrl,
    });
  };

  const openPlaylist = (playlist: CatalogPlaylist) => {
    setDetailTarget({
      kind: 'playlist',
      provider: playlist.provider,
      browseId: playlist.browseId,
      title: playlist.title,
      subtitle: playlist.subtitle || playlist.author,
      artworkUrl: playlist.artworkUrl,
    });
  };

  const handlePlayTopResult = async (top: TopResultItem) => {
    if (top.kind === 'song' || top.kind === 'video') {
      playSingleWithRadio(top.track);
      return;
    }
    if (top.kind === 'artist') {
      openArtist(top.artist);
      return;
    }
    setPlayingTopCollection(true);
    try {
      const browseId = top.kind === 'album' ? top.album.browseId : top.playlist.browseId;
      const provider = top.kind === 'album' ? top.album.provider : top.playlist.provider;
      const detail = await fetchCollectionDetail(provider, top.kind, browseId, settings);
      if (detail && detail.tracks.length > 0) {
        playCollection(detail.tracks, 0);
      } else {
        showToast(`Could not load tracks for this ${top.kind}`);
      }
    } catch {
      showToast(`Could not play this ${top.kind}`);
    } finally {
      setPlayingTopCollection(false);
    }
  };

  const handleOpenTopResult = (top: TopResultItem) => {
    if (top.kind === 'artist') openArtist(top.artist);
    else if (top.kind === 'album') openAlbum(top.album);
    else if (top.kind === 'playlist') openPlaylist(top.playlist);
    else toggleLike(top.track);
  };

  // Deduplicated songs list for `All` tab (omit top result track if already hero)
  const dedupedAllSongs = useMemo(() => {
    const cleaned = dedupeTracks([...catalog.songs, ...catalog.videos]);
    if (catalog.topResult && (catalog.topResult.kind === 'song' || catalog.topResult.kind === 'video')) {
      const topId = catalog.topResult.track.id;
      return cleaned.filter((t) => t.id !== topId);
    }
    return cleaned;
  }, [catalog.songs, catalog.videos, catalog.topResult]);

  const hasAnyResults = useMemo(() => {
    if (category === 'all') {
      return (
        Boolean(catalog.topResult) ||
        dedupedAllSongs.length > 0 ||
        catalog.artists.length > 0 ||
        catalog.albums.length > 0 ||
        catalog.playlists.length > 0
      );
    }
    if (category === 'songs') return catalog.songs.length > 0;
    if (category === 'videos') return catalog.videos.length > 0;
    if (category === 'artists') return catalog.artists.length > 0;
    if (category === 'albums') return catalog.albums.length > 0;
    return catalog.playlists.length > 0;
  }, [category, catalog, dedupedAllSongs.length]);

  const renderTopResultCard = (top: TopResultItem) => {
    const isTrack = top.kind === 'song' || top.kind === 'video';
    const artwork =
      top.kind === 'song' || top.kind === 'video'
        ? top.track.artworkUrl
        : top.kind === 'artist'
          ? top.artist.artworkUrl
          : top.kind === 'album'
            ? top.album.artworkUrl
            : top.playlist.artworkUrl;
    const title =
      top.kind === 'song' || top.kind === 'video'
        ? top.track.title
        : top.kind === 'artist'
          ? top.artist.name
          : top.kind === 'album'
            ? top.album.title
            : top.playlist.title;
    const liked = top.kind === 'song' || top.kind === 'video' ? isLiked(top.track.id) : false;

    return (
      <div
        className="ios-surface rounded-[24px] p-3.5 mb-5"
        style={{
          background:
            'linear-gradient(135deg, rgba(var(--accent-rgb), 0.16) 0%, rgba(255,255,255,0.03) 68%)',
        }}
      >
        <div
          className="flex items-center gap-3.5 cursor-pointer"
          onClick={() => (isTrack ? playSingleWithRadio(top.track) : handleOpenTopResult(top))}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (isTrack) playSingleWithRadio(top.track);
              else handleOpenTopResult(top);
            }
          }}
        >
          <TrackArtwork
            src={artwork}
            alt={title}
            className={`w-16 h-16 shrink-0 shadow-xl ${
              top.kind === 'artist' ? 'rounded-full border border-white/15' : 'rounded-2xl'
            }`}
          />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--accent-primary)]">
              Top result
            </p>
            <p className="font-display text-[17px] font-extrabold text-white truncate leading-snug mt-0.5">
              {title}
            </p>
            <p className="text-[12.5px] text-white/65 truncate mt-0.5">{top.subtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 mt-3.5">
          <button
            type="button"
            disabled={playingTopCollection}
            onClick={() => handlePlayTopResult(top)}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-full py-2 px-4 text-[13px] font-bold bg-accent shadow-md active:scale-[0.97] transition-transform disabled:opacity-60"
          >
            {playingTopCollection ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Play className="w-4 h-4" fill="currentColor" />
            )}
            Play
          </button>
          <button
            type="button"
            onClick={() => handleOpenTopResult(top)}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-full py-2 px-4 text-[13px] font-semibold ios-glass-tile text-white active:scale-[0.97] transition-transform"
          >
            {isTrack ? (
              <>
                <Heart
                  className={`w-4 h-4 ${liked ? 'text-rose-400 fill-rose-400' : ''}`}
                />
                {liked ? 'Saved' : 'Save'}
              </>
            ) : (
              <>
                {top.kind === 'artist' ? (
                  <UserRound className="w-4 h-4" />
                ) : (
                  <BookmarkPlus className="w-4 h-4" />
                )}
                Open
              </>
            )}
          </button>
        </div>
      </div>
    );
  };

  const renderTrackList = (tracks: Track[]) => (
    <div className="flex flex-col gap-0.5">
      {tracks.map((track) => (
        <TrackRow
          key={track.id}
          track={track}
          isActive={currentTrack?.id === track.id}
          isPlaying={isPlaying}
          onPlay={() => playSingleWithRadio(track)}
          onMore={() => openActionSheet(track)}
        />
      ))}
    </div>
  );

  const renderArtistRow = (artist: CatalogArtist) => (
    <button
      key={artist.id}
      type="button"
      onClick={() => openArtist(artist)}
      className="w-full flex items-center gap-3 px-2.5 py-2 rounded-2xl hover:bg-white/[0.06] active:scale-[0.985] transition-transform text-left"
    >
      <TrackArtwork
        src={artist.artworkUrl}
        alt={artist.name}
        className="w-12 h-12 rounded-full border border-white/15 shrink-0 shadow-md"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-semibold text-white/95">{artist.name}</p>
        <p className="truncate text-[13px] text-white/60 mt-0.5">
          {artist.subtitle || 'Artist'}
        </p>
      </div>
    </button>
  );

  const renderAlbumRow = (album: CatalogAlbum) => (
    <button
      key={album.id}
      type="button"
      onClick={() => openAlbum(album)}
      className="w-full flex items-center gap-3 px-2.5 py-2 rounded-2xl hover:bg-white/[0.06] active:scale-[0.985] transition-transform text-left"
    >
      <TrackArtwork
        src={album.artworkUrl}
        alt={album.title}
        className="w-12 h-12 rounded-xl shrink-0 shadow-md"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-semibold text-white/95">{album.title}</p>
        <p className="truncate text-[13px] text-white/60 mt-0.5">
          {album.subtitle || [album.artist, album.year].filter(Boolean).join(' • ') || 'Album'}
        </p>
      </div>
    </button>
  );

  const renderPlaylistRow = (playlist: CatalogPlaylist) => (
    <button
      key={playlist.id}
      type="button"
      onClick={() => openPlaylist(playlist)}
      className="w-full flex items-center gap-3 px-2.5 py-2 rounded-2xl hover:bg-white/[0.06] active:scale-[0.985] transition-transform text-left"
    >
      <TrackArtwork
        src={playlist.artworkUrl}
        alt={playlist.title}
        className="w-12 h-12 rounded-xl shrink-0 shadow-md"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-semibold text-white/95">{playlist.title}</p>
        <p className="truncate text-[13px] text-white/60 mt-0.5">
          {playlist.subtitle || playlist.author || 'Playlist'}
        </p>
      </div>
    </button>
  );

  return (
    <div className="pt-safe px-4 pb-dock">
      <header className="pt-2 pb-3 flex items-center justify-between gap-2">
        <div>
          <h1 className="font-display text-[28px] sm:text-[32px] font-extrabold tracking-tight text-white">
            Search
          </h1>
          <p className="text-[13px] text-white/65 mt-0.5">
            Songs, artists, albums & playlists
          </p>
        </div>
        <button
          type="button"
          onClick={() => setAiDjOpen(true)}
          className="shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12.5px] font-bold ios-glass-tile text-[var(--accent-primary)] hover:text-white active:scale-95 transition-transform"
        >
          <Sparkles className="w-3.5 h-3.5" />
          AI DJ
        </button>
      </header>

      {/* Sticky Opaque Search Bar + YouTube Music–Style Category Pills */}
      <div
        className="sticky z-30 -mx-4 px-4"
        style={{
          top: 'var(--auralis-status-bar)',
          paddingTop: '8px',
          paddingBottom: '10px',
          backgroundColor: 'var(--bg-base, #08090d)',
          borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
          boxShadow: '0 10px 20px -12px var(--bg-base, #08090d)',
        }}
      >
        <div className="ios-glass rounded-[22px] flex items-center gap-2.5 pl-3.5 pr-1.5 py-1.5 focus-within:border-[var(--accent-primary)]/70 focus-within:ring-2 focus-within:ring-[var(--accent-primary)]/25 transition-colors">
          <Search className="w-[18px] h-[18px] text-white/65 shrink-0" />
          <input
            ref={inputRef}
            id="search-input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Songs, artists, albums, playlists…"
            className="w-full py-1.5 bg-transparent text-[15px] text-white placeholder:text-white/45 focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {loading ? (
            <span className="min-w-[40px] min-h-[40px] flex items-center justify-center shrink-0">
              <Loader2 className="w-[18px] h-[18px] text-[var(--accent-primary)] animate-spin" />
            </span>
          ) : query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full text-white/75 hover:text-white hover:bg-white/12 active:scale-90 transition-transform"
            >
              <X className="w-4 h-4" />
            </button>
          ) : null}
        </div>

        {/* Clean Horizontally Scrollable Category Pill Bar */}
        <div className="flex items-center gap-2 mt-3 overflow-x-auto no-scrollbar">
          {visibleCategories.map((opt) => {
            const active = category === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCategory(opt.id)}
                className={`shrink-0 rounded-full px-4 py-1.5 text-[12.5px] font-semibold transition-colors transition-transform active:scale-95 ${
                  active
                    ? 'bg-accent shadow-md'
                    : 'ios-glass-tile text-white/75 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Empty Query View: Recent Searches + Discover Mood Tiles */}
      {!query.trim() && (
        <div className="space-y-7 mt-3">
          {recentSearches.length > 0 && (
            <section>
              <div className="flex items-center justify-between mb-2.5">
                <h2 className="text-[14px] font-bold text-white/85 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-white/65" />
                  Recent searches
                </h2>
                <button
                  type="button"
                  onClick={clearRecentSearches}
                  className="text-xs font-medium text-white/50 hover:text-white/85"
                >
                  Clear
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {recentSearches.map((chip) => (
                  <div
                    key={chip}
                    className="ios-glass-tile rounded-full pl-3.5 pr-1.5 py-1.5 flex items-center gap-1.5 text-[13px] text-white/85"
                  >
                    <button
                      type="button"
                      onClick={() => runQuickSearch(chip)}
                      className="font-medium"
                    >
                      {chip}
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${chip}`}
                      onClick={() => removeRecentSearch(chip)}
                      className="p-1 rounded-full hover:bg-white/15 text-white/50 hover:text-white"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section>
            <h2 className="font-display text-[17px] font-bold text-white mb-3">
              Browse vibes
            </h2>
            <div className="grid grid-cols-2 gap-3">
              {DISCOVER_MOODS.map((mood) => (
                <button
                  key={mood.label}
                  type="button"
                  onClick={() => runQuickSearch(mood.query)}
                  className={`relative overflow-hidden rounded-2xl p-4 h-24 text-left ios-glass-tile bg-gradient-to-br ${mood.tint} border border-white/12 active:scale-[0.97] transition`}
                >
                  <Disc3 className="w-12 h-12 text-white/12 absolute -right-2 -bottom-2" />
                  <p className="relative font-display text-[15px] font-bold text-white leading-snug">
                    {mood.label}
                  </p>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* Search Results */}
      {query.trim() && (
        <section className="mt-2">
          {loading && !hasAnyResults ? (
            <div className="space-y-2.5 mt-2">
              {Array.from({ length: 7 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3 px-2 py-2">
                  <div className="w-12 h-12 rounded-xl bg-white/[0.07] animate-pulse shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-4 w-44 rounded bg-white/10 animate-pulse" />
                    <div className="h-3 w-28 rounded bg-white/[0.06] animate-pulse" />
                  </div>
                </div>
              ))}
            </div>
          ) : hasAnyResults ? (
            <div>
              {category === 'all' && (
                <div className="space-y-5">
                  {catalog.topResult && renderTopResultCard(catalog.topResult)}

                  {dedupedAllSongs.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between px-1 mb-1.5">
                        <h2 className="font-display text-[16px] font-bold text-white">Songs</h2>
                        {dedupedAllSongs.length > 6 && (
                          <button
                            type="button"
                            onClick={() => setCategory('songs')}
                            className="text-[12px] font-semibold text-[var(--accent-primary)]"
                          >
                            See all
                          </button>
                        )}
                      </div>
                      {renderTrackList(dedupedAllSongs.slice(0, 12))}
                    </div>
                  )}

                  {catalog.artists.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between px-1 mb-1.5">
                        <h2 className="font-display text-[16px] font-bold text-white">Artists</h2>
                        {catalog.artists.length > 3 && (
                          <button
                            type="button"
                            onClick={() => setCategory('artists')}
                            className="text-[12px] font-semibold text-[var(--accent-primary)]"
                          >
                            See all
                          </button>
                        )}
                      </div>
                      <div className="flex flex-col gap-0.5">
                        {catalog.artists.slice(0, 4).map(renderArtistRow)}
                      </div>
                    </div>
                  )}

                  {catalog.albums.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between px-1 mb-1.5">
                        <h2 className="font-display text-[16px] font-bold text-white">Albums</h2>
                        {catalog.albums.length > 3 && (
                          <button
                            type="button"
                            onClick={() => setCategory('albums')}
                            className="text-[12px] font-semibold text-[var(--accent-primary)]"
                          >
                            See all
                          </button>
                        )}
                      </div>
                      <div className="flex flex-col gap-0.5">
                        {catalog.albums.slice(0, 5).map(renderAlbumRow)}
                      </div>
                    </div>
                  )}

                  {catalog.playlists.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between px-1 mb-1.5">
                        <h2 className="font-display text-[16px] font-bold text-white">Playlists</h2>
                        {catalog.playlists.length > 3 && (
                          <button
                            type="button"
                            onClick={() => setCategory('playlists')}
                            className="text-[12px] font-semibold text-[var(--accent-primary)]"
                          >
                            See all
                          </button>
                        )}
                      </div>
                      <div className="flex flex-col gap-0.5">
                        {catalog.playlists.slice(0, 5).map(renderPlaylistRow)}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {category === 'songs' && (
                <div>
                  <p className="text-[12px] text-white/50 px-2 pb-2">
                    {catalog.songs.length} {catalog.songs.length === 1 ? 'song' : 'songs'}
                  </p>
                  {renderTrackList(catalog.songs)}
                </div>
              )}

              {category === 'videos' && (
                <div>
                  <p className="text-[12px] text-white/50 px-2 pb-2">
                    {catalog.videos.length} {catalog.videos.length === 1 ? 'video' : 'videos'}
                  </p>
                  {renderTrackList(catalog.videos)}
                </div>
              )}

              {category === 'artists' && (
                <div className="flex flex-col gap-0.5">
                  <p className="text-[12px] text-white/50 px-2 pb-2">
                    {catalog.artists.length} {catalog.artists.length === 1 ? 'artist' : 'artists'}
                  </p>
                  {catalog.artists.map(renderArtistRow)}
                </div>
              )}

              {category === 'albums' && (
                <div className="flex flex-col gap-0.5">
                  <p className="text-[12px] text-white/50 px-2 pb-2">
                    {catalog.albums.length} {catalog.albums.length === 1 ? 'album' : 'albums'}
                  </p>
                  {catalog.albums.map(renderAlbumRow)}
                </div>
              )}

              {category === 'playlists' && (
                <div className="flex flex-col gap-0.5">
                  <p className="text-[12px] text-white/50 px-2 pb-2">
                    {catalog.playlists.length}{' '}
                    {catalog.playlists.length === 1 ? 'playlist' : 'playlists'}
                  </p>
                  {catalog.playlists.map(renderPlaylistRow)}
                </div>
              )}
            </div>
          ) : searchError ? (
            <div className="ios-surface rounded-[26px] p-7 text-center mt-6">
              <p className="font-display text-base font-bold text-rose-300">Search error</p>
              <p className="text-sm text-white/65 mt-1">{searchError}</p>
            </div>
          ) : hasSearched ? (
            <div className="ios-surface rounded-[26px] p-8 text-center mt-6">
              <p className="font-display text-base font-bold text-white">No results found</p>
              <p className="text-sm text-white/65 mt-1">
                {sourceMode === 'both'
                  ? 'Try another keyword or switch category tabs.'
                  : 'Try another keyword or switch Music Sources in Settings.'}
              </p>
            </div>
          ) : null}
        </section>
      )}

      <CatalogDetailModal target={detailTarget} onClose={() => setDetailTarget(null)} />
      <AiDjModal
        isOpen={aiDjOpen}
        onClose={() => setAiDjOpen(false)}
        onGoToSettings={onGoToSettings}
      />
    </div>
  );
}
