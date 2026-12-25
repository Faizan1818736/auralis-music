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
    openNowPlaying,
  } = usePlayer();
  const { isLiked, toggleLike } = useLibrary();
  const { appStyle } = useTheme();
  const dockRef = useRef<HTMLDivElement | null>(null);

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
  const progressPct =
    effectiveDuration > 0 ? Math.min(100, Math.max(0, (currentTime / effectiveDuration) * 100)) : 0;
  const liked = currentTrack ? isLiked(currentTrack.id) : false;

  const isYtm = appStyle === 'youtube_music';
  const isSpotify = appStyle === 'spotify';
  const isVinyl = appStyle === 'vinyl_studio';

  return (
    <div
      ref={dockRef}
      className={`fixed inset-x-0 bottom-0 z-40 pointer-events-none flex flex-col items-center ${
        isYtm
          ? 'gap-0 px-0 pb-0'
          : isSpotify
            ? 'gap-1.5 px-0 pb-0'
            : 'gap-2.5 px-3.5 pb-safe'
      }`}
    >
      {/* Mini-Player */}
      {currentTrack && (
        <div
          onClick={openNowPlaying}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openNowPlaying();
            }
          }}
          className={`pointer-events-auto relative overflow-hidden cursor-pointer active:scale-[0.985] transition-transform ${
            isYtm
              ? 'w-full bg-[#1a1a1a] border-t border-white/10 rounded-none shadow-[0_-8px_24px_rgba(0,0,0,0.45)]'
              : isSpotify
                ? 'w-[calc(100%-16px)] max-w-[460px] bg-[#242424] border border-white/10 rounded-xl shadow-[0_12px_32px_rgba(0,0,0,0.65)]'
                : isVinyl
                  ? 'w-full max-w-[440px] ios-glass bg-[#1a1613]/88 border border-amber-100/15 rounded-2xl shadow-[0_16px_40px_rgba(0,0,0,0.55)]'
                  : 'w-full max-w-[440px] ios-glass rounded-[22px]'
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

          <div className="relative flex items-center gap-3 px-2.5 py-2">
            <TrackArtwork
              src={currentTrack.localArtwork || currentTrack.artworkUrl}
              fallbackSrc={currentTrack.localArtwork ? currentTrack.artworkUrl : currentTrack.originalArtworkUrl}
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

          {/* Hairline progress bar */}
          <div className="relative h-[2px] w-full bg-white/10">
            <div
              className="h-full transition-[width] duration-200 ease-linear"
              style={{
                width: `${progressPct}%`,
                background: isYtm
                  ? '#ffffff'
                  : isSpotify
                    ? 'var(--accent-primary)'
                    : 'linear-gradient(90deg, rgba(var(--accent-rgb), 0.7), var(--accent-primary))',
                boxShadow:
                  isYtm || isSpotify ? 'none' : '0 0 10px rgba(var(--accent-rgb), 0.85)',
              }}
            />
          </div>
        </div>
      )}

      {/* Bottom Navigation Bar */}
      <nav
        aria-label="Primary navigation"
        className={`pointer-events-auto flex items-center justify-between ${
          isYtm
            ? 'w-full bg-[#111111] border-t border-white/10 px-2 pt-1.5 pb-[max(var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px)),10px)]'
            : isSpotify
              ? 'w-full bg-gradient-to-t from-[#000000] via-[#121212]/98 to-[#121212]/92 border-t border-white/10 px-2 pt-1.5 pb-[max(var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px)),10px)]'
              : isVinyl
                ? 'w-full max-w-[440px] ios-glass bg-[#161210]/88 border border-amber-100/12 rounded-[22px] p-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.55)]'
                : 'w-full max-w-[440px] ios-glass rounded-[28px] p-1.5'
        }`}
      >
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              id={`nav-${id}`}
              onClick={() => {
                if (!active) triggerHaptic('light');
                onSelectTab(id);
              }}
              className={`relative flex-1 min-h-[44px] flex flex-col items-center justify-center gap-0.5 py-1.5 transition-colors transition-transform duration-200 active:scale-95 ${
                isYtm || isSpotify ? 'rounded-xl' : 'rounded-[22px]'
              } ${active ? 'text-white' : 'text-white/65 hover:text-white/90'}`}
            >
              {active && !isYtm && !isSpotify && (
                <span
                  className="absolute inset-0 rounded-[22px] transition-opacity duration-200"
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
      </nav>
    </div>
  );
}
