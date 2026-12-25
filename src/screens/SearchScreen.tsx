import { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Disc3, Loader2, Search, Sparkles, X } from 'lucide-react';
import type { SearchFilter, Track } from '../types/music';
import { unifiedSearch } from '../services/musicProvider';
import { dedupeTracks } from '../utils/dedupe';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useBackHandler } from '../utils/backNavigation';
import { TrackRow } from '../components/TrackRow';
import { AiDjModal } from '../components/AiDjModal';

const FILTER_OPTIONS: { id: SearchFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'saavn', label: 'Studio' },
  { id: 'youtube', label: 'YouTube' },
];

const DISCOVER_MOODS = [
  { label: 'Bollywood 2025', query: 'Bollywood hits 2025', tint: 'from-rose-500/35 to-orange-500/20' },
  { label: 'Lo-fi Acoustic', query: 'Hindi acoustic lofi', tint: 'from-sky-500/35 to-indigo-500/20' },
  { label: 'Late Night R&B', query: 'Late night R&B chill', tint: 'from-emerald-500/35 to-teal-500/20' },
  { label: 'Covers & Remixes', query: 'unplugged cover remix', tint: 'from-amber-500/35 to-yellow-500/20' },
  { label: 'Global Pop', query: 'Top English pop hits', tint: 'from-fuchsia-500/35 to-purple-500/20' },
  { label: 'Workout Drive', query: 'Phonk workout high energy', tint: 'from-red-500/35 to-rose-500/20' },
];

interface SearchScreenProps {
  onGoToSettings?: () => void;
}

export function SearchScreen({ onGoToSettings }: SearchScreenProps) {
  const {
    settings,
    recentSearches,
    addRecentSearch,
    removeRecentSearch,
    clearRecentSearches,
    openActionSheet,
    pendingSearchQuery,
    clearPendingSearchQuery,
  } = useLibrary();
  const { playTrack, currentTrack, isPlaying } = usePlayer();

  const sourceMode = settings.sourceMode || 'both';
  const visibleFilterOptions = useMemo(() => {
    if (sourceMode === 'youtube') return FILTER_OPTIONS.filter((o) => o.id === 'youtube');
    if (sourceMode === 'jiosaavn') return FILTER_OPTIONS.filter((o) => o.id === 'saavn');
    return FILTER_OPTIONS;
  }, [sourceMode]);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SearchFilter>(() =>
    sourceMode === 'youtube' ? 'youtube' : sourceMode === 'jiosaavn' ? 'saavn' : 'all',
  );
  const [results, setResults] = useState<Track[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [aiDjOpen, setAiDjOpen] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    if (sourceMode === 'youtube') {
      setFilter('youtube');
    } else if (sourceMode === 'jiosaavn') {
      setFilter('saavn');
    }
  }, [sourceMode]);

  // Priority 40 — Clear active search query before leaving Search tab
  useBackHandler(query.trim().length > 0, 40, () => {
    setQuery('');
    return true;
  });

  useEffect(() => {
    if (pendingSearchQuery) {
      setQuery(pendingSearchQuery);
      clearPendingSearchQuery();
    }
  }, [pendingSearchQuery, clearPendingSearchQuery]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setLoading(false);
      setHasSearched(false);
      setSearchError(null);
      return;
    }

    const seq = ++searchSeqRef.current;
    setLoading(true);
    setSearchError(null);

    const timer = window.setTimeout(async () => {
      try {
        const tracks = dedupeTracks(await unifiedSearch(trimmed, filter, settings));
        if (seq === searchSeqRef.current) {
          setResults(tracks);
          setHasSearched(true);
          if (tracks.length > 0) addRecentSearch(trimmed);
        }
      } catch (err) {
        if (seq === searchSeqRef.current) {
          setResults([]);
          setHasSearched(true);
          setSearchError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (seq === searchSeqRef.current) setLoading(false);
      }
    }, 340);

    return () => window.clearTimeout(timer);
  }, [
    query,
    filter,
    sourceMode,
    settings.preferredQuality,
    settings.saavnApiOverride,
    settings.pipedInstances,
  ]);

  const runQuickSearch = (term: string) => {
    setQuery(term);
    addRecentSearch(term);
    inputRef.current?.blur();
  };

  return (
    <div className="pt-safe px-4 pb-dock">
      <header className="pt-2 pb-4">
        <h1 className="font-display text-[28px] sm:text-[32px] font-extrabold tracking-tight text-white">
          Search
        </h1>
        <p className="text-[13px] text-white/65 mt-0.5">
          Search songs, artists, covers & lo-fi
        </p>
      </header>

      {/* Sticky Glass Search Bar + Filter Pills */}
      <div className="sticky top-0 z-20 -mx-4 px-4 pt-1 pb-3">
        <div className="ios-glass rounded-[22px] flex items-center gap-2.5 pl-3.5 pr-1.5 py-1.5 focus-within:border-[var(--accent-primary)]/70 focus-within:ring-2 focus-within:ring-[var(--accent-primary)]/25 transition-colors">
          <Search className="w-[18px] h-[18px] text-white/65 shrink-0" />
          <input
            ref={inputRef}
            id="search-input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Songs, artists, covers, lo-fi…"
            className="w-full py-1.5 bg-transparent text-[15px] text-white placeholder:text-white/45 focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {loading ? (
            <span className="min-w-[40px] min-h-[40px] flex items-center justify-center shrink-0">
              <Loader2 className="w-[18px] h-[18px] text-[var(--accent-primary)] animate-spin" />
            </span>
          ) : query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full text-white/75 hover:text-white hover:bg-white/12 active:scale-90 transition-transform"
            >
              <X className="w-4 h-4" />
            </button>
          ) : null}
        </div>

        {/* Filter Pills: obey active Music Sources mode + Ask AI DJ */}
        <div className="flex items-center gap-2 mt-3 overflow-x-auto no-scrollbar">
          {visibleFilterOptions.map((opt) => {
            const active = filter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold transition-colors transition-transform active:scale-95 ${
                  active
                    ? 'bg-accent shadow-md'
                    : 'ios-glass-tile text-white/75 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setAiDjOpen(true)}
            className="shrink-0 inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-[12.5px] font-bold ios-glass-tile text-[var(--accent-primary)] hover:text-white active:scale-95 transition-transform"
          >
            <Sparkles className="w-3.5 h-3.5" />
            AI DJ
          </button>
        </div>
      </div>

      {/* Empty Query View: Recent Searches + Discover Mood Tiles */}
      {!query.trim() && (
        <div className="space-y-7 mt-3">
          {recentSearches.length > 0 && (
            <section>
              <div className="flex items-center justify-between mb-2.5">
                <h2 className="text-[14px] font-bold text-white/85 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-white/65" />
                  Recent searches
                </h2>
                <button
                  type="button"
                  onClick={clearRecentSearches}
                  className="text-xs font-medium text-white/50 hover:text-white/85"
                >
                  Clear
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {recentSearches.map((chip) => (
                  <div
                    key={chip}
                    className="ios-glass-tile rounded-full pl-3.5 pr-1.5 py-1.5 flex items-center gap-1.5 text-[13px] text-white/85"
                  >
                    <button
                      type="button"
                      onClick={() => runQuickSearch(chip)}
                      className="font-medium"
                    >
                      {chip}
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${chip}`}
                      onClick={() => removeRecentSearch(chip)}
                      className="p-1 rounded-full hover:bg-white/15 text-white/50 hover:text-white"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section>
            <h2 className="font-display text-[17px] font-bold text-white mb-3">
              Browse vibes
            </h2>
            <div className="grid grid-cols-2 gap-3">
              {DISCOVER_MOODS.map((mood) => (
                <button
                  key={mood.label}
                  type="button"
                  onClick={() => runQuickSearch(mood.query)}
                  className={`relative overflow-hidden rounded-2xl p-4 h-24 text-left ios-glass-tile bg-gradient-to-br ${mood.tint} border border-white/12 active:scale-[0.97] transition`}
                >
                  <Disc3 className="w-12 h-12 text-white/12 absolute -right-2 -bottom-2" />
                  <p className="relative font-display text-[15px] font-bold text-white leading-snug">
                    {mood.label}
                  </p>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* Search Results */}
      {query.trim() && (
        <section className="mt-2">
          {loading && results.length === 0 ? (
            <div className="space-y-2.5 mt-2">
              {Array.from({ length: 7 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3 px-2 py-2">
                  <div className="w-12 h-12 rounded-xl bg-white/[0.07] animate-pulse shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-4 w-44 rounded bg-white/10 animate-pulse" />
                    <div className="h-3 w-28 rounded bg-white/[0.06] animate-pulse" />
                  </div>
                </div>
              ))}
            </div>
          ) : results.length > 0 ? (
            <div className="flex flex-col gap-0.5">
              <p className="text-[12px] text-white/50 px-2 pb-2">
                {results.length} {results.length === 1 ? 'result' : 'results'}
              </p>
              {results.map((track) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  isActive={currentTrack?.id === track.id}
                  isPlaying={isPlaying}
                  onPlay={() => playTrack(track)}
                  onMore={() => openActionSheet(track)}
                />
              ))}
            </div>
          ) : searchError ? (
            <div className="ios-surface rounded-[26px] p-7 text-center mt-6">
              <p className="font-display text-base font-bold text-rose-300">Search error</p>
              <p className="text-sm text-white/65 mt-1">{searchError}</p>
            </div>
          ) : hasSearched ? (
            <div className="ios-surface rounded-[26px] p-8 text-center mt-6">
              <p className="font-display text-base font-bold text-white">No tracks found</p>
              <p className="text-sm text-white/65 mt-1">
                {sourceMode === 'both'
                  ? 'Try another keyword or switch filter tabs.'
                  : 'Try another keyword or switch Music Sources in Settings.'}
              </p>
            </div>
          ) : null}
        </section>
      )}

      <AiDjModal
        isOpen={aiDjOpen}
        onClose={() => setAiDjOpen(false)}
        onGoToSettings={onGoToSettings}
      />
    </div>
  );
}
