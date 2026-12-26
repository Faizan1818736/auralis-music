import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { NativeAudio, type AudioVisualizerFrameEvent } from './nativePlugins';
import type { LightingMood } from '../utils/moodLighting';

export interface VisualizerBridgeSnapshot {
  /** Normalized 0..1 smoothed values (with auto-gain & living baseline). */
  bass: number;
  mid: number;
  energy: number;
  beat: number;
  calmness: number;
  /** True when live native audioVisualizerFrame events arrived in the last 400ms. */
  liveFrames: boolean;
  /** True when at least one visual layer currently holds a lease. */
  active: boolean;
  framesPerSec: number;
  mood: LightingMood;
  updatedAt: number;
}

const DEBOUNCE_DISABLE_MS = 800;
const FRAME_GAP_MS = 400;
const PEAK_FLOOR = 0.1;
const PEAK_DECAY_PER_FRAME = 0.988;

/**
 * SINGLETON visualizer bridge that exclusively owns:
 * - `NativeAudio.setVisualizerActive(...)`
 * - The single `audioVisualizerFrame` `PluginListenerHandle` (never calls `removeAllListeners()`)
 * - Reference-counted leases with an 800ms disable debounce (prevents stop/restart flicker)
 * - Smooth exponential auto-gain + living baseline (>= 0.20 while playing) + >400ms frame-gap breathing
 */
class VisualizerBridge {
  private refCount = 0;
  private nativeActive = false;
  private disableTimer: number | null = null;
  private listenerHandle: PluginListenerHandle | null = null;
  private listenerPromise: Promise<void> | null = null;

  // Raw latest values from ExoPlayer TeeAudioProcessor
  private rawBass = 0;
  private rawMid = 0;
  private rawEnergy = 0;
  private rawBeat = 0;
  private rawCalmness = 0.55;
  private lastNativeFrameAt = 0;

  // FPS counter
  private fpsWindowStart = 0;
  private fpsCount = 0;
  private fps = 0;

  // Smooth exponential auto-gain peaks (never hard-reset)
  private peakBass = 0.3;
  private peakMid = 0.28;
  private peakEnergy = 0.3;

  // Smoothed outputs & frame-gap crossfade weight (1 = live native, 0 = breathing fallback)
  private smoothBass = 0.22;
  private smoothMid = 0.22;
  private smoothEnergy = 0.24;
  private smoothBeat = 0;
  private smoothCalmness = 0.55;
  private liveBlend = 0;
  private lastStepAt = 0;
  private currentMood: LightingMood = 'romantic';

  private lastDiagPushAt = 0;
  private subscribers = new Set<(snap: VisualizerBridgeSnapshot) => void>();

  private snapshot: VisualizerBridgeSnapshot = {
    bass: 0,
    mid: 0,
    energy: 0,
    beat: 0,
    calmness: 0.55,
    liveFrames: false,
    active: false,
    framesPerSec: 0,
    mood: 'romantic',
    updatedAt: 0,
  };

  acquire(): void {
    this.refCount += 1;
    if (this.disableTimer !== null) {
      window.clearTimeout(this.disableTimer);
      this.disableTimer = null;
    }
    this.ensureNativeStarted();
  }

  release(): void {
    this.refCount = Math.max(0, this.refCount - 1);
    if (this.refCount === 0 && this.disableTimer === null) {
      this.disableTimer = window.setTimeout(() => {
        this.disableTimer = null;
        if (this.refCount === 0) {
          this.stopNative();
        }
      }, DEBOUNCE_DISABLE_MS);
    }
  }

  setMood(mood: LightingMood): void {
    this.currentMood = mood;
  }

  getSnapshot(): VisualizerBridgeSnapshot {
    return this.snapshot;
  }

  subscribeDiagnostics(cb: (snap: VisualizerBridgeSnapshot) => void): () => void {
    this.subscribers.add(cb);
    cb(this.snapshot);
    return () => {
      this.subscribers.delete(cb);
    };
  }

  /**
   * Advances smoothing & auto-gain once per animation frame (deduplicated across layers by timestamp).
   * Returns current normalized 0..1 values with zero React re-renders.
   */
  step(nowMs: number, isPlaying: boolean, fallbackMood: LightingMood): VisualizerBridgeSnapshot {
    // Allow multiple layers in the exact same rAF tick to reuse the stepped result
    if (nowMs - this.lastStepAt < 8 && this.lastStepAt > 0) {
      return this.snapshot;
    }
    const dt = this.lastStepAt > 0 ? Math.min(0.08, Math.max(0.001, (nowMs - this.lastStepAt) / 1000)) : 0.016;
    this.lastStepAt = nowMs;

    const hasLiveFrame = isPlaying && nowMs - this.lastNativeFrameAt <= FRAME_GAP_MS;

    // Crossfade smoothly between live native stream and rhythmic breathing on >400ms gap
    const targetBlend = hasLiveFrame ? 1 : 0;
    const blendTau = hasLiveFrame ? 0.14 : 0.35;
    this.liveBlend += (targetBlend - this.liveBlend) * (1 - Math.exp(-dt / blendTau));

    // Smooth exponential auto-gain peaks (per-frame decay: max(0.10, peak * 0.988))
    const decayFactor = Math.pow(PEAK_DECAY_PER_FRAME, dt * 60);
    this.peakBass = Math.max(PEAK_FLOOR, Math.max(this.peakBass * decayFactor, hasLiveFrame ? this.rawBass : 0));
    this.peakMid = Math.max(PEAK_FLOOR, Math.max(this.peakMid * decayFactor, hasLiveFrame ? this.rawMid : 0));
    this.peakEnergy = Math.max(PEAK_FLOOR, Math.max(this.peakEnergy * decayFactor, hasLiveFrame ? this.rawEnergy : 0));

    const normLiveBass = hasLiveFrame ? Math.min(1, Math.max(0, this.rawBass / this.peakBass)) : 0;
    const normLiveMid = hasLiveFrame ? Math.min(1, Math.max(0, this.rawMid / this.peakMid)) : 0;
    const normLiveEnergy = hasLiveFrame ? Math.min(1, Math.max(0, this.rawEnergy / this.peakEnergy)) : 0;
    const normLiveBeat = hasLiveFrame ? Math.min(1, Math.max(0, this.rawBeat * 1.25)) : 0;

    // Fluid rhythmic breathing fallback (mood-aware)
    const activeMood = this.currentMood || fallbackMood;
    const period = activeMood === 'hype' ? 2.6 : activeMood === 'sad' ? 6.2 : 4.4;
    const phase = (nowMs / 1000) * ((Math.PI * 2) / period);
    const wave = 0.5 + 0.5 * Math.sin(phase);
    const wave2 = 0.5 + 0.5 * Math.sin(phase * 0.71 + 1.2);
    const pulse = Math.pow(wave, 4);

    const breatheBass = 0.24 + wave * 0.36;
    const breatheMid = 0.22 + wave2 * 0.38;
    const breatheEnergy = 0.26 + wave * 0.28;
    const breatheBeat = activeMood === 'hype' ? pulse * 0.58 : activeMood === 'romantic' ? pulse * 0.24 : wave2 * 0.1;

    // Living baseline >= 0.20 while playing so quiet sections breathe continuously
    const minLive = isPlaying ? 0.20 : 0.04;
    const targetBass = isPlaying
      ? Math.max(minLive, normLiveBass * this.liveBlend + breatheBass * (1 - this.liveBlend))
      : 0.04;
    const targetMid = isPlaying
      ? Math.max(minLive, normLiveMid * this.liveBlend + breatheMid * (1 - this.liveBlend))
      : 0.04;
    const targetEnergy = isPlaying
      ? Math.max(minLive, normLiveEnergy * this.liveBlend + breatheEnergy * (1 - this.liveBlend))
      : 0.05;
    const targetBeat = isPlaying
      ? normLiveBeat * this.liveBlend + breatheBeat * (1 - this.liveBlend)
      : 0;
    const targetCalm = hasLiveFrame
      ? this.rawCalmness
      : fallbackMood === 'sad'
        ? 0.84
        : fallbackMood === 'hype'
          ? 0.18
          : 0.52;

    const asym = (cur: number, dst: number, attackTau: number, decayTau: number) => {
      const tau = dst > cur ? attackTau : decayTau;
      return cur + (dst - cur) * (1 - Math.exp(-dt / tau));
    };

    this.smoothBass = asym(this.smoothBass, targetBass, 0.038, 0.24);
    this.smoothMid = asym(this.smoothMid, targetMid, 0.055, 0.28);
    this.smoothEnergy = asym(this.smoothEnergy, targetEnergy, 0.075, 0.34);
    this.smoothBeat = asym(this.smoothBeat, targetBeat, 0.022, 0.19);
    this.smoothCalmness = asym(this.smoothCalmness, targetCalm, 1.0, 1.0);

    this.snapshot = {
      bass: this.smoothBass,
      mid: this.smoothMid,
      energy: this.smoothEnergy,
      beat: this.smoothBeat,
      calmness: this.smoothCalmness,
      liveFrames: hasLiveFrame,
      active: this.refCount > 0,
      framesPerSec: hasLiveFrame ? this.fps : 0,
      mood: activeMood,
      updatedAt: Date.now(),
    };

    if (nowMs - this.lastDiagPushAt >= 250) {
      this.lastDiagPushAt = nowMs;
      this.emitDiagnostics();
    }

    return this.snapshot;
  }

  private emitDiagnostics(): void {
    if (this.subscribers.size === 0) return;
    for (const cb of this.subscribers) {
      try {
        cb(this.snapshot);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  private ensureNativeStarted(): void {
    if (!Capacitor.isNativePlatform()) return;

    if (!this.listenerHandle && !this.listenerPromise) {
      this.listenerPromise = NativeAudio.addListener(
        'audioVisualizerFrame',
        (frame: AudioVisualizerFrameEvent) => {
          const now = performance.now();
          this.rawBass = Number.isFinite(frame.bass) ? frame.bass : 0;
          this.rawMid = Number.isFinite(frame.mid) ? frame.mid : 0;
          this.rawEnergy = Number.isFinite(frame.energy) ? frame.energy : 0;
          this.rawBeat = Number.isFinite(frame.beat) ? frame.beat : 0;
          this.rawCalmness = Number.isFinite(frame.calmness) ? frame.calmness : 0.55;
          this.lastNativeFrameAt = now;

          if (this.fpsWindowStart === 0) this.fpsWindowStart = now;
          this.fpsCount += 1;
          if (now - this.fpsWindowStart >= 1000) {
            this.fps = Math.round((this.fpsCount * 1000) / Math.max(1, now - this.fpsWindowStart));
            this.fpsCount = 0;
            this.fpsWindowStart = now;
          }
        },
      )
        .then((handle) => {
          if (this.refCount === 0 && !this.nativeActive) {
            handle.remove().catch(() => {});
          } else {
            this.listenerHandle = handle;
          }
        })
        .catch(() => {
          // ignore if unavailable
        })
        .finally(() => {
          this.listenerPromise = null;
        });
    }

    if (!this.nativeActive) {
      this.nativeActive = true;
      NativeAudio.setVisualizerActive({ active: true }).catch(() => {});
    }
  }

  private stopNative(): void {
    if (this.listenerHandle) {
      const handle = this.listenerHandle;
      this.listenerHandle = null;
      // Remove ONLY our specific handle — never call removeAllListeners()!
      handle.remove().catch(() => {});
    }
    this.fps = 0;
    this.fpsCount = 0;
    this.fpsWindowStart = 0;

    if (Capacitor.isNativePlatform() && this.nativeActive) {
      this.nativeActive = false;
      NativeAudio.setVisualizerActive({ active: false }).catch(() => {});
    }

    this.snapshot = {
      ...this.snapshot,
      active: false,
      liveFrames: false,
      framesPerSec: 0,
      updatedAt: Date.now(),
    };
    this.emitDiagnostics();
  }
}

export const visualizerBridge = new VisualizerBridge();

export function acquireVisualizer(): void {
  visualizerBridge.acquire();
}

export function releaseVisualizer(): void {
  visualizerBridge.release();
}

export function subscribeReactiveLightsSignal(
  listener: (snap: VisualizerBridgeSnapshot) => void,
): () => void {
  return visualizerBridge.subscribeDiagnostics(listener);
}

export type ReactiveLightsSignal = VisualizerBridgeSnapshot;
