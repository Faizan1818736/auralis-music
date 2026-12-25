import { useEffect, useState } from 'react';
import { Heart, Play, RefreshCw, Sparkles } from 'lucide-react';
import type { HomeSection, Track } from '../types/music';
import { loadHomeFeed } from '../services/musicProvider';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { getGreeting } from '../utils/format';
import { TrackArtwork } from '../components/TrackArtwork';

interface HomeScreenProps {
  onGoToSearch: () => void;
}

export function HomeScreen({ onGoToSearch }: HomeScreenProps) {
  const { settings, likedSongs, recentlyPlayed, openActionSheet } = useLibrary();
  const { playTrack, currentTrack, isPlaying } = usePlayer();

  const [sections, setSections] = useState<HomeSection[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);

  const fetchFeed = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const result = await loadHomeFeed(settings, { forceRefresh: isRefresh });
      if (result.sections.length > 0) {
        setSections(result.sections);
        setFeedError(null);
      } else {
        setFeedError(result.error || 'Could not load songs from saavn.sumit.co');
      }
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchFeed();
  }, [settings.preferredQuality, settings.saavnApiOverride]);

  // Quick-pick 2-column glass tiles (Liked + Recently Played + fallback from Trending)
  const trendingFallback = sections[0]?.tracks || [];
  const quickPickCandidates: Track[] = [];
  const seenQuick = new Set<string>();
  for (const t of [...recentlyPlayed, ...likedSongs, ...trendingFallback]) {
    if (!seenQuick.has(t.id)) {
      seenQuick.add(t.id);
      quickPickCandidates.push(t);
    }
    if (quickPickCandidates.length >= 6) break;
  }

  return (
    <div className="pt-safe px-4 pb-44">
      {/* Greeting Header */}
      <header className="flex items-center justify-between pt-2 pb-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-accent shadow-md">
              <Sparkles className="w-3.5 h-3.5" />
            </span>
            <span className="font-display text-[13px] font-bold tracking-[0.14em] uppercase text-white/75">
              Auralis
            </span>
          </div>
          <h1 className="font-display text-[28px] sm:text-[32px] font-extrabold tracking-tight text-white leading-tight">
            {getGreeting()}
          </h1>
        </div>

        <button
          type="button"
          onClick={() => fetchFeed(true)}
          aria-label="Refresh home feed"
          className="ios-glass-tile h-10 w-10 rounded-full flex items-center justify-center text-white/80 hover:text-white"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </header>

      {/* Spotify-style 2-Column Quick-Pick Glass Tiles */}
      {(quickPickCandidates.length > 0 || loading) && (
        <section aria-label="Quick picks" className="mb-8">
          <div className="grid grid-cols-2 gap-2.5">
            {/* Special Liked Songs tile if user has liked songs */}
            {likedSongs.length > 0 && (
              <button
                type="button"
                onClick={() => playTrack(likedSongs[0], likedSongs)}
                className="ios-glass-tile rounded-xl overflow-hidden flex items-center gap-2.5 pr-2.5 text-left group h-[58px]"
              >
                <div
                  className="h-full w-[58px] shrink-0 flex items-center justify-center"
                  style={{
                    background:
                      'linear-gradient(135deg, var(--accent-primary), rgba(var(--accent-tertiary-rgb), 0.9))',
                  }}
                >
                  <Heart className="w-5 h-5 text-white" fill="currentColor" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-bold text-white leading-tight">
                    Liked Songs
                  </p>
                  <p className="truncate text-[11px] text-white/55">
                    {likedSongs.length} {likedSongs.length === 1 ? 'track' : 'tracks'}
                  </p>
                </div>
              </button>
            )}

            {loading && quickPickCandidates.length === 0
              ? Array.from({ length: 6 }).map((_, i) => (
                  <div
                    key={i}
                    className="ios-glass-tile h-[58px] rounded-xl animate-pulse bg-white/[0.05]"
                  />
                ))
              : quickPickCandidates
                  .slice(0, likedSongs.length > 0 ? 5 : 6)
                  .map((track) => {
                    const active = currentTrack?.id === track.id;
                    return (
                      <button
                        key={track.id}
                        type="button"
                        onClick={() => playTrack(track, quickPickCandidates)}
                        className="ios-glass-tile rounded-xl overflow-hidden flex items-center gap-2.5 pr-2.5 text-left group h-[58px]"
                      >
                        <TrackArtwork
                          src={track.artworkUrl}
                          fallbackSrc={track.originalArtworkUrl}
                          alt={track.title}
                          className="h-full w-[58px] rounded-none"
                          isActive={active}
                          isPlaying={isPlaying}
                        />
                        <p
                          className={`truncate text-[13px] font-semibold leading-tight flex-1 ${
                            active ? 'text-[var(--accent-primary)]' : 'text-white/92'
                          }`}
                        >
                          {track.title}
                        </p>
                      </button>
                    );
                  })}
          </div>
        </section>
      )}

      {/* Loading Skeleton Carousels */}
      {loading && sections.length === 0 && (
        <div className="space-y-8">
          {[0, 1].map((idx) => (
            <div key={idx}>
              <div className="h-6 w-44 rounded-lg bg-white/10 animate-pulse mb-3.5" />
              <div className="flex gap-3.5 overflow-hidden">
                {[0, 1, 2].map((card) => (
                  <div key={card} className="w-[152px] shrink-0 space-y-2.5">
                    <div className="w-[152px] h-[152px] rounded-2xl bg-white/[0.07] animate-pulse" />
                    <div className="h-4 w-28 rounded bg-white/10 animate-pulse" />
                    <div className="h-3 w-20 rounded bg-white/[0.06] animate-pulse" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* API Unreachable State */}
      {!loading && sections.length === 0 && (
        <div className="ios-surface rounded-[28px] p-7 text-center mt-6">
          <p className="font-display text-lg font-bold text-white mb-1.5">
            API unreachable — Retry
          </p>
          <p className="text-sm text-white/65 mb-2">
            {feedError || 'Could not reach https://saavn.sumit.co.'}
          </p>
          <p className="text-xs text-white/45 mb-5">
            Check your connection or test connectivity in Settings.
          </p>
          <div className="flex items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => fetchFeed(true)}
              className="ios-glass-tile rounded-full px-5 py-2.5 text-sm font-semibold text-white"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={onGoToSearch}
              className="rounded-full px-5 py-2.5 text-sm font-semibold bg-accent active:scale-95 transition"
            >
              Search Music
            </button>
          </div>
        </div>
      )}

      {/* Horizontal Snap-Scroll Carousels */}
      <div className="space-y-8">
        {sections.map((section) => (
          <section key={section.id} aria-labelledby={`sec-${section.id}`}>
            <div className="flex items-end justify-between mb-3.5">
              <div>
                <h2
                  id={`sec-${section.id}`}
                  className="font-display text-[20px] font-bold tracking-tight text-white leading-tight"
                >
                  {section.title}
                </h2>
                {section.subtitle && (
                  <p className="text-[12.5px] text-white/55 mt-0.5">{section.subtitle}</p>
                )}
              </div>
            </div>

            <div className="flex gap-3.5 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1">
              {section.tracks.map((track) => {
                const active = currentTrack?.id === track.id;
                return (
                  <article
                    key={track.id}
                    className="w-[152px] sm:w-[164px] shrink-0 snap-start group cursor-pointer"
                    onClick={() => playTrack(track, section.tracks)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openActionSheet(track);
                    }}
                  >
                    <div className="relative mb-2.5">
                      <TrackArtwork
                        src={track.artworkUrl}
                        fallbackSrc={track.originalArtworkUrl}
                        alt={track.title}
                        className="w-[152px] h-[152px] sm:w-[164px] sm:h-[164px] rounded-[20px] shadow-xl border border-white/10"
                        imgClassName="group-hover:scale-[1.04] transition-transform duration-500"
                        isActive={active}
                        isPlaying={isPlaying}
                      />

                      {/* Subtle quality pill */}
                      <span className="absolute top-2 left-2 rounded-md bg-black/55 backdrop-blur-md border border-white/15 px-1.5 py-[2px] text-[9.5px] font-bold tracking-wide text-white/90 uppercase">
                        {track.source === 'youtube' ? 'YT' : track.qualityLabel || '320k'}
                      </span>

                      {/* Quick play button */}
                      <button
                        type="button"
                        aria-label={`Play ${track.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          playTrack(track, section.tracks);
                        }}
                        className={`absolute bottom-2 right-2 w-9 h-9 rounded-full flex items-center justify-center bg-accent shadow-lg transition-all duration-300 ${
                          active ? 'opacity-100 scale-100' : 'opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0'
                        }`}
                      >
                        <Play className="w-4 h-4 translate-x-[1px]" fill="currentColor" />
                      </button>
                    </div>

                    <p
                      className={`truncate text-[14px] font-semibold leading-snug ${
                        active ? 'text-[var(--accent-primary)]' : 'text-white/95'
                      }`}
                    >
                      {track.title}
                    </p>
                    <p className="truncate text-[12px] text-white/55 mt-0.5">{track.artist}</p>
                  </article>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
