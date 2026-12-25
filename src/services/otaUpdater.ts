import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { LiveUpdate } from '@capawesome/capacitor-live-update';

export const OTA_VERSION_URL =
  'https://github.com/Faizan1818736/auralis-music/releases/latest/download/version.json';

export interface OtaVersionManifest {
  version: string;
  bundleId: string;
  url: string;
  notes?: string;
  publishedAt?: string;
}

export interface OtaCheckResult {
  status: 'up-to-date' | 'update-ready' | 'error' | 'web-only';
  currentBundleId: string;
  latest?: OtaVersionManifest;
  message: string;
}

export function getEmbeddedBundleId(): string {
  return (import.meta.env.VITE_BUNDLE_ID as string | undefined) || 'bundled-1.0.0';
}

export async function getActiveBundleId(): Promise<string> {
  if (!Capacitor.isNativePlatform()) {
    return getEmbeddedBundleId();
  }
  try {
    const res = await LiveUpdate.getCurrentBundle();
    return res.bundleId || getEmbeddedBundleId();
  } catch {
    return getEmbeddedBundleId();
  }
}

/**
 * Notifies @capawesome/capacitor-live-update that the current bundle booted cleanly
 * so automatic rollback does not revert it.
 */
export async function markOtaBundleReady(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await LiveUpdate.ready();
  } catch {
    // Safe no-op if no live bundle is active
  }
}

async function fetchManifest(): Promise<OtaVersionManifest> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({
      url: OTA_VERSION_URL,
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      connectTimeout: 10_000,
      readTimeout: 10_000,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`version.json returned HTTP ${res.status}`);
    }
    const data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    return data as OtaVersionManifest;
  }

  const res = await fetch(OTA_VERSION_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error(`version.json returned HTTP ${res.status}`);
  return (await res.json()) as OtaVersionManifest;
}

export async function checkForOtaUpdate(): Promise<OtaCheckResult> {
  const currentBundleId = await getActiveBundleId();

  if (!Capacitor.isNativePlatform()) {
    try {
      const latest = await fetchManifest();
      return {
        status: latest.bundleId === currentBundleId ? 'up-to-date' : 'web-only',
        currentBundleId,
        latest,
        message:
          latest.bundleId === currentBundleId
            ? 'Running latest build'
            : `Latest release: ${latest.bundleId} (OTA applies inside Android APK)`,
      };
    } catch (err) {
      return {
        status: 'error',
        currentBundleId,
        message: err instanceof Error ? err.message : 'Unable to reach GitHub Releases',
      };
    }
  }

  try {
    const latest = await fetchManifest();
    if (!latest?.bundleId || !latest?.url) {
      throw new Error('Invalid version.json manifest');
    }

    if (latest.bundleId === currentBundleId) {
      return {
        status: 'up-to-date',
        currentBundleId,
        latest,
        message: `Up to date (${currentBundleId})`,
      };
    }

    await LiveUpdate.downloadBundle({
      bundleId: latest.bundleId,
      url: latest.url,
    });
    await LiveUpdate.setNextBundle({
      bundleId: latest.bundleId,
    });

    return {
      status: 'update-ready',
      currentBundleId,
      latest,
      message: `Update ${latest.bundleId} downloaded — tap Restart to Apply`,
    };
  } catch (err) {
    return {
      status: 'error',
      currentBundleId,
      message: err instanceof Error ? err.message : 'Update check failed',
    };
  }
}

export async function restartToApplyOtaUpdate(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await LiveUpdate.reload();
  } catch (err) {
    console.warn('LiveUpdate.reload failed:', err);
  }
}
