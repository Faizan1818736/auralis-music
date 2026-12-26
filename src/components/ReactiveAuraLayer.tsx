import { useEffect, useRef, type RefObject } from 'react';
import type { AppStyleId, ExtractedPalette, ReactiveLightsMode, Track } from '../types/music';
import {
  acquireVisualizer,
  releaseVisualizer,
  subscribeReactiveLightsSignal,
  visualizerBridge,
  type ReactiveLightsSignal,
} from '../services/visualizerBridge';
import {
  buildMoodPalette,
  classifyLiveMood,
  detectMetadataMood,
  extractArtworkMoodColors,
  extractVibrantGlowColor,
  mixRgb,
  parseRgbString,
  rgbToCss,
  type ArtworkColors,
  type LightingMood,
  type RgbTuple,
} from '../utils/moodLighting';

export { subscribeReactiveLightsSignal, type ReactiveLightsSignal };

interface ReactiveAuraLayerProps {
  mode: ReactiveLightsMode;
  intensityPct: number;
  appStyle: AppStyleId;
  track: Track;
  lyricsHint?: string;
  isPlaying: boolean;
  isVisible: boolean;
  adaptivePalette: ExtractedPalette;
  showBackdropAura?: boolean;
  artworkPopRef?: RefObject<HTMLDivElement | null>;
  innerGlowRef?: RefObject<HTMLDivElement | null>;
  outerGlowRef?: RefObject<HTMLDivElement | null>;
  vinylSpinRef?: RefObject<HTMLDivElement | null>;
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

/**
 * Single GPU-composited beat-reactive animation loop (zero React re-renders per frame).
 * Drives:
 *  - Optional backdrop ambient halo (when `showBackdropAura` is true)
 *  - Album art pulse wrapper (`perspective(800px) translate3d(0,0,env*6px) rotate(tilt) scale(...)`)
 *  - Two static glow layers behind artwork (`opacity` 0.35–0.90 + `scale` only, never box-shadow/blur)
 *  - Vinyl disc beat speed kick via Web Animations `updatePlaybackRate()` (never edits animation-duration)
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
  showBackdropAura = true,
  artworkPopRef,
  innerGlowRef,
  outerGlowRef,
  vinylSpinRef,
}: ReactiveAuraLayerProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const artColorsRef = useRef<ArtworkColors | null>(null);
  const glowRgbRef = useRef<RgbTuple>(parseRgbString(adaptivePalette.primaryRgb, [94, 181, 255]));
  const metaMoodRef = useRef<LightingMood>('romantic');
  const wakeRef = useRef<(() => void) | null>(null);
  const propsRef = useRef({
    mode,
    intensityPct,
    isPlaying,
    isVisible,
    adaptivePalette,
    showBackdropAura,
    artworkPopRef,
    innerGlowRef,
    outerGlowRef,
    vinylSpinRef,
  });
  propsRef.current = {
    mode,
    intensityPct,
    isPlaying,
    isVisible,
    adaptivePalette,
    showBackdropAura,
    artworkPopRef,
    innerGlowRef,
    outerGlowRef,
    vinylSpinRef,
  };

  useEffect(() => {
    wakeRef.current?.();
  }, [isPlaying, intensityPct, mode, showBackdropAura]);

  // Extract track mood colors + 32x32 lifted vivid glow color (ignoring late results)
  useEffect(() => {
    if (mode === 'off') return;
    let cancelled = false;
    metaMoodRef.current = detectMetadataMood(track, lyricsHint);

    const artUrl = track.artworkUrl || track.originalArtworkUrl;
    const fallbackAccent = parseRgbString(adaptivePalette.primaryRgb, [94, 181, 255]);

    extractArtworkMoodColors(track.id, artUrl, adaptivePalette).then((colors) => {
      if (!cancelled) {
        artColorsRef.current = colors;
        wakeRef.current?.();
      }
    });

    extractVibrantGlowColor(track.id, artUrl, fallbackAccent).then((rgb) => {
      if (!cancelled) {
        glowRgbRef.current = rgb;
        const css = rgbToCss(rgb);
        const inner = propsRef.current.innerGlowRef?.current;
        const outer = propsRef.current.outerGlowRef?.current;
        if (inner) {
          inner.style.background = `radial-gradient(circle, rgba(${css}, 0.62) 0%, rgba(${css}, 0.18) 58%, transparent 78%)`;
        }
        if (outer) {
          outer.style.background = `radial-gradient(circle, rgba(${css}, 0.42) 0%, rgba(${css}, 0.12) 48%, transparent 74%)`;
        }
        wakeRef.current?.();
      }
    });

    return () => {
      cancelled = true;
    };
  }, [mode, track.id, track.artworkUrl, track.originalArtworkUrl, lyricsHint, adaptivePalette]);

  useEffect(() => {
    const resetDom = () => {
      const pop = propsRef.current.artworkPopRef?.current;
      if (pop) {
        pop.style.transform = 'perspective(800px) translate3d(0, 0, 0px) rotate(0deg) scale(1)';
      }
      const inner = propsRef.current.innerGlowRef?.current;
      if (inner) {
        inner.style.opacity = '0';
        inner.style.transform = 'scale(1)';
      }
      const outer = propsRef.current.outerGlowRef?.current;
      if (outer) {
        outer.style.opacity = '0';
        outer.style.transform = 'scale(1)';
      }
      const vinyl = propsRef.current.vinylSpinRef?.current;
      if (vinyl && typeof vinyl.getAnimations === 'function') {
        for (const anim of vinyl.getAnimations()) {
          if (typeof anim.updatePlaybackRate === 'function') anim.updatePlaybackRate(1);
        }
      }
    };

    if (mode === 'off' || !isVisible) {
      resetDom();
      wakeRef.current = null;
      return;
    }

    acquireVisualizer();
    let disposed = false;
    let rafId = 0;

    let curC1: RgbTuple = [94, 181, 255];
    let curC2: RgbTuple = [46, 214, 161];
    let curBright = 0.72;
    let curBeatGain = 0.58;
    let curAuraOpacity = propsRef.current.isPlaying ? 0.38 : 0.14;
    let initializedColors = false;

    // Beat-reactive album motion state (zero allocations, frame-rate independent)
    let env = 0;
    let slowEnergy = 0;
    let smoothTilt = 0;
    let vinylKickArmed = true;
    let vinylRate = 1;
    let lastAppliedVinylRate = 1;
    let glowOpacityInner = 0;
    let glowOpacityOuter = 0;
    let settledFrames = 0;
    let lastTs = performance.now();

    const startLoop = () => {
      if (disposed || document.hidden || rafId !== 0) return;
      settledFrames = 0;
      lastTs = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };
    wakeRef.current = startLoop;

    const handleVisibility = () => {
      if (!document.hidden) startLoop();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const tick = (now: number) => {
      rafId = 0;
      if (disposed || document.hidden) return;

      const dtMs = Math.min(50, Math.max(1, now - lastTs));
      const dt = dtMs / 1000;
      lastTs = now;

      const {
        mode: curMode,
        intensityPct: curPct,
        isPlaying: playing,
        adaptivePalette: pal,
        showBackdropAura: showAura,
        artworkPopRef: popRef,
        innerGlowRef: innerRef,
        outerGlowRef: outerRef,
        vinylSpinRef: vRef,
      } = propsRef.current;

      if (curMode === 'off') return;

      const snap = visualizerBridge.step(now, playing, metaMoodRef.current);
      const beat = playing ? clamp01(snap.beat) : 0;
      const bass = playing ? clamp01(snap.bass) : 0;
      const mid = playing ? clamp01(snap.mid) : 0;
      const energy = playing ? clamp01(snap.energy) : 0;

      const activeMood = classifyLiveMood(
        metaMoodRef.current,
        snap.calmness,
        snap.energy,
        snap.beat,
        snap.liveFrames,
      );
      visualizerBridge.setMood(activeMood);

      // Instant attack, frame-rate independent decay
      env = Math.max(beat, env * Math.pow(0.86, dtMs / 16.67));
      if (!playing && env < 0.004) env = 0;

      // Energy smoothed over ~1.5 s
      slowEnergy += (energy - slowEnergy) * (1 - Math.exp(-dtMs / 1500));
      if (!playing && slowEnergy < 0.004) slowEnergy = 0;

      // Tilt smoothed over ~80 ms, clamped ±1.5 deg
      const targetTilt = playing ? Math.max(-1.5, Math.min(1.5, (bass - mid) * 1.5)) : 0;
      smoothTilt += (targetTilt - smoothTilt) * (1 - Math.exp(-dtMs / 80));
      if (!playing && Math.abs(smoothTilt) < 0.008) smoothTilt = 0;

      const userGain = Math.max(0.5, Math.min(1.5, curPct / 140));
      const modeScale = curMode === 'subtle' ? 0.65 : 1.0;

      // Album pulse wrapper transform (NO CSS transition on this element!)
      const amp = (0.01 + 0.02 * slowEnergy) * modeScale * Math.min(1.25, userGain);
      const artScale = 1 + env * amp;
      const artZ = env * 6 * modeScale;
      const popEl = popRef?.current;
      if (popEl) {
        popEl.style.transform = `perspective(800px) translate3d(0, 0, ${artZ.toFixed(2)}px) rotate(${smoothTilt.toFixed(3)}deg) scale(${artScale.toFixed(4)})`;
      }

      // Two static glow layers behind artwork: opacity 0.35–0.90 while playing + scale (~35px outer travel)
      const glowDrive = clamp01(Math.max(env, bass * 0.7) * Math.min(1.2, userGain));
      const targetInnerOp = playing ? (0.35 + glowDrive * 0.55) * (curMode === 'subtle' ? 0.72 : 1.0) : 0;
      const targetOuterOp = playing ? (0.35 + glowDrive * 0.45) * (curMode === 'subtle' ? 0.65 : 0.92) : 0;
      const glowTau = playing ? 0.09 : 0.24;
      glowOpacityInner += (targetInnerOp - glowOpacityInner) * (1 - Math.exp(-dt / glowTau));
      glowOpacityOuter += (targetOuterOp - glowOpacityOuter) * (1 - Math.exp(-dt / glowTau));
      if (!playing && glowOpacityInner < 0.008) glowOpacityInner = 0;
      if (!playing && glowOpacityOuter < 0.008) glowOpacityOuter = 0;

      const innerScale = 1.04 + glowDrive * 0.08 * modeScale;
      const outerScale = 1.06 + glowDrive * 0.22 * modeScale; // up to ~35px travel on 300px art

      if (innerRef?.current) {
        innerRef.current.style.opacity = Math.min(0.9, glowOpacityInner).toFixed(3);
        innerRef.current.style.transform = `scale(${innerScale.toFixed(4)}) translateZ(0)`;
      }
      if (outerRef?.current) {
        outerRef.current.style.opacity = Math.min(0.85, glowOpacityOuter).toFixed(3);
        outerRef.current.style.transform = `scale(${outerScale.toFixed(4)}) translateZ(0)`;
      }

      // Vinyl disc brief speed kick on beat > 0.75 (re-arms < 0.5), via updatePlaybackRate()
      const vinylEl = vRef?.current;
      if (vinylEl && playing) {
        if (vinylKickArmed && beat > 0.75) {
          vinylKickArmed = false;
          vinylRate = curMode === 'subtle' ? 1.65 : 2.15;
        } else if (!vinylKickArmed && beat < 0.5) {
          vinylKickArmed = true;
        }
      }
      vinylRate += (1 - vinylRate) * (1 - Math.exp(-dtMs / 180));
      if (Math.abs(vinylRate - 1) < 0.01) vinylRate = 1;
      if (vinylEl && Math.abs(vinylRate - lastAppliedVinylRate) >= 0.015 && typeof vinylEl.getAnimations === 'function') {
        const anims = vinylEl.getAnimations();
        for (const anim of anims) {
          if (typeof anim.updatePlaybackRate === 'function') {
            anim.updatePlaybackRate(vinylRate);
          }
        }
        lastAppliedVinylRate = vinylRate;
      }

      // Optional ambient backdrop halo
      const el = rootRef.current;
      if (showAura && el) {
        const art = artColorsRef.current || {
          primary: pal.primaryRgb.split(',').map(Number) as RgbTuple,
          secondary: pal.secondaryRgb.split(',').map(Number) as RgbTuple,
          shadow: pal.tertiaryRgb.split(',').map(Number) as RgbTuple,
        };
        const targetPalette = buildMoodPalette(activeMood, art);

        if (!initializedColors) {
          curC1 = targetPalette.c1;
          curC2 = targetPalette.c2;
          curBright = targetPalette.baseBrightness;
          curBeatGain = targetPalette.beatGain;
          initializedColors = true;
        } else {
          const colorAlpha = 1 - Math.exp(-dt / 0.55);
          curC1 = mixRgb(curC1, targetPalette.c1, colorAlpha);
          curC2 = mixRgb(curC2, targetPalette.c2, colorAlpha);
          curBright += (targetPalette.baseBrightness - curBright) * colorAlpha;
          curBeatGain += (targetPalette.beatGain - curBeatGain) * colorAlpha;
        }

        const modeBase = curMode === 'subtle' ? 0.36 : 0.58;
        const targetOpacity = playing
          ? Math.min(0.62, (0.22 + bass * 0.22 + beat * curBeatGain * 0.20) * curBright * modeBase * userGain * 1.4)
          : 0.12;
        const opTau = targetOpacity > curAuraOpacity ? 0.08 : 0.22;
        curAuraOpacity += (targetOpacity - curAuraOpacity) * (1 - Math.exp(-dt / opTau));

        const auraScale = 1 + bass * 0.10 * userGain + beat * curBeatGain * 0.07 * userGain;
        el.style.setProperty('--aura-opacity', curAuraOpacity.toFixed(3));
        el.style.setProperty('--aura-scale', auraScale.toFixed(4));
        el.style.setProperty('--aura-c1', rgbToCss(curC1));
        el.style.setProperty('--aura-c2', rgbToCss(curC2));
      }

      const motionSettled =
        !playing &&
        env < 0.005 &&
        Math.abs(smoothTilt) < 0.01 &&
        glowOpacityInner < 0.01 &&
        glowOpacityOuter < 0.01 &&
        vinylRate === 1 &&
        snap.isSettled;

      if (motionSettled) {
        settledFrames += 1;
        if (settledFrames >= 4) {
          resetDom();
          return;
        }
      } else {
        settledFrames = 0;
      }

      if (!disposed && !document.hidden) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    startLoop();

    return () => {
      disposed = true;
      wakeRef.current = null;
      document.removeEventListener('visibilitychange', handleVisibility);
      if (rafId) window.cancelAnimationFrame(rafId);
      resetDom();
      releaseVisualizer();
    };
  }, [mode, isVisible]);

  if (mode === 'off' || !showBackdropAura) return null;

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden z-[1]"
      style={{
        ['--aura-opacity' as string]: '0.30',
        ['--aura-scale' as string]: '1',
        ['--aura-c1' as string]: adaptivePalette.primaryRgb,
        ['--aura-c2' as string]: adaptivePalette.secondaryRgb,
      }}
    >
      {/* Single lightweight ambient halo behind the artwork/disc (no mix-blend-screen, no blur filter) */}
      <div
        className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full will-change-transform ${
          appStyle === 'vinyl_studio'
            ? 'top-[34%] w-[92vw] max-w-[400px]'
            : 'top-[32%] w-[94vw] max-w-[420px]'
        } aspect-square`}
        style={{
          opacity: 'var(--aura-opacity)',
          transform: 'translate3d(-50%, -50%, 0) scale(var(--aura-scale))',
          left: appStyle === 'vinyl_studio' ? '54%' : '50%',
          background:
            'radial-gradient(circle, rgba(var(--aura-c1), 0.68) 0%, rgba(var(--aura-c2), 0.24) 44%, transparent 72%)',
        }}
      />
    </div>
  );
}
