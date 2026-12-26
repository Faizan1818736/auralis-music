import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  Link2,
  Loader2,
  X,
} from 'lucide-react';
import {
  detectImportSource,
  importPlaylistFromText,
  importPlaylistFromUrl,
  type ImportProgress,
  type ImportResult,
} from '../services/playlistImporter';
import { dedupeTracks } from '../utils/dedupe';
import { useLibrary } from '../context/LibraryContext';
import { useBackHandler } from '../utils/backNavigation';

type ImportTab = 'link' | 'text';

interface ImportPlaylistModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported?: (playlistId: string) => void;
}

interface MergedImportMeta {
  mergedIntoExisting: boolean;
  addedCount: number;
  alreadyPresentCount: number;
  totalInPlaylist: number;
}

export function ImportPlaylistModal({
  isOpen,
  onClose,
  onImported,
}: ImportPlaylistModalProps) {
  const { settings, playlists, saveTracksAsPlaylist, deletePlaylist } = useLibrary();

  const [tab, setTab] = useState<ImportTab>('link');
  const [urlInput, setUrlInput] = useState('');
  const [textInput, setTextInput] = useState('');
  const [customName, setCustomName] = useState('');
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [mergeMeta, setMergeMeta] = useState<MergedImportMeta | null>(null);
  const [savedPlaylistId, setSavedPlaylistId] = useState<string | null>(null);
  const [showUnmatched, setShowUnmatched] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const customNameTouchedRef = useRef(false);

  const handleClose = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setImporting(false);
    onClose();
  };

  // Priority 110 — Close modal on Android Back button
  useBackHandler(isOpen, 110, () => {
    handleClose();
    return true;
  });

  useEffect(() => {
    if (!isOpen) {
      abortRef.current?.abort();
      abortRef.current = null;
      setImporting(false);
      setError(null);
      setProgress(null);
      setResult(null);
      setMergeMeta(null);
      setSavedPlaylistId(null);
      setShowUnmatched(false);
      customNameTouchedRef.current = false;
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const detectedSource = tab === 'link' ? detectImportSource(urlInput) : 'text';
  const sourceBadge =
    detectedSource === 'youtube'
      ? 'YouTube / YTM'
      : detectedSource === 'spotify'
        ? 'Spotify Public'
        : detectedSource === 'jiosaavn'
          ? 'JioSaavn'
          : null;

  const pct =
    progress && progress.total > 0
      ? Math.max(4, Math.min(100, Math.round((progress.current / progress.total) * 100)))
      : progress?.phase === 'fetching'
        ? Math.min(92, 18 + Math.floor((progress.current || 0) / 10))
        : 0;

  const handleStartImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);
    setMergeMeta(null);
    setSavedPlaylistId(null);
    setShowUnmatched(false);

    const controller = new AbortController();
    abortRef.current = controller;
    setImporting(true);
    setProgress({
      phase: 'fetching',
      message: tab === 'link' ? 'Fetching playlist…' : 'Preparing track list…',
      current: 0,
      total: 0,
    });

    try {
      const onProgress = (p: ImportProgress) => {
        setProgress(p);
        if (p.detectedTitle && !customNameTouchedRef.current && !customName.trim()) {
          setCustomName(p.detectedTitle);
        }
      };

      const imported =
        tab === 'link'
          ? await importPlaylistFromUrl(urlInput, settings, {
              customName: customName.trim() || undefined,
              onProgress,
              signal: controller.signal,
            })
          : await importPlaylistFromText(textInput, settings, {
              customName: customName.trim() || undefined,
              onProgress,
              signal: controller.signal,
            });

      const finalName = customName.trim() || imported.title;
      const existing = playlists.find(
        (p) => p.name.trim().toLowerCase() === finalName.trim().toLowerCase(),
      );

      if (existing) {
        const merged = dedupeTracks([...existing.tracks, ...imported.tracks]);
        const addedCount = Math.max(0, merged.length - existing.tracks.length);
        const alreadyPresentCount = Math.max(0, imported.tracks.length - addedCount);
        const saved = saveTracksAsPlaylist(existing.name, merged);
        deletePlaylist(existing.id);
        setMergeMeta({
          mergedIntoExisting: true,
          addedCount,
          alreadyPresentCount,
          totalInPlaylist: merged.length,
        });
        setResult({ ...imported, title: existing.name });
        setSavedPlaylistId(saved.id);
      } else {
        const saved = saveTracksAsPlaylist(finalName, imported.tracks);
        setMergeMeta({
          mergedIntoExisting: false,
          addedCount: imported.tracks.length,
          alreadyPresentCount: 0,
          totalInPlaylist: imported.tracks.length,
        });
        setResult({ ...imported, title: finalName });
        setSavedPlaylistId(saved.id);
      }

      if (!customNameTouchedRef.current) {
        setCustomName(finalName);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setProgress(null);
    } finally {
      setImporting(false);
      abortRef.current = null;
    }
  };

  const canSubmit =
    !importing &&
    (tab === 'link' ? urlInput.trim().length > 4 : textInput.trim().length > 1);

  return (
    <div
      className="fixed inset-0 z-[135] flex items-center justify-center bg-black/72 px-4 pt-4 animate-fade-in"
      style={{ paddingBottom: 'calc(max(env(safe-area-inset-bottom, 0px), 56px) + 16px)' }}
      onClick={handleClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[420px] overflow-y-auto overscroll-contain ios-glass-strong rounded-[28px] p-5 no-scrollbar"
        style={{ maxHeight: '82dvh' }}
      >
        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="font-display text-[19px] font-extrabold text-white">
              Import Playlist
            </h2>
            <p className="text-[12px] text-white/60 mt-0.5">
              YouTube, Spotify (Public), JioSaavn or text list
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close import modal"
            className="p-2 rounded-full bg-white/10 text-white/75 hover:text-white active:scale-95 transition-transform"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-white/[0.06] border border-white/10 mb-4">
          <button
            type="button"
            disabled={importing}
            onClick={() => {
              setTab('link');
              setError(null);
              setResult(null);
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-[12.5px] font-bold transition-colors ${
              tab === 'link'
                ? 'bg-accent shadow-md'
                : 'text-white/65 hover:text-white'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            Import Link
          </button>
          <button
            type="button"
            disabled={importing}
            onClick={() => {
              setTab('text');
              setError(null);
              setResult(null);
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-[12.5px] font-bold transition-colors ${
              tab === 'text'
                ? 'bg-accent shadow-md'
                : 'text-white/65 hover:text-white'
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            Paste Songs
          </button>
        </div>

        <form onSubmit={handleStartImport} className="space-y-3.5">
          {tab === 'link' ? (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[12px] font-semibold text-white/75">
                  Playlist or album link
                </label>
                {sourceBadge && (
                  <span className="text-[10.5px] font-bold text-[var(--accent-primary)]">
                    {sourceBadge}
                  </span>
                )}
              </div>
              <input
                type="url"
                value={urlInput}
                disabled={importing}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  setError(null);
                }}
                placeholder="Paste YouTube, YouTube Music, Spotify, or JioSaavn link"
                className="w-full rounded-2xl bg-white/[0.08] border border-white/15 px-3.5 py-2.5 text-[13.5px] text-white placeholder:text-white/40 focus:outline-none focus:border-[var(--accent-primary)]"
              />
            </div>
          ) : (
            <div>
              <label className="block text-[12px] font-semibold text-white/75 mb-1.5">
                Paste songs (one per line: Song Name - Artist)
              </label>
              <textarea
                rows={5}
                value={textInput}
                disabled={importing}
                onChange={(e) => {
                  setTextInput(e.target.value);
                  setError(null);
                }}
                placeholder={'Kesariya - Arijit Singh\nBlinding Lights - The Weeknd\nChaleya - Anirudh'}
                className="w-full rounded-2xl bg-white/[0.08] border border-white/15 px-3.5 py-2.5 text-[13px] text-white placeholder:text-white/40 focus:outline-none focus:border-[var(--accent-primary)] resize-none"
              />
              <p className="text-[11px] text-white/45 mt-1">
                Great for private playlists or Spotify lists over 100 tracks.
              </p>
            </div>
          )}

          <div>
            <label className="block text-[12px] font-semibold text-white/75 mb-1.5">
              Playlist name <span className="text-white/40 font-normal">(optional)</span>
            </label>
            <input
              type="text"
              value={customName}
              disabled={importing}
              onChange={(e) => {
                customNameTouchedRef.current = true;
                setCustomName(e.target.value);
              }}
              placeholder="Auto-filled from imported playlist title"
              className="w-full rounded-2xl bg-white/[0.08] border border-white/15 px-3.5 py-2.5 text-[13.5px] text-white placeholder:text-white/40 focus:outline-none focus:border-[var(--accent-primary)]"
            />
          </div>

          {/* Live Progress Bar */}
          {progress && importing && (
            <div className="ios-surface rounded-2xl p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[12.5px] font-semibold text-white">
                <span className="inline-flex items-center gap-2 truncate">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-primary)] shrink-0" />
                  {progress.message}
                </span>
                {progress.total > 0 && (
                  <span className="text-[11.5px] text-white/60 tabular-nums shrink-0">
                    {pct}%
                  </span>
                )}
              </div>
              <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    progress.total === 0 ? 'animate-pulse' : ''
                  }`}
                  style={{
                    width: `${pct}%`,
                    background:
                      'linear-gradient(90deg, var(--accent-primary), var(--accent-secondary))',
                  }}
                />
              </div>
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div className="rounded-2xl bg-rose-500/12 border border-rose-400/25 p-3 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
              <p className="text-[12.5px] text-rose-100 leading-snug">{error}</p>
            </div>
          )}

          {/* Success Summary */}
          {result && !importing && (() => {
            const skipParts: string[] = [];
            if (mergeMeta?.mergedIntoExisting && mergeMeta.alreadyPresentCount > 0) {
              skipParts.push(`${mergeMeta.alreadyPresentCount} already in playlist`);
            }
            if (result.duplicateCount > 0) {
              skipParts.push(
                `${result.duplicateCount} ${result.duplicateCount === 1 ? 'duplicate' : 'duplicates'}`,
              );
            }
            if (result.unavailableCount > 0) {
              skipParts.push(
                result.source === 'youtube'
                  ? `${result.unavailableCount} unavailable on YouTube`
                  : `${result.unavailableCount} unavailable`,
              );
            }

            return (
              <div className="rounded-2xl bg-emerald-500/12 border border-emerald-400/25 p-3.5 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-bold text-white">
                      {mergeMeta?.mergedIntoExisting
                        ? `Added ${mergeMeta.addedCount} new ${mergeMeta.addedCount === 1 ? 'song' : 'songs'} to "${result.title}" (${mergeMeta.totalInPlaylist} total)`
                        : `Saved ${result.savedCount}/${result.totalFound} songs`}
                    </p>
                    {!mergeMeta?.mergedIntoExisting && (
                      <p className="text-[12px] text-emerald-100/80 truncate">
                        Added to "{result.title}"
                      </p>
                    )}
                    {skipParts.length > 0 && (
                      <p className="text-[11.5px] text-white/65 mt-0.5">
                        {skipParts.join(' • ')}
                      </p>
                    )}
                  </div>
                </div>

              {result.unmatched.length > 0 && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowUnmatched((prev) => !prev)}
                    className="text-[11.5px] font-semibold text-white/75 hover:text-white underline underline-offset-2"
                  >
                    {showUnmatched
                      ? 'Hide unmatched songs'
                      : `View ${result.unmatched.length} unmatched`}
                  </button>
                  {showUnmatched && (
                    <ul className="mt-1.5 max-h-24 overflow-y-auto text-[11.5px] text-white/65 space-y-0.5 pl-3 list-disc">
                      {result.unmatched.map((item, i) => (
                        <li key={i} className="truncate">
                          {item}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {savedPlaylistId && onImported && (
                <button
                  type="button"
                  onClick={() => {
                    onImported(savedPlaylistId);
                    handleClose();
                  }}
                  className="w-full rounded-xl py-2 text-[12.5px] font-bold bg-accent active:scale-[0.98] transition-transform"
                >
                  Open Playlist
                </button>
              )}
              </div>
            );
          })()}

          {/* Action Button */}
          {!result && (
            <button
              type="submit"
              disabled={!canSubmit}
              className="w-full rounded-2xl py-3 text-[14px] font-bold bg-accent shadow-lg disabled:opacity-40 active:scale-[0.98] transition-transform inline-flex items-center justify-center gap-2"
            >
              {importing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Importing…
                </>
              ) : tab === 'link' ? (
                'Import Playlist'
              ) : (
                'Match & Save Playlist'
              )}
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
