import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Disc3,
  Loader2,
  Play,
  Radio,
  Shuffle,
  X,
} from 'lucide-react';
import type { CatalogPlaylist } from '../types/music';
import {
  resolveArtistProfile,
  type ArtistProfileTarget,
  type ResolvedArtistProfile,
} from '../services/artistProfileService';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useBackHandler } from '../utils/backNavigation';
import { ResilientArtwork } from './ResilientArtwork';
import { TrackRow } from './TrackRow';
import { CatalogDetailModal, type CatalogDetailTarget } from './CatalogDetailModal';

interface ArtistProfileModalProps {
  target: ArtistProfileTarget | null;
  onClose: () => void;
}

const SONGS_PER_PAGE = 4;

export function ArtistProfileModal({ target, onClose }: ArtistProfileModalProps) {
  const { settings, openActionSheet, showToast } = useLibrary();
  const { playCollection, playSingleWithRadio, currentTrack, isPlaying } = usePlayer();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [artist, setArtist] = useState<ResolvedArtistProfile | null>(null);
  const [songsExpanded, setSongsExpanded] = useState(false);
  const [activeSongPage, setActiveSongPage] = useState(0);
  const [playlistTarget, setPlaylistTarget] = useState<CatalogDetailTarget | null>(null);
  const pagerRef = useRef<HTMLDivElement | null>(null);

  // Priority 55 — Close expanded list first or close Artist Profile back to previous screen
  useBackHandler(Boolean(target) && !playlistTarget, 55, () => {
    if (songsExpanded) {
      setSongsExpanded(false);
      return true;
    }
    onClose();
    return true;
  });

  useEffect(() => {
    if (!target) {
      setArtist(null);
      setError(null);
      setPlaylistTarget(null);
      setSongsExpanded(false);
      setActiveSongPage(0);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setArtist(null);
    setSongsExpanded(false);
    setActiveSongPage(0);

    resolveArtistProfile(target, settings, {
      isCancelled: () => cancelled,
      onProgress: (partial) => {
        if (cancelled) return;
        setArtist(partial);
        setLoading(false);
      },
    })
      .then((res) => {
        if (!cancelled) setArtist(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load artist profile.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [target?.name, target?.browseId, target?.provider, settings]);

  const songs = artist?.topSongs || [];
  const artistPlaylists = artist?.artistPlaylists || [];
  const allPlaylists = artist?.allPlaylists || [];
  const heroName = artist?.name || target?.name || 'Artist';
  const heroArt = artist?.artworkUrl || target?.artworkUrl || '';

  const songPages = useMemo(() => {
    const pages: { track: (typeof songs)[number]; globalIdx: number }[][] = [];
    for (let i = 0; i < songs.length; i += SONGS_PER_PAGE) {
      pages.push(
        songs.slice(i, i + SONGS_PER_PAGE).map((track, offset) => ({
          track,
          globalIdx: i + offset,
        })),
      );
    }
    return pages;
  }, [songs]);

  if (!target) return null;

  const handlePlayAll = () => {
    if (songs.length === 0) {
      showToast('No songs found for this artist');
      return;
    }
    void playCollection(songs, 0, { shuffle: false });
  };

  const handleShuffle = () => {
    if (songs.length === 0) {
      showToast('No songs found for this artist');
      return;
    }
    void playCollection(songs, 0, { shuffle: true });
  };

  const handleStartRadio = () => {
    if (songs.length === 0) {
      showToast('No songs found to start radio');
      return;
    }
    showToast(`Starting ${heroName} Radio`);
    void playSingleWithRadio(songs[0]);
  };

  const handleOpenPlaylist = (pl: CatalogPlaylist) => {
    setPlaylistTarget({
      kind: 'playlist',
      provider: pl.provider,
      browseId: pl.browseId,
      title: pl.title,
      subtitle: pl.subtitle || pl.author || 'Playlist',
      artworkUrl: pl.artworkUrl,
    });
  };

  const handlePagerScroll = () => {
    const el = pagerRef.current;
    if (!el || el.clientWidth <= 0) return;
    const pageWidth = Math.max(1, el.scrollWidth / Math.max(1, songPages.length));
    const idx = Math.max(0, Math.min(songPages.length - 1, Math.round(el.scrollLeft / pageWidth)));
    if (idx !== activeSongPage) setActiveSongPage(idx);
  };

  const renderPlaylistCard = (pl: CatalogPlaylist) => {
    const subParts: string[] = [];
    if (pl.author) subParts.push(pl.author);
    if (pl.trackCount && pl.trackCount > 0) subParts.push(`${pl.trackCount} songs`);
    const metaText = subParts.join(' • ') || pl.subtitle || 'Playlist';

    return (
      <button
        key={`${pl.provider}_${pl.browseId}`}
        type="button"
        onClick={() => handleOpenPlaylist(pl)}
        className="w-[152px] shrink-0 ios-glass-tile rounded-2xl p-2.5 text-left active:scale-[0.97] transition-transform"
      >
        <div className="w-full aspect-square rounded-xl overflow-hidden shadow-md bg-white/[0.06]">
          <ResilientArtwork
            src={pl.artworkUrl}
            alt={pl.title}
            title={pl.title}
            artist={pl.author || heroName}
            source={pl.provider}
            className="w-full h-full rounded-xl"
            imgClassName="object-cover"
          />
        </div>
        <p className="truncate text-[13px] font-bold text-white mt-2 leading-snug">
          {pl.title}
        </p>
        <p className="truncate text-[11.5px] text-white/60 mt-0.5">{metaText}</p>
      </button>
    );
  };

  return (
    <>
      {/* 100% solid opaque theme-matched base so underlying Home text never bleeds through */}
      <div
        className="fixed inset-0 z-[35] flex flex-col animate-fade-in"
        style={{ backgroundColor: 'var(--bg-base, #08090d)' }}
        role="dialog"
        aria-modal="true"
        aria-label={`${heroName} Artist Profile`}
      >
        {/* Ambient Theme-Aware Header Gradient (strictly behind scrollable content) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-80 overflow-hidden"
        >
          <div
            className="w-full h-full opacity-40"
            style={{
              background:
                'radial-gradient(circle at 50% 0%, rgba(var(--accent-rgb), 0.62) 0%, transparent 72%)',
            }}
          />
        </div>

        {/* Top Bar */}
        <div className="relative z-10 pt-safe px-4 pt-2 pb-3 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            aria-label="Back"
            className="ios-glass-tile h-10 w-10 rounded-full flex items-center justify-center text-white shrink-0 active:scale-95 transition-transform"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <p className="text-[12px] font-semibold uppercase tracking-wider text-white/65 truncate">
            Artist
          </p>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="ios-glass-tile h-10 w-10 rounded-full flex items-center justify-center text-white/80 hover:text-white shrink-0 active:scale-95 transition-transform"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 pb-[calc(max(env(safe-area-inset-bottom,0px),24px)+7.5rem)]">
          {loading ? (
            <div className="space-y-6 pt-3">
              {/* Hero Skeleton */}
              <div className="flex flex-col items-center text-center">
                <div className="w-36 h-36 rounded-full bg-white/[0.08] animate-pulse" />
                <div className="h-7 w-48 rounded-full bg-white/[0.08] animate-pulse mt-4" />
                <div className="h-4 w-32 rounded-full bg-white/[0.06] animate-pulse mt-2" />
                <div className="flex items-center gap-2.5 mt-5">
                  <div className="h-10 w-28 rounded-full bg-white/[0.08] animate-pulse" />
                  <div className="h-10 w-28 rounded-full bg-white/[0.08] animate-pulse" />
                  <div className="h-10 w-24 rounded-full bg-white/[0.08] animate-pulse" />
                </div>
              </div>
              {/* Tracklist Skeleton */}
              <div className="space-y-2.5">
                {[0, 1, 2, 3].map((idx) => (
                  <div key={idx} className="flex items-center gap-3 px-1">
                    <div className="w-12 h-12 rounded-xl bg-white/[0.07] animate-pulse shrink-0" />
                    <div className="flex-1 space-y-1.5">
                      <div className="h-3.5 w-3/5 rounded-full bg-white/[0.08] animate-pulse" />
                      <div className="h-3 w-2/5 rounded-full bg-white/[0.05] animate-pulse" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : error ? (
            <div className="ios-surface rounded-[26px] p-8 text-center mt-8">
              <Disc3 className="w-10 h-10 mx-auto text-white/30 mb-3" />
              <p className="font-display text-base font-bold text-white">Unable to load artist</p>
              <p className="text-sm text-white/65 mt-1">{error}</p>
              <button
                type="button"
                onClick={onClose}
                className="mt-5 rounded-full px-5 py-2 text-sm font-semibold ios-glass-tile text-white"
              >
                Go Back
              </button>
            </div>
          ) : (
            <div className="space-y-7 pb-4">
              {/* Hero Artist Artwork & Actions */}
              <div className="flex flex-col items-center text-center pt-2">
                <div className="w-36 h-36 rounded-full shadow-2xl border border-white/15 overflow-hidden bg-white/[0.06]">
                  <ResilientArtwork
                    src={heroArt}
                    alt={heroName}
                    title={heroName}
                    artist={heroName}
                    source={artist?.provider === 'saavn' ? 'saavn' : 'youtube'}
                    className="w-full h-full rounded-full"
                    imgClassName="object-cover"
                  />
                </div>
                <h2 className="font-display text-2xl sm:text-[26px] font-extrabold text-white mt-4 px-2 leading-tight">
                  {heroName}
                </h2>
                {artist?.subtitle && (
                  <p className="text-[13px] text-white/65 mt-1 max-w-[320px] line-clamp-2">
                    {artist.subtitle}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-center gap-2.5 mt-5">
                  <button
                    type="button"
                    disabled={songs.length === 0}
                    onClick={handlePlayAll}
                    className="inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-bold bg-accent shadow-lg active:scale-95 transition-transform disabled:opacity-40"
                  >
                    <Play className="w-4 h-4 translate-x-[0.5px]" fill="currentColor" />
                    Play
                  </button>
                  <button
                    type="button"
                    disabled={songs.length === 0}
                    onClick={handleShuffle}
                    className="inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-sm font-semibold ios-glass-tile text-white active:scale-95 transition-transform disabled:opacity-40"
                  >
                    <Shuffle className="w-4 h-4 text-[var(--accent-primary)]" />
                    Shuffle
                  </button>
                  <button
                    type="button"
                    disabled={songs.length === 0}
                    onClick={handleStartRadio}
                    className="inline-flex items-center gap-1.5 rounded-full px-4 py-2.5 text-sm font-semibold ios-glass-tile text-white active:scale-95 transition-transform disabled:opacity-40"
                  >
                    <Radio className="w-4 h-4 text-[var(--accent-primary)]" />
                    Radio
                  </button>
                </div>
              </div>

              {/* Top Songs — YouTube Music-style 4-song horizontal paged carousel + expandable full list */}
              {songs.length > 0 && (
                <section>
                  <div className="flex items-center justify-between gap-2 mb-2.5 px-0.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <h3 className="font-display text-[18px] font-bold text-white truncate">
                        Top Songs
                      </h3>
                      {artist?.topSongsLoadingMore && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-primary)] shrink-0" />
                      )}
                      {!artist?.topSongsLoadingMore && songs.length > 5 && (
                        <span className="text-[11.5px] font-semibold text-white/50 tabular-nums">
                          {songs.length}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={handlePlayAll}
                        className="rounded-full bg-white/[0.09] hover:bg-white/15 border border-white/12 px-3 py-1 text-[11.5px] font-semibold text-white/90 active:scale-95 transition-transform"
                      >
                        Play all
                      </button>
                      <button
                        type="button"
                        onClick={() => setSongsExpanded((prev) => !prev)}
                        aria-label={songsExpanded ? 'Show paged Top Songs' : 'See all Top Songs'}
                        className="inline-flex items-center gap-0.5 rounded-full bg-white/[0.06] hover:bg-white/12 border border-white/10 px-2 py-1 text-[11.5px] font-semibold text-white/80 active:scale-95 transition-transform"
                      >
                        <span>{songsExpanded ? 'Less' : 'All'}</span>
                        <ChevronRight
                          className={`w-3.5 h-3.5 transition-transform ${songsExpanded ? 'rotate-90' : ''}`}
                        />
                      </button>
                    </div>
                  </div>

                  {songsExpanded ? (
                    <div className="flex flex-col gap-0.5">
                      {songs.map((track, idx) => (
                        <TrackRow
                          key={`${track.id}_${idx}`}
                          track={track}
                          isActive={currentTrack?.id === track.id}
                          isPlaying={isPlaying}
                          onPlay={() => void playCollection(songs, idx, { shuffle: false })}
                          onMore={() => openActionSheet(track)}
                        />
                      ))}
                    </div>
                  ) : (
                    <>
                      <div
                        ref={pagerRef}
                        onScroll={handlePagerScroll}
                        className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1"
                        style={{ WebkitOverflowScrolling: 'touch' }}
                      >
                        {songPages.map((page, pageIdx) => (
                          <div
                            key={`page_${pageIdx}`}
                            className="w-[86vw] max-w-[420px] shrink-0 snap-start flex flex-col gap-0.5"
                          >
                            {page.map(({ track, globalIdx }) => (
                              <TrackRow
                                key={`${track.id}_${globalIdx}`}
                                track={track}
                                isActive={currentTrack?.id === track.id}
                                isPlaying={isPlaying}
                                onPlay={() =>
                                  void playCollection(songs, globalIdx, { shuffle: false })
                                }
                                onMore={() => openActionSheet(track)}
                              />
                            ))}
                          </div>
                        ))}
                      </div>

                      {songPages.length > 1 && (
                        <div className="flex items-center justify-center gap-1.5 mt-2">
                          {songPages.slice(0, 12).map((_, idx) => (
                            <span
                              key={`dot_${idx}`}
                              className={`h-1.5 rounded-full transition-all ${
                                idx === activeSongPage
                                  ? 'w-4 bg-[var(--accent-primary)]'
                                  : 'w-1.5 bg-white/25'
                              }`}
                            />
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </section>
              )}

              {/* Playlists by {Artist} — hidden cleanly when genuinely empty */}
              {artistPlaylists.length > 0 && (
                <section>
                  <h3 className="font-display text-[17px] font-bold text-white mb-3 px-0.5 truncate">
                    Playlists by {heroName}
                  </h3>
                  <div
                    className="flex gap-3 overflow-x-auto no-scrollbar pb-1 -mx-4 px-4"
                    style={{ WebkitOverflowScrolling: 'touch' }}
                  >
                    {artistPlaylists.map(renderPlaylistCard)}
                  </div>
                </section>
              )}

              {/* All Playlists of {Artist} — Featured + Curated + Community */}
              {allPlaylists.length > 0 && (
                <section>
                  <h3 className="font-display text-[17px] font-bold text-white mb-3 px-0.5 truncate">
                    All Playlists of {heroName}
                  </h3>
                  <div
                    className="flex gap-3 overflow-x-auto no-scrollbar pb-1 -mx-4 px-4"
                    style={{ WebkitOverflowScrolling: 'touch' }}
                  >
                    {allPlaylists.map(renderPlaylistCard)}
                  </div>
                </section>
              )}

              {songs.length === 0 && artistPlaylists.length === 0 && allPlaylists.length === 0 && (
                <div className="ios-surface rounded-[24px] p-7 text-center">
                  <p className="text-sm text-white/65">
                    No songs or playlists found for this artist.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Playlist Detail View (opens full VL... / JioSaavn tracklist with Play & Shuffle) */}
      <CatalogDetailModal target={playlistTarget} onClose={() => setPlaylistTarget(null)} />
    </>
  );
}
