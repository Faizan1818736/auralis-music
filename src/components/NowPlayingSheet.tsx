import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  Download,
  Heart,
  ListMusic,
  Loader2,
  MicVocal,
  MoreVertical,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { LyricsData } from '../types/music';
import { fetchSyncedLyrics } from '../services/lyricsApi';
import { getOfflineBlobRecord } from '../services/downloadStore';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useTheme } from '../context/ThemeContext';
import { formatTime } from '../utils/format';
import { TrackArtwork } from './TrackArtwork';

type SheetMode = 'artwork' | 'lyrics' | 'queue';

export function NowPlayingSheet() {
  const {
    currentTrack,
    queue,
    currentIndex,
    isPlaying,
    isLoadingAudio,
    currentTime,
    duration,
    volume,
    shuffle,
    repeat,
    isNowPlayingOpen,
    playbackError,
    clearPlaybackError,
    closeNowPlaying,
    playTrack,
    togglePlayPause,
    playNextTrack,
    playPrevTrack,
    seekTo,
    setVolume,
    toggleShuffle,
    cycleRepeat,
    removeFromQueue,
    moveQueueItem,
    clearUpcoming,
  } = usePlayer();

  const {
    isLiked,
    toggleLike,
    isDownloaded,
    downloadingIds,
    downloadTrack,
    removeDownload,
    openActionSheet,
  } = useLibrary();
  const { adaptivePalette } = useTheme();

  const [mode, setMode] = useState<SheetMode>('artwork');
  const [lyrics, setLyrics] = useState<LyricsData | null>(null);
  const [loadingLyrics, setLoadingLyrics] = useState(false);

  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubValue, setScrubValue] = useState(0);

  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const touchStartYRef = useRef<number | null>(null);

  const activeLyricRef = useRef<HTMLButtonElement | null>(null);
  const lyricsContainerRef = useRef<HTMLDivElement | null>(null);
  const userScrollingLyricsRef = useRef(0);

  useEffect(() => {
    if (isNowPlayingOpen) {
      setDragY(0);
      setIsDragging(false);
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isNowPlayingOpen]);

  // Fetch synced lyrics (preferring offline bundled lyrics when downloaded)
  useEffect(() => {
    if (!currentTrack || !isNowPlayingOpen) return;
    let cancelled = false;
    setLoadingLyrics(true);

    (async () => {
      try {
        const offline = await getOfflineBlobRecord(currentTrack.id);
        if (offline?.lyrics && (offline.lyrics.synced || offline.lyrics.plainText)) {
          if (!cancelled) setLyrics(offline.lyrics);
          return;
        }
        if (currentTrack.source === 'local') {
          if (!cancelled) setLyrics({ synced: false, lines: [], source: 'none' });
          return;
        }
        const data = await fetchSyncedLyrics(currentTrack);
        if (!cancelled) setLyrics(data);
      } finally {
        if (!cancelled) setLoadingLyrics(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, isNowPlayingOpen]);

  const activeLyricIdx = useMemo(() => {
    if (!lyrics?.synced || lyrics.lines.length === 0) return -1;
    const t = isScrubbing ? scrubValue : currentTime;
    let idx = -1;
    for (let i = 0; i < lyrics.lines.length; i += 1) {
      if (lyrics.lines[i].timeSec <= t + 0.18) idx = i;
      else break;
    }
    return idx;
  }, [lyrics, currentTime, isScrubbing, scrubValue]);

  useEffect(() => {
    if (mode !== 'lyrics' || activeLyricIdx < 0) return;
    if (Date.now() - userScrollingLyricsRef.current < 3500) return;
    activeLyricRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [activeLyricIdx, mode]);

  useEffect(() => {
    if (!isNowPlayingOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeNowPlaying();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isNowPlayingOpen, closeNowPlaying]);

  if (!isNowPlayingOpen || !currentTrack) return null;

  const effectiveDuration = Math.max(duration || currentTrack.durationSec || 0, 1);
  const displayTime = isScrubbing ? scrubValue : currentTime;
  const progressPct = Math.min(100, Math.max(0, (displayTime / effectiveDuration) * 100));
  const liked = isLiked(currentTrack.id);
  const downloaded = isDownloaded(currentTrack.id);
  const isDownloading = downloadingIds.has(currentTrack.id);

  const handleHeaderTouchStart = (e: React.TouchEvent) => {
    touchStartYRef.current = e.touches[0].clientY;
    setIsDragging(true);
  };

  const handleHeaderTouchMove = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null) return;
    const delta = e.touches[0].clientY - touchStartYRef.current;
    if (delta > 0) setDragY(delta);
  };

  const handleHeaderTouchEnd = () => {
    if (dragY > 115) closeNowPlaying();
    setDragY(0);
    setIsDragging(false);
    touchStartYRef.current = null;
  };

  const handleScrubCommit = (val: number) => {
    setIsScrubbing(false);
    seekTo(val);
  };

  const sourceBadge =
    currentTrack.source === 'local'
      ? currentTrack.sourceDetail || 'Local Device'
      : currentTrack.source === 'youtube'
        ? currentTrack.sourceDetail || 'YouTube · Audio'
        : currentTrack.sourceDetail || `JioSaavn · ${currentTrack.qualityLabel.replace('k', ' kbps')}`;

  const upcomingQueue = queue
    .map((track, idx) => ({ track, idx }))
    .filter(({ idx }) => idx > currentIndex);

  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col overflow-hidden bg-[#06070a]"
      style={{
        transform: `translate3d(0, ${dragY}px, 0)`,
        transition: isDragging ? 'none' : 'transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)',
        animation: 'slideUpSheet 0.42s cubic-bezier(0.22, 1, 0.36, 1) both',
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Now Playing"
    >
      {/* Static Ambient Cover-Tinted Glow */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          className="absolute inset-0 scale-125 opacity-30 blur-3xl transition-opacity duration-700"
          style={{
            backgroundImage: `url("${currentTrack.artworkUrl}")`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
          }}
        />
        <div
          className="ambient-orb"
          style={{
            width: '78vmax',
            height: '78vmax',
            top: '-24vmax',
            left: '-20vmax',
            opacity: 0.62,
            background: `radial-gradient(circle, rgba(${adaptivePalette.primaryRgb}, 0.64) 0%, rgba(${adaptivePalette.primaryRgb}, 0.14) 42%, transparent 72%)`,
          }}
        />
        <div
          className="ambient-orb"
          style={{
            width: '70vmax',
            height: '70vmax',
            bottom: '-24vmax',
            right: '-18vmax',
            opacity: 0.52,
            background: `radial-gradient(circle, rgba(${adaptivePalette.secondaryRgb}, 0.55) 0%, rgba(${adaptivePalette.secondaryRgb}, 0.12) 42%, transparent 72%)`,
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(6,7,11,0.46) 0%, rgba(6,7,11,0.72) 55%, rgba(6,7,11,0.94) 100%)',
          }}
        />
      </div>

      {/* Dedicated Floating Error Pill (top-14, z-50, never overlaps title/controls) */}
      {playbackError && (
        <div className="absolute top-14 inset-x-4 z-50 flex justify-center pointer-events-none animate-fade-in">
          <div className="pointer-events-auto max-w-[420px] flex items-center gap-2 rounded-full bg-rose-950/90 border border-rose-400/35 px-3.5 py-2 text-[12px] font-semibold text-rose-100 shadow-2xl">
            <span className="truncate">{playbackError}</span>
            <button
              type="button"
              onClick={clearPlaybackError}
              aria-label="Dismiss error"
              className="p-0.5 rounded-full hover:bg-white/15 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content Container */}
      <div className="relative z-10 flex h-full w-full max-w-[520px] mx-auto flex-col gap-4 px-6 pt-safe pb-safe">
        {/* Top Bar */}
        <div
          className="pt-1 pb-1 shrink-0 touch-none"
          onTouchStart={handleHeaderTouchStart}
          onTouchMove={handleHeaderTouchMove}
          onTouchEnd={handleHeaderTouchEnd}
        >
          <div className="mx-auto mb-2.5 h-1.5 w-11 rounded-full bg-white/30" />
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={closeNowPlaying}
              aria-label="Collapse now playing"
              className="p-2 -ml-2 rounded-full text-white/80 hover:text-white hover:bg-white/10 active:scale-90 transition shrink-0"
            >
              <ChevronDown className="w-6 h-6" />
            </button>

            <div className="text-center min-w-0 px-2 flex-1">
              <p className="text-[10.5px] font-bold tracking-[0.14em] uppercase text-white/60 leading-none">
                Now Playing
              </p>
              <span className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-white/10 border border-white/15 px-2.5 py-[2px] text-[10.5px] font-semibold text-white/90 max-w-full truncate">
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{
                    backgroundColor:
                      currentTrack.source === 'youtube'
                        ? '#f87171'
                        : currentTrack.source === 'local'
                          ? '#34d399'
                          : adaptivePalette.primary,
                  }}
                />
                {sourceBadge}
              </span>
            </div>

            <button
              type="button"
              onClick={() => openActionSheet(currentTrack)}
              aria-label="Track options"
              className="p-2 -mr-2 rounded-full text-white/80 hover:text-white hover:bg-white/10 active:scale-90 transition shrink-0"
            >
              <MoreVertical className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Center Stage */}
        <div className="flex-1 min-h-0 flex flex-col justify-center overflow-hidden">
          {mode === 'artwork' && (
            <div
              className="flex items-center justify-center h-full py-1"
              onTouchStart={handleHeaderTouchStart}
              onTouchMove={handleHeaderTouchMove}
              onTouchEnd={handleHeaderTouchEnd}
            >
              <div
                className="w-[min(72vw,34vh,290px)] aspect-square shrink-0 transition-transform duration-500"
                style={{
                  transform: isPlaying ? 'scale(1)' : 'scale(0.88)',
                  transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
                  boxShadow: isPlaying
                    ? `0 24px 56px -10px rgba(${adaptivePalette.primaryRgb}, 0.50), 0 18px 42px rgba(0, 0, 0, 0.65)`
                    : '0 14px 30px rgba(0, 0, 0, 0.5)',
                  borderRadius: '26px',
                }}
              >
                <TrackArtwork
                  src={currentTrack.artworkUrl}
                  fallbackSrc={currentTrack.originalArtworkUrl}
                  alt={currentTrack.title}
                  className="w-full h-full rounded-[26px] border border-white/15"
                />
              </div>
            </div>
          )}

          {mode === 'lyrics' && (
            <div
              ref={lyricsContainerRef}
              onScroll={() => {
                userScrollingLyricsRef.current = Date.now();
              }}
              onTouchStart={() => {
                userScrollingLyricsRef.current = Date.now();
              }}
              className="h-full overflow-y-auto no-scrollbar py-8 px-1"
              style={{
                maskImage:
                  'linear-gradient(to bottom, transparent 0%, black 14%, black 86%, transparent 100%)',
                WebkitMaskImage:
                  'linear-gradient(to bottom, transparent 0%, black 14%, black 86%, transparent 100%)',
              }}
            >
              {loadingLyrics ? (
                <div className="h-full flex flex-col items-center justify-center gap-3 text-white/60">
                  <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-primary)]" />
                  <p className="text-sm font-medium">Fetching live synced lyrics…</p>
                </div>
              ) : lyrics?.synced && lyrics.lines.length > 0 ? (
                <div className="flex flex-col gap-5 py-8">
                  {lyrics.lines.map((line, idx) => {
                    const isActive = idx === activeLyricIdx;
                    const isPast = idx < activeLyricIdx;
                    return (
                      <button
                        key={`${line.timeSec}-${idx}`}
                        ref={isActive ? activeLyricRef : null}
                        type="button"
                        onClick={() => {
                          userScrollingLyricsRef.current = 0;
                          seekTo(line.timeSec);
                        }}
                        className={`lyric-line text-left font-display font-extrabold tracking-tight leading-[1.2] cursor-pointer ${
                          isActive
                            ? 'lyric-line-active text-[25px] sm:text-[28px] scale-[1.02] origin-left'
                            : isPast
                              ? 'lyric-line-inactive text-[20px] sm:text-[22px] text-white/50'
                              : 'lyric-line-inactive text-[20px] sm:text-[22px] text-white/60'
                        }`}
                      >
                        {line.text}
                      </button>
                    );
                  })}
                  <p className="text-[11px] text-white/35 pt-8">
                    Synced lyrics via LRCLIB · Tap any line to seek
                  </p>
                </div>
              ) : lyrics?.plainText ? (
                <div className="space-y-4 py-6">
                  <p className="text-xs font-semibold uppercase tracking-wider text-white/45">
                    Lyrics (unsynced)
                  </p>
                  <p className="whitespace-pre-line text-[17px] font-semibold leading-relaxed text-white/85">
                    {lyrics.plainText}
                  </p>
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-center px-4">
                  <MicVocal className="w-10 h-10 text-white/25 mb-3" />
                  <p className="font-display text-lg font-bold text-white/85">
                    No lyrics available
                  </p>
                  <p className="text-sm text-white/50 mt-1">
                    {currentTrack.source === 'local'
                      ? 'Offline local file — no synced lyrics attached.'
                      : "LRCLIB didn't have synced lyrics for this track yet."}
                  </p>
                </div>
              )}
            </div>
          )}

          {mode === 'queue' && (
            <div className="h-full overflow-y-auto no-scrollbar py-1 space-y-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-white/50 mb-2">
                  Playing Now
                </p>
                <div className="ios-surface rounded-2xl p-2.5 flex items-center gap-3">
                  <TrackArtwork
                    src={currentTrack.artworkUrl}
                    fallbackSrc={currentTrack.originalArtworkUrl}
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
                <div className="flex items-center justify-between mb-2">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-white/50">
                    Up Next ({upcomingQueue.length})
                  </p>
                  {upcomingQueue.length > 0 && (
                    <button
                      type="button"
                      onClick={clearUpcoming}
                      className="text-[11.5px] font-semibold text-white/55 hover:text-white"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {upcomingQueue.length === 0 ? (
                  <p className="py-10 text-center text-sm text-white/50">
                    Auto-related tracks will queue up here.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {upcomingQueue.map(({ track, idx }, pos) => (
                      <div
                        key={`${track.id}-${idx}`}
                        className="flex items-center gap-2 rounded-2xl bg-white/[0.05] hover:bg-white/10 p-2 transition"
                      >
                        <button
                          type="button"
                          onClick={() => playTrack(track, queue)}
                          className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                        >
                          <TrackArtwork
                            src={track.artworkUrl}
                            fallbackSrc={track.originalArtworkUrl}
                            alt={track.title}
                            className="w-10 h-10 rounded-lg"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[13.5px] font-semibold text-white">
                              {track.title}
                            </p>
                            <p className="truncate text-[11.5px] text-white/55">
                              {track.artist}
                            </p>
                          </div>
                        </button>

                        <div className="flex items-center shrink-0">
                          <button
                            type="button"
                            disabled={pos === 0}
                            onClick={() => moveQueueItem(idx, idx - 1)}
                            aria-label="Move up"
                            className="p-1.5 text-white/45 hover:text-white disabled:opacity-20"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={pos === upcomingQueue.length - 1}
                            onClick={() => moveQueueItem(idx, idx + 1)}
                            aria-label="Move down"
                            className="p-1.5 text-white/45 hover:text-white disabled:opacity-20"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeFromQueue(idx)}
                            aria-label="Remove from queue"
                            className="p-1.5 text-white/45 hover:text-rose-300"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Bottom Controls */}
        <div className="shrink-0 space-y-3.5 pb-1">
          {/* Title, Artist, Download & Like */}
          <div className="flex items-center justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <h2 className="truncate font-display text-[21px] sm:text-[23px] font-extrabold text-white leading-tight">
                {currentTrack.title}
              </h2>
              <p className="truncate text-[14.5px] font-medium text-white/68 mt-0.5">
                {currentTrack.artist}
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {currentTrack.source !== 'local' && (
                <button
                  type="button"
                  disabled={isDownloading}
                  onClick={() =>
                    downloaded ? removeDownload(currentTrack.id) : downloadTrack(currentTrack)
                  }
                  aria-label={downloaded ? 'Remove offline download' : 'Download offline'}
                  className={`h-10 w-10 rounded-full flex items-center justify-center bg-white/10 hover:bg-white/18 active:scale-90 transition ${
                    downloaded ? 'text-emerald-400' : 'text-white/80'
                  }`}
                >
                  {isDownloading ? (
                    <Loader2 className="w-[18px] h-[18px] animate-spin" />
                  ) : downloaded ? (
                    <CheckCircle2 className="w-[18px] h-[18px]" />
                  ) : (
                    <Download className="w-[18px] h-[18px]" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => toggleLike(currentTrack)}
                aria-label={liked ? 'Unlike track' : 'Like track'}
                className={`h-10 w-10 rounded-full flex items-center justify-center bg-white/10 hover:bg-white/18 active:scale-90 transition ${
                  liked ? 'text-[var(--accent-primary)]' : 'text-white/80'
                }`}
              >
                <Heart className="w-5 h-5" fill={liked ? 'currentColor' : 'none'} />
              </button>
            </div>
          </div>

          {/* Scrub Bar */}
          <div>
            <div className="relative h-6 flex items-center">
              <div className="w-full h-[6px] rounded-full bg-white/18 overflow-hidden shadow-inner">
                <div
                  className="h-full rounded-full transition-[width] duration-100"
                  style={{
                    width: `${progressPct}%`,
                    background: 'linear-gradient(90deg, rgba(255,255,255,0.75), #ffffff)',
                    boxShadow: `0 0 12px rgba(${adaptivePalette.primaryRgb}, 0.65)`,
                  }}
                />
              </div>
              <input
                type="range"
                aria-label="Seek position"
                min={0}
                max={effectiveDuration}
                step={0.1}
                value={Math.min(displayTime, effectiveDuration)}
                onChange={(e) => {
                  setIsScrubbing(true);
                  setScrubValue(Number(e.target.value));
                }}
                onMouseUp={(e) => handleScrubCommit(Number((e.target as HTMLInputElement).value))}
                onTouchEnd={(e) => handleScrubCommit(Number((e.target as HTMLInputElement).value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
            <div className="flex justify-between text-[12px] font-medium text-white/55 tabular-nums -mt-1">
              <span>{formatTime(displayTime)}</span>
              <span>-{formatTime(Math.max(0, effectiveDuration - displayTime))}</span>
            </div>
          </div>

          {/* Transport Controls */}
          <div className="flex items-center justify-between px-1">
            <button
              type="button"
              onClick={toggleShuffle}
              aria-label="Toggle shuffle"
              className={`p-2.5 rounded-full active:scale-90 transition ${
                shuffle ? 'text-[var(--accent-primary)] bg-white/10' : 'text-white/60 hover:text-white'
              }`}
            >
              <Shuffle className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={playPrevTrack}
              aria-label="Previous track"
              className="p-3 rounded-full text-white hover:bg-white/10 active:scale-90 transition"
            >
              <SkipBack className="w-7 h-7" fill="currentColor" />
            </button>

            <button
              type="button"
              onClick={togglePlayPause}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="w-[70px] h-[70px] rounded-full flex items-center justify-center bg-white text-[#07090d] shadow-2xl active:scale-92 transition-transform"
              style={{
                boxShadow: `0 12px 32px rgba(${adaptivePalette.primaryRgb}, 0.40)`,
              }}
            >
              {isLoadingAudio ? (
                <Loader2 className="w-7 h-7 animate-spin" />
              ) : isPlaying ? (
                <Pause className="w-7 h-7" fill="currentColor" />
              ) : (
                <Play className="w-7 h-7 translate-x-[2px]" fill="currentColor" />
              )}
            </button>

            <button
              type="button"
              onClick={playNextTrack}
              aria-label="Next track"
              className="p-3 rounded-full text-white hover:bg-white/10 active:scale-90 transition"
            >
              <SkipForward className="w-7 h-7" fill="currentColor" />
            </button>

            <button
              type="button"
              onClick={cycleRepeat}
              aria-label={`Repeat mode: ${repeat}`}
              className={`p-2.5 rounded-full active:scale-90 transition ${
                repeat !== 'off'
                  ? 'text-[var(--accent-primary)] bg-white/10'
                  : 'text-white/60 hover:text-white'
              }`}
            >
              {repeat === 'one' ? (
                <Repeat1 className="w-5 h-5" />
              ) : (
                <Repeat className="w-5 h-5" />
              )}
            </button>
          </div>

          {/* Volume Bar (Desktop / Tablet) */}
          <div className="hidden sm:flex items-center gap-2.5 px-2">
            <Volume2 className="w-4 h-4 text-white/50 shrink-0" />
            <div className="relative flex-1 h-4 flex items-center">
              <div className="w-full h-1 rounded-full bg-white/18 overflow-hidden">
                <div
                  className="h-full bg-white/80 rounded-full"
                  style={{ width: `${volume * 100}%` }}
                />
              </div>
              <input
                type="range"
                aria-label="Volume"
                min={0}
                max={1}
                step={0.02}
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
          </div>

          {/* Mode Switcher */}
          <div className="flex items-center justify-center gap-3.5 pt-0.5">
            <button
              type="button"
              onClick={() => setMode((m) => (m === 'lyrics' ? 'artwork' : 'lyrics'))}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[12.5px] font-semibold transition-all active:scale-95 ${
                mode === 'lyrics'
                  ? 'bg-white text-[#08090d] shadow-md'
                  : 'bg-white/10 text-white/75 hover:bg-white/16'
              }`}
            >
              <MicVocal className="w-4 h-4" />
              Lyrics
            </button>

            <button
              type="button"
              onClick={() => setMode((m) => (m === 'queue' ? 'artwork' : 'queue'))}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[12.5px] font-semibold transition-all active:scale-95 ${
                mode === 'queue'
                  ? 'bg-white text-[#08090d] shadow-md'
                  : 'bg-white/10 text-white/75 hover:bg-white/16'
              }`}
            >
              <ListMusic className="w-4 h-4" />
              Queue
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
