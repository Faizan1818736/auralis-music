import { useState } from 'react';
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

  if (!isOpen) return null;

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

      // Resolve in small batches of 3 to stay fast & polite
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

  return (
    <div
      className="fixed inset-0 z-[135] flex items-end sm:items-center justify-center bg-black/70 animate-fade-in sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[460px] ios-glass-strong rounded-t-[32px] sm:rounded-[30px] p-5 pb-safe max-h-[90vh] overflow-y-auto no-scrollbar animate-slide-up space-y-4"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Ask AI DJ"
      >
        <div className="mx-auto -mt-1 h-1 w-10 rounded-full bg-white/25 sm:hidden" />

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[rgba(var(--accent-rgb),0.2)] text-[var(--accent-primary)] flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-[17px] font-extrabold text-white leading-tight">
                Ask AI DJ
              </h2>
              <p className="text-[11.5px] text-white/55">
                Gemini vibe curation resolved via Smart Mix
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI DJ"
            className="p-2 rounded-full bg-white/10 text-white/75 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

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
                className="rounded-full px-5 py-2 text-xs font-bold bg-accent"
              >
                Open Settings
              </button>
            )}
          </div>
        ) : (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (prompt.trim()) void runDj(prompt.trim(), false);
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Describe a mood, scene, or genre…"
                className="flex-1 rounded-2xl bg-white/[0.08] border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder:text-white/40 focus:outline-none focus:border-[var(--accent-primary)]"
              />
              <button
                type="submit"
                disabled={loading || !prompt.trim()}
                className="rounded-2xl px-4 py-2.5 text-xs font-bold bg-accent disabled:opacity-40 shrink-0"
              >
                Go
              </button>
            </form>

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
              <div className="py-8 flex flex-col items-center gap-2.5 text-white/65">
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
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-white/65">
                    {tracks.length} matched tracks
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={handlePlayAll}
                      className="inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-[11.5px] font-bold bg-accent"
                    >
                      <Play className="w-3 h-3" fill="currentColor" />
                      Play All
                    </button>
                    <button
                      type="button"
                      onClick={handleQueueAll}
                      className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11.5px] font-semibold ios-glass-tile text-white"
                    >
                      <ListPlus className="w-3.5 h-3.5" />
                      Queue
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5 max-h-64 overflow-y-auto no-scrollbar">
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
                        className="w-10 h-10 rounded-lg"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-semibold text-white">{t.title}</p>
                        <p className="truncate text-[11px] text-white/55">{t.artist}</p>
                      </div>
                      <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-white/10 text-white/75 shrink-0">
                        {t.source === 'youtube' ? 'YT' : t.qualityLabel}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
