import { memo } from 'react';
import { MoreVertical } from 'lucide-react';
import type { Track } from '../types/music';
import { formatTime } from '../utils/format';
import { TrackArtwork } from './TrackArtwork';

interface TrackRowProps {
  track: Track;
  isActive: boolean;
  isPlaying: boolean;
  onPlay: () => void;
  onMore: () => void;
  showDuration?: boolean;
}

export const TrackRow = memo(function TrackRow({
  track,
  isActive,
  isPlaying,
  onPlay,
  onMore,
  showDuration = true,
}: TrackRowProps) {
  return (
    <div
      className={`track-row-perf group flex items-center gap-3 px-2.5 py-2 rounded-2xl transition-colors transition-transform duration-150 active:scale-[0.985] cursor-pointer ${
        isActive ? 'bg-white/10' : 'hover:bg-white/[0.06] active:bg-white/10'
      }`}
      onClick={onPlay}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPlay();
        }
      }}
    >
      <TrackArtwork
        src={track.localArtwork || track.artworkUrl}
        fallbackSrc={track.localArtwork ? track.artworkUrl : track.originalArtworkUrl}
        alt={track.title}
        className="w-12 h-12 rounded-xl shadow-md"
        isActive={isActive}
        isPlaying={isPlaying}
      />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <p
            className={`truncate text-[15px] font-semibold leading-snug ${
              isActive ? 'text-[var(--accent-primary)]' : 'text-white/95'
            }`}
          >
            {track.title}
          </p>
        </div>

        <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
          <p className="truncate text-[13px] text-white/65">{track.artist}</p>
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {showDuration && track.durationSec > 0 && (
          <span className="hidden sm:inline text-xs text-white/55 tabular-nums pr-1">
            {formatTime(track.durationSec)}
          </span>
        )}
        <button
          type="button"
          aria-label={`More options for ${track.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onMore();
          }}
          className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full text-white/65 hover:text-white hover:bg-white/10 active:scale-90 transition-colors transition-transform"
        >
          <MoreVertical className="w-[18px] h-[18px]" />
        </button>
      </div>
    </div>
  );
});
