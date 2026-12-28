import { Capacitor, CapacitorHttp, type PluginListenerHandle } from '@capacitor/core';
import { LiveUpdate } from '@capawesome/capacitor-live-update';
import { resetYouTubeSession } from './youtubeApi';

export const OTA_VERSION_URL =
  'https://github.com/Faizan1818736/auralis-music/releases/latest/download/version.json';

const LAST_BUNDLE_KEY = 'auralis_last_bundle_id';
const MANIFEST_TIMEOUT_MS = 10_000;

export interface OtaVersionManifest {
  version: string;
  bundleId: string;
  url: string;
  notes?: string;
  publishedAt?: string;
}

export type OtaPhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'update-ready'
  | 'up-to-date'
  | 'web-only'
  | 'error';

export interface OtaUiState {
  phase: OtaPhase;
  currentBundleId: string;
  targetBundleId?: string;
  latest?: OtaVersionManifest;
  progressPct: number;
  message: string;
  error?: string;
}

export interface OtaCheckResult {
  status: 'up-to-date' | 'update-ready' | 'error' | 'web-only';
  currentBundleId: string;
  latest?: OtaVersionManifest;
  message: string;
}

declare const __AURALIS_BUILD_TAG__: string | undefined;

export function getBuildTag(): string {
  try {
    if (typeof __AURALIS_BUILD_TAG__ === 'string' && __AURALIS_BUILD_TAG__.trim()) {
      return __AURALIS_BUILD_TAG__.trim();
    }
  } catch {
    // ignore
  }
  return 'dev';
}

export function getEmbeddedBundleId(): string {
  return (import.meta.env.VITE_BUNDLE_ID as string | undefined) || 'bundled-1.5.3';
}

let otaState: OtaUiState = {
  phase: 'idle',
  currentBundleId: getEmbeddedBundleId(),
  progressPct: 0,
  message: '',
};

const otaListeners = new Set<(state: OtaUiState) => void>();
let activeUpdatePromise: Promise<OtaCheckResult> | null = null;
let bootReadyCalled = false;

function setOtaState(patch: Partial<OtaUiState>) {
  otaState = { ...otaState, ...patch };
  for (const listener of otaListeners) {
    try {
      listener(otaState);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getOtaState(): OtaUiState {
  return otaState;
}

export function subscribeOtaState(listener: (state: OtaUiState) => void): () => void {
  otaListeners.add(listener);
  listener(otaState);
  return () => {
    otaListeners.delete(listener);
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(label)), ms);
    promise
      .then((val) => {
        window.clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        window.clearTimeout(timer);
        reject(err);
      });
  });
}

function shortOtaError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Update failed');
  const lower = raw.toLowerCase();
  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('abort')) {
    return 'Manifest timeout';
  }
  if (
    lower.includes('network') ||
    lower.includes('offline') ||
    lower.includes('unable to resolve host') ||
    lower.includes('failed to connect') ||
    lower.includes('enotfound')
  ) {
    return 'Offline';
  }
  if (lower.includes('403')) return 'HTTP 403 (rate limited)';
  if (lower.includes('404')) return 'Release not found (404)';
  if (lower.includes('download')) return 'Download failed';
  return raw.length > 64 ? `${raw.slice(0, 61)}…` : raw;
}

export async function getActiveBundleId(): Promise<string> {
  if (!Capacitor.isNativePlatform()) {
    return getEmbeddedBundleId();
  }
  try {
    const res = await withTimeout(LiveUpdate.getCurrentBundle(), 4000, 'getCurrentBundle timeout');
    const id = res.bundleId || getEmbeddedBundleId();
    setOtaState({ currentBundleId: id });
    return id;
  } catch {
    return getEmbeddedBundleId();
  }
}

/**
 * Immediate boot handshake:
 * 1. Calls `LiveUpdate.ready()` once immediately on app boot so freshly applied bundles never roll back.
 * 2. Detects bundle changes via `auralis_last_bundle_id` and purges stale YouTube stream URLs & `visitorData`.
 */
export async function initOtaOnBoot(): Promise<void> {
  if (bootReadyCalled) return;
  bootReadyCalled = true;

  if (Capacitor.isNativePlatform()) {
    try {
      await LiveUpdate.ready();
    } catch {
      // Safe no-op if no live bundle is active
    }
  }

  try {
    const activeId = await getActiveBundleId();
    const prevId = localStorage.getItem(LAST_BUNDLE_KEY);
    if (prevId && prevId !== activeId) {
      await resetYouTubeSession({ refreshVisitor: true });
    }
    localStorage.setItem(LAST_BUNDLE_KEY, activeId);
    setOtaState({ currentBundleId: activeId });

    // Check if a bundle is already staged as nextBundle so Settings can show Restart to Apply immediately
    if (Capacitor.isNativePlatform()) {
      const next = await LiveUpdate.getNextBundle().catch(() => ({ bundleId: null }));
      if (next?.bundleId && next.bundleId !== activeId) {
        setOtaState({
          phase: 'update-ready',
          targetBundleId: next.bundleId,
          message: `Update ${next.bundleId} ready — tap Restart to Apply`,
          error: undefined,
        });
      }
    }
  } catch {
    // Never let OTA bookkeeping disrupt startup
  }
}

/** Backwards-compatible alias kept for any existing callers. */
export async function markOtaBundleReady(): Promise<void> {
  return initOtaOnBoot();
}

async function fetchManifest(): Promise<OtaVersionManifest> {
  const bustUrl = `${OTA_VERSION_URL}?t=${Date.now()}`;

  if (Capacitor.isNativePlatform()) {
    const res = await withTimeout(
      CapacitorHttp.get({
        url: bustUrl,
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-cache, no-store',
          Pragma: 'no-cache',
        },
        connectTimeout: MANIFEST_TIMEOUT_MS,
        readTimeout: MANIFEST_TIMEOUT_MS,
      }),
      MANIFEST_TIMEOUT_MS + 1500,
      'Manifest timeout',
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    return data as OtaVersionManifest;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), MANIFEST_TIMEOUT_MS);
  try {
    const res = await fetch(bustUrl, { cache: 'no-store', signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as OtaVersionManifest;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Manifest timeout');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

async function runOtaCheckAndDownload(): Promise<OtaCheckResult> {
  const currentBundleId = await getActiveBundleId();
  setOtaState({
    phase: 'checking',
    currentBundleId,
    progressPct: 0,
    message: 'Checking…',
    error: undefined,
  });

  if (!Capacitor.isNativePlatform()) {
    try {
      const latest = await fetchManifest();
      const upToDate = latest.bundleId === currentBundleId;
      const result: OtaCheckResult = {
        status: upToDate ? 'up-to-date' : 'web-only',
        currentBundleId,
        latest,
        message: upToDate
          ? `Up to date (${currentBundleId})`
          : `Latest release: ${latest.bundleId} (OTA applies inside Android APK)`,
      };
      setOtaState({
        phase: upToDate ? 'up-to-date' : 'web-only',
        currentBundleId,
        latest,
        targetBundleId: latest.bundleId,
        message: result.message,
        error: undefined,
      });
      return result;
    } catch (err) {
      const reason = shortOtaError(err);
      setOtaState({
        phase: 'error',
        currentBundleId,
        progressPct: 0,
        message: reason,
        error: reason,
      });
      return { status: 'error', currentBundleId, message: reason };
    }
  }

  let progressHandle: PluginListenerHandle | null = null;
  try {
    const latest = await fetchManifest();
    if (!latest?.bundleId || !latest?.url) {
      throw new Error('Invalid manifest');
    }

    // 1) Fast path: matches current active bundle
    if (latest.bundleId === currentBundleId) {
      const msg = `Up to date (${currentBundleId})`;
      setOtaState({
        phase: 'up-to-date',
        currentBundleId,
        latest,
        targetBundleId: latest.bundleId,
        progressPct: 100,
        message: msg,
        error: undefined,
      });
      return { status: 'up-to-date', currentBundleId, latest, message: msg };
    }

    // 2) Check already-downloaded bundles BEFORE downloading again
    const downloadedRes = await withTimeout(
      LiveUpdate.getDownloadedBundles(),
      5000,
      'Bundle list timeout',
    ).catch(() => ({ bundleIds: [] as string[] }));
    const alreadyDownloaded = Array.isArray(downloadedRes?.bundleIds)
      ? downloadedRes.bundleIds.includes(latest.bundleId)
      : false;

    if (alreadyDownloaded) {
      await LiveUpdate.setNextBundle({ bundleId: latest.bundleId }).catch(() => {});
      const msg = `Update ${latest.bundleId} ready — tap Restart to Apply`;
      setOtaState({
        phase: 'update-ready',
        currentBundleId,
        latest,
        targetBundleId: latest.bundleId,
        progressPct: 100,
        message: msg,
        error: undefined,
      });
      return { status: 'update-ready', currentBundleId, latest, message: msg };
    }

    // 3) Subscribe to live downloadBundleProgress events (0..1 -> 0..100%)
    setOtaState({
      phase: 'downloading',
      currentBundleId,
      latest,
      targetBundleId: latest.bundleId,
      progressPct: 2,
      message: 'Downloading 0%…',
      error: undefined,
    });

    progressHandle = await LiveUpdate.addListener('downloadBundleProgress', (ev) => {
      if (ev.bundleId && ev.bundleId !== latest.bundleId) return;
      const pct = Math.max(0, Math.min(100, Math.round((ev.progress ?? 0) * 100)));
      setOtaState({
        phase: 'downloading',
        progressPct: pct,
        message: `Downloading ${pct}%…`,
      });
    }).catch(() => null);

    try {
      await LiveUpdate.downloadBundle({
        bundleId: latest.bundleId,
        url: latest.url,
      });
    } catch {
      throw new Error('Download failed');
    }

    // 4) Queue cleanly with setNextBundle so active audio playback is NEVER interrupted mid-song
    await LiveUpdate.setNextBundle({ bundleId: latest.bundleId });

    const msg = `Update ${latest.bundleId} ready — tap Restart to Apply`;
    setOtaState({
      phase: 'update-ready',
      currentBundleId,
      latest,
      targetBundleId: latest.bundleId,
      progressPct: 100,
      message: msg,
      error: undefined,
    });
    return { status: 'update-ready', currentBundleId, latest, message: msg };
  } catch (err) {
    const reason = shortOtaError(err);
    setOtaState({
      phase: 'error',
      currentBundleId,
      progressPct: 0,
      message: reason,
      error: reason,
    });
    return { status: 'error', currentBundleId, message: reason };
  } finally {
    if (progressHandle) {
      progressHandle.remove().catch(() => {});
    }
  }
}

/**
 * Single-flight OTA check & background download.
 * Concurrent calls from startup auto-check and manual Settings button share the same promise.
 */
export function checkForOtaUpdate(): Promise<OtaCheckResult> {
  if (activeUpdatePromise) return activeUpdatePromise;
  activeUpdatePromise = runOtaCheckAndDownload().finally(() => {
    activeUpdatePromise = null;
  });
  return activeUpdatePromise;
}

/**
 * Explicitly applies the staged bundle & reloads the WebView ONLY when the user taps Restart to Apply.
 */
export async function restartToApplyOtaUpdate(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const targetId = otaState.targetBundleId;
    if (targetId) {
      await LiveUpdate.setNextBundle({ bundleId: targetId }).catch(() => {});
    }
    await LiveUpdate.reload();
  } catch (err) {
    const reason = shortOtaError(err);
    setOtaState({ phase: 'error', message: reason, error: reason });
  }
}
