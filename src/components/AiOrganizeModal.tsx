import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Loader2, Sparkles, X } from 'lucide-react';
import type { Track } from '../types/music';
import { hasGeminiKey, organizeTracksWithAi, type AiPlaylistDraft } from '../services/geminiApi';
import { useLibrary } from '../context/LibraryContext';
import { useBackHandler } from '../utils/backNavigation';

interface AiOrganizeModalProps {
  isOpen: boolean;
  onClose: () => void;
  onGoToSettings?: () => void;
}

export function AiOrganizeModal({ isOpen, onClose, onGoToSettings }: AiOrganizeModalProps) {
  const { likedSongs, downloads, playlists, saveTracksAsPlaylist, showToast } = useLibrary();

  const [loading, setLoading] = useState(false);
  const [drafts, setDrafts] = useState<AiPlaylistDraft[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useBackHandler(isOpen, 100, () => {
    onClose();
    return true;
  });

  const pool = useMemo<Track[]>(() => {
    const map = new Map<string, Track>();
    for (const t of [
      ...likedSongs,
      ...downloads.map((d) => d.track),
      ...playlists.flatMap((p) => p.tracks),
    ]) {
      if (!map.has(t.id)) map.set(t.id, t);
      if (map.size >= 100) break;
    }
    return [...map.values()];
  }, [likedSongs, downloads, playlists]);

  if (!isOpen) return null;

  const keyReady = hasGeminiKey();

  const handleGenerate = async () => {
    setLoading(true);
    setErrorMsg(null);
    setDrafts([]);
    try {
      const result = await organizeTracksWithAi(pool, () => showToast('Switched to fast model'));
      if (result.length === 0) throw new Error('No mood playlists returned.');
      setDrafts(result);
      setSelected(new Set(result.map((_, i) => i)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const toggleSelect = (idx: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const handleCreate = () => {
    let created = 0;
    drafts.forEach((draft, idx) => {
      if (!selected.has(idx)) return;
      const tracks = draft.trackIndices.map((ti) => pool[ti]).filter(Boolean);
      if (tracks.length > 0) {
        saveTracksAsPlaylist(draft.name, tracks);
        created += 1;
      }
    });
    if (created > 0) {
      showToast(`Created ${created} AI mood ${created === 1 ? 'playlist' : 'playlists'}`);
      onClose();
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[135] flex items-end sm:items-center justify-center bg-black/70 animate-fade-in sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[460px] ios-glass-strong rounded-t-3xl sm:rounded-3xl p-5 overflow-y-auto overscroll-contain no-scrollbar animate-slide-up space-y-4"
        style={{
          WebkitOverflowScrolling: 'touch',
          maxHeight: '82dvh',
          paddingBottom: 'calc(max(env(safe-area-inset-bottom, 0px), 56px) + 16px)',
        }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Organize with AI"
      >
        <div className="mx-auto -mt-1 h-1 w-10 rounded-full bg-white/25 sm:hidden" />

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[rgba(var(--accent-rgb),0.2)] text-[var(--accent-primary)] flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-[17px] font-extrabold text-white leading-tight">
                Organize with AI
              </h2>
              <p className="text-[11.5px] text-white/55">
                Groups up to 100 saved songs into 3–6 mood playlists
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI organizer"
            className="p-2 rounded-full bg-white/10 text-white/75 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!keyReady ? (
          <div className="rounded-2xl bg-white/[0.05] border border-white/12 p-5 text-center space-y-3">
            <p className="text-sm font-semibold text-white">Gemini API key required</p>
            <p className="text-xs text-white/60">
              Add your free-tier Gemini API key in Settings → Gemini AI to auto-organize your library.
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
            {drafts.length === 0 && !loading && (
              <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-4 text-center space-y-3">
                <p className="text-sm text-white/80">
                  Found <span className="font-bold text-white">{pool.length}</span> unique tracks across
                  Liked Songs, Downloads & Playlists.
                </p>
                <button
                  type="button"
                  disabled={pool.length < 3}
                  onClick={handleGenerate}
                  className="inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-sm font-bold bg-accent disabled:opacity-40"
                >
                  <Sparkles className="w-4 h-4" />
                  Generate Mood Playlists
                </button>
                {pool.length < 3 && (
                  <p className="text-[11.5px] text-white/50">Like or save at least 3 tracks first.</p>
                )}
              </div>
            )}

            {loading && (
              <div className="py-10 flex flex-col items-center gap-2.5 text-white/65">
                <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-primary)]" />
                <p className="text-xs font-medium">Sorting {pool.length} songs in 1 batched request…</p>
              </div>
            )}

            {errorMsg && (
              <p className="text-xs text-rose-300 bg-rose-500/12 border border-rose-400/25 rounded-2xl p-3">
                {errorMsg}
              </p>
            )}

            {drafts.length > 0 && (
              <div className="space-y-3">
                <div className="space-y-2 max-h-64 overflow-y-auto no-scrollbar">
                  {drafts.map((d, i) => {
                    const checked = selected.has(i);
                    return (
                      <button
                        key={`${d.name}-${i}`}
                        type="button"
                        onClick={() => toggleSelect(i)}
                        className={`w-full rounded-2xl p-3 text-left border flex items-center gap-3 transition-colors ${
                          checked
                            ? 'bg-[rgba(var(--accent-rgb),0.14)] border-[var(--accent-primary)]/45'
                            : 'bg-white/[0.04] border-white/10 opacity-65'
                        }`}
                      >
                        <div
                          className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 border ${
                            checked
                              ? 'bg-[var(--accent-primary)] border-transparent text-[#06090f]'
                              : 'border-white/25'
                          }`}
                        >
                          {checked && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-bold text-white">{d.name}</p>
                          <p className="truncate text-[11.5px] text-white/60">
                            {d.description || `${d.trackIndices.length} tracks`}
                          </p>
                        </div>
                        <span className="text-[11px] font-bold text-white/65 tabular-nums shrink-0">
                          {d.trackIndices.length}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleGenerate}
                    className="ios-glass-tile rounded-2xl px-4 py-2.5 text-xs font-semibold text-white"
                  >
                    Re-roll
                  </button>
                  <button
                    type="button"
                    disabled={selected.size === 0}
                    onClick={handleCreate}
                    className="flex-1 rounded-2xl py-2.5 text-sm font-bold bg-accent disabled:opacity-40"
                  >
                    Create Playlists ({selected.size})
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
