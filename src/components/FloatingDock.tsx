import { Heart, Home, Library, Loader2, Pause, Play, Search, Settings } from 'lucide-react';
import type { AppTab } from '../types/music';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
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

  const effectiveDuration = duration || currentTrack?.durationSec || 0;
  const progressPct = effectiveDuration > 0 ? Math.min(100, Math.max(0, (currentTime / effectiveDuration) * 100)) : 0;
  const liked = currentTrack ? isLiked(currentTrack.id) : false;

  return (
    <div className="fixed inset-x-0 bottom-0 z-40 pointer-events-none px-3.5 pb-safe flex flex-col items-center gap-2.5">
      {/* Floating Mini-Player */}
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
          className="pointer-events-auto relative w-full max-w-[440px] ios-glass rounded-[22px] overflow-hidden cursor-pointer active:scale-[0.985] transition-transform"
        >
          {/* Ambient soft tint inside mini-player */}
          <div
            className="pointer-events-none absolute inset-0 opacity-20"
            style={{
              background:
                'linear-gradient(100deg, rgba(var(--accent-rgb), 0.35) 0%, transparent 55%)',
            }}
          />

          <div className="relative flex items-center gap-3 px-2.5 py-2">
            <TrackArtwork
              src={currentTrack.artworkUrl}
              fallbackSrc={currentTrack.originalArtworkUrl}
              alt={currentTrack.title}
              className="w-11 h-11 rounded-[12px] shadow-lg"
            />

            <div className="min-w-0 flex-1">
              <p className="truncate text-[14px] font-semibold text-white leading-tight">
                {currentTrack.title}
              </p>
              <p className="truncate text-[12px] text-white/65 leading-tight mt-0.5">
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
                className={`p-2.5 rounded-full active:scale-90 transition ${
                  liked ? 'text-[var(--accent-primary)]' : 'text-white/70 hover:text-white'
                }`}
              >
                <Heart className="w-[18px] h-[18px]" fill={liked ? 'currentColor' : 'none'} />
              </button>

              <button
                type="button"
                aria-label={isPlaying ? 'Pause' : 'Play'}
                onClick={(e) => {
                  e.stopPropagation();
                  togglePlayPause();
                }}
                className="w-10 h-10 rounded-full flex items-center justify-center bg-white/14 hover:bg-white/22 text-white active:scale-90 transition"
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

          {/* Hairline glowing progress bar along bottom edge */}
          <div className="relative h-[2.5px] w-full bg-white/10">
            <div
              className="h-full transition-[width] duration-200 ease-linear"
              style={{
                width: `${progressPct}%`,
                background:
                  'linear-gradient(90deg, rgba(var(--accent-rgb), 0.7), var(--accent-primary))',
                boxShadow: '0 0 10px rgba(var(--accent-rgb), 0.85)',
              }}
            />
          </div>
        </div>
      )}

      {/* Floating Rounded iOS Glass Bottom Nav Pill */}
      <nav
        aria-label="Primary navigation"
        className="dock-nav-bar pointer-events-auto w-full max-w-[440px] ios-glass rounded-[28px] p-1.5 flex items-center justify-between"
      >
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              id={`nav-${id}`}
              onClick={() => onSelectTab(id)}
              className={`relative flex-1 flex flex-col items-center justify-center gap-0.5 py-2 rounded-[22px] transition-colors transition-transform duration-200 active:scale-95 ${
                active ? 'text-white' : 'text-white/55 hover:text-white/85'
              }`}
            >
              {active && (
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
                  active ? 'text-[var(--accent-primary)]' : ''
                }`}
                strokeWidth={active ? 2.4 : 1.9}
              />
              <span
                className={`relative text-[10.5px] font-semibold tracking-tight ${
                  active ? 'text-white' : 'text-white/55'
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
