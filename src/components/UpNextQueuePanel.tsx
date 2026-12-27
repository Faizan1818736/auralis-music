import { useRef, useState } from 'react';
import {
  ArrowUpToLine,
  BookmarkPlus,
  Check,
  GripVertical,
  ThumbsDown,
  Trash2,
  X,
} from 'lucide-react';
import type { AlgoMode, Track } from '../types/music';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { triggerHaptic } from '../utils/haptics';
import { TrackArtwork } from './TrackArtwork';

const ALGO_OPTIONS: { id: AlgoMode; label: string }[] = [
  { id: 'youtube', label: 'YT Radio' },
  { id: 'spotify', label: 'Spotify' },
  { id: 'hybrid', label: 'Hybrid' },
];

const SWIPE_LOCK_PX = 12;
const SWIPE_REMOVE_PX = 72;

interface QueueSwipeRowProps {
  track: Track;
  queueIdx: number;
  pos: number;
  onPlay: () => void;
  onPromote: () => void;
  onNotInterested: () => void;
  onRemove: () => void;
  onHandlePointerDown: (e: React.PointerEvent<HTMLButtonElement>, pos: number) => void;
  registerRef: (pos: number, el: HTMLDivElement | null) => void;
  isDragging: boolean;
}

function QueueSwipeRow({
  track,
  pos,
  onPlay,
  onPromote,
  onNotInterested,
  onRemove,
  onHandlePointerDown,
  registerRef,
  isDragging,
}: QueueSwipeRowProps) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const removeBgRef = useRef<HTMLDivElement | null>(null);
  const swipeRef = useRef<{
    startX: number;
    startY: number;
    dx: number;
    locked: 'none' | 'x' | 'y';
    swiped: boolean;
  }>({ startX: 0, startY: 0, dx: 0, locked: 'none', swiped: false });

  const resetSwipe = (animate: boolean) => {
    if (innerRef.current) {
      innerRef.current.style.transition = animate
        ? 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)'
        : 'none';
      innerRef.current.style.transform = 'translate3d(0, 0, 0)';
    }
    if (removeBgRef.current) {
      removeBgRef.current.style.transition = animate ? 'opacity 0.18s ease' : 'none';
      removeBgRef.current.style.opacity = '0';
    }
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (isDragging) return;
    const t = e.touches[0];
    if (!t) return;
    swipeRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      dx: 0,
      locked: 'none',
      swiped: false,
    };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (isDragging) return;
    const g = swipeRef.current;
    const t = e.touches[0];
    if (!t || g.locked === 'y') return;

    const rawDx = t.clientX - g.startX;
    const rawDy = t.clientY - g.startY;
    if (g.locked === 'none') {
      if (Math.abs(rawDx) > SWIPE_LOCK_PX && Math.abs(rawDx) > Math.abs(rawDy) * 1.4 && rawDx < 0) {
        g.locked = 'x';
        if (innerRef.current) innerRef.current.style.transition = 'none';
        if (removeBgRef.current) removeBgRef.current.style.transition = 'none';
      } else if (Math.abs(rawDy) > SWIPE_LOCK_PX) {
        g.locked = 'y';
        return;
      } else {
        return;
      }
    }

    const clamped = Math.min(0, Math.max(-96, rawDx));
    g.dx = clamped;
    g.swiped = Math.abs(clamped) > 14;
    if (innerRef.current) {
      innerRef.current.style.transform = `translate3d(${clamped}px, 0, 0)`;
    }
    if (removeBgRef.current) {
      removeBgRef.current.style.opacity = String(Math.min(1, Math.abs(clamped) / SWIPE_REMOVE_PX));
    }
  };

  const handleTouchEnd = () => {
    const g = swipeRef.current;
    if (g.locked === 'x' && Math.abs(g.dx) >= SWIPE_REMOVE_PX) {
      triggerHaptic('light');
      onRemove();
    }
    resetSwipe(true);
    g.locked = 'none';
    g.dx = 0;
    if (g.swiped) {
      window.setTimeout(() => {
        swipeRef.current.swiped = false;
      }, 180);
    }
  };

  return (
    <div
      ref={(el) => registerRef(pos, el)}
      className={`relative overflow-hidden rounded-2xl will-change-transform ${
        isDragging ? 'z-30 shadow-[0_14px_32px_rgba(0,0,0,0.65)] ring-1 ring-[var(--accent-primary)]/50' : ''
      }`}
    >
      {/* Swipe-Left Reveal: Remove indicator */}
      <div
        ref={removeBgRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3.5 opacity-0 bg-rose-500/20 rounded-2xl pl-6"
      >
        <Trash2 className="w-4 h-4 text-rose-300" />
      </div>

      <div
        ref={innerRef}
        className="relative flex items-center gap-1.5 rounded-2xl bg-white/[0.06] hover:bg-white/10 p-2 will-change-transform"
        style={{ transform: 'translate3d(0, 0, 0)' }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={() => resetSwipe(true)}
      >
        {/* Dedicated Grip Handle (`touch-action: none` ONLY on the handle so scrolling stays buttery smooth) */}
        <button
          type="button"
          data-drag-handle="true"
          aria-label={`Drag to reorder ${track.title}`}
          onPointerDown={(e) => onHandlePointerDown(e, pos)}
          style={{ touchAction: 'none' }}
          className="shrink-0 p-1.5 text-white/40 hover:text-white/80 cursor-grab active:cursor-grabbing"
        >
          <GripVertical className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => {
            if (swipeRef.current.swiped) return;
            onPlay();
          }}
          className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
        >
          <TrackArtwork
            src={track.localArtwork || track.artworkUrl}
            fallbackSrc={track.localArtwork ? track.artworkUrl : track.originalArtworkUrl}
            trackId={track.id}
            source={track.source}
            alt={track.title}
            className="w-10 h-10 rounded-lg"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13.5px] font-semibold text-white">{track.title}</p>
            <p className="truncate text-[11.5px] text-white/55">{track.artist}</p>
          </div>
        </button>

        <div className="flex items-center shrink-0">
          {pos > 0 && (
            <button
              type="button"
              onClick={onPromote}
              aria-label="Play next"
              title="Play next"
              className="p-1.5 text-[var(--accent-primary)] hover:text-white transition-colors"
            >
              <ArrowUpToLine className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onNotInterested}
            aria-label="Not interested"
            title="Not interested"
            className="p-1.5 text-white/45 hover:text-rose-300"
          >
            <ThumbsDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onRemove}
            aria-label="Remove from queue"
            className="p-1.5 text-white/45 hover:text-rose-300"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function UpNextQueuePanel() {
  const {
    currentTrack,
    queue,
    currentIndex,
    isPlaying,
    algoMode,
    isRefreshingAlgo,
    switchAlgoMode,
    playTrack,
    promoteToPlayNext,
    removeFromQueueWithUndo,
    reorderQueue,
    clearUpcoming,
    markNotInterested,
  } = usePlayer();
  const { saveTracksAsPlaylist } = useLibrary();

  const [saveOpen, setSaveOpen] = useState(false);
  const [playlistName, setPlaylistName] = useState('');
  const [draggingPos, setDraggingPos] = useState<number | null>(null);

  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const dragStateRef = useRef<{
    active: boolean;
    fromPos: number;
    targetPos: number;
    startY: number;
    rowStride: number;
    pointerId: number;
  }>({
    active: false,
    fromPos: -1,
    targetPos: -1,
    startY: 0,
    rowStride: 64,
    pointerId: -1,
  });

  if (!currentTrack) return null;

  const upcomingQueue = queue
    .map((track, idx) => ({ track, idx }))
    .filter(({ idx }) => idx > currentIndex);

  const openSavePrompt = () => {
    const dateStr = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    setPlaylistName(`Auralis Mix • ${dateStr}`);
    setSaveOpen(true);
  };

  const handleSaveQueue = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = playlistName.trim();
    if (!trimmed) return;
    const toSave = [currentTrack, ...upcomingQueue.map((item) => item.track)];
    saveTracksAsPlaylist(trimmed, toSave);
    setSaveOpen(false);
  };

  // Pure DOM transform drag-to-reorder (zero per-frame React state updates!)
  const handleHandlePointerDown = (e: React.PointerEvent<HTMLButtonElement>, pos: number) => {
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture?.(e.pointerId);

    const rowEl = rowRefs.current[pos];
    const nextEl = rowRefs.current[pos + 1];
    let stride = 62;
    if (rowEl && nextEl) {
      stride = Math.max(48, nextEl.getBoundingClientRect().top - rowEl.getBoundingClientRect().top);
    } else if (rowEl) {
      stride = Math.max(48, rowEl.getBoundingClientRect().height + 6);
    }

    dragStateRef.current = {
      active: true,
      fromPos: pos,
      targetPos: pos,
      startY: e.clientY,
      rowStride: stride,
      pointerId: e.pointerId,
    };
    setDraggingPos(pos);
    triggerHaptic('light');

    const applyVisualTransforms = (dy: number, fromPos: number, targetPos: number) => {
      for (let i = 0; i < upcomingQueue.length; i += 1) {
        const el = rowRefs.current[i];
        if (!el) continue;
        if (i === fromPos) {
          el.style.transition = 'none';
          el.style.transform = `translate3d(0, ${dy}px, 0) scale(1.02)`;
        } else {
          let shift = 0;
          if (fromPos < targetPos && i > fromPos && i <= targetPos) shift = -stride;
          else if (fromPos > targetPos && i >= targetPos && i < fromPos) shift = stride;
          el.style.transition = 'transform 0.16s cubic-bezier(0.22, 1, 0.36, 1)';
          el.style.transform = `translate3d(0, ${shift}px, 0)`;
        }
      }
    };

    const cleanupVisualTransforms = () => {
      for (let i = 0; i < rowRefs.current.length; i += 1) {
        const el = rowRefs.current[i];
        if (!el) continue;
        el.style.transition = 'none';
        el.style.transform = 'translate3d(0, 0, 0)';
      }
    };

    const onMove = (ev: PointerEvent) => {
      const ds = dragStateRef.current;
      if (!ds.active || ev.pointerId !== ds.pointerId) return;
      const dy = ev.clientY - ds.startY;
      const deltaSlots = Math.round(dy / ds.rowStride);
      const nextTarget = Math.max(0, Math.min(upcomingQueue.length - 1, ds.fromPos + deltaSlots));
      ds.targetPos = nextTarget;
      applyVisualTransforms(dy, ds.fromPos, nextTarget);
    };

    const onEnd = (ev: PointerEvent) => {
      const ds = dragStateRef.current;
      if (!ds.active || ev.pointerId !== ds.pointerId) return;
      ds.active = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      cleanupVisualTransforms();
      setDraggingPos(null);

      if (ds.targetPos !== ds.fromPos) {
        const fromItem = upcomingQueue[ds.fromPos];
        const toItem = upcomingQueue[ds.targetPos];
        if (fromItem && toItem) {
          reorderQueue(fromItem.idx, toItem.idx);
        }
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  return (
    <div
      data-queue-dragging={draggingPos !== null ? 'true' : undefined}
      className="h-full min-h-0 flex flex-col overflow-hidden"
    >
      {/* Pinned Compact 3-Segment Algorithm Switcher Pill */}
      <div className="shrink-0 pt-1 pb-3">
        <div className="flex items-center gap-1 rounded-full bg-white/[0.08] border border-white/10 p-1">
          {ALGO_OPTIONS.map((opt) => {
            const active = algoMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => void switchAlgoMode(opt.id)}
                className={`flex-1 rounded-full py-1.5 px-2 text-[11.5px] font-bold transition-colors active:scale-95 ${
                  active
                    ? 'bg-[var(--accent-primary)] text-[#06090f] shadow-sm'
                    : 'text-white/70 hover:text-white'
                } ${active && isRefreshingAlgo ? 'animate-pulse' : ''}`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div
        data-swipe-scroll-container="true"
        className="flex-1 min-h-0 overflow-y-auto no-scrollbar space-y-4 pb-2"
      >
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-white/50 mb-2">
            Playing Now
          </p>
        <div className="ios-surface rounded-2xl p-2.5 flex items-center gap-3">
          <TrackArtwork
            src={currentTrack.localArtwork || currentTrack.artworkUrl}
            fallbackSrc={currentTrack.localArtwork ? currentTrack.artworkUrl : currentTrack.originalArtworkUrl}
            trackId={currentTrack.id}
            source={currentTrack.source}
            alt={currentTrack.title}
            className="w-11 h-11 rounded-xl"
            isActive
            isPlaying={isPlaying}
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-[var(--accent-primary)]">
              {currentTrack.title}
            </p>
            <p className="truncate text-xs text-white/60">{currentTrack.artist}</p>
          </div>
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between gap-2 mb-2">
          <p className="text-[11px] font-bold uppercase tracking-wider text-white/50 truncate">
            Up Next ({upcomingQueue.length})
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={openSavePrompt}
              className="inline-flex items-center gap-1 rounded-full bg-white/[0.08] hover:bg-white/15 border border-white/10 px-2.5 py-1 text-[11px] font-semibold text-white/90 active:scale-95 transition-transform"
            >
              <BookmarkPlus className="w-3 h-3 text-[var(--accent-primary)]" />
              Save
            </button>
            {upcomingQueue.length > 0 && (
              <button
                type="button"
                onClick={clearUpcoming}
                className="text-[11.5px] font-semibold text-white/55 hover:text-white px-1"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Inline Save Queue as Playlist Prompt */}
        {saveOpen && (
          <form
            onSubmit={handleSaveQueue}
            className="mb-3 flex items-center gap-2 rounded-2xl bg-white/[0.08] border border-white/15 p-2"
          >
            <input
              type="text"
              value={playlistName}
              onChange={(e) => setPlaylistName(e.target.value)}
              placeholder="Playlist name…"
              autoFocus
              className="flex-1 min-w-0 bg-transparent px-2 py-1 text-[13px] font-medium text-white placeholder:text-white/40 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!playlistName.trim()}
              aria-label="Save playlist"
              className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-[var(--accent-primary)] px-3 py-1.5 text-[12px] font-bold text-[#06090f] disabled:opacity-40"
            >
              <Check className="w-3.5 h-3.5" />
              Save
            </button>
            <button
              type="button"
              onClick={() => setSaveOpen(false)}
              aria-label="Cancel"
              className="shrink-0 p-1.5 rounded-full text-white/55 hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </form>
        )}

        {isRefreshingAlgo && upcomingQueue.length === 0 ? (
          <div className="space-y-2 py-2">
            {[0, 1, 2, 3].map((k) => (
              <div key={k} className="h-14 rounded-2xl bg-white/[0.06] animate-pulse" />
            ))}
          </div>
        ) : upcomingQueue.length === 0 ? (
          <p className="py-10 text-center text-sm text-white/50">
            Auto-related tracks will queue up here.
          </p>
        ) : (
          <div
            className={`space-y-1.5 transition-opacity ${
              isRefreshingAlgo ? 'opacity-65' : 'opacity-100'
            }`}
          >
            {upcomingQueue.map(({ track, idx }, pos) => (
              <QueueSwipeRow
                key={`${track.id}-${idx}`}
                track={track}
                queueIdx={idx}
                pos={pos}
                onPlay={() => playTrack(track, queue)}
                onPromote={() => promoteToPlayNext(idx)}
                onNotInterested={() => markNotInterested(track)}
                onRemove={() => removeFromQueueWithUndo(idx)}
                onHandlePointerDown={handleHandlePointerDown}
                registerRef={(p, el) => {
                  rowRefs.current[p] = el;
                }}
                isDragging={draggingPos === pos}
              />
            ))}
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
