import { useState } from 'react';
import { Cloud, Loader2, LogIn, Mail, UserPlus, X } from 'lucide-react';
import {
  extractRawAuthErrorDetail,
  formatAuthError,
  isAuthCancelledError,
  sendPasswordReset,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
} from '../services/authService';
import { useBackHandler } from '../utils/backNavigation';
import { triggerHaptic } from '../utils/haptics';
import { disconnectYouTubeMusic, isYouTubeConnected } from '../services/youtubeAuth';

interface AccountModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (message: string) => void;
}

type EmailMode = 'signin' | 'signup';

export function AccountModal({ isOpen, onClose, onSuccess }: AccountModalProps) {
  const [emailMode, setEmailMode] = useState<EmailMode>('signin');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'google' | 'email' | 'reset' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rawError, setRawError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDisconnectYt, setConfirmDisconnectYt] = useState<'google' | 'email' | null>(null);

  useBackHandler(isOpen, 120, () => {
    onClose();
    return true;
  });

  if (!isOpen) return null;

  const performGoogleSignIn = async () => {
    setError(null);
    setRawError(null);
    setNotice(null);
    setBusy('google');
    triggerHaptic('light');
    try {
      const user = await signInWithGoogle();
      onSuccess?.(`Signed in as ${user.displayName || user.email || 'Auralis Listener'}`);
      onClose();
    } catch (err) {
      if (!isAuthCancelledError(err)) {
        const friendly = formatAuthError(err);
        const { raw } = extractRawAuthErrorDetail(err);
        setError(friendly);
        setRawError(raw !== friendly ? raw : null);
      }
    } finally {
      setBusy(null);
    }
  };

  const performEmailSignIn = async () => {
    setError(null);
    setNotice(null);
    setBusy('email');
    triggerHaptic('light');
    try {
      if (emailMode === 'signup') {
        const user = await signUpWithEmail(email, password, displayName);
        onSuccess?.(`Account created for ${user.displayName || user.email}`);
      } else {
        const user = await signInWithEmail(email, password);
        onSuccess?.(`Welcome back, ${user.displayName || user.email}`);
      }
      onClose();
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setBusy(null);
    }
  };

  const handleGoogle = () => {
    if (isYouTubeConnected()) {
      setConfirmDisconnectYt('google');
      return;
    }
    void performGoogleSignIn();
  };

  const handleEmailSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Enter both email and password.');
      return;
    }
    if (isYouTubeConnected()) {
      setConfirmDisconnectYt('email');
      return;
    }
    void performEmailSignIn();
  };

  const handleConfirmDisconnectYtAndSignIn = async () => {
    const mode = confirmDisconnectYt;
    setConfirmDisconnectYt(null);
    await disconnectYouTubeMusic();
    if (mode === 'google') await performGoogleSignIn();
    else if (mode === 'email') await performEmailSignIn();
  };

  const handleResetPassword = async () => {
    setError(null);
    setNotice(null);
    if (!email.trim()) {
      setError('Enter your email above to receive a reset link.');
      return;
    }
    setBusy('reset');
    try {
      await sendPasswordReset(email);
      setNotice('Password reset email sent. Check your inbox.');
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[148] flex items-center justify-center bg-black/72 px-3 pt-4 animate-fade-in"
      style={{
        paddingBottom: 'calc(max(env(safe-area-inset-bottom, 0px), 56px) + 16px)',
      }}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Auralis Cloud Account"
    >
      <div
        className="ios-glass-strong w-full max-w-[420px] rounded-[28px] border border-white/15 p-5 shadow-2xl space-y-4 overflow-y-auto overscroll-contain no-scrollbar"
        style={{ maxHeight: '82dvh' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-[rgba(var(--accent-rgb),0.18)] border border-[rgba(var(--accent-rgb),0.35)] flex items-center justify-center text-[var(--accent-primary)] shrink-0">
              <Cloud className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-[17px] font-bold text-white leading-tight">
                Auralis Cloud Sync
              </h2>
              <p className="text-[12px] text-white/65 leading-snug mt-0.5">
                Sync playlists, likes, stats & preferences across devices.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in"
            className="p-1.5 rounded-full bg-white/10 text-white/75 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Confirm disconnecting YouTube Music before Firebase sign-in */}
        {confirmDisconnectYt && (
          <div className="rounded-2xl border border-amber-400/35 bg-amber-500/10 p-3.5 space-y-2.5">
            <p className="text-[12.5px] font-bold text-amber-100 leading-snug">
              Switch to Firebase Cloud Sync?
            </p>
            <p className="text-[11.5px] text-white/75 leading-relaxed">
              Only one account mode can be active at a time. Continuing will disconnect YouTube Music from this device (without affecting your Google account) and sign into Firebase.
            </p>
            <div className="flex items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => setConfirmDisconnectYt(null)}
                className="flex-1 rounded-xl border border-white/15 bg-white/5 py-2 text-[12px] font-bold text-white/80 hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleConfirmDisconnectYtAndSignIn()}
                className="flex-1 rounded-xl bg-amber-400 py-2 text-[12px] font-bold text-black active:scale-[0.98] transition-transform disabled:opacity-60"
              >
                Disconnect YT & Sign In
              </button>
            </div>
          </div>
        )}

        {/* Continue with Google */}
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleGoogle()}
          className="w-full min-h-[48px] rounded-2xl bg-white text-[#111318] font-bold text-[14px] flex items-center justify-center gap-2.5 shadow-lg active:scale-[0.98] transition-transform disabled:opacity-60"
        >
          {busy === 'google' ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              />
            </svg>
          )}
          {busy === 'google' ? 'Connecting to Google…' : 'Continue with Google'}
        </button>

        {/* Divider */}
        <div className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-white/40">
          <div className="h-px flex-1 bg-white/10" />
          <span>or email</span>
          <div className="h-px flex-1 bg-white/10" />
        </div>

        {/* Email Mode Tabs */}
        <div className="grid grid-cols-2 gap-1.5 rounded-2xl bg-white/[0.06] p-1">
          <button
            type="button"
            onClick={() => {
              setEmailMode('signin');
              setError(null);
            }}
            className={`rounded-xl py-2 text-[12.5px] font-bold flex items-center justify-center gap-1.5 transition-colors ${
              emailMode === 'signin'
                ? 'bg-white/15 text-white'
                : 'text-white/60 hover:text-white'
            }`}
          >
            <LogIn className="w-3.5 h-3.5" />
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setEmailMode('signup');
              setError(null);
            }}
            className={`rounded-xl py-2 text-[12.5px] font-bold flex items-center justify-center gap-1.5 transition-colors ${
              emailMode === 'signup'
                ? 'bg-white/15 text-white'
                : 'text-white/60 hover:text-white'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" />
            Create Account
          </button>
        </div>

        <form onSubmit={(e) => void handleEmailSubmit(e)} className="space-y-2.5">
          {emailMode === 'signup' && (
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Display name (optional)"
              maxLength={100}
              className="w-full rounded-2xl bg-white/[0.07] border border-white/12 px-3.5 py-2.5 text-[13.5px] text-white placeholder:text-white/40 outline-none focus:border-[var(--accent-primary)]"
            />
          )}
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email address"
            autoComplete="email"
            className="w-full rounded-2xl bg-white/[0.07] border border-white/12 px-3.5 py-2.5 text-[13.5px] text-white placeholder:text-white/40 outline-none focus:border-[var(--accent-primary)]"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={emailMode === 'signup' ? 'Password (min 6 chars)' : 'Password'}
            autoComplete={emailMode === 'signup' ? 'new-password' : 'current-password'}
            className="w-full rounded-2xl bg-white/[0.07] border border-white/12 px-3.5 py-2.5 text-[13.5px] text-white placeholder:text-white/40 outline-none focus:border-[var(--accent-primary)]"
          />

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/15 border border-rose-400/30 px-3 py-2 text-[12px] text-rose-100 space-y-1"
            >
              <p>{error}</p>
              {rawError && (
                <p className="text-[10px] font-mono text-rose-200/75 break-words leading-snug">
                  Raw: {rawError}
                </p>
              )}
            </div>
          )}

          {notice && (
            <div className="rounded-xl bg-emerald-500/15 border border-emerald-400/30 px-3 py-2 text-[12px] text-emerald-100">
              {notice}
            </div>
          )}

          <button
            type="submit"
            disabled={busy !== null}
            className="w-full min-h-[44px] rounded-2xl bg-accent font-bold text-[13.5px] flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-60"
          >
            {busy === 'email' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Mail className="w-4 h-4" />
            )}
            {busy === 'email'
              ? emailMode === 'signup'
                ? 'Creating Account…'
                : 'Signing In…'
              : emailMode === 'signup'
                ? 'Create Account'
                : 'Sign In with Email'}
          </button>

          {emailMode === 'signin' && (
            <div className="flex items-center justify-between pt-0.5 text-[11.5px]">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleResetPassword()}
                className="text-white/60 hover:text-[var(--accent-primary)] font-semibold"
              >
                {busy === 'reset' ? 'Sending reset link…' : 'Forgot password?'}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="text-white/50 hover:text-white font-semibold"
              >
                Continue as Guest
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
