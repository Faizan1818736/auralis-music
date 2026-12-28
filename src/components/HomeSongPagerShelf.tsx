import { memo, useMemo } from 'react';
import { MoreVertical } from 'lucide-react';
import type { Track } from '../types/music';
import { triggerHaptic } from '../utils/haptics';
import { TrackArtwork } from './TrackArtwork';

interface HomeSongPagerShelfProps {
  id: string;
  title: string;
  subtitle?: string;
  tracks: Track[];
  currentTrackId?: string;
  isPlaying: boolean;
  isYtmStyle?: boolean;
  onPlayTrack: (track: Track) => void;
  onPlayAll: (tracks: Track[]) => void;
  onMore: (track: Track) => void;
}

const ROWS_PER_PAGE = 4;

/**
 * YouTube Music-style horizontal swipeable song shelf displaying 4 compact stacked rows
 * per page with the next column peeking slightly on the right edge + a rounded "Play all" pill.
 */
export const HomeSongPagerShelf = memo(function HomeSongPagerShelf({
  id,
  title,
  subtitle,
  tracks,
  currentTrackId,
  isPlaying,
  isYtmStyle = false,
  onPlayTrack,
  onPlayAll,
  onMore,
}: HomeSongPagerShelfProps) {
  const pages = useMemo(() => {
    const out: Track[][] = [];
    for (let i = 0; i < tracks.length; i += ROWS_PER_PAGE) {
      out.push(tracks.slice(i, i + ROWS_PER_PAGE));
    }
    return out;
  }, [tracks]);

  if (tracks.length === 0) return null;

  return (
    <section aria-labelledby={id} className="space-y-2.5">
      {/* Header Row: bold shelf title + rounded "Play all" pill */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2
            id={id}
            className={`font-display font-bold tracking-tight text-white leading-tight truncate ${
              isYtmStyle ? 'text-[19px]' : 'text-[18px]'
            }`}
          >
            {title}
          </h2>
          {subtitle && (
            <p className="text-[11.5px] text-white/60 mt-0.5 truncate">{subtitle}</p>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            triggerHaptic('light');
            onPlayAll(tracks);
          }}
          className="shrink-0 whitespace-nowrap rounded-full border border-white/[0.18] bg-white/[0.04] px-3 py-1 text-[12px] font-semibold text-white/95 hover:bg-white/[0.10] active:scale-95 transition-transform transition-colors"
        >
          Play all
        </button>
      </div>

      {/* Horizontal swipeable multi-row pages with right-edge peek */}
      <div
        className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1"
        style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
      >
        {pages.map((pageTracks, pageIdx) => (
          <div
            key={`${id}-page-${pageIdx}`}
            className={`${
              pages.length > 1 ? 'w-[86%] sm:w-[82%]' : 'w-full'
            } shrink-0 snap-start space-y-1`}
          >
            {pageTracks.map((track) => {
              const isActive = currentTrackId === track.id;
              const metaLine = track.playsLabel
                ? `${track.artist} · ${track.playsLabel}`
                : track.artist;

              return (
                <div
                  key={`${id}-${track.id}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => onPlayTrack(track)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onPlayTrack(track);
                    }
                  }}
                  className={`flex items-center gap-3 rounded-xl px-1.5 py-1.5 cursor-pointer transition-colors ${
                    isActive
                      ? 'bg-white/[0.10]'
                      : 'hover:bg-white/[0.06] active:bg-white/[0.10]'
                  }`}
                >
                  <TrackArtwork
                    src={track.localArtwork || track.artworkUrl}
                    fallbackSrc={track.localArtwork ? track.artworkUrl : track.originalArtworkUrl}
                    trackId={track.id}
                    source={track.source}
                    title={track.title}
                    artist={track.artist}
                    album={track.album}
                    folder={track.sourceDetail}
                    localUri={track.streamUrl}
                    alt={track.title}
                    className="w-[46px] h-[46px] rounded-lg shrink-0 shadow-sm"
                    isActive={isActive}
                    isPlaying={isPlaying}
                  />

                  <div className="min-w-0 flex-1">
                    <p
                      className={`truncate text-[14px] font-semibold leading-snug ${
                        isActive ? 'text-[var(--accent-primary)]' : 'text-white/95'
                      }`}
                    >
                      {track.title}
                    </p>
                    <p className="truncate text-[12px] text-white/60 leading-snug mt-0.5">
                      {metaLine}
                    </p>
                  </div>

                  <button
                    type="button"
                    aria-label={`More options for ${track.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMore(track);
                    }}
                    className="shrink-0 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full text-white/60 hover:text-white hover:bg-white/10 active:scale-90 transition-colors transition-transform"
                  >
                    <MoreVertical className="w-[17px] h-[17px]" />
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
});
