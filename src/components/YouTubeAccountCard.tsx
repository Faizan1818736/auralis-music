import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Loader2, LogOut, RefreshCw, Youtube } from 'lucide-react';
import {
  connectYouTubeMusic,
  disconnectYouTubeMusic,
  getYouTubeAuthSnapshot,
  setTwoWayLikeSync,
  subscribeYouTubeAuth,
  syncYouTubeLibraryNow,
  type YouTubeAuthSnapshot,
} from '../services/youtubeAuth';
import { useLibrary } from '../context/LibraryContext';

/**
 * Optional, device-local YouTube Music account connection card.
 * Completely hidden on non-native web/PWA and strictly isolated from Firebase Cloud Sync.
 */
export function YouTubeAccountCard() {
  const { showToast } = useLibrary();
  const [snap, setSnap] = useState<YouTubeAuthSnapshot>(() => getYouTubeAuthSnapshot());
  const [busy, setBusy] = useState(false);

  useEffect(() => subscribeYouTubeAuth(setSnap), []);

  // Strictly hidden on non-native web/PWA
  if (!Capacitor.isNativePlatform()) return null;

  const handleConnect = async () => {
    setBusy(true);
    try {
      const res = await connectYouTubeMusic();
      if (res.connected) {
        showToast('YouTube Music connected');
      } else if (!res.cancelled && res.error) {
        showToast(res.error, { variant: 'error' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async () => {
    const cache = await syncYouTubeLibraryNow();
    if (cache) {
      showToast(
        `Synced ${cache.likedTracks.length} liked · ${cache.playlists.length} playlists`,
      );
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      await disconnectYouTubeMusic();
      showToast('YouTube Music disconnected');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="YouTube Music optional connection"
      className="ios-surface rounded-[22px] p-3.5 space-y-3"
    >
      <div className="flex items-start gap-3">
        {snap.connected && snap.accountAvatar ? (
          <img
            src={snap.accountAvatar}
            alt={snap.accountName}
            referrerPolicy="no-referrer"
            className="w-10 h-10 rounded-full object-cover border border-white/15 shrink-0"
          />
        ) : (
          <div className="w-10 h-10 rounded-full bg-white/[0.08] border border-white/10 flex items-center justify-center shrink-0">
            <Youtube className="w-5 h-5 text-white/80" />
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13.5px] font-bold text-white leading-tight truncate">
              {snap.connected ? snap.accountName : 'YouTube Music (Optional)'}
            </h3>
            {snap.connected && (
              <span className="shrink-0 rounded-full bg-emerald-500/15 border border-emerald-400/25 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                Local only
              </span>
            )}
          </div>

          {!snap.connected ? (
            <p className="text-[11.5px] text-white/60 leading-snug mt-0.5">
              Optional: pull your YouTube Liked Music, private playlists, and mixes. Stays on this
              device only.
            </p>
          ) : (
            <p className="text-[11.5px] text-white/60 leading-snug mt-0.5">
              {snap.syncing
                ? 'Syncing library…'
                : snap.lastSyncedAt
                  ? `Last synced ${new Date(snap.lastSyncedAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}`
                  : 'Connected locally on this device'}
            </p>
          )}

          {snap.statusMessage && !snap.syncing && (
            <p className="text-[11px] font-medium text-amber-300/90 mt-1">{snap.statusMessage}</p>
          )}
        </div>
      </div>

      {!snap.connected ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleConnect()}
          className="w-full min-h-[40px] rounded-xl bg-white/[0.10] hover:bg-white/[0.15] border border-white/12 text-[12.5px] font-semibold text-white flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-60"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Youtube className="w-4 h-4" />}
          Connect YouTube Music
        </button>
      ) : (
        <div className="space-y-2.5 pt-1 border-t border-white/[0.08]">
          {/* 2-Way Like Sync Toggle (default ON) */}
          <label className="flex items-center justify-between gap-3 cursor-pointer py-0.5">
            <div className="min-w-0">
              <p className="text-[12.5px] font-semibold text-white/95 leading-tight">
                2-Way Like Sync
              </p>
              <p className="text-[11px] text-white/55 leading-snug mt-0.5">
                Sync Heart taps on YouTube tracks in background
              </p>
            </div>
            <input
              type="checkbox"
              checked={snap.twoWayLikeSync}
              onChange={(e) => setTwoWayLikeSync(e.target.checked)}
              className="sr-only peer"
            />
            <span className="relative inline-flex h-6 w-11 shrink-0 rounded-full bg-white/15 transition-colors peer-checked:bg-[var(--accent-primary)] after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-5" />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={snap.syncing || busy}
              onClick={() => void handleSync()}
              className="min-h-[38px] rounded-xl bg-white/[0.09] hover:bg-white/[0.14] border border-white/10 text-[12px] font-semibold text-white flex items-center justify-center gap-1.5 active:scale-[0.98] transition-transform disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${snap.syncing ? 'animate-spin' : ''}`} />
              Sync Now
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDisconnect()}
              className="min-h-[38px] rounded-xl bg-rose-500/12 hover:bg-rose-500/20 border border-rose-400/25 text-[12px] font-semibold text-rose-200 flex items-center justify-center gap-1.5 active:scale-[0.98] transition-transform disabled:opacity-60"
            >
              <LogOut className="w-3.5 h-3.5" />
              Disconnect
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
