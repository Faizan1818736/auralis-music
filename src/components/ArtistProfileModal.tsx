import { useEffect, useState } from 'react';
import { ChevronLeft, Disc3, Play, Radio, Shuffle, X } from 'lucide-react';
import type { ArtistDetail, CatalogAlbum } from '../types/music';
import { resolveArtistProfile, type ArtistProfileTarget } from '../services/artistProfileService';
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

export function ArtistProfileModal({ target, onClose }: ArtistProfileModalProps) {
  const { settings, openActionSheet, showToast } = useLibrary();
  const { playCollection, playSingleWithRadio, currentTrack, isPlaying } = usePlayer();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [artist, setArtist] = useState<ArtistDetail | null>(null);
  const [albumTarget, setAlbumTarget] = useState<CatalogDetailTarget | null>(null);

  // Priority 55 — Close Artist Profile cleanly back to the previous screen (nested Album uses Priority 60)
  useBackHandler(Boolean(target) && !albumTarget, 55, () => {
    onClose();
    return true;
  });

  useEffect(() => {
    if (!target) {
      setArtist(null);
      setError(null);
      setAlbumTarget(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setArtist(null);

    resolveArtistProfile(target, settings)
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

  if (!target) return null;

  const songs = artist?.topSongs || [];
  const albums = artist?.albums || [];
  const heroName = artist?.name || target.name;
  const heroArt = artist?.artworkUrl || target.artworkUrl || '';

  const handlePlay = () => {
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

  const handleOpenAlbum = (alb: CatalogAlbum) => {
    setAlbumTarget({
      kind: 'album',
      provider: alb.provider,
      browseId: alb.browseId,
      title: alb.title,
      subtitle: alb.subtitle || alb.artist,
      artworkUrl: alb.artworkUrl,
    });
  };

  return (
    <>
      <div
        className="fixed inset-0 z-[35] flex flex-col bg-[#08090d]/96 animate-fade-in"
        role="dialog"
        aria-modal="true"
        aria-label={`${heroName} Artist Profile`}
      >
        {/* Ambient Theme-Aware Header Backdrop */}
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-80 opacity-40"
          style={{
            background:
              'radial-gradient(circle at 50% 0%, rgba(var(--accent-rgb), 0.62) 0%, transparent 72%)',
          }}
        />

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
                {[0, 1, 2, 3, 4].map((idx) => (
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
            <div className="space-y-6 pb-4">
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
                    onClick={handlePlay}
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

              {/* Top Songs */}
              {songs.length > 0 && (
                <section>
                  <h3 className="font-display text-[17px] font-bold text-white mb-2 px-1">
                    Top Songs
                  </h3>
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
                </section>
              )}

              {/* Albums & Singles Horizontal Shelf */}
              {albums.length > 0 && (
                <section>
                  <h3 className="font-display text-[17px] font-bold text-white mb-3 px-1">
                    Albums & Singles
                  </h3>
                  <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1 -mx-4 px-4">
                    {albums.map((alb) => (
                      <button
                        key={alb.id}
                        type="button"
                        onClick={() => handleOpenAlbum(alb)}
                        className="w-[144px] shrink-0 ios-glass-tile rounded-2xl p-2.5 text-left active:scale-[0.97] transition-transform"
                      >
                        <div className="w-full aspect-square rounded-xl overflow-hidden shadow-md bg-white/[0.06]">
                          <ResilientArtwork
                            src={alb.artworkUrl}
                            alt={alb.title}
                            title={alb.title}
                            artist={alb.artist}
                            source={alb.provider}
                            className="w-full h-full rounded-xl"
                            imgClassName="object-cover"
                          />
                        </div>
                        <p className="truncate text-[13px] font-bold text-white mt-2">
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

              {songs.length === 0 && albums.length === 0 && (
                <div className="ios-surface rounded-[24px] p-7 text-center">
                  <p className="text-sm text-white/65">No songs or albums found for this artist.</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Nested Album Detail View */}
      <CatalogDetailModal target={albumTarget} onClose={() => setAlbumTarget(null)} />
    </>
  );
}
