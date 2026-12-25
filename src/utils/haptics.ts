export type HapticStyle = 'light' | 'medium';

let cachedEnabled: boolean | null = null;

export function setHapticsEnabledCache(enabled: boolean): void {
  cachedEnabled = enabled;
}

function isHapticsEnabled(): boolean {
  if (cachedEnabled !== null) return cachedEnabled;
  try {
    const raw = localStorage.getItem('auralis_settings');
    if (raw) {
      const parsed = JSON.parse(raw) as { hapticsEnabled?: boolean };
      if (typeof parsed.hapticsEnabled === 'boolean') {
        cachedEnabled = parsed.hapticsEnabled;
        return cachedEnabled;
      }
    }
  } catch {
    // ignore
  }
  return true;
}

/**
 * Lightweight vibration fallback (no extra native plugin required).
 */
export function triggerHaptic(style: HapticStyle = 'light'): void {
  if (!isHapticsEnabled()) return;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(style === 'medium' ? 14 : 8);
    }
  } catch {
    // ignore unsupported vibration environments
  }
}
