import { memo, useRef } from 'react';
import { ListPlus, MoreVertical } from 'lucide-react';
import type { Track } from '../types/music';
import { usePlayer } from '../context/PlayerContext';
import { formatTime } from '../utils/format';
import { triggerHaptic } from '../utils/haptics';
import { TrackArtwork } from './TrackArtwork';

interface TrackRowProps {
  track: Track;
  isActive: boolean;
  isPlaying: boolean;
  onPlay: () => void;
  onMore: () => void;
  showDuration?: boolean;
}

const SWIPE_LOCK_PX = 12;
const SWIPE_TRIGGER_PX = 70;
const MAX_SWIPE_PX = 96;

export const TrackRow = memo(function TrackRow({
  track,
  isActive,
  isPlaying,
  onPlay,
  onMore,
  showDuration = true,
}: TrackRowProps) {
  const { addToQueue } = usePlayer();
  const rowRef = useRef<HTMLDivElement | null>(null);
  const bgRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<{
    startX: number;
    startY: number;
    dx: number;
    locked: 'none' | 'x' | 'y';
    swiped: boolean;
  }>({ startX: 0, startY: 0, dx: 0, locked: 'none', swiped: false });

  const resetRow = (animate: boolean) => {
    const el = rowRef.current;
    const bg = bgRef.current;
    if (el) {
      el.style.transition = animate ? 'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)' : 'none';
      el.style.transform = 'translate3d(0, 0, 0)';
    }
    if (bg) {
      bg.style.transition = animate ? 'opacity 0.2s ease' : 'none';
      bg.style.opacity = '0';
    }
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    if (!t) return;
    gestureRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      dx: 0,
      locked: 'none',
      swiped: false,
    };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    const t = e.touches[0];
    if (!t || g.locked === 'y') return;

    const rawDx = t.clientX - g.startX;
    const rawDy = t.clientY - g.startY;

    if (g.locked === 'none') {
      if (Math.abs(rawDx) > SWIPE_LOCK_PX && Math.abs(rawDx) > Math.abs(rawDy) * 1.4 && rawDx > 0) {
        g.locked = 'x';
        if (rowRef.current) rowRef.current.style.transition = 'none';
        if (bgRef.current) bgRef.current.style.transition = 'none';
      } else if (Math.abs(rawDy) > SWIPE_LOCK_PX) {
        g.locked = 'y';
        return;
      } else {
        return;
      }
    }

    const clamped = Math.max(0, Math.min(MAX_SWIPE_PX, rawDx));
    g.dx = clamped;
    g.swiped = clamped > 16;
    if (rowRef.current) {
      rowRef.current.style.transform = `translate3d(${clamped}px, 0, 0)`;
    }
    if (bgRef.current) {
      bgRef.current.style.opacity = String(Math.min(1, clamped / SWIPE_TRIGGER_PX));
    }
  };

  const handleTouchEnd = () => {
    const g = gestureRef.current;
    if (g.locked === 'x' && g.dx >= SWIPE_TRIGGER_PX) {
      triggerHaptic('light');
      addToQueue(track);
    }
    resetRow(true);
    g.locked = 'none';
    g.dx = 0;
    if (g.swiped) {
      window.setTimeout(() => {
        gestureRef.current.swiped = false;
      }, 200);
    }
  };

  return (
    <div className="relative overflow-hidden rounded-2xl">
      {/* Swipe-Right Reveal: Add to Queue Accent Pill */}
      <div
        ref={bgRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 opacity-0"
      >
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[rgba(var(--accent-rgb),0.22)] border border-[var(--accent-primary)]/45 px-2.5 py-1 text-[11px] font-bold text-[var(--accent-primary)]">
          <ListPlus className="w-3.5 h-3.5" />
          Queue
        </span>
      </div>

      <div
        ref={rowRef}
        className={`track-row-perf group relative flex items-center gap-3 px-2.5 py-2 rounded-2xl transition-colors duration-150 cursor-pointer will-change-transform ${
          isActive ? 'bg-white/10' : 'hover:bg-white/[0.06] active:bg-white/10'
        }`}
        style={{ transform: 'translate3d(0, 0, 0)' }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={() => resetRow(true)}
        onClick={() => {
          if (gestureRef.current.swiped) return;
          onPlay();
        }}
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
          trackId={track.id}
          source={track.source}
          title={track.title}
          artist={track.artist}
          album={track.album}
          folder={track.sourceDetail}
          localUri={track.streamUrl}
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
    </div>
  );
});
