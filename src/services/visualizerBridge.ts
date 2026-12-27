import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { NativeAudio, type AudioVisualizerFrameEvent } from './nativePlugins';
import type { LightingMood } from '../utils/moodLighting';

export const RIPPLE_RING_SIZE = 48;

export type VisualizerFeedSource = 'PCM' | 'WebAudio' | 'None';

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
  /** True when live native PCM or Web Audio FFT frames arrived within the last 450ms. */
  liveFrames: boolean;
  /** Active live feed source for diagnostics. */
  source: VisualizerFeedSource;
  /** Current smoothed 0..1 peak amplitude across bass/mid/energy. */
  peak: number;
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

type AudioContextCtor = typeof AudioContext;

/**
 * SINGLETON visualizer bridge that exclusively owns:
 * - `NativeAudio.setVisualizerActive({ active })`
 * - The single `audioVisualizerFrame` `PluginListenerHandle` (never calls `removeAllListeners()`)
 * - A lazily created, cached Web Audio `MediaElementAudioSourceNode -> AnalyserNode -> destination`
 *   tap for offline/local `blob:` playback on Android's HTMLAudioElement fallback
 * - Reference-counted leases with an 800ms disable debounce
 * - Crisp beat-locked envelope (attack 0.78 / decay 0.84), adaptive auto-gain (`peak = max(peak * 0.992, raw, 0.08)`),
 *   and zero fake autonomous sine-wave pulsing when live native or Web Audio frames are active.
 */
class VisualizerBridge {
  private refCount = 0;
  private nativeActive = false;
  private activeEngine: 'native' | 'web' = 'native';
  private disableTimer: number | null = null;
  private listenerHandle: PluginListenerHandle | null = null;
  private listenerPromise: Promise<void> | null = null;

  // Cached Web Audio API tap (strictly created at most once per HTMLAudioElement to prevent InvalidStateError)
  private attachedAudioEl: HTMLAudioElement | null = null;
  private connectedAudioEl: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private mediaSourceNode: MediaElementAudioSourceNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private fftData: Uint8Array<ArrayBuffer> | null = null;
  private lastWebFrameAt = 0;
  private webAvgBass = 0.05;
  private webEmaEnergy6s = 0;
  private webEmaBeatDensity6s = 0;
  private webBeatSpike = 0;
  private webLastOnsetMs = 0;
  private webLastPollMs = 0;

  // Raw latest values from ExoPlayer TeeAudioProcessor or Web Audio AnalyserNode
  private rawBass = 0;
  private rawMid = 0;
  private rawEnergy = 0;
  private rawBeat = 0;
  private rawCalmness = 0.55;
  private lastNativeFrameAt = 0;
  private diagPeak = 0;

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
    source: 'None',
    peak: 0,
    active: false,
    isSettled: true,
    framesPerSec: 0,
    mood: 'romantic',
    updatedAt: 0,
  };

  attachWebAudioElement(audio: HTMLAudioElement | null): void {
    this.attachedAudioEl = audio;
  }

  setActiveEngine(engine: 'native' | 'web'): void {
    if (this.activeEngine === engine) {
      if (engine === 'web' && this.refCount > 0) {
        this.ensureWebAudioConnected();
      }
      return;
    }
    this.activeEngine = engine;
    this.rawBass = 0;
    this.rawMid = 0;
    this.rawEnergy = 0;
    this.rawBeat = 0;
    this.prevNormBass = 0;
    this.prevNormMid = 0;
    this.prevNormEnergy = 0;
    this.bassDelta = 0;
    this.midDelta = 0;
    this.energyDelta = 0;
    this.diagPeak = 0;
    this.webAvgBass = 0.05;
    this.webBeatSpike = 0;
    this.webLastOnsetMs = 0;
    this.webLastPollMs = 0;
    this.fps = 0;
    this.fpsCount = 0;
    this.fpsWindowStart = 0;
    if (engine === 'web') {
      this.lastNativeFrameAt = 0;
      if (this.refCount > 0) {
        this.ensureWebAudioConnected();
      }
    } else {
      this.lastWebFrameAt = 0;
      if (this.refCount > 0) {
        this.ensureNativeStarted();
      }
    }
  }

  resumeWebAudioIfNeeded(): void {
    if (!Capacitor.isNativePlatform() || this.activeEngine !== 'web') return;
    if (this.refCount > 0) {
      this.ensureWebAudioConnected();
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
  }

  acquire(): void {
    this.refCount += 1;
    if (this.disableTimer !== null) {
      window.clearTimeout(this.disableTimer);
      this.disableTimer = null;
    }
    if (this.activeEngine === 'web') {
      this.ensureWebAudioConnected();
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

    // Only poll Web Audio FFT when playing via HTMLAudioElement fallback & visualizer is mounted
    if (isNative && this.activeEngine === 'web' && this.refCount > 0 && isPlaying) {
      this.pollWebAudioFft(nowMs);
    }

    const hasNativeFrame =
      isPlaying &&
      this.activeEngine === 'native' &&
      this.lastNativeFrameAt > 0 &&
      nowMs - this.lastNativeFrameAt <= FRAME_GAP_MS;
    const hasWebFrame =
      isPlaying &&
      this.activeEngine === 'web' &&
      this.lastWebFrameAt > 0 &&
      nowMs - this.lastWebFrameAt <= FRAME_GAP_MS;
    const hasLiveFrame = hasNativeFrame || hasWebFrame;
    const activeSource: VisualizerFeedSource = hasNativeFrame
      ? 'PCM'
      : hasWebFrame
        ? 'WebAudio'
        : 'None';

    let targetBass = 0;
    let targetMid = 0;
    let targetEnergy = 0;
    let targetBeat = 0;
    let targetCalm =
      fallbackMood === 'sad' ? 0.84 : fallbackMood === 'hype' ? 0.18 : 0.52;

    if (hasLiveFrame) {
      // Strictly live PCM or Web Audio FFT data — ZERO fake sine pulsing!
      const peakDecay = Math.pow(PEAK_DECAY_PER_FRAME, stepScale);
      this.peakBass = Math.max(this.peakBass * peakDecay, this.rawBass, PEAK_FLOOR);
      this.peakMid = Math.max(this.peakMid * peakDecay, this.rawMid, PEAK_FLOOR);
      this.peakEnergy = Math.max(this.peakEnergy * peakDecay, this.rawEnergy, PEAK_FLOOR);

      targetBass = Math.min(1, Math.max(0, this.rawBass / this.peakBass));
      targetMid = Math.min(1, Math.max(0, this.rawMid / this.peakMid));
      targetEnergy = Math.min(1, Math.max(0, this.rawEnergy / this.peakEnergy));
      targetBeat = Math.min(1, Math.max(0, this.rawBeat * 1.15));
      targetCalm = this.rawCalmness;

      const rawPeak = Math.min(1, Math.max(this.rawBass, this.rawMid, this.rawEnergy));
      this.diagPeak = Math.max(rawPeak, this.diagPeak * Math.pow(0.95, stepScale));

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
      this.diagPeak = Math.max(targetBass, targetMid, targetEnergy);
      this.bassDelta = Math.max(0, targetBass - this.prevNormBass);
      this.midDelta = Math.max(0, targetMid - this.prevNormMid);
      this.energyDelta = Math.max(0, targetEnergy - this.prevNormEnergy);
      this.prevNormBass = targetBass;
      this.prevNormMid = targetMid;
      this.prevNormEnergy = targetEnergy;
    } else {
      // Paused, silent, or waiting for live frames: collapse cleanly toward 0 (NO fake beats)
      this.prevNormBass = 0;
      this.prevNormMid = 0;
      this.prevNormEnergy = 0;
      this.bassDelta = 0;
      this.midDelta = 0;
      this.energyDelta = 0;
      this.diagPeak *= Math.pow(0.88, stepScale);
      if (this.diagPeak < 0.005) this.diagPeak = 0;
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
      source: activeSource,
      peak: Math.min(1, Math.max(0, this.diagPeak)),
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

  private ensureWebAudioConnected(): boolean {
    if (!Capacitor.isNativePlatform() || this.activeEngine !== 'web') return false;
    const audio = this.attachedAudioEl;
    if (!audio) return false;

    if (
      this.mediaSourceNode &&
      this.connectedAudioEl === audio &&
      this.analyserNode &&
      this.audioCtx &&
      this.fftData
    ) {
      return true;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
    if (!AudioCtx) return false;

    try {
      if (!this.audioCtx) {
        this.audioCtx = new AudioCtx();
      }
      const ctx = this.audioCtx;
      if (!this.analyserNode) {
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.5;
        analyser.connect(ctx.destination);
        this.analyserNode = analyser;
        this.fftData = new Uint8Array(analyser.frequencyBinCount);
      }
      // Strictly create MediaElementAudioSourceNode at most once per HTMLAudioElement
      if (!this.mediaSourceNode || this.connectedAudioEl !== audio) {
        const source = ctx.createMediaElementSource(audio);
        source.connect(this.analyserNode);
        this.mediaSourceNode = source;
        this.connectedAudioEl = audio;
      }
      return true;
    } catch {
      return false;
    }
  }

  private pollWebAudioFft(nowMs: number): void {
    if (!this.ensureWebAudioConnected()) return;
    const ctx = this.audioCtx;
    const analyser = this.analyserNode;
    const bins = this.fftData;
    if (!ctx || !analyser || !bins || ctx.state !== 'running') return;

    const dtSec =
      this.webLastPollMs > 0
        ? Math.min(0.1, Math.max(0.008, (nowMs - this.webLastPollMs) / 1000))
        : 1 / 60;
    this.webLastPollMs = nowMs;

    analyser.getByteFrequencyData(bins);

    const binHz = ctx.sampleRate / analyser.fftSize;
    const bassEnd = Math.min(bins.length - 1, Math.max(2, Math.round(180 / binHz)));
    const midStart = Math.min(bins.length - 1, Math.max(bassEnd, Math.round(300 / binHz)));
    const midEnd = Math.min(bins.length - 1, Math.max(midStart + 1, Math.round(2500 / binHz)));
    const energyEnd = Math.min(bins.length - 1, Math.max(midEnd + 1, Math.round(12000 / binHz)));

    let sumBassSq = 0;
    let countBass = 0;
    for (let i = 0; i <= bassEnd; i += 1) {
      const v = bins[i] / 255;
      sumBassSq += v * v;
      countBass += 1;
    }

    let sumMidSq = 0;
    let countMid = 0;
    for (let i = midStart; i <= midEnd; i += 1) {
      const v = bins[i] / 255;
      sumMidSq += v * v;
      countMid += 1;
    }

    let sumEnergySq = 0;
    let countEnergy = 0;
    for (let i = 0; i <= energyEnd; i += 1) {
      const v = bins[i] / 255;
      sumEnergySq += v * v;
      countEnergy += 1;
    }

    const normBass = Math.min(1, Math.sqrt(sumBassSq / Math.max(1, countBass)) * 1.15);
    const normMid = Math.min(1, Math.sqrt(sumMidSq / Math.max(1, countMid)) * 1.35);
    const normEnergy = Math.min(1, Math.sqrt(sumEnergySq / Math.max(1, countEnergy)) * 1.35);

    const alpha1200 = Math.min(1, dtSec / 1.2);
    const prevAvgBass = this.webAvgBass;
    this.webAvgBass += alpha1200 * (normBass - this.webAvgBass);

    let onsetImpulse = 0;
    const threshold = prevAvgBass * 1.28 + 0.055;
    if (normBass > threshold && normBass > 0.14 && nowMs - this.webLastOnsetMs >= 220) {
      this.webLastOnsetMs = nowMs;
      const strength = (normBass - prevAvgBass) * 3.0;
      this.webBeatSpike = Math.max(this.webBeatSpike, Math.min(1, Math.max(0.36, strength)));
      onsetImpulse = 1;
    } else {
      this.webBeatSpike *= Math.exp(-dtSec / 0.14);
    }

    const alpha6s = Math.min(1, dtSec / 6.0);
    this.webEmaEnergy6s += alpha6s * (normEnergy - this.webEmaEnergy6s);
    if (onsetImpulse > 0) {
      this.webEmaBeatDensity6s = Math.min(6.0, this.webEmaBeatDensity6s + 0.18);
    } else {
      this.webEmaBeatDensity6s *= Math.exp(-dtSec / 6.0);
    }
    const normBeatDensity = Math.min(1, this.webEmaBeatDensity6s / 3.0);
    const calmness = Math.min(1, Math.max(0, 1 - (this.webEmaEnergy6s * 0.65 + normBeatDensity * 0.35)));

    this.rawBass = normBass;
    this.rawMid = normMid;
    this.rawEnergy = normEnergy;
    this.rawBeat = Math.min(1, Math.max(0, this.webBeatSpike));
    this.rawCalmness = calmness;
    this.lastWebFrameAt = nowMs;

    if (this.fpsWindowStart === 0) this.fpsWindowStart = nowMs;
    this.fpsCount += 1;
    if (nowMs - this.fpsWindowStart >= 1000) {
      this.fps = Math.round((this.fpsCount * 1000) / Math.max(1, nowMs - this.fpsWindowStart));
      this.fpsCount = 0;
      this.fpsWindowStart = nowMs;
    }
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
          if (this.activeEngine !== 'native') return;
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
    this.lastNativeFrameAt = 0;
    this.lastWebFrameAt = 0;
    this.diagPeak = 0;

    if (Capacitor.isNativePlatform() && this.nativeActive) {
      this.nativeActive = false;
      NativeAudio.setVisualizerActive({ active: false }).catch(() => {});
    }

    this.snapshot = {
      ...this.snapshot,
      active: false,
      liveFrames: false,
      source: 'None',
      peak: 0,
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
