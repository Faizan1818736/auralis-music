import { Capacitor } from '@capacitor/core';
import { SocialLogin } from '@capgo/capacitor-social-login';
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { auth, GOOGLE_WEB_CLIENT_ID } from './firebaseConfig';

let socialInitPromise: Promise<void> | null = null;

async function ensureSocialLoginInitialized(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  if (!socialInitPromise) {
    socialInitPromise = SocialLogin.initialize({
      google: {
        webClientId: GOOGLE_WEB_CLIENT_ID,
      },
    }).catch((err) => {
      socialInitPromise = null;
      throw err;
    });
  }
  await socialInitPromise;
}

export function isAuthCancelledError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err);
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return true;
  }
  return /cancel|dismiss|no credential|user closed/i.test(msg);
}

export function formatAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err);

  switch (code) {
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This account has been disabled.';
    case 'auth/user-not-found':
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
      return 'Incorrect email or password.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in instead.';
    case 'auth/weak-password':
      return 'Password should be at least 6 characters long.';
    case 'auth/network-request-failed':
      return 'Network error. Check your internet connection and try again.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled yet in Firebase Console.';
    case 'auth/popup-blocked':
      return 'Sign-in popup was blocked. Allow popups or use the Android app.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in was canceled.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for Google Sign-In.';
    default:
      if (/cancel|dismiss/i.test(msg)) return 'Sign-in was canceled.';
      if (/28444|DEVELOPER_ERROR|\b10:|sha-?1|reauth|misconfigured/i.test(msg)) {
        return 'Google Sign-In config mismatch: verify Release APK SHA-1 & Web Client ID in Firebase.';
      }
      return msg || 'Authentication failed. Please try again.';
  }
}

export function subscribeAuthState(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}

export function getCurrentUser(): User | null {
  return auth.currentUser;
}

export async function signInWithGoogle(): Promise<User> {
  if (Capacitor.isNativePlatform()) {
    await ensureSocialLoginInitialized();
    // Do NOT pass `scopes` (even []) — @capgo/capacitor-social-login rejects scopes
    // unless MainActivity is modified. Default Google Sign-In returns email/profile/idToken.
    const res = await SocialLogin.login({
      provider: 'google',
      options: {},
    });
    const raw = res as { result?: { idToken?: unknown }; idToken?: unknown } | null | undefined;
    const idToken =
      (typeof raw?.result?.idToken === 'string' && raw.result.idToken) ||
      (typeof raw?.idToken === 'string' && raw.idToken) ||
      null;
    if (!idToken) {
      throw new Error('Google Sign-In did not return an ID token.');
    }
    const credential = GoogleAuthProvider.credential(idToken);
    const signedIn = await signInWithCredential(auth, credential);
    return signedIn.user;
  }

  // Web browser guard: Firebase pre-authorizes localhost, not 127.0.0.1
  if (typeof window !== 'undefined' && window.location.hostname === '127.0.0.1') {
    const target = new URL(window.location.href);
    target.hostname = 'localhost';
    window.location.replace(target.toString());
    throw new Error('Redirecting to localhost for Google Sign-In…');
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return cred.user;
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  const cleanEmail = email.trim();
  const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
  return cred.user;
}

export async function signUpWithEmail(
  email: string,
  password: string,
  displayName?: string,
): Promise<User> {
  const cleanEmail = email.trim();
  const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
  const name = (displayName || '').trim();
  if (name) {
    await updateProfile(cred.user, { displayName: name.slice(0, 100) }).catch(() => {});
  }
  return cred.user;
}

export async function sendPasswordReset(email: string): Promise<void> {
  const cleanEmail = email.trim();
  if (!cleanEmail) throw new Error('Enter your email address first.');
  await sendPasswordResetEmail(auth, cleanEmail);
}

export async function signOutAccount(): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    try {
      await ensureSocialLoginInitialized();
      await SocialLogin.logout({ provider: 'google' });
    } catch {
      // Ignore if signed in via Email/Password or already logged out
    }
  }
  await firebaseSignOut(auth);
}
