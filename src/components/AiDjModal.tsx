import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ListPlus, Loader2, Play, Sparkles, X } from 'lucide-react';
import type { Track } from '../types/music';
import { askAiDj, hasGeminiKey } from '../services/geminiApi';
import { unifiedSearch } from '../services/musicProvider';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useBackHandler } from '../utils/backNavigation';
import { TrackArtwork } from './TrackArtwork';

interface AiDjModalProps {
  isOpen: boolean;
  onClose: () => void;
  onGoToSettings?: () => void;
}

const VIBE_CHIPS = [
  'Late night rain drive',
  'Heartbreak Hindi acoustic',
  'High-energy gym bass',
  'Chill study lo-fi',
  '2000s Bollywood nostalgia',
  'Warm Sunday morning',
];

export function AiDjModal({ isOpen, onClose, onGoToSettings }: AiDjModalProps) {
  const { settings, showToast } = useLibrary();
  const { currentTrack, playTrack, addToQueue } = usePlayer();

  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [tracks, setTracks] = useState<Track[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useBackHandler(isOpen, 100, () => {
    onClose();
    return true;
  });

  useEffect(() => {
    if (!isOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [isOpen]);

  if (!isOpen || typeof document === 'undefined') return null;

  const keyReady = hasGeminiKey();

  const runDj = async (vibe: string, useSeedTrack: boolean) => {
    setLoading(true);
    setErrorMsg(null);
    setTracks([]);
    setStatusMsg('Asking Gemini DJ for picks…');

    try {
      const picks = await askAiDj(vibe, useSeedTrack ? currentTrack : null);
      if (picks.length === 0) {
        throw new Error('Gemini returned no recommendations.');
      }

      setStatusMsg(`Resolving ${picks.length} tracks via Smart Mix…`);
      const resolved: Track[] = [];
      const seenIds = new Set<string>();

      for (let i = 0; i < picks.length; i += 3) {
        const batch = picks.slice(i, i + 3);
        const batchResults = await Promise.allSettled(
          batch.map((p) =>
            unifiedSearch(`${p.title} ${p.artist}`.trim(), 'all', settings),
          ),
        );
        batchResults.forEach((res) => {
          if (res.status === 'fulfilled' && res.value[0]) {
            const top = res.value[0];
            if (!seenIds.has(top.id)) {
              seenIds.add(top.id);
              resolved.push(top);
            }
          }
        });
      }

      if (resolved.length === 0) {
        throw new Error('Could not match AI picks in JioSaavn or YouTube.');
      }
      setTracks(resolved);
      setStatusMsg('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStatusMsg('');
    } finally {
      setLoading(false);
    }
  };

  const handlePlayAll = () => {
    if (tracks.length === 0) return;
    playTrack(tracks[0], tracks);
    onClose();
  };

  const handleQueueAll = () => {
    tracks.forEach((t) => addToQueue(t));
    showToast(`Added ${tracks.length} AI DJ tracks to queue`);
    onClose();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[135] flex items-end sm:items-center justify-center bg-black/75 animate-fade-in sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[480px] max-h-[88dvh] flex flex-col overflow-hidden ios-glass-strong rounded-t-3xl sm:rounded-3xl animate-slide-up"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Ask AI DJ"
      >
        {/* Pinned Header + Prompt Input */}
        <div className="shrink-0 px-5 pt-3 pb-3.5 border-b border-white/10 space-y-3">
          <div className="mx-auto h-1 w-10 rounded-full bg-white/25 sm:hidden" />

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[rgba(var(--accent-rgb),0.2)] text-[var(--accent-primary)] flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-[17px] font-extrabold text-white leading-tight">
                  Ask AI DJ
                </h2>
                <p className="text-[11.5px] text-white/55 truncate">
                  Gemini vibe curation resolved via Smart Mix
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close AI DJ"
              className="p-2 rounded-full bg-white/10 text-white/75 hover:text-white shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {keyReady && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (prompt.trim()) void runDj(prompt.trim(), false);
              }}
              className="flex flex-col sm:flex-row gap-2"
            >
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Describe a mood, scene, era, or genre…"
                className="w-full flex-1 min-h-[46px] rounded-2xl bg-white/[0.09] border border-white/15 px-4 py-2.5 text-[15px] text-white placeholder:text-white/45 focus:outline-none focus:border-[var(--accent-primary)]"
              />
              <button
                type="submit"
                disabled={loading || !prompt.trim()}
                className="min-h-[46px] rounded-2xl px-5 py-2.5 text-[13.5px] font-bold bg-accent disabled:opacity-40 shrink-0 active:scale-[0.98] transition-transform"
              >
                {loading ? 'Curating…' : 'Ask DJ'}
              </button>
            </form>
          )}
        </div>

        {/* Dedicated Scrollable Body */}
        <div
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 space-y-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]"
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          {!keyReady ? (
            <div className="rounded-2xl bg-white/[0.05] border border-white/12 p-5 text-center space-y-3">
              <p className="text-sm font-semibold text-white">Gemini API key required</p>
              <p className="text-xs text-white/60">
                Add your free-tier Gemini API key on-device in Settings → Gemini AI to unlock Ask AI DJ.
              </p>
              {onGoToSettings && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onGoToSettings();
                  }}
                  className="rounded-full px-5 py-2.5 text-xs font-bold bg-accent"
                >
                  Open Settings
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5">
                {currentTrack && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void runDj('', true)}
                    className="rounded-full px-3 py-1.5 text-[11.5px] font-bold bg-[rgba(var(--accent-rgb),0.2)] border border-[var(--accent-primary)]/40 text-white disabled:opacity-50"
                  >
                    More like “{currentTrack.title.slice(0, 18)}”
                  </button>
                )}
                {VIBE_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      setPrompt(chip);
                      void runDj(chip, false);
                    }}
                    className="rounded-full px-3 py-1.5 text-[11.5px] font-semibold bg-white/[0.06] border border-white/10 text-white/80 hover:bg-white/12 disabled:opacity-50"
                  >
                    {chip}
                  </button>
                ))}
              </div>

              {loading && (
                <div className="py-10 flex flex-col items-center gap-2.5 text-white/65">
                  <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-primary)]" />
                  <p className="text-xs font-medium">{statusMsg}</p>
                </div>
              )}

              {errorMsg && (
                <p className="text-xs text-rose-300 bg-rose-500/12 border border-rose-400/25 rounded-2xl p-3">
                  {errorMsg}
                </p>
              )}

              {tracks.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11.5px] font-bold uppercase tracking-wider text-white/50 pb-1">
                    {tracks.length} matched tracks
                  </p>
                  {tracks.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        playTrack(t, tracks);
                        onClose();
                      }}
                      className="w-full flex items-center gap-2.5 rounded-2xl bg-white/[0.05] hover:bg-white/10 p-2 text-left transition-colors"
                    >
                      <TrackArtwork
                        src={t.artworkUrl}
                        fallbackSrc={t.originalArtworkUrl}
                        alt={t.title}
                        className="w-11 h-11 rounded-xl shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-semibold text-white">{t.title}</p>
                        <p className="truncate text-[11.5px] text-white/55">{t.artist}</p>
                      </div>
                      <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-white/10 text-white/75 shrink-0">
                        {t.source === 'youtube' ? 'YT' : t.qualityLabel}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {/* Pinned Bottom Action Bar when Results Exist */}
        {tracks.length > 0 && (
          <div className="shrink-0 px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+1rem)] border-t border-white/10 bg-[#0d0f15]/95 flex items-center gap-2.5">
            <button
              type="button"
              onClick={handlePlayAll}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-2xl py-3 text-[13px] font-bold bg-accent active:scale-[0.98] transition-transform"
            >
              <Play className="w-4 h-4" fill="currentColor" />
              Play All ({tracks.length})
            </button>
            <button
              type="button"
              onClick={handleQueueAll}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-2xl py-3 text-[13px] font-semibold ios-glass-tile text-white active:scale-[0.98] transition-transform"
            >
              <ListPlus className="w-4 h-4" />
              Add to Queue
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
