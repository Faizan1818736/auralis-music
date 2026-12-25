import { useRef, useState } from 'react';
import {
  ChevronLeft,
  Download,
  FolderOpen,
  Heart,
  ListMusic,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { Playlist } from '../types/music';
import { formatBytes } from '../services/downloadStore';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { TrackArtwork } from '../components/TrackArtwork';
import { TrackRow } from '../components/TrackRow';

type LibraryTab = 'collections' | 'downloads' | 'local';
type LibraryView = { type: 'root' } | { type: 'liked' } | { type: 'playlist'; id: string };

export function LibraryScreen() {
  const {
    likedSongs,
    playlists,
    downloads,
    removeDownload,
    totalDownloadBytes,
    localTracks,
    importLocalFiles,
    removeLocalTrack,
    createPlaylist,
    renamePlaylist,
    deletePlaylist,
    removeTrackFromPlaylist,
    openActionSheet,
  } = useLibrary();
  const { playTrack, currentTrack, isPlaying } = usePlayer();

  const [tab, setTab] = useState<LibraryTab>('collections');
  const [view, setView] = useState<LibraryView>({ type: 'root' });
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingPlaylist, setEditingPlaylist] = useState<Playlist | null>(null);
  const [editName, setEditName] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    createPlaylist(newName.trim());
    setNewName('');
    setShowCreateModal(false);
  };

  const handleRename = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlaylist || !editName.trim()) return;
    renamePlaylist(editingPlaylist.id, editName.trim());
    setEditingPlaylist(null);
    setEditName('');
  };

  // Detail View: Liked Songs
  if (view.type === 'liked') {
    return (
      <div className="pt-safe px-4 pb-44">
        <header className="pt-2 pb-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setView({ type: 'root' })}
            className="ios-glass-tile h-10 w-10 rounded-full flex items-center justify-center text-white"
            aria-label="Back to library"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-2xl font-extrabold text-white truncate">
              Liked Songs
            </h1>
            <p className="text-xs text-white/55">
              {likedSongs.length} {likedSongs.length === 1 ? 'track' : 'tracks'}
            </p>
          </div>
          {likedSongs.length > 0 && (
            <button
              type="button"
              onClick={() => playTrack(likedSongs[0], likedSongs)}
              className="rounded-full h-11 w-11 flex items-center justify-center bg-accent shadow-lg active:scale-95 transition"
              aria-label="Play liked songs"
            >
              <Play className="w-5 h-5 translate-x-[1px]" fill="currentColor" />
            </button>
          )}
        </header>

        {likedSongs.length === 0 ? (
          <div className="ios-surface rounded-[28px] p-8 text-center mt-6">
            <Heart className="w-10 h-10 mx-auto text-white/30 mb-3" />
            <p className="font-display text-base font-bold text-white">No liked songs yet</p>
            <p className="text-sm text-white/55 mt-1">
              Tap the heart icon on any track to save it here.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {likedSongs.map((track) => (
              <TrackRow
                key={track.id}
                track={track}
                isActive={currentTrack?.id === track.id}
                isPlaying={isPlaying}
                onPlay={() => playTrack(track, likedSongs)}
                onMore={() => openActionSheet(track)}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  // Detail View: Custom Playlist
  if (view.type === 'playlist') {
    const playlist = playlists.find((p) => p.id === view.id);
    if (!playlist) {
      return (
        <div className="pt-safe px-4 pb-44">
          <button
            type="button"
            onClick={() => setView({ type: 'root' })}
            className="ios-glass-tile rounded-full px-4 py-2 text-sm text-white mt-4"
          >
            Back to Library
          </button>
        </div>
      );
    }

    return (
      <div className="pt-safe px-4 pb-44">
        <header className="pt-2 pb-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setView({ type: 'root' })}
            className="ios-glass-tile h-10 w-10 rounded-full flex items-center justify-center text-white"
            aria-label="Back to library"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-2xl font-extrabold text-white truncate">
              {playlist.name}
            </h1>
            <p className="text-xs text-white/55">
              {playlist.tracks.length} {playlist.tracks.length === 1 ? 'track' : 'tracks'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setEditingPlaylist(playlist);
              setEditName(playlist.name);
            }}
            aria-label="Rename playlist"
            className="ios-glass-tile h-9 w-9 rounded-full flex items-center justify-center text-white/80 hover:text-white"
          >
            <Pencil className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              deletePlaylist(playlist.id);
              setView({ type: 'root' });
            }}
            aria-label="Delete playlist"
            className="ios-glass-tile h-9 w-9 rounded-full flex items-center justify-center text-rose-300 hover:bg-rose-500/20"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </header>

        {playlist.tracks.length > 0 && (
          <div className="mb-4">
            <button
              type="button"
              onClick={() => playTrack(playlist.tracks[0], playlist.tracks)}
              className="inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-bold bg-accent shadow-lg active:scale-95 transition"
            >
              <Play className="w-4 h-4" fill="currentColor" />
              Play Playlist
            </button>
          </div>
        )}

        {playlist.tracks.length === 0 ? (
          <div className="ios-surface rounded-[28px] p-8 text-center mt-4">
            <ListMusic className="w-10 h-10 mx-auto text-white/30 mb-3" />
            <p className="font-display text-base font-bold text-white">Playlist is empty</p>
            <p className="text-sm text-white/55 mt-1">
              Use the ⋮ menu on any song to add tracks here.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {playlist.tracks.map((track) => (
              <div key={track.id} className="flex items-center gap-1">
                <div className="flex-1 min-w-0">
                  <TrackRow
                    track={track}
                    isActive={currentTrack?.id === track.id}
                    isPlaying={isPlaying}
                    onPlay={() => playTrack(track, playlist.tracks)}
                    onMore={() => openActionSheet(track)}
                  />
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${track.title} from playlist`}
                  onClick={() => removeTrackFromPlaylist(playlist.id, track.id)}
                  className="p-2 rounded-full text-white/40 hover:text-rose-300 hover:bg-rose-500/15 transition shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}

        {editingPlaylist && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
            onClick={() => setEditingPlaylist(null)}
          >
            <form
              onSubmit={handleRename}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[380px] ios-glass-strong rounded-[28px] p-5"
            >
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-display text-lg font-bold text-white">Rename Playlist</h2>
                <button
                  type="button"
                  onClick={() => setEditingPlaylist(null)}
                  className="p-1.5 rounded-full bg-white/10 text-white/70"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <input
                type="text"
                autoFocus
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full rounded-2xl bg-white/[0.08] border border-white/15 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[var(--accent-primary)] mb-4"
              />
              <button
                type="submit"
                disabled={!editName.trim()}
                className="w-full rounded-2xl py-2.5 text-sm font-bold bg-accent disabled:opacity-40"
              >
                Save Name
              </button>
            </form>
          </div>
        )}
      </div>
    );
  }

  const downloadTracks = downloads.map((d) => d.track);
  const localTrackList = localTracks.map((l) => l.track);

  return (
    <div className="pt-safe px-4 pb-44">
      <header className="pt-2 pb-4 flex items-center justify-between">
        <div>
          <h1 className="font-display text-[28px] sm:text-[32px] font-extrabold tracking-tight text-white">
            Your Library
          </h1>
          <p className="text-[13px] text-white/55 mt-0.5">
            Playlists, offline cache & device files
          </p>
        </div>

        {tab === 'collections' && (
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-bold bg-accent shadow-lg active:scale-95 transition"
          >
            <Plus className="w-4 h-4" strokeWidth={2.6} />
            New
          </button>
        )}

        {tab === 'local' && (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12.5px] font-bold bg-accent shadow-lg active:scale-95 transition"
          >
            <Plus className="w-4 h-4" strokeWidth={2.6} />
            Import
          </button>
        )}
      </header>

      {/* Sub-Tabs: Library | Downloads | Local */}
      <div className="flex items-center gap-2 mb-5 overflow-x-auto no-scrollbar">
        {[
          { id: 'collections' as LibraryTab, label: 'Playlists' },
          { id: 'downloads' as LibraryTab, label: `Downloads (${downloads.length})` },
          { id: 'local' as LibraryTab, label: `Local (${localTracks.length})` },
        ].map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`shrink-0 rounded-full px-4 py-1.5 text-[12.5px] font-semibold transition-all active:scale-95 ${
                active ? 'bg-accent shadow-md' : 'ios-glass-tile text-white/75 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Hidden file picker for Local Music imports */}
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            importLocalFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      {/* TAB 1: Playlists & Liked Songs */}
      {tab === 'collections' && (
        <>
          <button
            type="button"
            onClick={() => setView({ type: 'liked' })}
            className="w-full ios-surface rounded-[26px] p-4 flex items-center gap-4 text-left mb-6 active:scale-[0.985] transition-transform"
            style={{
              background:
                'linear-gradient(125deg, rgba(var(--accent-rgb), 0.26) 0%, rgba(255,255,255,0.03) 72%)',
            }}
          >
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center shrink-0 shadow-xl"
              style={{
                background:
                  'linear-gradient(135deg, var(--accent-primary), rgba(var(--accent-tertiary-rgb), 0.9))',
              }}
            >
              <Heart className="w-8 h-8 text-white" fill="currentColor" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="font-display text-[19px] font-extrabold text-white">Liked Songs</p>
              <p className="text-[13px] text-white/65 mt-0.5">
                {likedSongs.length} {likedSongs.length === 1 ? 'song' : 'songs'} saved
              </p>
            </div>
          </button>

          <section>
            <h2 className="font-display text-[17px] font-bold text-white mb-3">
              Playlists ({playlists.length})
            </h2>

            {playlists.length === 0 ? (
              <div className="ios-surface rounded-[26px] p-7 text-center">
                <ListMusic className="w-9 h-9 mx-auto text-white/30 mb-2.5" />
                <p className="font-display text-base font-bold text-white">
                  Build your first playlist
                </p>
                <p className="text-sm text-white/55 mt-1 mb-4">
                  Organize favorite studio masters and YouTube lo-fi gems.
                </p>
                <button
                  type="button"
                  onClick={() => setShowCreateModal(true)}
                  className="rounded-full px-5 py-2.5 text-sm font-semibold ios-glass-tile text-white"
                >
                  Create Playlist
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {playlists.map((pl) => {
                  const cover = pl.tracks[0]?.artworkUrl;
                  return (
                    <div
                      key={pl.id}
                      onClick={() => setView({ type: 'playlist', id: pl.id })}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          setView({ type: 'playlist', id: pl.id });
                        }
                      }}
                      className="ios-glass-tile rounded-[22px] p-3 flex items-center gap-3.5 cursor-pointer"
                    >
                      {cover ? (
                        <TrackArtwork
                          src={cover}
                          fallbackSrc={pl.tracks[0]?.originalArtworkUrl}
                          alt={pl.name}
                          className="w-14 h-14 rounded-xl shadow-md"
                        />
                      ) : (
                        <div className="w-14 h-14 rounded-xl bg-white/[0.07] border border-white/10 flex items-center justify-center shrink-0">
                          <ListMusic className="w-6 h-6 text-white/50" />
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px] font-bold text-white">{pl.name}</p>
                        <p className="text-[12.5px] text-white/55 mt-0.5">
                          {pl.tracks.length} {pl.tracks.length === 1 ? 'track' : 'tracks'}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          aria-label={`Rename ${pl.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingPlaylist(pl);
                            setEditName(pl.name);
                          }}
                          className="p-2 rounded-full text-white/50 hover:text-white hover:bg-white/10"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${pl.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            deletePlaylist(pl.id);
                          }}
                          className="p-2 rounded-full text-white/50 hover:text-rose-300 hover:bg-rose-500/15"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* TAB 2: Offline Downloads */}
      {tab === 'downloads' && (
        <section className="space-y-4">
          <div className="ios-surface rounded-[22px] p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-emerald-500/20 border border-emerald-400/25 flex items-center justify-center text-emerald-300">
                <Download className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[14px] font-bold text-white">Offline Storage</p>
                <p className="text-[12px] text-white/55">
                  {downloads.length} {downloads.length === 1 ? 'song' : 'songs'} · {formatBytes(totalDownloadBytes)}
                </p>
              </div>
            </div>
            {downloadTracks.length > 0 && (
              <button
                type="button"
                onClick={() => playTrack(downloadTracks[0], downloadTracks)}
                className="rounded-full h-10 w-10 flex items-center justify-center bg-accent shadow-md active:scale-95 transition"
                aria-label="Play offline downloads"
              >
                <Play className="w-4 h-4 translate-x-[1px]" fill="currentColor" />
              </button>
            )}
          </div>

          {downloads.length === 0 ? (
            <div className="ios-surface rounded-[26px] p-8 text-center">
              <Download className="w-10 h-10 mx-auto text-white/25 mb-3" />
              <p className="font-display text-base font-bold text-white">No offline downloads</p>
              <p className="text-sm text-white/55 mt-1">
                Tap the Download button in Now Playing or the ⋮ track menu to save songs offline.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {downloads.map((item) => (
                <div key={item.trackId} className="flex items-center gap-1">
                  <div className="flex-1 min-w-0">
                    <TrackRow
                      track={item.track}
                      isActive={currentTrack?.id === item.trackId}
                      isPlaying={isPlaying}
                      onPlay={() => playTrack(item.track, downloadTracks)}
                      onMore={() => openActionSheet(item.track)}
                    />
                  </div>
                  <button
                    type="button"
                    aria-label={`Delete download ${item.track.title}`}
                    onClick={() => removeDownload(item.trackId)}
                    className="p-2 rounded-full text-white/40 hover:text-rose-300 hover:bg-rose-500/15 transition shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: Local Device Music */}
      {tab === 'local' && (
        <section className="space-y-4">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full ios-surface rounded-[24px] p-4 flex items-center justify-center gap-2 text-[14px] font-bold text-white hover:bg-white/10 active:scale-[0.985] transition"
          >
            <FolderOpen className="w-5 h-5 text-[var(--accent-primary)]" />
            + Import Local Songs (MP3 / M4A / FLAC)
          </button>

          {localTracks.length === 0 ? (
            <div className="ios-surface rounded-[26px] p-8 text-center">
              <FolderOpen className="w-10 h-10 mx-auto text-white/25 mb-3" />
              <p className="font-display text-base font-bold text-white">No local files imported</p>
              <p className="text-sm text-white/55 mt-1">
                Import MP3, M4A, or FLAC files stored on your device to play them right inside Auralis.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {localTracks.map((item) => (
                <div key={item.trackId} className="flex items-center gap-1">
                  <div className="flex-1 min-w-0">
                    <TrackRow
                      track={item.track}
                      isActive={currentTrack?.id === item.trackId}
                      isPlaying={isPlaying}
                      onPlay={() => playTrack(item.track, localTrackList)}
                      onMore={() => openActionSheet(item.track)}
                    />
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove local track ${item.track.title}`}
                    onClick={() => removeLocalTrack(item.trackId)}
                    className="p-2 rounded-full text-white/40 hover:text-rose-300 hover:bg-rose-500/15 transition shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Create Playlist Modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fade-in"
          onClick={() => setShowCreateModal(false)}
        >
          <form
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[380px] ios-glass-strong rounded-[28px] p-5"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-lg font-bold text-white">New Playlist</h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 rounded-full bg-white/10 text-white/70"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Midnight Drives, Gym Heat…"
              className="w-full rounded-2xl bg-white/[0.08] border border-white/15 px-3.5 py-2.5 text-sm text-white placeholder:text-white/40 focus:outline-none focus:border-[var(--accent-primary)] mb-4"
            />
            <button
              type="submit"
              disabled={!newName.trim()}
              className="w-full rounded-2xl py-2.5 text-sm font-bold bg-accent disabled:opacity-40 active:scale-[0.98] transition"
            >
              Create Playlist
            </button>
          </form>
        </div>
      )}

      {/* Rename Modal */}
      {editingPlaylist && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fade-in"
          onClick={() => setEditingPlaylist(null)}
        >
          <form
            onSubmit={handleRename}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[380px] ios-glass-strong rounded-[28px] p-5"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-lg font-bold text-white">Rename Playlist</h2>
              <button
                type="button"
                onClick={() => setEditingPlaylist(null)}
                className="p-1.5 rounded-full bg-white/10 text-white/70"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              autoFocus
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full rounded-2xl bg-white/[0.08] border border-white/15 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[var(--accent-primary)] mb-4"
            />
            <button
              type="submit"
              disabled={!editName.trim()}
              className="w-full rounded-2xl py-2.5 text-sm font-bold bg-accent disabled:opacity-40"
            >
              Save Name
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
