import { useState } from 'react';
import { Cloud, CloudOff, Loader2, LogOut, RefreshCw, User as UserIcon } from 'lucide-react';
import { useLibrary } from '../context/LibraryContext';
import { signOutAccount } from '../services/authService';
import {
  clearLocalUserData,
  getCloudSyncStatus,
  syncWithCloud,
} from '../services/cloudSyncService';
import { triggerHaptic } from '../utils/haptics';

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
  const [signingOut, setSigningOut] = useState(false);

  const handleSyncNow = async () => {
    triggerHaptic('light');
    await syncWithCloud({ mergeCloud: true });
    if (!getCloudSyncStatus().lastError) {
      showToast('Cloud sync complete');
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

  const sizeKb = cloudSync.payloadBytes > 0 ? Math.max(1, Math.round(cloudSync.payloadBytes / 1024)) : null;

  return (
    <section className="ios-surface rounded-[26px] p-4 space-y-3">
      <div className="flex items-center gap-3">
        {currentUser.photoURL ? (
          <img
            src={currentUser.photoURL}
            alt={currentUser.displayName || 'Profile'}
            className="w-11 h-11 rounded-2xl object-cover border border-white/15 shrink-0"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="w-11 h-11 rounded-2xl bg-[rgba(var(--accent-rgb),0.2)] border border-[rgba(var(--accent-rgb),0.35)] flex items-center justify-center text-[var(--accent-primary)] shrink-0">
            <UserIcon className="w-5 h-5" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="font-display text-[15px] font-bold text-white truncate leading-tight">
            {currentUser.displayName || 'Auralis Listener'}
          </p>
          <p className="text-[11.5px] text-white/60 truncate mt-0.5">
            {currentUser.email || 'Cloud account connected'}
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-400/25 px-2.5 py-1 text-[10.5px] font-bold text-emerald-200 shrink-0">
          <Cloud className="w-3 h-3" />
          Synced
        </span>
      </div>

      <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10 text-[11.5px] text-white/65">
        <span className="truncate">
          {cloudSync.syncing
            ? 'Syncing with cloud…'
            : `Last synced: ${formatLastSynced(cloudSync.lastSyncedAt)}${sizeKb ? ` · ${sizeKb} KB` : ''}`}
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={cloudSync.syncing}
            onClick={() => void handleSyncNow()}
            className="inline-flex items-center gap-1 rounded-full bg-white/[0.08] hover:bg-white/15 px-3 py-1.5 text-[11.5px] font-semibold text-white active:scale-95 transition-transform disabled:opacity-50"
          >
            {cloudSync.syncing ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <RefreshCw className="w-3 h-3" />
            )}
            Sync Now
          </button>
          <button
            type="button"
            onClick={() => setConfirmSignOut((v) => !v)}
            className="inline-flex items-center gap-1 rounded-full bg-white/[0.06] hover:bg-rose-500/20 px-3 py-1.5 text-[11.5px] font-semibold text-white/80 hover:text-rose-200 active:scale-95 transition-transform"
          >
            <LogOut className="w-3 h-3" />
            Sign Out
          </button>
        </div>
      </div>

      {cloudSync.lastError && (
        <p className="rounded-xl bg-rose-500/12 border border-rose-400/25 px-3 py-2 text-[11px] text-rose-100 break-words">
          Sync error: {cloudSync.lastError}
        </p>
      )}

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
