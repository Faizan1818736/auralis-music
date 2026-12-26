import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { NativeAudio, type AudioVisualizerFrameEvent } from './nativePlugins';
import type { LightingMood } from '../utils/moodLighting';

export const RIPPLE_RING_SIZE = 48;

export interface VisualizerBridgeSnapshot {
  /** Beat-locked normalized 0..1 envelope values (instant attack 0.78, punchy decay 0.84). */
  bass: number;
  mid: number;
  energy: number;
  beat: number;
  calmness: number;
  /** Positive frame-to-frame transient deltas (kick/vocal snap). */
  bassDelta: number;
  midDelta: number;
  energyDelta: number;
  /** Fixed-size Float32Array(48) ring buffers rippling outward from center (index 0) to edge (47). */
  rippleBuffer: Float32Array;
  midRippleBuffer: Float32Array;
  /** True when live native audioVisualizerFrame events arrived within the last 450ms. */
  liveFrames: boolean;
  /** True when at least one visual layer currently holds a lease. */
  active: boolean;
  /** True when all smoothed values & ripple slots have collapsed close to 0 (safe to halt rAF). */
  isSettled: boolean;
  framesPerSec: number;
  mood: LightingMood;
  updatedAt: number;
}

const DEBOUNCE_DISABLE_MS = 800;
const FRAME_GAP_MS = 450;
const PEAK_FLOOR = 0.08;
const PEAK_DECAY_PER_FRAME = 0.992;
const ATTACK_FACTOR = 0.78;
const DECAY_FACTOR = 0.84;

/**
 * SINGLETON visualizer bridge that exclusively owns:
 * - `NativeAudio.setVisualizerActive({ active })`
 * - The single `audioVisualizerFrame` `PluginListenerHandle` (never calls `removeAllListeners()`)
 * - Reference-counted leases with an 800ms disable debounce
 * - Crisp beat-locked envelope (attack 0.78 / decay 0.84), adaptive auto-gain (`peak = max(peak * 0.992, raw, 0.08)`),
 *   and zero fake autonomous sine-wave pulsing when live native frames are arriving.
 */
class VisualizerBridge {
  private refCount = 0;
  private nativeActive = false;
  private disableTimer: number | null = null;
  private listenerHandle: PluginListenerHandle | null = null;
  private listenerPromise: Promise<void> | null = null;

  // Raw latest values from ExoPlayer TeeAudioProcessor (exact keys: bass, mid, energy, beat, calmness)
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

  // Adaptive auto-gain peaks
  private peakBass = 0.25;
  private peakMid = 0.22;
  private peakEnergy = 0.25;

  // Previous normalized samples for transient deltas
  private prevNormBass = 0;
  private prevNormMid = 0;
  private prevNormEnergy = 0;
  private bassDelta = 0;
  private midDelta = 0;
  private energyDelta = 0;

  // Beat-locked envelopes
  private envBass = 0;
  private envMid = 0;
  private envEnergy = 0;
  private envBeat = 0;
  private envCalmness = 0.55;

  // Zero-allocation fixed-size outward-traveling impulse ring buffers
  private readonly rippleBuffer = new Float32Array(RIPPLE_RING_SIZE);
  private readonly midRippleBuffer = new Float32Array(RIPPLE_RING_SIZE);
  private rippleAccumSec = 0;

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
    bassDelta: 0,
    midDelta: 0,
    energyDelta: 0,
    rippleBuffer: this.rippleBuffer,
    midRippleBuffer: this.midRippleBuffer,
    liveFrames: false,
    active: false,
    isSettled: true,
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
   * Advances beat-locked envelope & outward impulse ring buffer once per animation frame.
   * Zero allocations; zero fake sine-wave pulsing when native frames are active (or on Android).
   */
  step(nowMs: number, isPlaying: boolean, fallbackMood: LightingMood): VisualizerBridgeSnapshot {
    if (nowMs - this.lastStepAt < 6 && this.lastStepAt > 0) {
      return this.snapshot;
    }
    const dt =
      this.lastStepAt > 0
        ? Math.min(0.06, Math.max(0.001, (nowMs - this.lastStepAt) / 1000))
        : 1 / 60;
    this.lastStepAt = nowMs;

    const stepScale = dt * 60;
    const isNative = Capacitor.isNativePlatform();
    const hasLiveFrame =
      isPlaying && this.lastNativeFrameAt > 0 && nowMs - this.lastNativeFrameAt <= FRAME_GAP_MS;

    let targetBass = 0;
    let targetMid = 0;
    let targetEnergy = 0;
    let targetBeat = 0;
    let targetCalm =
      fallbackMood === 'sad' ? 0.84 : fallbackMood === 'hype' ? 0.18 : 0.52;

    if (hasLiveFrame) {
      // Strictly native PCM data — ZERO fake sine pulsing!
      const peakDecay = Math.pow(PEAK_DECAY_PER_FRAME, stepScale);
      this.peakBass = Math.max(this.peakBass * peakDecay, this.rawBass, PEAK_FLOOR);
      this.peakMid = Math.max(this.peakMid * peakDecay, this.rawMid, PEAK_FLOOR);
      this.peakEnergy = Math.max(this.peakEnergy * peakDecay, this.rawEnergy, PEAK_FLOOR);

      targetBass = Math.min(1, Math.max(0, this.rawBass / this.peakBass));
      targetMid = Math.min(1, Math.max(0, this.rawMid / this.peakMid));
      targetEnergy = Math.min(1, Math.max(0, this.rawEnergy / this.peakEnergy));
      targetBeat = Math.min(1, Math.max(0, this.rawBeat * 1.15));
      targetCalm = this.rawCalmness;

      // Positive transient deltas
      this.bassDelta = Math.max(0, targetBass - this.prevNormBass);
      this.midDelta = Math.max(0, targetMid - this.prevNormMid);
      this.energyDelta = Math.max(0, targetEnergy - this.prevNormEnergy);
      this.prevNormBass = targetBass;
      this.prevNormMid = targetMid;
      this.prevNormEnergy = targetEnergy;
    } else if (!isNative && isPlaying) {
      // Non-native browser preview only (Android APK never hits this branch)
      const t = nowMs / 1000;
      targetBass = Math.max(0, Math.min(1, 0.34 + 0.32 * Math.pow(0.5 + 0.5 * Math.sin(t * 3.1), 2)));
      targetMid = Math.max(0, Math.min(1, 0.28 + 0.28 * (0.5 + 0.5 * Math.sin(t * 2.2 + 1.1))));
      targetEnergy = Math.max(0, Math.min(1, 0.32 + 0.22 * (0.5 + 0.5 * Math.sin(t * 1.7))));
      targetBeat = Math.max(0, Math.pow(0.5 + 0.5 * Math.sin(t * 6.2), 10) * 0.72);
      this.bassDelta = Math.max(0, targetBass - this.prevNormBass);
      this.midDelta = Math.max(0, targetMid - this.prevNormMid);
      this.energyDelta = Math.max(0, targetEnergy - this.prevNormEnergy);
      this.prevNormBass = targetBass;
      this.prevNormMid = targetMid;
      this.prevNormEnergy = targetEnergy;
    } else {
      // Paused, silent, or waiting for native frames: collapse cleanly toward 0 (NO fake beats)
      this.prevNormBass = 0;
      this.prevNormMid = 0;
      this.prevNormEnergy = 0;
      this.bassDelta = 0;
      this.midDelta = 0;
      this.energyDelta = 0;
    }

    // Crisp beat-locked envelope: instant attack (0.78), clean punchy decay (0.84)
    const stepEnv = (cur: number, dst: number): number => {
      if (dst >= cur) {
        const k = 1 - Math.pow(1 - ATTACK_FACTOR, stepScale);
        return cur + (dst - cur) * k;
      }
      const d = Math.pow(DECAY_FACTOR, stepScale);
      const next = dst + (cur - dst) * d;
      return next < 0.004 && dst === 0 ? 0 : next;
    };

    this.envBass = stepEnv(this.envBass, targetBass);
    this.envMid = stepEnv(this.envMid, targetMid);
    this.envEnergy = stepEnv(this.envEnergy, targetEnergy);
    this.envBeat = stepEnv(this.envBeat, targetBeat);
    this.envCalmness += (targetCalm - this.envCalmness) * Math.min(1, dt * 1.2);

    // Advance outward impulse ring buffers at fixed ~60 Hz cadence so ripples flow smoothly center -> edge
    this.rippleAccumSec += dt;
    const rippleInterval = 1 / 55;
    let shifts = 0;
    while (this.rippleAccumSec >= rippleInterval && shifts < 3) {
      this.rippleAccumSec -= rippleInterval;
      shifts += 1;
      this.rippleBuffer.copyWithin(1, 0, RIPPLE_RING_SIZE - 1);
      this.midRippleBuffer.copyWithin(1, 0, RIPPLE_RING_SIZE - 1);

      if (hasLiveFrame || (!isNative && isPlaying)) {
        const kickPulse = Math.min(
          1,
          this.envBeat * 0.85 + this.bassDelta * 1.45 + this.envBass * 0.42,
        );
        const vocalPulse = Math.min(1, this.envMid * 0.72 + this.midDelta * 1.15);
        this.rippleBuffer[0] = kickPulse;
        this.midRippleBuffer[0] = vocalPulse;
      } else {
        this.rippleBuffer[0] = 0;
        this.midRippleBuffer[0] = 0;
      }
    }

    // Determine whether wave has cleanly collapsed to rest (0% CPU shutdown when paused/silent)
    let maxRipple = 0;
    if (!isPlaying && this.envBass < 0.008 && this.envMid < 0.008 && this.envBeat < 0.008) {
      for (let i = 0; i < RIPPLE_RING_SIZE; i += 4) {
        if (this.rippleBuffer[i] > maxRipple) maxRipple = this.rippleBuffer[i];
        if (this.midRippleBuffer[i] > maxRipple) maxRipple = this.midRippleBuffer[i];
      }
    } else {
      maxRipple = 1;
    }
    const isSettled =
      !isPlaying &&
      this.envBass < 0.008 &&
      this.envMid < 0.008 &&
      this.envEnergy < 0.008 &&
      this.envBeat < 0.008 &&
      maxRipple < 0.01;

    const activeMood = this.currentMood || fallbackMood;

    this.snapshot = {
      bass: this.envBass,
      mid: this.envMid,
      energy: this.envEnergy,
      beat: this.envBeat,
      calmness: this.envCalmness,
      bassDelta: this.bassDelta,
      midDelta: this.midDelta,
      energyDelta: this.energyDelta,
      rippleBuffer: this.rippleBuffer,
      midRippleBuffer: this.midRippleBuffer,
      liveFrames: hasLiveFrame,
      active: this.refCount > 0,
      isSettled,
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
