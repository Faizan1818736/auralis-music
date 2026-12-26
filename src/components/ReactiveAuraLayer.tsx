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
  /** Optional album-art wrapper DOM ref to receive crisp beat-synced `--aura-art-scale` (zero re-renders). */
  artworkPopRef?: RefObject<HTMLDivElement | null>;
}

/**
 * Bold, GPU-accelerated live beat & mood reactive aura placed above the base dark backdrop
 * and strictly below album art, lyrics, and controls (`mix-blend-screen`, `pointer-events-none`).
 * - Subscribes exclusively via singleton `visualizerBridge` (zero direct NativeAudio calls).
 * - ONE stable rAF loop reading dynamic state from refs so ticks/buffering never restart the loop.
 * - Pauses rAF cleanly after settling when paused or `document.hidden` to save battery.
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

  // Reset album art scale immediately when mode === 'off'
  useEffect(() => {
    if (mode !== 'off') return;
    if (artworkPopRef?.current) {
      artworkPopRef.current.style.setProperty('--aura-art-scale', '1');
    }
  }, [mode, artworkPopRef]);

  // Wake paused rAF loop whenever playback resumes or user adjusts intensity/mode
  useEffect(() => {
    wakeRef.current?.();
  }, [isPlaying, intensityPct, mode]);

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
      if (!cancelled) {
        artColorsRef.current = colors;
        wakeRef.current?.();
      }
    });

    return () => {
      cancelled = true;
    };
  }, [mode, track.id, track.artworkUrl, track.originalArtworkUrl, lyricsHint, adaptivePalette]);

  // Singleton bridge lease + ONE stable zero-rerender rAF smoothing loop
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

    // Crossfaded mood RGB colors (~2.5s transition)
    let curC1: RgbTuple = [94, 181, 255];
    let curC2: RgbTuple = [46, 214, 161];
    let curC3: RgbTuple = [110, 90, 246];
    let curBright = 0.78;
    let curBeatGain = 0.58;
    let curOpacity = propsRef.current.isPlaying ? 0.72 : 0.34;
    let initializedColors = false;
    let pausedSettledFrames = 0;
    let lastTs = performance.now();

    const startLoop = () => {
      if (disposed || document.hidden || rafId !== 0) return;
      pausedSettledFrames = 0;
      lastTs = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };
    wakeRef.current = startLoop;

    const handleVisibility = () => {
      if (!document.hidden) {
        startLoop();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const tick = (now: number) => {
      rafId = 0;
      if (disposed || document.hidden) return;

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

      if (!el || curMode === 'off') return;

      const snap = visualizerBridge.step(now, playing, metaMoodRef.current);

      // Classify mood & smoothly crossfade colors over ~2.5s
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
        curC3 = targetPalette.c3;
        curBright = targetPalette.baseBrightness;
        curBeatGain = targetPalette.beatGain;
        initializedColors = true;
      } else {
        const colorAlpha = 1 - Math.exp(-dt / 0.9);
        curC1 = mixRgb(curC1, targetPalette.c1, colorAlpha);
        curC2 = mixRgb(curC2, targetPalette.c2, colorAlpha);
        curC3 = mixRgb(curC3, targetPalette.c3, colorAlpha);
        curBright += (targetPalette.baseBrightness - curBright) * colorAlpha;
        curBeatGain += (targetPalette.beatGain - curBeatGain) * colorAlpha;
      }

      // User brightness/intensity multiplier (50%..200%, default 140%)
      const userGain = Math.max(0.5, Math.min(2.0, curPct / 100));
      const modeBase = curMode === 'subtle' ? 0.62 : 1.05;
      const effectiveGain = modeBase * userGain;

      const targetOpacity = playing
        ? Math.min(1, curBright * effectiveGain * 0.72)
        : Math.min(0.42, curBright * effectiveGain * 0.24);
      const opTau = targetOpacity > curOpacity ? 0.24 : 0.38;
      curOpacity += (targetOpacity - curOpacity) * (1 - Math.exp(-dt / opTau));

      const beatWeighted = Math.min(1, snap.beat * curBeatGain);
      const bassWeighted = Math.min(1, snap.bass * (0.55 + 0.45 * curBeatGain));
      const auraScale =
        1 +
        bassWeighted * 0.18 * Math.min(1.4, userGain) +
        beatWeighted * 0.16 * Math.min(1.4, userGain);

      const rawRim =
        activeMood === 'sad'
          ? 0.34 + snap.mid * 0.30 + snap.bass * 0.16
          : activeMood === 'romantic'
            ? 0.30 + bassWeighted * 0.32 + beatWeighted * 0.28
            : 0.26 + bassWeighted * 0.38 + beatWeighted * 0.56;
      const rimAlpha = Math.max(0.08, Math.min(0.95, rawRim * effectiveGain * (playing ? 0.72 : 0.30)));

      const beamAlpha = Math.max(
        0.08,
        Math.min(
          0.92,
          (0.24 + bassWeighted * 0.38 + beatWeighted * 0.46) *
            effectiveGain *
            (playing ? 0.65 : 0.20),
        ),
      );

      // Crisp beat-synced album-art scale pop (1.00 -> 1.04) in Vibrant mode
      const artScale =
        playing && curMode === 'vibrant'
          ? 1 + Math.min(0.04, (beatWeighted * 0.032 + bassWeighted * 0.014) * Math.min(1.3, userGain))
          : playing && curMode === 'subtle'
            ? 1 + Math.min(0.018, beatWeighted * 0.016)
            : 1;

      el.style.setProperty('--aura-bass', snap.bass.toFixed(3));
      el.style.setProperty('--aura-mid', snap.mid.toFixed(3));
      el.style.setProperty('--aura-beat', beatWeighted.toFixed(3));
      el.style.setProperty('--aura-energy', snap.energy.toFixed(3));
      el.style.setProperty('--aura-scale', auraScale.toFixed(4));
      el.style.setProperty('--aura-opacity', curOpacity.toFixed(3));
      el.style.setProperty('--aura-rim-opacity', rimAlpha.toFixed(3));
      el.style.setProperty('--aura-beam-opacity', beamAlpha.toFixed(3));
      el.style.setProperty('--aura-c1', rgbToCss(curC1));
      el.style.setProperty('--aura-c2', rgbToCss(curC2));
      el.style.setProperty('--aura-c3', rgbToCss(curC3));

      if (popRef?.current) {
        popRef.current.style.setProperty('--aura-art-scale', artScale.toFixed(4));
      }

      if (!playing) {
        pausedSettledFrames += 1;
        if (pausedSettledFrames > 45 && Math.abs(curOpacity - targetOpacity) < 0.012 && snap.beat < 0.02) {
          // Settled cleanly while paused: stop scheduling rAF until play/update wakes it
          return;
        }
      } else {
        pausedSettledFrames = 0;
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
