export type SleepTimerMode = 'off' | 'fixed' | 'end_of_track';

export interface SleepTimerSnapshot {
  mode: SleepTimerMode;
  endsAtMs: number | null;
  remainingSec: number;
  inFadeOut: boolean;
  label: string;
}

const FADE_DURATION_SEC = 8;

type SleepTimerListener = (snap: SleepTimerSnapshot) => void;

class SleepTimerService {
  private mode: SleepTimerMode = 'off';
  private endsAtMs: number | null = null;
  private tickId: number | null = null;
  private listeners = new Set<SleepTimerListener>();

  // Fade callback hooks supplied by PlayerContext
  private onFadeStep: ((factor: number) => void) | null = null;
  private onComplete: ((reason: 'fixed' | 'end_of_track') => void) | null = null;
  private onRestoreVolume: (() => void) | null = null;
  private onEndOfTrackModeChange: ((enabled: boolean) => void) | null = null;
  private inFadeOut = false;

  attachPlayerHooks(hooks: {
    onFadeStep: (factor: number) => void;
    onComplete: (reason: 'fixed' | 'end_of_track') => void;
    onRestoreVolume: () => void;
    onEndOfTrackModeChange?: (enabled: boolean) => void;
  }): () => void {
    this.onFadeStep = hooks.onFadeStep;
    this.onComplete = hooks.onComplete;
    this.onRestoreVolume = hooks.onRestoreVolume;
    this.onEndOfTrackModeChange = hooks.onEndOfTrackModeChange ?? null;
    this.onEndOfTrackModeChange?.(this.mode === 'end_of_track');
    return () => {
      if (this.onFadeStep === hooks.onFadeStep) this.onFadeStep = null;
      if (this.onComplete === hooks.onComplete) this.onComplete = null;
      if (this.onRestoreVolume === hooks.onRestoreVolume) this.onRestoreVolume = null;
      if (this.onEndOfTrackModeChange === hooks.onEndOfTrackModeChange) {
        this.onEndOfTrackModeChange = null;
      }
    };
  }

  getSnapshot(): SleepTimerSnapshot {
    if (this.mode === 'off') {
      return {
        mode: 'off',
        endsAtMs: null,
        remainingSec: 0,
        inFadeOut: false,
        label: '',
      };
    }
    if (this.mode === 'end_of_track') {
      return {
        mode: 'end_of_track',
        endsAtMs: null,
        remainingSec: 0,
        inFadeOut: false,
        label: 'End of track',
      };
    }
    const remainingMs = Math.max(0, (this.endsAtMs || 0) - Date.now());
    const remainingSec = Math.ceil(remainingMs / 1000);
    const mins = Math.floor(remainingSec / 60);
    const secs = remainingSec % 60;
    return {
      mode: 'fixed',
      endsAtMs: this.endsAtMs,
      remainingSec,
      inFadeOut: this.inFadeOut,
      label: `${mins}:${secs.toString().padStart(2, '0')}`,
    };
  }

  subscribe(listener: SleepTimerListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const cb of this.listeners) {
      try {
        cb(snap);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  private clearTicker(): void {
    if (this.tickId !== null) {
      window.clearInterval(this.tickId);
      this.tickId = null;
    }
  }

  private startTicker(): void {
    this.clearTicker();
    this.tickId = window.setInterval(() => {
      this.checkClock();
    }, 500);
  }

  private checkClock(): void {
    if (this.mode !== 'fixed' || !this.endsAtMs) {
      this.clearTicker();
      return;
    }
    const remainingMs = this.endsAtMs - Date.now();
    if (remainingMs <= 0) {
      this.clearTicker();
      const wasFading = this.inFadeOut;
      this.inFadeOut = false;
      this.mode = 'off';
      this.endsAtMs = null;
      this.onFadeStep?.(0);
      this.onComplete?.('fixed');
      if (wasFading) {
        this.onRestoreVolume?.();
      }
      this.emit();
      return;
    }

    const remainingSec = remainingMs / 1000;
    if (remainingSec <= FADE_DURATION_SEC) {
      this.inFadeOut = true;
      const factor = Math.max(0, Math.min(1, remainingSec / FADE_DURATION_SEC));
      this.onFadeStep?.(factor);
    } else if (this.inFadeOut) {
      this.inFadeOut = false;
      this.onRestoreVolume?.();
    }

    this.emit();
  }

  startFixed(minutes: number): void {
    const wasEndOfTrack = this.mode === 'end_of_track';
    if (this.inFadeOut) {
      this.inFadeOut = false;
      this.onRestoreVolume?.();
    }
    this.mode = 'fixed';
    this.endsAtMs = Date.now() + Math.max(1, minutes) * 60_000;
    this.inFadeOut = false;
    if (wasEndOfTrack) {
      this.onEndOfTrackModeChange?.(false);
    }
    this.startTicker();
    this.emit();
  }

  startEndOfTrack(): void {
    if (this.inFadeOut) {
      this.inFadeOut = false;
      this.onRestoreVolume?.();
    }
    this.clearTicker();
    const wasEndOfTrack = this.mode === 'end_of_track';
    this.mode = 'end_of_track';
    this.endsAtMs = null;
    this.inFadeOut = false;
    if (!wasEndOfTrack) {
      this.onEndOfTrackModeChange?.(true);
    }
    this.emit();
  }

  extend(extraMinutes = 5): void {
    if (this.mode !== 'fixed' || !this.endsAtMs) {
      this.startFixed(extraMinutes);
      return;
    }
    const wasFading = this.inFadeOut;
    this.endsAtMs = Math.max(Date.now(), this.endsAtMs) + extraMinutes * 60_000;
    if (wasFading) {
      this.inFadeOut = false;
      this.onRestoreVolume?.();
    }
    this.startTicker();
    this.emit();
  }

  cancel(): void {
    this.clearTicker();
    const wasFading = this.inFadeOut;
    const wasEndOfTrack = this.mode === 'end_of_track';
    this.mode = 'off';
    this.endsAtMs = null;
    this.inFadeOut = false;
    if (wasEndOfTrack) {
      this.onEndOfTrackModeChange?.(false);
    }
    if (wasFading) {
      this.onRestoreVolume?.();
    }
    this.emit();
  }

  /**
   * Called by PlayerContext when a track ends naturally.
   * Returns true if End-of-Track sleep timer consumed the end event and paused playback.
   */
  consumeTrackEnded(): boolean {
    if (this.mode !== 'end_of_track') return false;
    this.mode = 'off';
    this.endsAtMs = null;
    this.inFadeOut = false;
    this.clearTicker();
    this.onEndOfTrackModeChange?.(false);
    this.emit();
    return true;
  }
}

export const sleepTimerService = new SleepTimerService();
