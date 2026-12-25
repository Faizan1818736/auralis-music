import { useEffect, useMemo, useState } from 'react';
import { Flame, Heart, Play, RefreshCw, Repeat, Sparkles } from 'lucide-react';
import type { HomeSection, Track } from '../types/music';
import { loadHomeFeed } from '../services/musicProvider';
import {
  buildMadeForYouMix,
  getCachedMadeForYou,
  getFavoriteSong,
  getTopTracks,
  type MadeForYouMix,
} from '../services/statsStore';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useTheme } from '../context/ThemeContext';
import { getGreeting } from '../utils/format';
import { TrackArtwork } from '../components/TrackArtwork';
import { WrappedModal } from '../components/WrappedModal';
import { AiDjModal } from '../components/AiDjModal';

interface HomeScreenProps {
  onGoToSearch: () => void;
  onGoToSettings?: () => void;
}

export function HomeScreen({ onGoToSearch, onGoToSettings }: HomeScreenProps) {
  const { settings, likedSongs, recentlyPlayed, statsRevision, openActionSheet } = useLibrary();
  const { playTrack, currentTrack, isPlaying } = usePlayer();
  const { layoutTheme } = useTheme();

  const [sections, setSections] = useState<HomeSection[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [madeForYou, setMadeForYou] = useState<MadeForYouMix | null>(() => getCachedMadeForYou());
  const [wrappedOpen, setWrappedOpen] = useState(false);
  const [aiDjOpen, setAiDjOpen] = useState(false);

  const favoriteStat = useMemo(() => getFavoriteSong(), [statsRevision]);
  const topTracks = useMemo(() => getTopTracks(20).map((s) => s.track), [statsRevision]);

  const fetchFeed = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const result = await loadHomeFeed(settings, { forceRefresh: isRefresh });
      if (result.sections.length > 0) {
        setSections(result.sections);
        setFeedError(null);
      } else {
        setFeedError(result.error || 'Could not load songs from JioSaavn');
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

  // Gently build Made For You cache once Home loads if not already fresh
  useEffect(() => {
    if (sections.length === 0) return;
    const fallbackPool = sections.flatMap((s) => s.tracks);
    buildMadeForYouMix(settings, { fallbackTracks: fallbackPool })
      .then((mix) => {
        if (mix.tracks.length > 0) setMadeForYou(mix);
      })
      .catch(() => {});
  }, [sections.length, settings.preferredQuality, settings.saavnApiOverride]);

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

  const favoriteMinutes = favoriteStat
    ? Math.max(1, Math.round(favoriteStat.totalListenSec / 60))
    : 0;

  return (
    <div className="pt-safe px-4 pb-44">
      {/* Greeting Header */}
      <header className="flex items-center justify-between pt-2 pb-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <img
              src="/auralis-logo.png"
              alt="Auralis"
              className="h-7 w-7 rounded-lg object-cover border border-white/15 shadow-[0_0_16px_rgba(10,132,255,0.45)]"
            />
            <span className="font-display text-[13px] font-bold tracking-[0.14em] uppercase text-white/80">
              Auralis
            </span>
          </div>
          <h1 className="font-display text-[28px] sm:text-[32px] font-extrabold tracking-tight text-white leading-tight">
            {getGreeting()}
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAiDjOpen(true)}
            aria-label="Ask AI DJ"
            className="ios-glass-tile h-10 px-3 rounded-full flex items-center gap-1.5 text-[12px] font-bold text-white/90 hover:text-white"
          >
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
            AI DJ
          </button>
          <button
            type="button"
            onClick={() => fetchFeed(true)}
            aria-label="Refresh home feed"
            className="ios-glass-tile h-10 w-10 rounded-full flex items-center justify-center text-white/80 hover:text-white"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {/* Spotify-style 2-Column Quick-Pick Glass Tiles */}
      {(quickPickCandidates.length > 0 || loading) && (
        <section aria-label="Quick picks" className="mb-7">
          <div className="grid grid-cols-2 gap-2.5">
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

      {/* Your Top Rotation: #1 Favorite Song + On Repeat + Made For You */}
      {(favoriteStat || (madeForYou && madeForYou.tracks.length > 0)) && (
        <section aria-label="Your Top Rotation" className="mb-8 space-y-3">
          <h2 className="font-display text-[20px] font-bold tracking-tight text-white">
            Your Top Rotation
          </h2>

          {favoriteStat && (
            <div
              className="ios-surface rounded-[24px] p-3.5 flex items-center gap-3.5"
              style={{
                background:
                  'linear-gradient(125deg, rgba(var(--accent-rgb), 0.22) 0%, rgba(255,255,255,0.03) 70%)',
              }}
            >
              <TrackArtwork
                src={favoriteStat.track.artworkUrl}
                fallbackSrc={favoriteStat.track.originalArtworkUrl}
                alt={favoriteStat.track.title}
                className="w-16 h-16 rounded-2xl shadow-xl border border-white/15"
              />
              <div className="min-w-0 flex-1">
                <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--accent-primary)]">
                  <Flame className="w-3 h-3" />
                  #1 Favorite Song
                </span>
                <p className="truncate font-display text-[16px] font-extrabold text-white leading-tight mt-0.5">
                  {favoriteStat.track.title}
                </p>
                <p className="truncate text-[12px] text-white/60 mt-0.5">
                  {favoriteStat.playCount} {favoriteStat.playCount === 1 ? 'play' : 'plays'} · {favoriteMinutes} min listened
                </p>
              </div>
              <button
                type="button"
                aria-label={`Play favorite song ${favoriteStat.track.title}`}
                onClick={() => playTrack(favoriteStat.track, topTracks.length > 0 ? topTracks : [favoriteStat.track])}
                className="w-11 h-11 rounded-full flex items-center justify-center bg-accent shadow-lg active:scale-90 transition-transform shrink-0"
              >
                <Play className="w-5 h-5 translate-x-[1px]" fill="currentColor" />
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            {topTracks.length > 0 && (
              <button
                type="button"
                onClick={() => playTrack(topTracks[0], topTracks)}
                className="ios-glass-tile rounded-[20px] p-3.5 text-left flex flex-col gap-2"
              >
                <div className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center text-[var(--accent-primary)]">
                  <Repeat className="w-4 h-4" />
                </div>
                <div>
                  <p className="font-display text-[14.5px] font-bold text-white leading-tight">
                    On Repeat
                  </p>
                  <p className="text-[11.5px] text-white/55 mt-0.5">
                    {topTracks.length} top songs
                  </p>
                </div>
              </button>
            )}

            {madeForYou && madeForYou.tracks.length > 0 && (
              <button
                type="button"
                onClick={() => playTrack(madeForYou.tracks[0], madeForYou.tracks)}
                className="ios-glass-tile rounded-[20px] p-3.5 text-left flex flex-col gap-2"
              >
                <div className="w-9 h-9 rounded-xl bg-[rgba(var(--accent-rgb),0.18)] flex items-center justify-center text-[var(--accent-primary)]">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div>
                  <p className="font-display text-[14.5px] font-bold text-white leading-tight">
                    Made For You
                  </p>
                  <p className="text-[11.5px] text-white/55 mt-0.5">
                    {madeForYou.tracks.length} track auto mix
                  </p>
                </div>
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setWrappedOpen(true)}
            className="w-full ios-surface rounded-[22px] p-3.5 flex items-center justify-between gap-3 text-left active:scale-[0.985] transition-transform"
            style={{
              background:
                'linear-gradient(110deg, rgba(var(--accent-rgb), 0.24) 0%, rgba(var(--accent-secondary-rgb), 0.14) 55%, rgba(255,255,255,0.03) 100%)',
            }}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-white/12 flex items-center justify-center text-[var(--accent-primary)] shrink-0">
                <Sparkles className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="font-display text-[14.5px] font-extrabold text-white leading-tight">
                  Auralis Wrapped
                </p>
                <p className="text-[11.5px] text-white/65 truncate">
                  Monthly & Yearly story recap + shareable card
                </p>
              </div>
            </div>
            <span className="shrink-0 rounded-full bg-white/12 px-3 py-1 text-[11px] font-bold text-white">
              Open
            </span>
          </button>
        </section>
      )}

      {!favoriteStat && !(madeForYou && madeForYou.tracks.length > 0) && (
        <section className="mb-7">
          <button
            type="button"
            onClick={() => setWrappedOpen(true)}
            className="w-full ios-surface rounded-[22px] p-3.5 flex items-center justify-between gap-3 text-left active:scale-[0.985] transition-transform"
            style={{
              background:
                'linear-gradient(110deg, rgba(var(--accent-rgb), 0.24) 0%, rgba(var(--accent-secondary-rgb), 0.14) 55%, rgba(255,255,255,0.03) 100%)',
            }}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-white/12 flex items-center justify-center text-[var(--accent-primary)] shrink-0">
                <Sparkles className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="font-display text-[14.5px] font-extrabold text-white leading-tight">
                  Auralis Wrapped
                </p>
                <p className="text-[11.5px] text-white/65 truncate">
                  Monthly & Yearly story recap + shareable card
                </p>
              </div>
            </div>
            <span className="shrink-0 rounded-full bg-white/12 px-3 py-1 text-[11px] font-bold text-white">
              Open
            </span>
          </button>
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
            {feedError || 'Could not reach JioSaavn right now.'}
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
              className="rounded-full px-5 py-2.5 text-sm font-semibold bg-accent active:scale-95 transition-transform"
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
                    className={`${
                      layoutTheme === 'poster-luxe'
                        ? 'w-[220px] sm:w-[240px]'
                        : 'w-[152px] sm:w-[164px]'
                    } shrink-0 snap-start group cursor-pointer`}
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
                        className={`${
                          layoutTheme === 'poster-luxe'
                            ? 'w-[220px] h-[220px] sm:w-[240px] sm:h-[240px] rounded-[28px]'
                            : 'w-[152px] h-[152px] sm:w-[164px] sm:h-[164px] rounded-[20px]'
                        } shadow-xl border border-white/10`}
                        imgClassName="group-hover:scale-[1.04] transition-transform duration-300"
                        isActive={active}
                        isPlaying={isPlaying}
                      />

                      <span className="absolute top-2 left-2 rounded-md bg-black/60 border border-white/15 px-1.5 py-[2px] text-[9.5px] font-bold tracking-wide text-white/90 uppercase">
                        {track.source === 'youtube' ? 'YT' : track.qualityLabel || '320k'}
                      </span>

                      <button
                        type="button"
                        aria-label={`Play ${track.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          playTrack(track, section.tracks);
                        }}
                        className={`absolute bottom-2 right-2 w-9 h-9 rounded-full flex items-center justify-center bg-accent shadow-lg transition-opacity transition-transform duration-200 ${
                          active
                            ? 'opacity-100 scale-100'
                            : 'opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0'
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

      <WrappedModal isOpen={wrappedOpen} onClose={() => setWrappedOpen(false)} />
      <AiDjModal
        isOpen={aiDjOpen}
        onClose={() => setAiDjOpen(false)}
        onGoToSettings={onGoToSettings}
      />
    </div>
  );
}
