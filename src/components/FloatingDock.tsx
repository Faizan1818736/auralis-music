import { useEffect, useRef } from 'react';
import { Heart, Home, Library, Loader2, Pause, Play, Search, Settings } from 'lucide-react';
import type { AppTab } from '../types/music';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useTheme } from '../context/ThemeContext';
import { triggerHaptic } from '../utils/haptics';
import { TrackArtwork } from './TrackArtwork';

interface FloatingDockProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
}

const NAV_ITEMS: { id: AppTab; label: string; icon: typeof Home }[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'search', label: 'Search', icon: Search },
  { id: 'library', label: 'Library', icon: Library },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function FloatingDock({ activeTab, onSelectTab }: FloatingDockProps) {
  const {
    currentTrack,
    isPlaying,
    isLoadingAudio,
    currentTime,
    duration,
    togglePlayPause,
    playNextTrack,
    playPrevTrack,
    openNowPlaying,
  } = usePlayer();
  const { isLiked, toggleLike } = useLibrary();
  const { appStyle } = useTheme();
  const dockRef = useRef<HTMLDivElement | null>(null);
  const miniContentRef = useRef<HTMLDivElement | null>(null);
  const swipeRef = useRef<{
    startX: number;
    startY: number;
    startTime: number;
    dx: number;
    locked: 'none' | 'x' | 'y';
    didSwipe: boolean;
  }>({ startX: 0, startY: 0, startTime: 0, dx: 0, locked: 'none', didSwipe: false });

  // Publish exact dynamic clearance so every screen's last item scrolls fully above MiniPlayer + Nav
  useEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const applyHeight = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) {
        document.documentElement.style.setProperty(
          '--auralis-bottom-offset',
          `${Math.ceil(h + 20)}px`,
        );
      }
    };
    applyHeight();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(applyHeight);
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, [Boolean(currentTrack), appStyle]);

  const effectiveDuration = duration || currentTrack?.durationSec || 0;
  const progressRatio =
    effectiveDuration > 0 ? Math.min(1, Math.max(0, currentTime / effectiveDuration)) : 0;
  const liked = currentTrack ? isLiked(currentTrack.id) : false;

  const isYtm = appStyle === 'youtube_music';
  const isSpotify = appStyle === 'spotify';
  const isVinyl = appStyle === 'vinyl_studio';

  const handleMiniTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    if (!t) return;
    swipeRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      startTime: Date.now(),
      dx: 0,
      locked: 'none',
      didSwipe: false,
    };
  };

  const handleMiniTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const g = swipeRef.current;
    const t = e.touches[0];
    if (!t || g.locked === 'y') return;

    const rawDx = t.clientX - g.startX;
    const rawDy = t.clientY - g.startY;
    if (g.locked === 'none') {
      if (Math.abs(rawDx) > 12 && Math.abs(rawDx) > Math.abs(rawDy) * 1.4) {
        g.locked = 'x';
        if (miniContentRef.current) miniContentRef.current.style.transition = 'none';
      } else if (Math.abs(rawDy) > 12) {
        g.locked = 'y';
        return;
      } else {
        return;
      }
    }
    const clamped = Math.max(-110, Math.min(110, rawDx));
    g.dx = clamped;
    g.didSwipe = Math.abs(clamped) > 14;
    if (miniContentRef.current) {
      miniContentRef.current.style.transform = `translate3d(${clamped}px, 0, 0)`;
      miniContentRef.current.style.opacity = String(Math.max(0.45, 1 - Math.abs(clamped) / 180));
    }
  };

  const handleMiniTouchEnd = () => {
    const g = swipeRef.current;
    const el = miniContentRef.current;
    const dt = Math.max(1, Date.now() - g.startTime);
    const velocity = Math.abs(g.dx) / dt;
    const triggered = g.locked === 'x' && (Math.abs(g.dx) >= 62 || (Math.abs(g.dx) >= 34 && velocity >= 0.4));

    if (el) {
      if (triggered) {
        const dir = g.dx < 0 ? -1 : 1;
        el.style.transition = 'transform 0.16s ease-out, opacity 0.16s ease-out';
        el.style.transform = `translate3d(${dir * 60}px, 0, 0)`;
        el.style.opacity = '0.25';
        triggerHaptic('light');
        if (dir < 0) playNextTrack();
        else playPrevTrack();
        window.setTimeout(() => {
          if (!miniContentRef.current) return;
          miniContentRef.current.style.transition = 'none';
          miniContentRef.current.style.transform = `translate3d(${-dir * 28}px, 0, 0)`;
          requestAnimationFrame(() => {
            if (!miniContentRef.current) return;
            miniContentRef.current.style.transition = 'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.24s ease';
            miniContentRef.current.style.transform = 'translate3d(0, 0, 0)';
            miniContentRef.current.style.opacity = '1';
          });
        }, 120);
      } else {
        el.style.transition = 'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease';
        el.style.transform = 'translate3d(0, 0, 0)';
        el.style.opacity = '1';
      }
    }

    g.locked = 'none';
    g.dx = 0;
    if (g.didSwipe) {
      window.setTimeout(() => {
        swipeRef.current.didSwipe = false;
      }, 220);
    }
  };

  return (
    <>
      {/* Theme-colored bottom scrim fading upward above page content and below dock */}
      <div
        aria-hidden="true"
        className="fixed inset-x-0 bottom-0 z-30 pointer-events-none"
        style={{
          height: currentTrack ? 'calc(188px + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))' : 'calc(104px + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))',
          background:
            'linear-gradient(to top, var(--bg-base) 0%, var(--bg-base) 26%, color-mix(in srgb, var(--bg-base) 82%, transparent) 58%, transparent 100%)',
        }}
      />

      <div
        ref={dockRef}
        className={`fixed inset-x-0 bottom-0 z-40 pointer-events-none flex flex-col items-center ${
          isYtm ? 'gap-0' : 'gap-2'
        }`}
      >
        {/* Mini-Player */}
        {currentTrack && (
          <div
            onTouchStart={handleMiniTouchStart}
            onTouchMove={handleMiniTouchMove}
            onTouchEnd={handleMiniTouchEnd}
            onTouchCancel={handleMiniTouchEnd}
            onClick={() => {
              if (swipeRef.current.didSwipe) return;
              openNowPlaying();
            }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openNowPlaying();
              }
            }}
            className={`pointer-events-auto relative overflow-hidden cursor-pointer transition-transform ${
              isYtm
                ? 'w-full bg-[#1a1a1a] border-t border-white/[0.08] rounded-none shadow-[0_-8px_24px_rgba(0,0,0,0.45)]'
                : isSpotify
                  ? 'w-[calc(100%-16px)] max-w-[460px] bg-[#242424] border border-white/[0.08] rounded-xl shadow-[0_12px_32px_rgba(0,0,0,0.65)]'
                  : isVinyl
                    ? 'w-[calc(100%-24px)] max-w-[440px] ios-glass bg-[#1a1613]/88 border border-white/[0.08] rounded-2xl shadow-[0_16px_40px_rgba(0,0,0,0.55)]'
                    : 'w-[calc(100%-24px)] max-w-[440px] ios-glass border border-white/[0.08] rounded-[22px]'
            }`}
          >
            {/* Ambient soft tint inside Auralis Special mini-player */}
            {!isYtm && !isSpotify && (
              <div
                className="pointer-events-none absolute inset-0 opacity-20"
                style={{
                  background:
                    'linear-gradient(100deg, rgba(var(--accent-rgb), 0.35) 0%, transparent 55%)',
                }}
              />
            )}

            <div
              ref={miniContentRef}
              className="relative flex items-center gap-3 px-2.5 pt-2 pb-2.5 will-change-transform"
              style={{ transform: 'translate3d(0, 0, 0)' }}
            >
            <TrackArtwork
              src={currentTrack.localArtwork || currentTrack.artworkUrl}
              fallbackSrc={currentTrack.localArtwork ? currentTrack.artworkUrl : currentTrack.originalArtworkUrl}
              trackId={currentTrack.id}
              source={currentTrack.source}
              title={currentTrack.title}
              artist={currentTrack.artist}
              album={currentTrack.album}
              folder={currentTrack.sourceDetail}
              localUri={currentTrack.streamUrl}
              priorityLocalArt={true}
              alt={currentTrack.title}
              className={`w-11 h-11 shadow-lg ${
                isYtm || isSpotify ? 'rounded-md' : 'rounded-[12px]'
              }`}
            />

            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-semibold text-white leading-tight">
                {currentTrack.title}
              </p>
              <p className="truncate text-[11.5px] text-white/65 leading-tight mt-0.5">
                {currentTrack.artist}
              </p>
            </div>

            <div className="flex items-center gap-0.5 shrink-0 pr-0.5">
              <button
                type="button"
                aria-label={liked ? 'Unlike track' : 'Like track'}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleLike(currentTrack);
                }}
                className={`min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full active:scale-90 transition-transform transition-colors ${
                  liked ? 'text-[var(--accent-primary)]' : 'text-white/75 hover:text-white'
                }`}
              >
                <Heart className="w-[18px] h-[18px]" fill={liked ? 'currentColor' : 'none'} />
              </button>

              <button
                type="button"
                aria-label={isPlaying ? 'Pause' : 'Play'}
                onClick={(e) => {
                  e.stopPropagation();
                  triggerHaptic('light');
                  togglePlayPause();
                }}
                className={`min-w-[42px] min-h-[42px] rounded-full flex items-center justify-center text-white active:scale-90 transition-transform transition-colors ${
                  isYtm || isSpotify ? 'hover:bg-white/10' : 'bg-white/14 hover:bg-white/22'
                }`}
              >
                {isLoadingAudio ? (
                  <Loader2 className="w-[18px] h-[18px] animate-spin" />
                ) : isPlaying ? (
                  <Pause className="w-[18px] h-[18px]" fill="currentColor" />
                ) : (
                  <Play className="w-[18px] h-[18px] translate-x-[1px]" fill="currentColor" />
                )}
              </button>
            </div>
          </div>

          {/* Crisp 2px rounded progress bar at the inner bottom edge (75% theme accent, scaleX) */}
          <div
            className="pointer-events-none absolute bottom-[3px] h-[2px] rounded-full overflow-hidden bg-white/12"
            style={{ left: 14, right: 14 }}
          >
            <div
              className="h-full w-full origin-left rounded-full will-change-transform"
              style={{
                transform: `scaleX(${progressRatio}) translateZ(0)`,
                background: 'rgba(var(--accent-rgb), 0.75)',
              }}
            />
          </div>
        </div>
      )}

      {/* Bottom Navigation Bar — flush to bottom: 0 with theme color flowing seamlessly behind Android nav buttons */}
      <nav
        aria-label="Primary navigation"
        className={`pointer-events-auto w-full border-t ${
          isYtm
            ? 'bg-[#111111] border-white/[0.08]'
            : isSpotify
              ? 'bg-gradient-to-t from-[#0d0d0d] via-[#121212]/98 to-[#121212]/94 border-white/[0.08]'
              : isVinyl
                ? 'bg-[#161210]/94 border-amber-100/[0.10] shadow-[0_-6px_24px_rgba(0,0,0,0.42)]'
                : 'border-white/[0.09] shadow-[0_-6px_24px_rgba(0,0,0,0.36)]'
        }`}
        style={{
          paddingBottom: 'var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))',
          ...(isYtm || isSpotify || isVinyl
            ? {}
            : {
                backgroundColor: 'color-mix(in srgb, var(--bg-base) 88%, rgba(20, 22, 30, 0.94))',
                WebkitBackdropFilter: 'var(--glass-blur)',
                backdropFilter: 'var(--glass-blur)',
              }),
          ...(isVinyl
            ? {
                WebkitBackdropFilter: 'var(--glass-blur)',
                backdropFilter: 'var(--glass-blur)',
              }
            : {}),
        }}
      >
        <div className="mx-auto flex w-full max-w-[480px] items-center justify-between px-2 pt-1.5 pb-1.5">
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              id={`nav-${id}`}
              onMouseDown={(e) => {
                if (id === 'search' && active) e.preventDefault();
              }}
              onClick={() => {
                if (!active) triggerHaptic('light');
                onSelectTab(id);
              }}
              className={`relative flex-1 min-h-[44px] flex flex-col items-center justify-center gap-0.5 py-1.5 transition-colors transition-transform duration-200 active:scale-95 ${
                isYtm || isSpotify ? 'rounded-xl' : 'rounded-[20px]'
              } ${active ? 'text-white' : 'text-white/65 hover:text-white/90'}`}
            >
              {active && !isYtm && !isSpotify && (
                <span
                  className="absolute inset-x-1 inset-y-0.5 rounded-[18px] transition-opacity duration-200"
                  style={{
                    background:
                      'linear-gradient(180deg, rgba(var(--accent-rgb), 0.24) 0%, rgba(var(--accent-rgb), 0.10) 100%)',
                    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.22)',
                  }}
                />
              )}
              <Icon
                className={`relative w-[20px] h-[20px] transition-colors ${
                  active
                    ? isYtm || isSpotify
                      ? 'text-white'
                      : 'text-[var(--accent-primary)]'
                    : ''
                }`}
                strokeWidth={active ? 2.4 : 1.9}
              />
              <span
                className={`relative text-[10.5px] font-semibold tracking-tight ${
                  active ? 'text-white' : 'text-white/65'
                }`}
              >
                {label}
              </span>
            </button>
          );
        })}
        </div>
      </nav>
    </div>
    </>
  );
}
