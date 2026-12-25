import { useEffect, useRef } from 'react';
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

interface ReactiveAuraLayerProps {
  mode: ReactiveLightsMode;
  appStyle: AppStyleId;
  track: Track;
  lyricsHint?: string;
  isPlaying: boolean;
  isVisible: boolean;
  adaptivePalette: ExtractedPalette;
}

/**
 * GPU-accelerated live beat & mood reactive aura placed strictly behind Now Playing controls.
 * - Returns `null` immediately when `mode === 'off'` (and ensures native visualizer is disabled).
 * - ZERO React re-renders per frame: writes directly to CSS custom properties on `rootRef` inside rAF.
 * - Uses GPU-composited `transform` & `opacity` only (zero per-frame backdrop-filter churn).
 */
export function ReactiveAuraLayer({
  mode,
  appStyle,
  track,
  lyricsHint,
  isPlaying,
  isVisible,
  adaptivePalette,
}: ReactiveAuraLayerProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const artColorsRef = useRef<ArtworkColors | null>(null);
  const metaMoodRef = useRef<LightingMood>('romantic');
  const propsRef = useRef({ mode, isPlaying, isVisible, adaptivePalette });
  propsRef.current = { mode, isPlaying, isVisible, adaptivePalette };

  // Keep native visualizer strictly disabled whenever mode === 'off'
  useEffect(() => {
    if (mode !== 'off') return;
    if (Capacitor.isNativePlatform()) {
      NativeAudio.setVisualizerActive({ active: false }).catch(() => {});
    }
  }, [mode]);

  // Extract 24x24 artwork colors & metadata mood bias per track
  useEffect(() => {
    if (mode === 'off') return;
    let cancelled = false;
    metaMoodRef.current = detectMetadataMood(track, lyricsHint);

    extractArtworkMoodColors(track.id, track.artworkUrl || track.originalArtworkUrl, adaptivePalette).then(
      (colors) => {
        if (!cancelled) artColorsRef.current = colors;
      },
    );

    return () => {
      cancelled = true;
    };
  }, [mode, track.id, track.artworkUrl, track.originalArtworkUrl, lyricsHint, adaptivePalette]);

  // Native audio tap lifecycle + zero-rerender rAF smoothing loop
  useEffect(() => {
    if (mode === 'off' || !isVisible) {
      if (Capacitor.isNativePlatform()) {
        NativeAudio.setVisualizerActive({ active: false }).catch(() => {});
      }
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
      calmness: 0.6,
      lastFrameAt: 0,
    };

    // Fast-attack / slow-decay smoothed values
    const smooth = {
      bass: 0,
      mid: 0,
      energy: 0,
      beat: 0,
      calmness: 0.6,
      opacity: isPlaying ? 0.6 : 0.25,
    };

    // Crossfaded mood RGB colors (~2.5s transition)
    let curC1: RgbTuple = [94, 181, 255];
    let curC2: RgbTuple = [46, 214, 161];
    let curC3: RgbTuple = [59, 109, 246];
    let curBright = 0.55;
    let curPeriod = 5.4;
    let curBeatGain = 0.42;
    let initializedColors = false;

    let lastTs = performance.now();
    let activeMood: LightingMood = metaMoodRef.current;

    if (isNative) {
      NativeAudio.setVisualizerActive({ active: shouldStreamNative }).catch(() => {});
      if (shouldStreamNative) {
        NativeAudio.addListener('audioVisualizerFrame', (frame: AudioVisualizerFrameEvent) => {
          target.bass = Number.isFinite(frame.bass) ? frame.bass : 0;
          target.mid = Number.isFinite(frame.mid) ? frame.mid : 0;
          target.energy = Number.isFinite(frame.energy) ? frame.energy : 0;
          target.beat = Number.isFinite(frame.beat) ? frame.beat : 0;
          target.calmness = Number.isFinite(frame.calmness) ? frame.calmness : 0.6;
          target.lastFrameAt = performance.now();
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

      const { mode: curMode, isPlaying: playing, adaptivePalette: pal } = propsRef.current;
      const el = rootRef.current;
      if (el && curMode !== 'off') {
        const hasLiveSignal = playing && now - target.lastFrameAt < 450;

        // Gentle mood-breathing fallback outside native ExoPlayer or between buffers
        const breathPhase = (now / 1000) * ((Math.PI * 2) / Math.max(3, curPeriod));
        const breathWave = 0.5 + 0.5 * Math.sin(breathPhase);
        const subtleWave = 0.5 + 0.5 * Math.sin(breathPhase * 0.68 + 1.1);

        const desiredBass = !playing
          ? 0.03
          : hasLiveSignal
            ? target.bass
            : 0.14 + breathWave * 0.16;
        const desiredMid = !playing
          ? 0.03
          : hasLiveSignal
            ? target.mid
            : 0.12 + subtleWave * 0.18;
        const desiredEnergy = !playing
          ? 0.04
          : hasLiveSignal
            ? target.energy
            : 0.16 + breathWave * 0.12;
        const desiredBeat = !playing
          ? 0
          : hasLiveSignal
            ? target.beat
            : activeMood === 'hype'
              ? Math.pow(breathWave, 6) * 0.25
              : 0;
        const desiredCalm = hasLiveSignal
          ? target.calmness
          : metaMoodRef.current === 'sad'
            ? 0.82
            : metaMoodRef.current === 'hype'
              ? 0.22
              : 0.54;

        // Fast-attack / slow-decay asymmetric smoothing
        const interp = (cur: number, dst: number, attackTau: number, decayTau: number) => {
          const tau = dst > cur ? attackTau : decayTau;
          const alpha = 1 - Math.exp(-dt / tau);
          return cur + (dst - cur) * alpha;
        };

        smooth.bass = interp(smooth.bass, desiredBass, 0.055, 0.28);
        smooth.mid = interp(smooth.mid, desiredMid, 0.075, 0.34);
        smooth.energy = interp(smooth.energy, desiredEnergy, 0.1, 0.42);
        smooth.beat = interp(smooth.beat, desiredBeat, 0.03, 0.22);
        smooth.calmness = interp(smooth.calmness, desiredCalm, 1.2, 1.2);

        const intensityMul = curMode === 'subtle' ? 0.52 : 1.0;
        const targetOpacity = playing ? curBright * intensityMul : curBright * 0.28 * intensityMul;
        smooth.opacity = interp(smooth.opacity, targetOpacity, 0.35, 0.55);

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
          // ~2.5s organic crossfade (time constant ~0.95s reaches ~93% in 2.5s)
          const colorAlpha = 1 - Math.exp(-dt / 0.95);
          curC1 = mixRgb(curC1, targetPalette.c1, colorAlpha);
          curC2 = mixRgb(curC2, targetPalette.c2, colorAlpha);
          curC3 = mixRgb(curC3, targetPalette.c3, colorAlpha);
          curBright += (targetPalette.baseBrightness - curBright) * colorAlpha;
          curPeriod += (targetPalette.breathPeriodSec - curPeriod) * colorAlpha;
          curBeatGain += (targetPalette.beatGain - curBeatGain) * colorAlpha;
        }

        const beatWeighted = smooth.beat * curBeatGain;
        const bassWeighted = smooth.bass * (0.4 + 0.6 * curBeatGain);
        const auraScale = 1 + bassWeighted * 0.14 * intensityMul + beatWeighted * 0.12 * intensityMul;
        const rimAlpha = Math.max(
          0,
          Math.min(
            0.78,
            (activeMood === 'sad'
              ? 0.08 + smooth.mid * 0.12
              : 0.1 + bassWeighted * 0.34 + beatWeighted * 0.44) * intensityMul,
          ),
        );

        el.style.setProperty('--aura-bass', smooth.bass.toFixed(3));
        el.style.setProperty('--aura-mid', smooth.mid.toFixed(3));
        el.style.setProperty('--aura-beat', beatWeighted.toFixed(3));
        el.style.setProperty('--aura-energy', smooth.energy.toFixed(3));
        el.style.setProperty('--aura-scale', auraScale.toFixed(4));
        el.style.setProperty('--aura-opacity', smooth.opacity.toFixed(3));
        el.style.setProperty('--aura-rim-opacity', rimAlpha.toFixed(3));
        el.style.setProperty('--aura-c1', rgbToCss(curC1));
        el.style.setProperty('--aura-c2', rgbToCss(curC2));
        el.style.setProperty('--aura-c3', rgbToCss(curC3));
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      listenerHandle?.remove().catch(() => {});
      if (isNative) {
        NativeAudio.setVisualizerActive({ active: false }).catch(() => {});
      }
    };
  }, [mode, isVisible, isPlaying]);

  if (mode === 'off') return null;

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden z-0"
      style={{
        ['--aura-bass' as string]: '0',
        ['--aura-mid' as string]: '0',
        ['--aura-beat' as string]: '0',
        ['--aura-energy' as string]: '0',
        ['--aura-scale' as string]: '1',
        ['--aura-opacity' as string]: '0.35',
        ['--aura-rim-opacity' as string]: '0.1',
        ['--aura-c1' as string]: adaptivePalette.primaryRgb,
        ['--aura-c2' as string]: adaptivePalette.secondaryRgb,
        ['--aura-c3' as string]: adaptivePalette.tertiaryRgb,
      }}
    >
      {appStyle === 'spotify' ? (
        <>
          {/* Clean atmospheric top wash */}
          <div
            className="absolute inset-x-0 top-0 h-[62%] will-change-transform"
            style={{
              opacity: 'var(--aura-opacity)',
              transform: 'scale(calc(1 + var(--aura-bass) * 0.08)) translateZ(0)',
              transformOrigin: '50% 0%',
              background:
                'radial-gradient(120% 85% at 50% 0%, rgba(var(--aura-c1), 0.72) 0%, rgba(var(--aura-c2), 0.25) 48%, transparent 82%)',
            }}
          />
          {/* Focused artwork halo */}
          <div
            className="absolute left-1/2 top-[34%] -translate-x-1/2 -translate-y-1/2 w-[92vw] max-w-[430px] aspect-square rounded-full will-change-transform"
            style={{
              opacity: 'calc(var(--aura-opacity) * (0.65 + var(--aura-mid) * 0.55))',
              transform: 'scale(var(--aura-scale)) translateZ(0)',
              background:
                'radial-gradient(circle, rgba(var(--aura-c2), 0.56) 0%, rgba(var(--aura-c1), 0.18) 48%, transparent 72%)',
            }}
          />
        </>
      ) : appStyle === 'vinyl_studio' ? (
        <>
          {/* Warm pulsing backlight halo positioned directly behind the spinning vinyl sleeve & disc */}
          <div
            className="absolute left-[54%] top-[36%] -translate-x-1/2 -translate-y-1/2 w-[96vw] max-w-[460px] aspect-square rounded-full will-change-transform"
            style={{
              opacity: 'calc(var(--aura-opacity) * (0.72 + var(--aura-bass) * 0.45))',
              transform: 'scale(var(--aura-scale)) translateZ(0)',
              background:
                'radial-gradient(circle, rgba(var(--aura-c1), 0.68) 0%, rgba(var(--aura-c2), 0.34) 40%, rgba(var(--aura-c3), 0.08) 65%, transparent 76%)',
            }}
          />
          <div
            className="absolute inset-0"
            style={{
              opacity: 'calc(var(--aura-rim-opacity) * 0.55)',
              boxShadow: 'inset 0 0 64px rgba(var(--aura-c2), 0.35)',
            }}
          />
        </>
      ) : (
        <>
          {/* Auralis Special & YouTube Music: layered organic radial glow orbs behind artwork */}
          <div
            className="absolute left-1/2 top-[34%] -translate-x-1/2 -translate-y-1/2 w-[108vw] max-w-[520px] aspect-square rounded-full will-change-transform"
            style={{
              opacity: 'calc(var(--aura-opacity) * (0.72 + var(--aura-bass) * 0.42))',
              transform: 'scale(var(--aura-scale)) translateZ(0)',
              background:
                'radial-gradient(circle, rgba(var(--aura-c1), 0.66) 0%, rgba(var(--aura-c1), 0.16) 46%, transparent 72%)',
            }}
          />
          <div
            className="absolute -left-[22%] top-[10%] w-[78vmax] h-[78vmax] rounded-full will-change-transform"
            style={{
              opacity: 'calc(var(--aura-opacity) * (0.48 + var(--aura-mid) * 0.42))',
              transform: 'scale(calc(1 + var(--aura-mid) * 0.12)) translateZ(0)',
              background:
                'radial-gradient(circle, rgba(var(--aura-c2), 0.52) 0%, rgba(var(--aura-c2), 0.10) 44%, transparent 70%)',
            }}
          />
          <div
            className="absolute -right-[24%] bottom-[8%] w-[72vmax] h-[72vmax] rounded-full will-change-transform"
            style={{
              opacity: 'calc(var(--aura-opacity) * (0.44 + var(--aura-energy) * 0.4))',
              transform: 'scale(calc(1 + var(--aura-beat) * 0.14)) translateZ(0)',
              background:
                'radial-gradient(circle, rgba(var(--aura-c3), 0.54) 0%, rgba(var(--aura-c3), 0.08) 46%, transparent 72%)',
            }}
          />
          {/* Refined screen-edge beat rim glow (GPU opacity only) */}
          <div
            className="absolute inset-0"
            style={{
              opacity: 'var(--aura-rim-opacity)',
              boxShadow:
                'inset 0 0 0 1px rgba(var(--aura-c1), 0.42), inset 0 0 54px rgba(var(--aura-c1), 0.48), inset 0 0 96px rgba(var(--aura-c2), 0.24)',
            }}
          />
        </>
      )}
    </div>
  );
}
