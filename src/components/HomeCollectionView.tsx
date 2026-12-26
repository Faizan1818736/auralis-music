import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  BookmarkPlus,
  Loader2,
  Play,
  RefreshCw,
  Shuffle,
} from 'lucide-react';
import type { Track } from '../types/music';
import {
  fetchBrowseCollectionDetail,
  type BrowseCard,
  type CollectionDetailResult,
} from '../services/ytMusicBrowse';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useBackHandler } from '../utils/backNavigation';
import { triggerHaptic } from '../utils/haptics';
import { TrackArtwork } from './TrackArtwork';
import { TrackRow } from './TrackRow';

interface HomeCollectionViewProps {
  card: BrowseCard | null;
  onClose: () => void;
  onOpenCard: (next: BrowseCard) => void;
}

export function HomeCollectionView({ card, onClose, onOpenCard }: HomeCollectionViewProps) {
  const { saveTracksAsPlaylist, openActionSheet } = useLibrary();
  const { playTrack, currentTrack, isPlaying } = usePlayer();

  const [detail, setDetail] = useState<CollectionDetailResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Priority 40 — hardware Back returns smoothly from detail view to Home
  useBackHandler(Boolean(card), 40, () => {
    onClose();
    return true;
  });

  const loadDetail = async (target: BrowseCard) => {
    setLoading(true);
    setError(null);
    setDetail(null);
    try {
      const res = await fetchBrowseCollectionDetail(target);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load items right now.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!card) {
      setDetail(null);
      setError(null);
      setLoading(false);
      return;
    }
    void loadDetail(card);
  }, [card?.id]);

  if (!card) return null;

  const activeTitle = detail?.title || card.title;
  const activeSubtitle = detail?.subtitle || card.subtitle;
  const activeArt = detail?.artworkUrl || card.artworkUrl;
  const tracks = detail?.tracks || [];
  const isArtist = card.kind === 'artist';

  const handlePlayAll = () => {
    if (tracks.length === 0) return;
    triggerHaptic('medium');
    void playTrack(tracks[0], tracks);
  };

  const handleShuffle = () => {
    if (tracks.length === 0) return;
    triggerHaptic('medium');
    const copy = [...tracks];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    void playTrack(copy[0], copy);
  };

  const handleSave = () => {
    if (tracks.length === 0) return;
    triggerHaptic('light');
    saveTracksAsPlaylist(activeTitle, tracks);
  };

  return (
    <div
      className="fixed inset-0 z-[60] overflow-y-auto overscroll-contain bg-[#09090b] pb-dock"
      style={{ WebkitOverflowScrolling: 'touch' }}
      role="region"
      aria-label={activeTitle}
    >
      {/* Top Bar */}
      <div className="sticky top-0 z-10 flex items-center gap-3 px-4 pt-safe pb-3 bg-[#09090b]/95 border-b border-white/[0.06]">
        <button
          type="button"
          onClick={onClose}
          aria-label="Back to Home"
          className="h-9 w-9 rounded-full bg-white/[0.08] flex items-center justify-center text-white active:scale-95 transition-transform shrink-0"
        >
          <ArrowLeft className="w-4.5 h-4.5" />
        </button>
        <p className="font-display text-[15px] font-bold text-white truncate flex-1">
          {activeTitle}
        </p>
      </div>

      {/* Hero Header */}
      <div className="px-4 pt-5 pb-4 flex flex-col items-center text-center gap-3">
        <div
          className={`w-44 h-44 aspect-square overflow-hidden shadow-2xl border border-white/10 bg-white/[0.05] ${
            isArtist ? 'rounded-full' : 'rounded-2xl'
          }`}
        >
          <TrackArtwork
            src={activeArt}
            alt={activeTitle}
            className={`w-full h-full ${isArtist ? 'rounded-full' : 'rounded-2xl'}`}
          />
        </div>
        <div className="space-y-1 max-w-xs">
          <h1 className="font-display text-[22px] font-extrabold text-white leading-tight">
            {activeTitle}
          </h1>
          {activeSubtitle && (
            <p className="text-[12.5px] text-white/65 line-clamp-2">{activeSubtitle}</p>
          )}
          {tracks.length > 0 && (
            <p className="text-[11px] font-medium text-white/50">
              {tracks.length} {tracks.length === 1 ? 'song' : 'songs'}
            </p>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center justify-center gap-2.5 pt-1">
          <button
            type="button"
            disabled={tracks.length === 0}
            onClick={handlePlayAll}
            className="inline-flex items-center gap-1.5 rounded-full bg-accent px-5 h-10 text-[13px] font-bold shadow-lg active:scale-95 transition-transform disabled:opacity-45"
          >
            <Play className="w-4 h-4 translate-x-[1px]" fill="currentColor" />
            <span>{isArtist ? 'Play Top' : 'Play All'}</span>
          </button>
          <button
            type="button"
            disabled={tracks.length === 0}
            onClick={handleShuffle}
            aria-label="Shuffle"
            className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.10] border border-white/10 px-4 h-10 text-[13px] font-semibold text-white active:scale-95 transition-transform disabled:opacity-45"
          >
            <Shuffle className="w-4 h-4" />
            <span>Shuffle</span>
          </button>
          {!isArtist && (
            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={handleSave}
              aria-label="Save to Library"
              className="inline-flex items-center justify-center rounded-full bg-white/[0.10] border border-white/10 w-10 h-10 text-white active:scale-95 transition-transform disabled:opacity-45"
            >
              <BookmarkPlus className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="px-4 space-y-6">
        {loading ? (
          <div className="py-12 flex flex-col items-center gap-2.5 text-white/65">
            <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-primary)]" />
            <p className="text-[12.5px]">Loading tracks from YouTube Music…</p>
          </div>
        ) : error ? (
          <div className="rounded-2xl bg-white/[0.05] border border-white/10 p-6 text-center space-y-3">
            <p className="text-[13px] text-white/75">{error}</p>
            <button
              type="button"
              onClick={() => void loadDetail(card)}
              className="inline-flex items-center gap-1.5 rounded-full bg-white/12 px-4 py-2 text-[12.5px] font-bold text-white active:scale-95 transition-transform"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          </div>
        ) : (
          <>
            {tracks.length > 0 && (
              <section className="space-y-1">
                {isArtist && (
                  <h2 className="font-display text-[17px] font-bold text-white mb-2">
                    Top Songs
                  </h2>
                )}
                {tracks.map((track: Track) => (
                  <TrackRow
                    key={track.id}
                    track={track}
                    isActive={currentTrack?.id === track.id}
                    isPlaying={isPlaying}
                    onPlay={() => void playTrack(track, tracks)}
                    onMore={() => openActionSheet(track)}
                  />
                ))}
              </section>
            )}

            {detail?.relatedCards && detail.relatedCards.length > 0 && (
              <section className="space-y-2.5 pt-2">
                <h2 className="font-display text-[17px] font-bold text-white">
                  {isArtist ? 'Albums & Releases' : 'More Like This'}
                </h2>
                <div
                  className="flex gap-3 overflow-x-auto no-scrollbar -mx-4 px-4 pb-2"
                  style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
                >
                  {detail.relatedCards.map((rel) => (
                    <button
                      key={rel.id}
                      type="button"
                      onClick={() => onOpenCard(rel)}
                      className="w-[124px] shrink-0 text-left active:scale-[0.97] transition-transform"
                    >
                      <div className="w-[124px] h-[124px] aspect-square rounded-xl overflow-hidden bg-white/[0.05] border border-white/10 mb-2">
                        <img
                          src={rel.artworkUrl}
                          alt={rel.title}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <p className="text-[12.5px] font-semibold text-white truncate">
                        {rel.title}
                      </p>
                      {rel.subtitle && (
                        <p className="text-[11px] text-white/60 truncate mt-0.5">{rel.subtitle}</p>
                      )}
                    </button>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
