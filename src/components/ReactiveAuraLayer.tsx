import { useEffect, useRef, type RefObject } from 'react';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import type { AppStyleId, ExtractedPalette, ReactiveLightsMode, Track } from '../types/music';
import { NativeAudio, type AudioVisualizerFrameEvent } from '../services/nativePlugins';
import {
  buildMoodPalette,
  classifyLiveMood,
  detectMetadataMood,
  extractArtworkMoodColors,
  mixRgb,
  rgbToCss,
  type ArtworkColors,
  type LightingMood,
  type RgbTuple,
} from '../utils/moodLighting';

export interface ReactiveLightsSignal {
  active: boolean;
  liveFrames: boolean;
  bass: number;
  mid: number;
  energy: number;
  beat: number;
  mood: LightingMood;
  framesPerSec: number;
  updatedAt: number;
}

const DEFAULT_SIGNAL: ReactiveLightsSignal = {
  active: false,
  liveFrames: false,
  bass: 0,
  mid: 0,
  energy: 0,
  beat: 0,
  mood: 'romantic',
  framesPerSec: 0,
  updatedAt: 0,
};

let currentSignal: ReactiveLightsSignal = { ...DEFAULT_SIGNAL };
const signalListeners = new Set<(sig: ReactiveLightsSignal) => void>();

function publishSignal(next: ReactiveLightsSignal) {
  currentSignal = next;
  if (signalListeners.size === 0) return;
  for (const cb of signalListeners) {
    try {
      cb(next);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getReactiveLightsSignal(): ReactiveLightsSignal {
  return currentSignal;
}

export function subscribeReactiveLightsSignal(
  listener: (sig: ReactiveLightsSignal) => void,
): () => void {
  signalListeners.add(listener);
  listener(currentSignal);
  return () => {
    signalListeners.delete(listener);
  };
}

interface ReactiveAuraLayerProps {
  mode: ReactiveLightsMode;
  intensityPct: number;
  appStyle: AppStyleId;
  track: Track;
  lyricsHint?: string;
  isPlaying: boolean;
  isVisible: boolean;
  adaptivePalette: ExtractedPalette;
  /** Optional album-art wrapper DOM ref to receive crisp beat-synced `--aura-art-scale` (zero re-renders). */
  artworkPopRef?: RefObject<HTMLDivElement | null>;
}

/**
 * Bold, GPU-accelerated live beat & mood reactive aura placed above the base dark backdrop
 * and strictly below album art, lyrics, and controls (`mix-blend-screen`, `pointer-events-none`).
 * - Returns `null` immediately when `mode === 'off'` (and ensures native visualizer is disabled).
 * - Uses dynamic 2.5-second auto-gain normalization so even softly mastered tracks react vividly.
 * - ZERO React re-renders per frame: writes directly to CSS custom properties inside rAF.
 */
export function ReactiveAuraLayer({
  mode,
  intensityPct,
  appStyle,
  track,
  lyricsHint,
  isPlaying,
  isVisible,
  adaptivePalette,
  artworkPopRef,
}: ReactiveAuraLayerProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const artColorsRef = useRef<ArtworkColors | null>(null);
  const metaMoodRef = useRef<LightingMood>('romantic');
  const propsRef = useRef({ mode, intensityPct, isPlaying, isVisible, adaptivePalette, artworkPopRef });
  propsRef.current = { mode, intensityPct, isPlaying, isVisible, adaptivePalette, artworkPopRef };

  // Ensure native visualizer is strictly disabled whenever mode === 'off'
  useEffect(() => {
    if (mode !== 'off') return;
    if (artworkPopRef?.current) {
      artworkPopRef.current.style.setProperty('--aura-art-scale', '1');
    }
    publishSignal({ ...DEFAULT_SIGNAL, active: false, updatedAt: Date.now() });
    if (Capacitor.isNativePlatform()) {
      NativeAudio.setVisualizerActive({ active: false }).catch(() => {});
    }
  }, [mode, artworkPopRef]);

  // Extract 24x24 artwork colors & metadata mood bias per track
  useEffect(() => {
    if (mode === 'off') return;
    let cancelled = false;
    metaMoodRef.current = detectMetadataMood(track, lyricsHint);

    extractArtworkMoodColors(
      track.id,
      track.artworkUrl || track.originalArtworkUrl,
      adaptivePalette,
    ).then((colors) => {
      if (!cancelled) artColorsRef.current = colors;
    });

    return () => {
      cancelled = true;
    };
  }, [mode, track.id, track.artworkUrl, track.originalArtworkUrl, lyricsHint, adaptivePalette]);

  // Native audio tap lifecycle + dynamic auto-gain + zero-rerender rAF smoothing loop
  useEffect(() => {
    if (mode === 'off' || !isVisible) {
      if (artworkPopRef?.current) {
        artworkPopRef.current.style.setProperty('--aura-art-scale', '1');
      }
      if (Capacitor.isNativePlatform()) {
        NativeAudio.setVisualizerActive({ active: false }).catch(() => {});
      }
      publishSignal({ ...DEFAULT_SIGNAL, active: false, updatedAt: Date.now() });
      return;
    }

    const isNative = Capacitor.isNativePlatform();
    const shouldStreamNative = isNative && isPlaying;
    let disposed = false;
    let listenerHandle: PluginListenerHandle | null = null;
    let rafId = 0;

    // Raw target values written by native audioVisualizerFrame (zero setState!)
    const target = {
      bass: 0,
      mid: 0,
      energy: 0,
      beat: 0,
      calmness: 0.55,
      lastFrameAt: 0,
      frameCountWindow: 0,
      fpsWindowStart: performance.now(),
      fps: 0,
    };

    // Rolling 2.5-second peak tracker for auto-gain normalization (low noise floor)
    const peak = {
      bass: 0.28,
      mid: 0.26,
      energy: 0.28,
    };

    // Fast-attack / slow-decay smoothed normalized values (0..1)
    const smooth = {
      bass: 0.12,
      mid: 0.12,
      energy: 0.14,
      beat: 0,
      calmness: 0.55,
      opacity: isPlaying ? 0.72 : 0.34,
    };

    // Crossfaded mood RGB colors (~2.5s transition)
    let curC1: RgbTuple = [94, 181, 255];
    let curC2: RgbTuple = [46, 214, 161];
    let curC3: RgbTuple = [110, 90, 246];
    let curBright = 0.78;
    let curPeriod = 4.8;
    let curBeatGain = 0.58;
    let initializedColors = false;

    let lastTs = performance.now();
    let lastSignalPushAt = 0;
    let activeMood: LightingMood = metaMoodRef.current;

    if (isNative) {
      NativeAudio.setVisualizerActive({ active: shouldStreamNative }).catch(() => {});
      if (shouldStreamNative) {
        NativeAudio.addListener('audioVisualizerFrame', (frame: AudioVisualizerFrameEvent) => {
          const now = performance.now();
          target.bass = Number.isFinite(frame.bass) ? frame.bass : 0;
          target.mid = Number.isFinite(frame.mid) ? frame.mid : 0;
          target.energy = Number.isFinite(frame.energy) ? frame.energy : 0;
          target.beat = Number.isFinite(frame.beat) ? frame.beat : 0;
          target.calmness = Number.isFinite(frame.calmness) ? frame.calmness : 0.55;
          target.lastFrameAt = now;
          target.frameCountWindow += 1;
          if (now - target.fpsWindowStart >= 1000) {
            target.fps = Math.round(
              (target.frameCountWindow * 1000) / Math.max(1, now - target.fpsWindowStart),
            );
            target.frameCountWindow = 0;
            target.fpsWindowStart = now;
          }
        })
          .then((h) => {
            if (disposed) {
              h.remove().catch(() => {});
            } else {
              listenerHandle = h;
            }
          })
          .catch(() => {});
      }
    }

    const tick = (now: number) => {
      if (disposed) return;
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const {
        mode: curMode,
        intensityPct: curPct,
        isPlaying: playing,
        adaptivePalette: pal,
        artworkPopRef: popRef,
      } = propsRef.current;
      const el = rootRef.current;

      if (el && curMode !== 'off') {
        const hasLiveSignal = playing && now - target.lastFrameAt < 500;

        // Rolling 2.5s auto-gain peak decay (time constant ~2.5s, low floor = 0.09)
        const peakDecay = Math.exp(-dt / 2.5);
        const normWithAutoGain = (
          rawVal: number,
          key: 'bass' | 'mid' | 'energy',
          floor: number,
        ): number => {
          const decayed = Math.max(floor, peak[key] * peakDecay);
          peak[key] = rawVal > decayed ? rawVal : decayed;
          if (rawVal <= 0.015) return 0;
          return Math.max(0, Math.min(1, rawVal / peak[key]));
        };

        // Gentle mood-breathing fallback outside native ExoPlayer or while waiting for frames
        const breathPhase = (now / 1000) * ((Math.PI * 2) / Math.max(2.8, curPeriod));
        const breathWave = 0.5 + 0.5 * Math.sin(breathPhase);
        const counterWave = 0.5 + 0.5 * Math.sin(breathPhase * 0.72 + 1.3);
        const pulseWave = Math.pow(breathWave, 4);

        const desiredBass = !playing
          ? 0.08
          : hasLiveSignal
            ? normWithAutoGain(target.bass, 'bass', 0.09)
            : 0.28 + breathWave * 0.44;
        const desiredMid = !playing
          ? 0.08
          : hasLiveSignal
            ? normWithAutoGain(target.mid, 'mid', 0.08)
            : 0.26 + counterWave * 0.46;
        const desiredEnergy = !playing
          ? 0.1
          : hasLiveSignal
            ? normWithAutoGain(target.energy, 'energy', 0.1)
            : 0.30 + breathWave * 0.35;
        const desiredBeat = !playing
          ? 0
          : hasLiveSignal
            ? Math.max(0, Math.min(1, target.beat * 1.25))
            : activeMood === 'hype'
              ? pulseWave * 0.65
              : activeMood === 'romantic'
                ? pulseWave * 0.28
                : counterWave * 0.14;
        const desiredCalm = hasLiveSignal
          ? target.calmness
          : metaMoodRef.current === 'sad'
            ? 0.82
            : metaMoodRef.current === 'hype'
              ? 0.2
              : 0.52;

        // Fast-attack / slow-decay asymmetric smoothing
        const interp = (cur: number, dst: number, attackTau: number, decayTau: number) => {
          const tau = dst > cur ? attackTau : decayTau;
          const alpha = 1 - Math.exp(-dt / tau);
          return cur + (dst - cur) * alpha;
        };

        smooth.bass = interp(smooth.bass, desiredBass, 0.04, 0.22);
        smooth.mid = interp(smooth.mid, desiredMid, 0.06, 0.28);
        smooth.energy = interp(smooth.energy, desiredEnergy, 0.08, 0.34);
        smooth.beat = interp(smooth.beat, desiredBeat, 0.025, 0.18);
        smooth.calmness = interp(smooth.calmness, desiredCalm, 1.0, 1.0);

        // User brightness/intensity multiplier (50%..200%, default 140%)
        const userGain = Math.max(0.5, Math.min(2.0, curPct / 100));
        // Subtle is clearly noticeable; Vibrant is bold & dramatic
        const modeBase = curMode === 'subtle' ? 0.62 : 1.05;
        const effectiveGain = modeBase * userGain;

        const targetOpacity = playing
          ? Math.min(1, curBright * effectiveGain * 0.72)
          : Math.min(0.45, curBright * effectiveGain * 0.26);
        smooth.opacity = interp(smooth.opacity, targetOpacity, 0.25, 0.45);

        // Classify mood & smoothly crossfade colors over ~2.5s
        activeMood = classifyLiveMood(
          metaMoodRef.current,
          smooth.calmness,
          smooth.energy,
          smooth.beat,
          hasLiveSignal,
        );

        const art = artColorsRef.current || {
          primary: pal.primaryRgb.split(',').map(Number) as RgbTuple,
          secondary: pal.secondaryRgb.split(',').map(Number) as RgbTuple,
          shadow: pal.tertiaryRgb.split(',').map(Number) as RgbTuple,
        };
        const targetPalette = buildMoodPalette(activeMood, art);

        if (!initializedColors) {
          curC1 = targetPalette.c1;
          curC2 = targetPalette.c2;
          curC3 = targetPalette.c3;
          curBright = targetPalette.baseBrightness;
          curPeriod = targetPalette.breathPeriodSec;
          curBeatGain = targetPalette.beatGain;
          initializedColors = true;
        } else {
          const colorAlpha = 1 - Math.exp(-dt / 0.9);
          curC1 = mixRgb(curC1, targetPalette.c1, colorAlpha);
          curC2 = mixRgb(curC2, targetPalette.c2, colorAlpha);
          curC3 = mixRgb(curC3, targetPalette.c3, colorAlpha);
          curBright += (targetPalette.baseBrightness - curBright) * colorAlpha;
          curPeriod += (targetPalette.breathPeriodSec - curPeriod) * colorAlpha;
          curBeatGain += (targetPalette.beatGain - curBeatGain) * colorAlpha;
        }

        const beatWeighted = Math.min(1, smooth.beat * curBeatGain);
        const bassWeighted = Math.min(1, smooth.bass * (0.55 + 0.45 * curBeatGain));
        const auraScale =
          1 + bassWeighted * 0.18 * Math.min(1.4, userGain) + beatWeighted * 0.16 * Math.min(1.4, userGain);

        const rawRim =
          activeMood === 'sad'
            ? 0.34 + smooth.mid * 0.30 + smooth.bass * 0.16
            : activeMood === 'romantic'
              ? 0.30 + bassWeighted * 0.32 + beatWeighted * 0.28
              : 0.26 + bassWeighted * 0.38 + beatWeighted * 0.56;
        const rimAlpha = Math.max(0.08, Math.min(0.95, rawRim * effectiveGain * (playing ? 0.72 : 0.32)));

        const beamAlpha = Math.max(
          0.08,
          Math.min(
            0.92,
            (0.24 + bassWeighted * 0.38 + beatWeighted * 0.46) *
              effectiveGain *
              (playing ? 0.65 : 0.22),
          ),
        );

        // Crisp beat-synced album-art scale pop (1.00 -> 1.04) in Vibrant mode
        const artScale =
          playing && curMode === 'vibrant'
            ? 1 + Math.min(0.04, (beatWeighted * 0.032 + bassWeighted * 0.014) * Math.min(1.3, userGain))
            : playing && curMode === 'subtle'
              ? 1 + Math.min(0.018, beatWeighted * 0.016)
              : 1;

        el.style.setProperty('--aura-bass', smooth.bass.toFixed(3));
        el.style.setProperty('--aura-mid', smooth.mid.toFixed(3));
        el.style.setProperty('--aura-beat', beatWeighted.toFixed(3));
        el.style.setProperty('--aura-energy', smooth.energy.toFixed(3));
        el.style.setProperty('--aura-scale', auraScale.toFixed(4));
        el.style.setProperty('--aura-opacity', smooth.opacity.toFixed(3));
        el.style.setProperty('--aura-rim-opacity', rimAlpha.toFixed(3));
        el.style.setProperty('--aura-beam-opacity', beamAlpha.toFixed(3));
        el.style.setProperty('--aura-c1', rgbToCss(curC1));
        el.style.setProperty('--aura-c2', rgbToCss(curC2));
        el.style.setProperty('--aura-c3', rgbToCss(curC3));

        if (popRef?.current) {
          popRef.current.style.setProperty('--aura-art-scale', artScale.toFixed(4));
        }

        // Throttled live diagnostics readout (~4 Hz only when Settings subscribed)
        if (now - lastSignalPushAt > 250) {
          lastSignalPushAt = now;
          publishSignal({
            active: true,
            liveFrames: hasLiveSignal,
            bass: smooth.bass,
            mid: smooth.mid,
            energy: smooth.energy,
            beat: beatWeighted,
            mood: activeMood,
            framesPerSec: hasLiveSignal ? target.fps : 0,
            updatedAt: Date.now(),
          });
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      listenerHandle?.remove().catch(() => {});
      if (artworkPopRef?.current) {
        artworkPopRef.current.style.setProperty('--aura-art-scale', '1');
      }
      if (isNative) {
        NativeAudio.setVisualizerActive({ active: false }).catch(() => {});
      }
      publishSignal({ ...DEFAULT_SIGNAL, active: false, updatedAt: Date.now() });
    };
  }, [mode, isVisible, isPlaying, artworkPopRef]);

  if (mode === 'off') return null;

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden z-[1]"
      style={{
        mixBlendMode: 'screen',
        ['--aura-bass' as string]: '0.2',
        ['--aura-mid' as string]: '0.2',
        ['--aura-beat' as string]: '0',
        ['--aura-energy' as string]: '0.2',
        ['--aura-scale' as string]: '1',
        ['--aura-opacity' as string]: '0.68',
        ['--aura-rim-opacity' as string]: '0.45',
        ['--aura-beam-opacity' as string]: '0.42',
        ['--aura-c1' as string]: adaptivePalette.primaryRgb,
        ['--aura-c2' as string]: adaptivePalette.secondaryRgb,
        ['--aura-c3' as string]: adaptivePalette.tertiaryRgb,
      }}
    >
      {/* Dual Corner Light Beams (vividly widen & brighten on bass/beat across all styles) */}
      <div
        className="absolute -top-[18%] -left-[22%] w-[90vmax] h-[90vmax] rounded-full will-change-transform"
        style={{
          opacity: 'var(--aura-beam-opacity)',
          transform:
            'scale(calc(0.96 + var(--aura-bass) * 0.22 + var(--aura-beat) * 0.16)) translateZ(0)',
          background:
            'radial-gradient(circle at 28% 28%, rgba(var(--aura-c1), 0.92) 0%, rgba(var(--aura-c1), 0.34) 36%, transparent 66%)',
        }}
      />
      <div
        className="absolute -bottom-[20%] -right-[24%] w-[92vmax] h-[92vmax] rounded-full will-change-transform"
        style={{
          opacity: 'var(--aura-beam-opacity)',
          transform:
            'scale(calc(0.96 + var(--aura-mid) * 0.20 + var(--aura-beat) * 0.20)) translateZ(0)',
          background:
            'radial-gradient(circle at 72% 72%, rgba(var(--aura-c2), 0.90) 0%, rgba(var(--aura-c3), 0.36) 38%, transparent 68%)',
        }}
      />

      {appStyle === 'spotify' ? (
        <>
          {/* Atmospheric top wash */}
          <div
            className="absolute inset-x-0 top-0 h-[68%] will-change-transform"
            style={{
              opacity: 'var(--aura-opacity)',
              transform: 'scale(calc(1 + var(--aura-bass) * 0.12)) translateZ(0)',
              transformOrigin: '50% 0%',
              background:
                'radial-gradient(125% 90% at 50% 0%, rgba(var(--aura-c1), 0.88) 0%, rgba(var(--aura-c2), 0.40) 46%, transparent 80%)',
            }}
          />
          {/* Strong album cover radial spotlight */}
          <div
            className="absolute left-1/2 top-[34%] -translate-x-1/2 -translate-y-1/2 w-[108vw] max-w-[490px] aspect-square rounded-full will-change-transform"
            style={{
              opacity: 'calc(var(--aura-opacity) * (0.72 + var(--aura-bass) * 0.38))',
              transform: 'scale(var(--aura-scale)) translateZ(0)',
              background:
                'radial-gradient(circle, rgba(var(--aura-c2), 0.82) 0%, rgba(var(--aura-c1), 0.38) 42%, transparent 70%)',
            }}
          />
        </>
      ) : appStyle === 'vinyl_studio' ? (
        <>
          {/* Warm pulsing backlight halo positioned directly behind the spinning disc */}
          <div
            className="absolute left-[54%] top-[36%] -translate-x-1/2 -translate-y-1/2 w-[112vw] max-w-[520px] aspect-square rounded-full will-change-transform"
            style={{
              opacity: 'calc(var(--aura-opacity) * (0.78 + var(--aura-bass) * 0.35))',
              transform: 'scale(var(--aura-scale)) translateZ(0)',
              background:
                'radial-gradient(circle, rgba(var(--aura-c1), 0.90) 0%, rgba(var(--aura-c2), 0.52) 38%, rgba(var(--aura-c3), 0.18) 62%, transparent 75%)',
            }}
          />
        </>
      ) : (
        <>
          {/* Auralis Special & YouTube Music: vivid multi-orb spotlight behind album cover */}
          <div
            className="absolute left-1/2 top-[34%] -translate-x-1/2 -translate-y-1/2 w-[118vw] max-w-[560px] aspect-square rounded-full will-change-transform"
            style={{
              opacity: 'calc(var(--aura-opacity) * (0.82 + var(--aura-bass) * 0.34))',
              transform: 'scale(var(--aura-scale)) translateZ(0)',
              background:
                'radial-gradient(circle, rgba(var(--aura-c1), 0.92) 0%, rgba(var(--aura-c2), 0.36) 44%, transparent 70%)',
            }}
          />
          <div
            className="absolute left-[22%] top-[24%] -translate-x-1/2 -translate-y-1/2 w-[74vw] max-w-[360px] aspect-square rounded-full will-change-transform"
            style={{
              opacity: 'calc(var(--aura-opacity) * (0.58 + var(--aura-mid) * 0.42))',
              transform: 'scale(calc(1 + var(--aura-mid) * 0.18)) translateZ(0)',
              background:
                'radial-gradient(circle, rgba(var(--aura-c2), 0.80) 0%, rgba(var(--aura-c2), 0.22) 45%, transparent 72%)',
            }}
          />
          <div
            className="absolute right-[-10%] bottom-[16%] w-[70vw] max-w-[360px] aspect-square rounded-full will-change-transform"
            style={{
              opacity: 'calc(var(--aura-opacity) * (0.56 + var(--aura-energy) * 0.40))',
              transform: 'scale(calc(1 + var(--aura-beat) * 0.22)) translateZ(0)',
              background:
                'radial-gradient(circle, rgba(var(--aura-c3), 0.82) 0%, rgba(var(--aura-c3), 0.20) 48%, transparent 72%)',
            }}
          />
        </>
      )}

      {/* Full-Screen Vivid 4-Edge Perimeter Rim Glow (GPU opacity only) */}
      <div
        className="absolute inset-0"
        style={{
          opacity: 'var(--aura-rim-opacity)',
          boxShadow:
            'inset 0 0 0 2px rgba(var(--aura-c1), 0.72), inset 0 0 42px rgba(var(--aura-c1), 0.82), inset 0 0 110px rgba(var(--aura-c2), 0.56), inset 0 0 165px rgba(var(--aura-c3), 0.34)',
        }}
      />
    </div>
  );
}
