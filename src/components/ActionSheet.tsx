import { useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  CheckCircle2,
  Download,
  Heart,
  ListEnd,
  ListMusic,
  ListPlus,
  Loader2,
  Moon,
  Pin,
  PinOff,
  Play,
  Plus,
  Share2,
  SlidersHorizontal,
  ThumbsDown,
  Trash2,
  X,
} from 'lucide-react';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useBackHandler } from '../utils/backNavigation';
import { TrackArtwork } from './TrackArtwork';

export function ActionSheet() {
  const {
    actionSheetTrack,
    closeActionSheet,
    isLiked,
    toggleLike,
    isPinned,
    togglePin,
    isDownloaded,
    downloadingIds,
    downloadTrack,
    removeDownload,
    openPlaylistPicker,
    playlistPickerTrack,
    closePlaylistPicker,
    playlists,
    createPlaylist,
    addTrackToPlaylist,
    showToast,
    openEq,
    openSleepTimer,
  } = useLibrary();

  const { playTrack, addPlayNext, addToQueue, switchAudioSource, markNotInterested } = usePlayer();
  const [newPlaylistName, setNewPlaylistName] = useState('');

  // Priority 100 — Dialogs & Menus close before NowPlayingSheet
  useBackHandler(Boolean(actionSheetTrack), 100, () => {
    closeActionSheet();
    return true;
  });

  useBackHandler(Boolean(playlistPickerTrack), 100, () => {
    closePlaylistPicker();
    return true;
  });

  const handleCreateAndAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!playlistPickerTrack) return;
    const trimmed = newPlaylistName.trim();
    if (!trimmed) return;
    const pl = createPlaylist(trimmed);
    addTrackToPlaylist(pl.id, playlistPickerTrack);
    setNewPlaylistName('');
    closePlaylistPicker();
  };

  const handleShareOrCopy = async () => {
    if (!actionSheetTrack) return;
    const info = `${actionSheetTrack.title} — ${actionSheetTrack.artist} (via Auralis)`;
    closeActionSheet();
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({ title: actionSheetTrack.title, text: info });
        return;
      }
    } catch {
      // Fall through to clipboard copy if user dismissed or unsupported
    }
    try {
      await navigator.clipboard.writeText(info);
      showToast('Track info copied');
    } catch {
      showToast(info);
    }
  };

  return (
    <>
      {/* Track Options Action Sheet (z-[130], strictly above NowPlayingSheet z-[70]) */}
      {actionSheetTrack && (
        <div
          className="fixed inset-0 z-[130] flex items-end justify-center bg-black/65 animate-fade-in"
          onClick={closeActionSheet}
        >
          <div
            className="w-full max-w-[480px] ios-glass-strong rounded-t-3xl p-5 animate-slide-up overflow-y-auto overscroll-contain no-scrollbar"
            style={{
              WebkitOverflowScrolling: 'touch',
              maxHeight: '82dvh',
              paddingBottom: 'calc(max(env(safe-area-inset-bottom, 0px), 56px) + 16px)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-white/25" />

            <div className="flex items-center gap-3 pb-4 border-b border-white/10">
              <TrackArtwork
                src={actionSheetTrack.artworkUrl}
                fallbackSrc={actionSheetTrack.originalArtworkUrl}
                alt={actionSheetTrack.title}
                className="w-14 h-14 rounded-2xl shadow-lg"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[16px] font-bold text-white">
                  {actionSheetTrack.title}
                </p>
                <p className="truncate text-[13px] text-white/65">
                  {actionSheetTrack.artist}
                </p>
              </div>
              <button
                type="button"
                onClick={closeActionSheet}
                aria-label="Close options"
                className="p-2 rounded-full bg-white/10 text-white/70 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-3 flex flex-col gap-0.5">
              <button
                type="button"
                onClick={() => {
                  playTrack(actionSheetTrack);
                  closeActionSheet();
                }}
                className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-white hover:bg-white/10 active:bg-white/15 transition-colors"
              >
                <Play className="w-5 h-5 text-[var(--accent-primary)]" />
                Play Now
              </button>

              <button
                type="button"
                onClick={() => {
                  addPlayNext(actionSheetTrack);
                  closeActionSheet();
                }}
                className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-white hover:bg-white/10 active:bg-white/15 transition-colors"
              >
                <ListMusic className="w-5 h-5 text-[var(--accent-primary)]" />
                Play Next
              </button>

              <button
                type="button"
                onClick={() => {
                  addToQueue(actionSheetTrack);
                  closeActionSheet();
                }}
                className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-white hover:bg-white/10 active:bg-white/15 transition-colors"
              >
                <ListEnd className="w-5 h-5 text-white/80" />
                Add to Queue
              </button>

              <button
                type="button"
                onClick={() => {
                  togglePin(actionSheetTrack);
                  closeActionSheet();
                }}
                className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-white hover:bg-white/10 active:bg-white/15 transition-colors"
              >
                {isPinned(actionSheetTrack.id) ? (
                  <PinOff className="w-5 h-5 text-amber-300" />
                ) : (
                  <Pin className="w-5 h-5 text-white/80" />
                )}
                {isPinned(actionSheetTrack.id)
                  ? 'Unpin from Speed Dial'
                  : 'Pin to Speed Dial'}
              </button>

              <button
                type="button"
                onClick={() => {
                  const t = actionSheetTrack;
                  closeActionSheet();
                  openPlaylistPicker(t);
                }}
                className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-white hover:bg-white/10 active:bg-white/15 transition-colors"
              >
                <ListPlus className="w-5 h-5 text-white/80" />
                Add to Playlist
              </button>

              {actionSheetTrack.source !== 'local' && (
                <button
                  type="button"
                  disabled={downloadingIds.has(actionSheetTrack.id)}
                  onClick={() => {
                    const t = actionSheetTrack;
                    closeActionSheet();
                    if (isDownloaded(t.id)) {
                      removeDownload(t.id);
                    } else {
                      downloadTrack(t);
                    }
                  }}
                  className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-white hover:bg-white/10 active:bg-white/15 transition-colors disabled:opacity-50"
                >
                  {downloadingIds.has(actionSheetTrack.id) ? (
                    <Loader2 className="w-5 h-5 text-[var(--accent-primary)] animate-spin" />
                  ) : isDownloaded(actionSheetTrack.id) ? (
                    <Trash2 className="w-5 h-5 text-emerald-400" />
                  ) : (
                    <Download className="w-5 h-5 text-white/80" />
                  )}
                  <span className="truncate">
                    {downloadingIds.has(actionSheetTrack.id)
                      ? 'Downloading…'
                      : isDownloaded(actionSheetTrack.id)
                        ? 'Remove Offline Download'
                        : 'Save to Phone (Music/Auralis)'}
                  </span>
                  {isDownloaded(actionSheetTrack.id) && !downloadingIds.has(actionSheetTrack.id) && (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 ml-auto shrink-0" />
                  )}
                </button>
              )}

              {actionSheetTrack.source !== 'local' && (
                <button
                  type="button"
                  onClick={() => {
                    const t = actionSheetTrack;
                    closeActionSheet();
                    void switchAudioSource(t);
                  }}
                  className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-white hover:bg-white/10 active:bg-white/15 transition-colors"
                >
                  <ArrowLeftRight className="w-5 h-5 text-[var(--accent-primary)]" />
                  Switch Source ({actionSheetTrack.source === 'saavn' ? 'YouTube' : 'Studio'})
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  toggleLike(actionSheetTrack);
                  closeActionSheet();
                }}
                className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-white hover:bg-white/10 active:bg-white/15 transition-colors"
              >
                <Heart
                  className={`w-5 h-5 ${
                    isLiked(actionSheetTrack.id) ? 'text-[var(--accent-primary)]' : 'text-white/80'
                  }`}
                  fill={isLiked(actionSheetTrack.id) ? 'currentColor' : 'none'}
                />
                {isLiked(actionSheetTrack.id) ? 'Remove from Liked Songs' : 'Like Song'}
              </button>

              <button
                type="button"
                onClick={() => {
                  const t = actionSheetTrack;
                  closeActionSheet();
                  markNotInterested(t);
                }}
                className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-rose-200 hover:bg-rose-500/15 active:bg-rose-500/20 transition-colors"
              >
                <ThumbsDown className="w-5 h-5 text-rose-300" />
                Not Interested
              </button>

              <button
                type="button"
                onClick={() => {
                  closeActionSheet();
                  openEq();
                }}
                className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-white hover:bg-white/10 active:bg-white/15 transition-colors"
              >
                <SlidersHorizontal className="w-5 h-5 text-[var(--accent-primary)]" />
                Equalizer & Bass Boost
              </button>

              <button
                type="button"
                onClick={() => {
                  closeActionSheet();
                  openSleepTimer();
                }}
                className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-white hover:bg-white/10 active:bg-white/15 transition-colors"
              >
                <Moon className="w-5 h-5 text-[var(--accent-primary)]" />
                Sleep Timer
              </button>

              <button
                type="button"
                onClick={() => void handleShareOrCopy()}
                className="flex items-center gap-3.5 px-3 py-3 rounded-2xl text-left text-[15px] font-medium text-white hover:bg-white/10 active:bg-white/15 transition-colors"
              >
                <Share2 className="w-5 h-5 text-white/80" />
                Copy Track Info / Share
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add to Playlist Picker Modal (z-[140]) */}
      {playlistPickerTrack && (
        <div
          className="fixed inset-0 z-[140] flex items-end sm:items-center justify-center bg-black/65 animate-fade-in sm:p-4"
          onClick={closePlaylistPicker}
        >
          <div
            className="w-full max-w-[440px] overflow-y-auto overscroll-contain ios-glass-strong rounded-t-3xl sm:rounded-3xl p-5 animate-slide-up"
            style={{
              WebkitOverflowScrolling: 'touch',
              maxHeight: '82dvh',
              paddingBottom: 'calc(max(env(safe-area-inset-bottom, 0px), 56px) + 16px)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/25 sm:hidden" />
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-[17px] font-bold text-white">Add to Playlist</h3>
                <p className="text-xs text-white/60 truncate max-w-[260px]">
                  {playlistPickerTrack.title}
                </p>
              </div>
              <button
                type="button"
                onClick={closePlaylistPicker}
                aria-label="Close playlist picker"
                className="p-2 rounded-full bg-white/10 text-white/70 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateAndAdd} className="flex gap-2 mb-4">
              <input
                type="text"
                value={newPlaylistName}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                placeholder="New playlist name…"
                className="flex-1 rounded-2xl bg-white/[0.08] border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder:text-white/40 focus:outline-none focus:border-[var(--accent-primary)]"
              />
              <button
                type="submit"
                disabled={!newPlaylistName.trim()}
                className="inline-flex items-center gap-1.5 rounded-2xl px-4 py-2.5 text-sm font-semibold bg-accent disabled:opacity-40 transition-transform active:scale-95"
              >
                <Plus className="w-4 h-4" />
                Add
              </button>
            </form>

            <div className="max-h-60 overflow-y-auto no-scrollbar flex flex-col gap-1">
              {playlists.length === 0 ? (
                <p className="py-6 text-center text-sm text-white/50">
                  No playlists yet — create one above.
                </p>
              ) : (
                playlists.map((pl) => {
                  const alreadyIn = pl.tracks.some((t) => t.id === playlistPickerTrack.id);
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => {
                        addTrackToPlaylist(pl.id, playlistPickerTrack);
                        closePlaylistPicker();
                      }}
                      className="flex items-center justify-between px-3.5 py-3 rounded-2xl hover:bg-white/10 transition-colors text-left"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-white">{pl.name}</p>
                        <p className="text-xs text-white/55">
                          {pl.tracks.length} {pl.tracks.length === 1 ? 'track' : 'tracks'}
                        </p>
                      </div>
                      {alreadyIn ? (
                        <Check className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
                      ) : (
                        <Plus className="w-4 h-4 text-white/55 shrink-0" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
