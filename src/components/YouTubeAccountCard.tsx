import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { ChevronDown, ChevronUp, Loader2, LogOut, RefreshCw, Youtube } from 'lucide-react';
import {
  connectWithManualCookie,
  connectYouTubeMusic,
  disconnectYouTubeMusic,
  getYouTubeAuthSnapshot,
  setSyncHistoryToYouTube,
  setTwoWayLikeSync,
  subscribeYouTubeAuth,
  syncYouTubeLibraryNow,
  testYouTubeHistorySync,
  type YouTubeAuthSnapshot,
} from '../services/youtubeAuth';
import { signOutAccount } from '../services/authService';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';

/**
 * Optional, device-local YouTube Music account connection card.
 * Completely hidden on non-native web/PWA and strictly isolated from Firebase Cloud Sync.
 */
export function YouTubeAccountCard() {
  const { currentUser, showToast } = useLibrary();
  const { currentTrack } = usePlayer();
  const [snap, setSnap] = useState<YouTubeAuthSnapshot>(() => getYouTubeAuthSnapshot());
  const [busy, setBusy] = useState(false);
  const [testingHistory, setTestingHistory] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showTokenLogin, setShowTokenLogin] = useState(false);
  const [manualCookie, setManualCookie] = useState('');
  const [manualVisitor, setManualVisitor] = useState('');
  const [pendingSwitchAction, setPendingSwitchAction] = useState<'oauth' | 'manual' | null>(null);

  useEffect(() => subscribeYouTubeAuth(setSnap), []);

  // Strictly hidden on non-native web/PWA
  if (!Capacitor.isNativePlatform()) return null;

  const executeOAuthConnect = async () => {
    setErrorMsg(null);
    setBusy(true);
    try {
      const res = await connectYouTubeMusic();
      if (res.connected) {
        setShowTokenLogin(false);
        setManualCookie('');
        setManualVisitor('');
        showToast('YouTube Music connected');
      } else if (!res.cancelled && res.error) {
        setErrorMsg(res.error);
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err || 'Sign-in failed');
      if (!/^cancelled$/i.test(raw.trim())) {
        setErrorMsg(raw);
      }
    } finally {
      setBusy(false);
    }
  };

  const executeManualConnect = async () => {
    setErrorMsg(null);
    setBusy(true);
    try {
      const res = await connectWithManualCookie({
        cookie: manualCookie,
        visitorData: manualVisitor,
      });
      if (res.connected) {
        setShowTokenLogin(false);
        setManualCookie('');
        setManualVisitor('');
        showToast('YouTube Music connected');
      } else if (res.error) {
        setErrorMsg(res.error);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err || 'Could not verify cookie'));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSwitchFromFirebase = async () => {
    const action = pendingSwitchAction;
    setPendingSwitchAction(null);
    setErrorMsg(null);
    setBusy(true);
    try {
      // Stop active Firebase session cleanly — Firestore cloud documents stay untouched.
      await signOutAccount();
    } catch {
      // proceed even if signOut had a network blip
    } finally {
      setBusy(false);
    }
    if (action === 'manual') {
      await executeManualConnect();
    } else if (action === 'oauth') {
      await executeOAuthConnect();
    }
  };

  const handleConnectClick = () => {
    if (currentUser) {
      setPendingSwitchAction('oauth');
      return;
    }
    void executeOAuthConnect();
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (currentUser) {
      setPendingSwitchAction('manual');
      return;
    }
    void executeManualConnect();
  };

  const handleSync = async () => {
    setErrorMsg(null);
    const cache = await syncYouTubeLibraryNow({ manual: true });
    if (cache) {
      showToast(
        `Synced ${cache.likedTracks.length} liked · ${cache.playlists.length} playlists`,
      );
    }
  };

  const handleDisconnect = async () => {
    setErrorMsg(null);
    setBusy(true);
    try {
      await disconnectYouTubeMusic();
      showToast('YouTube Music disconnected');
    } finally {
      setBusy(false);
    }
  };

  const handleTestHistorySync = async () => {
    if (testingHistory) return;
    setTestingHistory(true);
    try {
      const status = await testYouTubeHistorySync(currentTrack);
      showToast(status.text, {
        variant: status.state === 'error' ? 'error' : 'default',
      });
    } finally {
      setTestingHistory(false);
    }
  };

  const isFirebaseActive = Boolean(currentUser) && !snap.connected;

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
                Active
              </span>
            )}
          </div>

          {!snap.connected ? (
            <p className="text-[11.5px] text-white/60 leading-snug mt-0.5">
              Optional: sync your YouTube Liked Music, playlists, history & mixes directly into
              Auralis. Cookies stay on this device only.
            </p>
          ) : (
            <p className="text-[11.5px] text-white/60 leading-snug mt-0.5 truncate">
              {snap.accountHandle ? `${snap.accountHandle} · ` : ''}
              {snap.syncing
                ? 'Syncing library…'
                : snap.lastSyncedAt
                  ? `Synced ${new Date(snap.lastSyncedAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}`
                  : 'Connected locally on this device'}
            </p>
          )}

          {snap.statusMessage && !snap.syncing && !errorMsg && (
            <p className="text-[11px] font-medium text-amber-300/90 mt-1">{snap.statusMessage}</p>
          )}
        </div>
      </div>

      {!snap.connected ? (
        <div className="space-y-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleConnectClick}
            className="w-full min-h-[40px] rounded-xl bg-white/[0.10] hover:bg-white/[0.15] border border-white/12 text-[12.5px] font-semibold text-white flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-60"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Youtube className="w-4 h-4" />}
            {isFirebaseActive ? 'Switch to YouTube Music' : 'Connect YouTube Music'}
          </button>

          {pendingSwitchAction && (
            <div className="rounded-xl bg-black/40 border border-white/12 p-3 space-y-2.5">
              <p className="text-[11.5px] text-white/85 leading-snug">
                Connecting YouTube Music will sign you out of Auralis Cloud (Firebase) so Speed
                Dial, likes, and playlists sync cleanly with YouTube. Your Firebase data stays
                safely saved in the cloud if you switch back.
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPendingSwitchAction(null)}
                  className="rounded-lg bg-white/10 hover:bg-white/15 py-2 text-[11.5px] font-semibold text-white/85"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConfirmSwitchFromFirebase()}
                  className="rounded-lg bg-accent py-2 text-[11.5px] font-bold disabled:opacity-50"
                >
                  Switch & Connect
                </button>
              </div>
            </div>
          )}

          {errorMsg && (
            <p className="text-[11px] font-medium text-rose-300 leading-snug px-0.5">
              {errorMsg}
            </p>
          )}

          {/* Subtle collapsed Token/Cookie Login fallback */}
          <div className="pt-0.5 flex justify-center">
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setShowTokenLogin((s) => !s);
              }}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-white/50 hover:text-white/80 py-0.5"
            >
              <span>Or connect with cookie/token</span>
              {showTokenLogin ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>
          </div>

          {showTokenLogin && (
            <form onSubmit={handleManualSubmit} className="space-y-2 pt-1">
              <textarea
                rows={3}
                value={manualCookie}
                onChange={(e) => setManualCookie(e.target.value)}
                placeholder="Paste Cookie header (must include SAPISID=...)"
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-xl bg-black/35 border border-white/12 px-3 py-2 text-[11.5px] font-mono text-white placeholder:text-white/35 focus:outline-none focus:border-[var(--accent-primary)] resize-none"
              />
              <input
                type="text"
                value={manualVisitor}
                onChange={(e) => setManualVisitor(e.target.value)}
                placeholder="Visitor Data (optional)"
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-xl bg-black/35 border border-white/12 px-3 py-2 text-[11.5px] font-mono text-white placeholder:text-white/35 focus:outline-none focus:border-[var(--accent-primary)]"
              />
              <button
                type="submit"
                disabled={busy || !manualCookie.trim()}
                className="w-full min-h-[38px] rounded-xl bg-white/[0.12] hover:bg-white/[0.18] border border-white/15 text-[12px] font-semibold text-white active:scale-[0.98] transition-transform disabled:opacity-45"
              >
                {busy
                  ? 'Verifying…'
                  : isFirebaseActive
                    ? 'Switch & Save Cookie'
                    : 'Save & Connect'}
              </button>
              <p className="text-[10px] text-white/45 leading-snug">
                Stored strictly on this device only — never synced to Firebase or backups.
              </p>
            </form>
          )}
        </div>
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

          {/* Sync History to YouTube Toggle (default ON) */}
          <label className="flex items-center justify-between gap-3 cursor-pointer py-0.5">
            <div className="min-w-0">
              <p className="text-[12.5px] font-semibold text-white/95 leading-tight">
                Sync History to YouTube
              </p>
              <p className="text-[11px] text-white/55 leading-snug mt-0.5">
                Record plays & watchtime to your YouTube history
              </p>
            </div>
            <input
              type="checkbox"
              checked={snap.syncHistoryToYouTube}
              onChange={(e) => setSyncHistoryToYouTube(e.target.checked)}
              className="sr-only peer"
            />
            <span className="relative inline-flex h-6 w-11 shrink-0 rounded-full bg-white/15 transition-colors peer-checked:bg-[var(--accent-primary)] after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-5" />
          </label>

          <div className="flex items-center justify-between gap-2 px-0.5 -mt-1">
            <p className="text-[10.5px] text-white/55 leading-snug truncate min-w-0 flex-1">
              {snap.historyStatus?.text || 'No history ping sent yet'}
            </p>
            <button
              type="button"
              disabled={testingHistory || busy}
              onClick={() => void handleTestHistorySync()}
              className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] border border-white/10 px-2 py-1 text-[10.5px] font-semibold text-white/85 disabled:opacity-50"
            >
              {testingHistory && <Loader2 className="w-3 h-3 animate-spin" />}
              Test History Sync
            </button>
          </div>
          {snap.speedDialSource && (
            <p className="text-[10px] text-white/45 px-0.5 -mt-1.5">
              {snap.speedDialSource === 'yt_mobile'
                ? 'Speed dial: YT mobile'
                : 'Speed dial: Listen Again fallback'}
            </p>
          )}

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

          {snap.lastDiag?.note && !snap.syncing && (
            <p className="text-[10.5px] font-mono text-amber-200/80 px-0.5 break-words">
              {snap.lastDiag.note}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
