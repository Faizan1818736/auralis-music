import { useEffect, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronLeft,
  Disc3,
  Loader2,
  Play,
  Shuffle,
  X,
} from 'lucide-react';
import type {
  ArtistDetail,
  CatalogAlbum,
  CatalogProvider,
  CollectionDetail,
} from '../types/music';
import { fetchArtistDetail, fetchCollectionDetail } from '../services/musicProvider';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useBackHandler } from '../utils/backNavigation';
import { TrackArtwork } from './TrackArtwork';
import { TrackRow } from './TrackRow';

export type CatalogDetailTarget =
  | {
      kind: 'album';
      provider: CatalogProvider;
      browseId: string;
      title: string;
      subtitle?: string;
      artworkUrl?: string;
    }
  | {
      kind: 'playlist';
      provider: CatalogProvider;
      browseId: string;
      title: string;
      subtitle?: string;
      artworkUrl?: string;
    }
  | {
      kind: 'artist';
      provider: CatalogProvider;
      browseId: string;
      title: string;
      subtitle?: string;
      artworkUrl?: string;
    };

interface CatalogDetailModalProps {
  target: CatalogDetailTarget | null;
  onClose: () => void;
}

export function CatalogDetailModal({ target, onClose }: CatalogDetailModalProps) {
  const { settings, saveTracksAsPlaylist, openActionSheet, showToast } = useLibrary();
  const { playCollection, playSingleWithRadio, currentTrack, isPlaying } = usePlayer();

  const [stack, setStack] = useState<CatalogDetailTarget[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collection, setCollection] = useState<CollectionDetail | null>(null);
  const [artist, setArtist] = useState<ArtistDetail | null>(null);
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (target) {
      setStack([target]);
    } else {
      setStack([]);
      setCollection(null);
      setArtist(null);
      setError(null);
    }
  }, [target]);

  const active = stack[stack.length - 1] || null;

  // Priority 60 — Pop nested Album -> Artist before closing Search
  useBackHandler(Boolean(active), 60, () => {
    if (stack.length > 1) {
      setStack((prev) => prev.slice(0, -1));
      return true;
    }
    onClose();
    return true;
  });

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setCollection(null);
    setArtist(null);

    const run = async () => {
      try {
        if (active.kind === 'artist') {
          const res = await fetchArtistDetail(active.provider, active.browseId, settings);
          if (cancelled) return;
          if (!res) {
            setError('Could not load artist details right now.');
          } else {
            setArtist(res);
          }
        } else {
          const res = await fetchCollectionDetail(
            active.provider,
            active.kind,
            active.browseId,
            settings,
          );
          if (cancelled) return;
          if (!res) {
            setError(`Could not load this ${active.kind}.`);
          } else {
            setCollection(res);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load details.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    run();
    return () => {
      cancelled = true;
    };
  }, [active?.kind, active?.provider, active?.browseId, settings]);

  if (!active) return null;

  const isSaved = collection ? savedIds.has(collection.id) : false;

  const handleBack = () => {
    if (stack.length > 1) {
      setStack((prev) => prev.slice(0, -1));
    } else {
      onClose();
    }
  };

  const handleOpenAlbum = (alb: CatalogAlbum) => {
    setStack((prev) => [
      ...prev,
      {
        kind: 'album',
        provider: alb.provider,
        browseId: alb.browseId,
        title: alb.title,
        subtitle: alb.subtitle || alb.artist,
        artworkUrl: alb.artworkUrl,
      },
    ]);
  };

  const handleShufflePlay = (tracks: typeof collection extends null ? never : NonNullable<typeof collection>['tracks']) => {
    if (tracks.length === 0) return;
    const shuffled = [...tracks].sort(() => Math.random() - 0.5);
    playCollection(shuffled, 0);
  };

  const handleSaveCollection = () => {
    if (!collection || collection.tracks.length === 0) {
      showToast('No tracks to save');
      return;
    }
    saveTracksAsPlaylist(collection.title, collection.tracks);
    setSavedIds((prev) => new Set(prev).add(collection.id));
  };

  return (
    <div
      className="fixed inset-0 z-[115] flex flex-col bg-[#08090d]/95 animate-fade-in"
      role="dialog"
      aria-modal="true"
    >
      {/* Subtle Ambient Header Backdrop */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-72 opacity-35"
        style={{
          background:
            'radial-gradient(circle at 50% 0%, rgba(var(--accent-rgb), 0.55) 0%, transparent 72%)',
        }}
      />

      {/* Top Navigation Bar */}
      <div className="relative z-10 pt-safe px-4 pt-2 pb-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={handleBack}
          aria-label="Back"
          className="ios-glass-tile h-10 w-10 rounded-full flex items-center justify-center text-white shrink-0 active:scale-95 transition-transform"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <p className="text-[12px] font-semibold uppercase tracking-wider text-white/60 truncate">
          {active.kind === 'artist' ? 'Artist' : active.kind === 'album' ? 'Album' : 'Playlist'}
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

      {/* Scrollable Body */}
      <div className="relative z-10 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(env(safe-area-inset-bottom)+7.5rem)]">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-24 gap-3">
            <Loader2 className="w-7 h-7 animate-spin text-[var(--accent-primary)]" />
            <p className="text-sm text-white/60">Loading {active.kind}…</p>
          </div>
        ) : error ? (
          <div className="ios-surface rounded-[26px] p-8 text-center mt-8">
            <Disc3 className="w-10 h-10 mx-auto text-white/30 mb-3" />
            <p className="font-display text-base font-bold text-white">Unable to load</p>
            <p className="text-sm text-white/65 mt-1">{error}</p>
            <button
              type="button"
              onClick={handleBack}
              className="mt-5 rounded-full px-5 py-2 text-sm font-semibold ios-glass-tile text-white"
            >
              Go Back
            </button>
          </div>
        ) : active.kind === 'artist' && artist ? (
          <div className="space-y-6 pb-4">
            {/* Artist Hero */}
            <div className="flex flex-col items-center text-center pt-2">
              <TrackArtwork
                src={artist.artworkUrl || active.artworkUrl || ''}
                alt={artist.name}
                className="w-32 h-32 rounded-full shadow-2xl border border-white/15"
              />
              <h2 className="font-display text-2xl font-extrabold text-white mt-4 px-2">
                {artist.name}
              </h2>
              {artist.subtitle && (
                <p className="text-[13px] text-white/65 mt-1 max-w-[300px] line-clamp-2">
                  {artist.subtitle}
                </p>
              )}

              {artist.topSongs.length > 0 && (
                <div className="flex items-center justify-center gap-2.5 mt-5">
                  <button
                    type="button"
                    onClick={() => playCollection(artist.topSongs, 0)}
                    className="inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-bold bg-accent shadow-lg active:scale-95 transition-transform"
                  >
                    <Play className="w-4 h-4" fill="currentColor" />
                    Play Top
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShufflePlay(artist.topSongs)}
                    className="inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold ios-glass-tile text-white active:scale-95 transition-transform"
                  >
                    <Shuffle className="w-4 h-4" />
                    Shuffle
                  </button>
                </div>
              )}
            </div>

            {/* Top Songs */}
            {artist.topSongs.length > 0 && (
              <section>
                <h3 className="font-display text-[17px] font-bold text-white mb-2 px-1">
                  Top Songs
                </h3>
                <div className="flex flex-col gap-0.5">
                  {artist.topSongs.map((track) => (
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
              </section>
            )}

            {/* Albums */}
            {artist.albums.length > 0 && (
              <section>
                <h3 className="font-display text-[17px] font-bold text-white mb-3 px-1">
                  Albums & Singles
                </h3>
                <div className="grid grid-cols-2 gap-3">
                  {artist.albums.map((alb) => (
                    <button
                      key={alb.id}
                      type="button"
                      onClick={() => handleOpenAlbum(alb)}
                      className="ios-glass-tile rounded-2xl p-2.5 text-left active:scale-[0.97] transition-transform"
                    >
                      <TrackArtwork
                        src={alb.artworkUrl}
                        alt={alb.title}
                        className="w-full aspect-square rounded-xl shadow-md"
                      />
                      <p className="truncate text-[13.5px] font-bold text-white mt-2">
                        {alb.title}
                      </p>
                      <p className="truncate text-[11.5px] text-white/60 mt-0.5">
                        {alb.year || alb.subtitle || 'Album'}
                      </p>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {artist.topSongs.length === 0 && artist.albums.length === 0 && (
              <div className="ios-surface rounded-[24px] p-7 text-center">
                <p className="text-sm text-white/65">No songs or albums found for this artist.</p>
              </div>
            )}
          </div>
        ) : collection ? (
          <div className="space-y-5 pb-4">
            {/* Album / Playlist Hero */}
            <div className="flex flex-col items-center text-center pt-1">
              <TrackArtwork
                src={collection.artworkUrl || active.artworkUrl || ''}
                alt={collection.title}
                className="w-44 h-44 rounded-[26px] shadow-2xl border border-white/15"
              />
              <h2 className="font-display text-2xl font-extrabold text-white mt-4 px-2 leading-snug">
                {collection.title}
              </h2>
              <p className="text-[13px] text-white/65 mt-1 px-4 line-clamp-2">
                {collection.subtitle}
              </p>
              <p className="text-[12px] text-white/50 mt-1">
                {collection.tracks.length}{' '}
                {collection.tracks.length === 1 ? 'track' : 'tracks'}
                {collection.year ? ` • ${collection.year}` : ''}
              </p>

              {/* Action Row: Play All / Shuffle / Save to Library */}
              <div className="flex flex-wrap items-center justify-center gap-2.5 mt-5">
                <button
                  type="button"
                  disabled={collection.tracks.length === 0}
                  onClick={() => playCollection(collection.tracks, 0)}
                  className="inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-bold bg-accent shadow-lg disabled:opacity-40 active:scale-95 transition-transform"
                >
                  <Play className="w-4 h-4" fill="currentColor" />
                  Play All
                </button>
                <button
                  type="button"
                  disabled={collection.tracks.length === 0}
                  onClick={() => handleShufflePlay(collection.tracks)}
                  className="inline-flex items-center gap-1.5 rounded-full px-4 py-2.5 text-sm font-semibold ios-glass-tile text-white disabled:opacity-40 active:scale-95 transition-transform"
                >
                  <Shuffle className="w-4 h-4" />
                  Shuffle
                </button>
                <button
                  type="button"
                  disabled={collection.tracks.length === 0 || isSaved}
                  onClick={handleSaveCollection}
                  className="inline-flex items-center gap-1.5 rounded-full px-4 py-2.5 text-sm font-semibold ios-glass-tile text-white disabled:opacity-60 active:scale-95 transition-transform"
                >
                  {isSaved ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-300" />
                      Saved
                    </>
                  ) : (
                    <>
                      <BookmarkPlus className="w-4 h-4" />
                      Save to Library
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Full Tracklist */}
            {collection.tracks.length === 0 ? (
              <div className="ios-surface rounded-[24px] p-7 text-center">
                <p className="text-sm text-white/65">No tracks available in this {collection.kind}.</p>
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {collection.tracks.map((track, idx) => (
                  <TrackRow
                    key={`${track.id}_${idx}`}
                    track={track}
                    isActive={currentTrack?.id === track.id}
                    isPlaying={isPlaying}
                    onPlay={() => playCollection(collection.tracks, idx)}
                    onMore={() => openActionSheet(track)}
                  />
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
