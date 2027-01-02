import { useEffect, useState } from 'react';
import { AlertCircle, Clock, Cloud, CloudOff, Loader2, LogOut, RefreshCw } from 'lucide-react';
import { useLibrary } from '../context/LibraryContext';
import { signOutAccount } from '../services/authService';
import {
  clearLocalUserData,
  getCloudSyncStatus,
  syncWithCloud,
} from '../services/cloudSyncService';
import {
  disconnectYouTubeMusic,
  getYouTubeAuthSnapshot,
  subscribeYouTubeAuth,
} from '../services/youtubeAuth';
import { triggerHaptic } from '../utils/haptics';
import { UserAvatar } from './UserAvatar';

function formatLastSynced(ts: number | null): string {
  if (!ts) return 'Not synced yet';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 15) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function AccountCard() {
  const { currentUser, cloudSync, openAccountModal, showToast } = useLibrary();
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [confirmSwitchToFirebase, setConfirmSwitchToFirebase] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [ytConnected, setYtConnected] = useState(() => getYouTubeAuthSnapshot().connected);

  useEffect(() => subscribeYouTubeAuth((s) => setYtConnected(s.connected)), []);

  const handleSwitchToFirebase = async () => {
    setSwitching(true);
    triggerHaptic('medium');
    try {
      await disconnectYouTubeMusic();
      setConfirmSwitchToFirebase(false);
      if (currentUser) {
        await syncWithCloud({ mergeCloud: true, manual: true });
        showToast('Switched to Auralis Cloud (Firebase)');
      } else {
        openAccountModal();
      }
    } finally {
      setSwitching(false);
    }
  };

  // Muted state when YouTube Music is the active account mode
  if (ytConnected) {
    return (
      <section className="ios-surface rounded-[26px] p-4 space-y-2.5 opacity-85">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-white/[0.06] border border-white/10 flex items-center justify-center text-white/50 shrink-0">
              <CloudOff className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-[14.5px] font-bold text-white/85 leading-tight truncate">
                Auralis Cloud (Firebase)
              </h2>
              <p className="text-[11px] text-white/55 truncate mt-0.5">
                Paused while YouTube Music is connected
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setConfirmSwitchToFirebase((v) => !v)}
            className="shrink-0 whitespace-nowrap rounded-full bg-white/[0.09] hover:bg-white/[0.15] border border-white/12 px-3 py-1.5 text-[11.5px] font-semibold text-white active:scale-95 transition-transform"
          >
            Switch to Firebase
          </button>
        </div>

        {confirmSwitchToFirebase && (
          <div className="rounded-2xl bg-black/40 border border-white/10 p-3 space-y-2.5">
            <p className="text-[11.5px] text-white/85 leading-snug">
              Signing into Auralis Cloud (Firebase) will disconnect YouTube Music so both accounts
              don&apos;t clash.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmSwitchToFirebase(false)}
                className="rounded-xl bg-white/10 hover:bg-white/15 py-2 text-[11.5px] font-semibold text-white/85"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={switching}
                onClick={() => void handleSwitchToFirebase()}
                className="rounded-xl bg-accent py-2 text-[11.5px] font-bold disabled:opacity-50"
              >
                {switching ? 'Switching…' : 'Switch to Firebase'}
              </button>
            </div>
          </div>
        )}
      </section>
    );
  }

  const handleSyncNow = async () => {
    if (cloudSync.status === 'syncing') return;
    triggerHaptic('light');
    await syncWithCloud({ mergeCloud: true, manual: true });
    const latest = getCloudSyncStatus();
    if (latest.status === 'synced') {
      showToast('Cloud sync complete');
    } else if (latest.status === 'quota') {
      showToast(latest.errorMessage || 'Daily cloud write limit reached', { durationMs: 5000 });
    } else if (latest.errorMessage) {
      showToast(latest.errorMessage, { variant: 'error', durationMs: 5000 });
    }
  };

  const handleSignOut = async (clearLocal: boolean) => {
    setSigningOut(true);
    triggerHaptic('medium');
    try {
      await signOutAccount();
      if (clearLocal) {
        clearLocalUserData();
        showToast('Signed out & cleared local history');
      } else {
        showToast('Signed out (kept local library)');
      }
      setConfirmSignOut(false);
    } catch (err) {
      showToast(`Sign out failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSigningOut(false);
    }
  };

  if (!currentUser) {
    return (
      <section className="ios-surface rounded-[26px] p-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-[rgba(var(--accent-rgb),0.16)] border border-white/10 flex items-center justify-center text-[var(--accent-primary)] shrink-0">
            <CloudOff className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display text-[15px] font-bold text-white leading-tight truncate">
              Guest Mode
            </h2>
            <p className="text-[11.5px] text-white/65 truncate mt-0.5">
              Sign in to sync playlists, stats & settings
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            triggerHaptic('light');
            openAccountModal();
          }}
          className="shrink-0 rounded-full bg-accent px-4 py-2 text-[12.5px] font-bold active:scale-95 transition-transform shadow-md"
        >
          Sign In
        </button>
      </section>
    );
  }

  const sizeKb =
    cloudSync.payloadBytes > 0 ? Math.max(1, Math.round(cloudSync.payloadBytes / 1024)) : null;
  const phase = cloudSync.status;
  const isSyncing = phase === 'syncing';
  const isError = phase === 'error';
  const isOffline = phase === 'offline';
  const isQuota = phase === 'quota';

  const statusLine = isSyncing
    ? 'Syncing with cloud…'
    : isOffline
      ? 'Offline · Tap Sync Now when back online'
      : isQuota
        ? cloudSync.errorMessage || 'Daily cloud write limit reached · Local library safe (resets daily)'
        : isError
          ? cloudSync.errorMessage || 'Sync failed · Tap Sync Now to retry'
          : cloudSync.lastSyncedAt
            ? `Last synced ${formatLastSynced(cloudSync.lastSyncedAt)}${sizeKb ? ` · ${sizeKb} KB` : ''}`
            : 'Ready to sync';

  return (
    <section className="ios-surface rounded-[26px] p-4 space-y-3">
      <div className="flex items-center gap-3">
        <UserAvatar user={currentUser} size={44} />
        <div className="min-w-0 flex-1">
          <p className="font-display text-[15px] font-bold text-white truncate leading-tight">
            {currentUser.displayName || 'Auralis Listener'}
          </p>
          <p className="text-[11.5px] text-white/60 truncate mt-0.5">
            {currentUser.email || 'Cloud account connected'}
          </p>
        </div>

        {isSyncing ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-[rgba(var(--accent-primary-rgb),0.16)] border border-[rgba(var(--accent-primary-rgb),0.35)] px-2.5 py-1 text-[10.5px] font-bold text-[var(--accent-primary)] shrink-0">
            <Loader2 className="w-3 h-3 animate-spin" />
            Syncing...
          </span>
        ) : isOffline ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-400/30 px-2.5 py-1 text-[10.5px] font-bold text-amber-200 shrink-0">
            <CloudOff className="w-3 h-3" />
            Offline
          </span>
        ) : isQuota ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-400/30 px-2.5 py-1 text-[10.5px] font-bold text-amber-200 shrink-0">
            <Clock className="w-3 h-3" />
            Quota limit
          </span>
        ) : isError ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 border border-rose-400/30 px-2.5 py-1 text-[10.5px] font-bold text-rose-200 shrink-0">
            <AlertCircle className="w-3 h-3" />
            Sync failed
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-400/25 px-2.5 py-1 text-[10.5px] font-bold text-emerald-200 shrink-0">
            <Cloud className="w-3 h-3" />
            Synced
          </span>
        )}
      </div>

      {/* Dedicated full-width status line above buttons so text never clips mid-word */}
      <div className="pt-2 border-t border-white/10 space-y-2.5">
        <p
          className={`text-[11.5px] leading-snug break-words ${
            isError
              ? 'text-rose-200'
              : isOffline || isQuota
                ? 'text-amber-200'
                : 'text-white/70'
          }`}
        >
          {statusLine}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isSyncing}
            onClick={() => void handleSyncNow()}
            className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.08] hover:bg-white/15 px-3.5 py-1.5 text-[11.5px] font-semibold text-white active:scale-95 transition-transform disabled:opacity-50"
          >
            {isSyncing ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <RefreshCw className="w-3 h-3" />
            )}
            Sync Now
          </button>
          <button
            type="button"
            onClick={() => setConfirmSignOut((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] hover:bg-rose-500/20 px-3.5 py-1.5 text-[11.5px] font-semibold text-white/80 hover:text-rose-200 active:scale-95 transition-transform"
          >
            <LogOut className="w-3 h-3" />
            Sign Out
          </button>
        </div>
      </div>

      {confirmSignOut && (
        <div className="rounded-2xl bg-black/35 border border-white/10 p-3 space-y-2">
          <p className="text-[12px] font-semibold text-white/90">
            Keep local playlists & history on this device?
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={signingOut}
              onClick={() => void handleSignOut(false)}
              className="rounded-xl bg-white/10 hover:bg-white/15 py-2 text-[12px] font-bold text-white disabled:opacity-50"
            >
              Keep Local
            </button>
            <button
              type="button"
              disabled={signingOut}
              onClick={() => void handleSignOut(true)}
              className="rounded-xl bg-rose-500/25 hover:bg-rose-500/35 border border-rose-400/30 py-2 text-[12px] font-bold text-rose-100 disabled:opacity-50"
            >
              Clear & Sign Out
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
