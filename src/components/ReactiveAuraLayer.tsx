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
  mixRgb,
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
  artworkPopRef?: RefObject<HTMLDivElement | null>;
}

/**
 * Lightweight ambient backdrop aura (GPU transform & opacity only).
 * - ZERO `mix-blend-screen`, ZERO `filter: blur(...)`, ZERO full-screen animated `box-shadow`.
 * - Subscribes exclusively via singleton `visualizerBridge` (tight beat-locked envelope).
 * - Halts `requestAnimationFrame` completely when paused/silent/hidden/off.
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
  const wakeRef = useRef<(() => void) | null>(null);
  const propsRef = useRef({ mode, intensityPct, isPlaying, isVisible, adaptivePalette, artworkPopRef });
  propsRef.current = { mode, intensityPct, isPlaying, isVisible, adaptivePalette, artworkPopRef };

  useEffect(() => {
    if (mode !== 'off') return;
    if (artworkPopRef?.current) {
      artworkPopRef.current.style.setProperty('--aura-art-scale', '1');
    }
  }, [mode, artworkPopRef]);

  useEffect(() => {
    wakeRef.current?.();
  }, [isPlaying, intensityPct, mode]);

  useEffect(() => {
    if (mode === 'off') return;
    let cancelled = false;
    metaMoodRef.current = detectMetadataMood(track, lyricsHint);

    extractArtworkMoodColors(
      track.id,
      track.artworkUrl || track.originalArtworkUrl,
      adaptivePalette,
    ).then((colors) => {
      if (!cancelled) {
        artColorsRef.current = colors;
        wakeRef.current?.();
      }
    });

    return () => {
      cancelled = true;
    };
  }, [mode, track.id, track.artworkUrl, track.originalArtworkUrl, lyricsHint, adaptivePalette]);

  useEffect(() => {
    if (mode === 'off' || !isVisible) {
      if (propsRef.current.artworkPopRef?.current) {
        propsRef.current.artworkPopRef.current.style.setProperty('--aura-art-scale', '1');
      }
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
    let curOpacity = propsRef.current.isPlaying ? 0.42 : 0.16;
    let initializedColors = false;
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

      const dt = Math.min(0.06, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const {
        mode: curMode,
        intensityPct: curPct,
        isPlaying: playing,
        adaptivePalette: pal,
        artworkPopRef: popRef,
      } = propsRef.current;
      const el = rootRef.current;
      if (!el || curMode === 'off') return;

      const snap = visualizerBridge.step(now, playing, metaMoodRef.current);
      const activeMood = classifyLiveMood(
        metaMoodRef.current,
        snap.calmness,
        snap.energy,
        snap.beat,
        snap.liveFrames,
      );
      visualizerBridge.setMood(activeMood);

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

      const userGain = Math.max(0.5, Math.min(1.8, curPct / 140));
      const modeBase = curMode === 'subtle' ? 0.38 : 0.62;
      const beatWeighted = Math.min(1, snap.beat * curBeatGain);
      const bassWeighted = Math.min(1, snap.bass * (0.55 + 0.45 * curBeatGain));

      const targetOpacity = playing
        ? Math.min(0.68, (0.24 + bassWeighted * 0.24 + beatWeighted * 0.22) * curBright * modeBase * userGain * 1.45)
        : 0.14;
      const opTau = targetOpacity > curOpacity ? 0.08 : 0.22;
      curOpacity += (targetOpacity - curOpacity) * (1 - Math.exp(-dt / opTau));

      const auraScale = 1 + bassWeighted * 0.11 * userGain + beatWeighted * 0.08 * userGain;
      const artScale =
        playing && curMode === 'vibrant'
          ? 1 + Math.min(0.032, (beatWeighted * 0.025 + bassWeighted * 0.01) * Math.min(1.2, userGain))
          : 1;

      el.style.setProperty('--aura-opacity', curOpacity.toFixed(3));
      el.style.setProperty('--aura-scale', auraScale.toFixed(4));
      el.style.setProperty('--aura-c1', rgbToCss(curC1));
      el.style.setProperty('--aura-c2', rgbToCss(curC2));

      if (popRef?.current) {
        popRef.current.style.setProperty('--aura-art-scale', artScale.toFixed(4));
      }

      if (!playing && snap.isSettled && Math.abs(curOpacity - targetOpacity) < 0.01) {
        settledFrames += 1;
        if (settledFrames >= 4) return;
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
      if (propsRef.current.artworkPopRef?.current) {
        propsRef.current.artworkPopRef.current.style.setProperty('--aura-art-scale', '1');
      }
      releaseVisualizer();
    };
  }, [mode, isVisible]);

  if (mode === 'off') return null;

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden z-[1]"
      style={{
        contain: 'strict',
        ['--aura-opacity' as string]: '0.32',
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
            'radial-gradient(circle, rgba(var(--aura-c1), 0.72) 0%, rgba(var(--aura-c2), 0.28) 44%, transparent 72%)',
        }}
      />
    </div>
  );
}
