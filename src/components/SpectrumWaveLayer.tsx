import { useEffect, useRef } from 'react';
import type { ExtractedPalette, ReactiveLightsMode, Track } from '../types/music';
import {
  acquireVisualizer,
  releaseVisualizer,
  RIPPLE_RING_SIZE,
  visualizerBridge,
} from '../services/visualizerBridge';
import {
  buildWavePalette,
  classifyLiveMood,
  detectMetadataMood,
  extractArtworkMoodColors,
  mixRgb,
  rgbToCss,
  type ArtworkColors,
  type LightingMood,
  type RgbTuple,
} from '../utils/moodLighting';

const RAY_COUNT = 104;
const SPRITE_W = 4;
const SPRITE_H = 128;
const MAX_DPR = 2;
const PARTICLE_COUNT = 60;
const PARTICLE_SPRITE_SIZE = 16;
const PARTICLE_LIFE_MS = 200;

interface SpectrumWaveLayerProps {
  mode: ReactiveLightsMode;
  intensityPct: number;
  track: Track;
  lyricsHint?: string;
  isPlaying: boolean;
  isVisible: boolean;
  adaptivePalette: ExtractedPalette;
}

function paintUpperSprite(ctx: CanvasRenderingContext2D, primary: RgbTuple, core: RgbTuple): void {
  ctx.clearRect(0, 0, SPRITE_W, SPRITE_H);
  const g = ctx.createLinearGradient(0, 0, 0, SPRITE_H);
  g.addColorStop(0.0, `rgba(${rgbToCss(primary)}, 0)`);
  g.addColorStop(0.28, `rgba(${rgbToCss(primary)}, 0.52)`);
  g.addColorStop(0.68, `rgba(${rgbToCss(primary)}, 0.94)`);
  g.addColorStop(0.92, `rgba(${rgbToCss(core)}, 0.96)`);
  g.addColorStop(1.0, `rgba(${rgbToCss(core)}, 0.85)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, SPRITE_W, SPRITE_H);
}

function paintLowerSprite(ctx: CanvasRenderingContext2D, secondary: RgbTuple, core: RgbTuple): void {
  ctx.clearRect(0, 0, SPRITE_W, SPRITE_H);
  const g = ctx.createLinearGradient(0, 0, 0, SPRITE_H);
  g.addColorStop(0.0, `rgba(${rgbToCss(core)}, 0.78)`);
  g.addColorStop(0.18, `rgba(${rgbToCss(secondary)}, 0.82)`);
  g.addColorStop(0.62, `rgba(${rgbToCss(secondary)}, 0.34)`);
  g.addColorStop(1.0, `rgba(${rgbToCss(secondary)}, 0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, SPRITE_W, SPRITE_H);
}

function paintParticleSprite(ctx: CanvasRenderingContext2D, primary: RgbTuple, core: RgbTuple): void {
  const half = PARTICLE_SPRITE_SIZE * 0.5;
  ctx.clearRect(0, 0, PARTICLE_SPRITE_SIZE, PARTICLE_SPRITE_SIZE);
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  g.addColorStop(0.0, `rgba(${rgbToCss(core)}, 1)`);
  g.addColorStop(0.35, `rgba(${rgbToCss(primary)}, 0.82)`);
  g.addColorStop(1.0, `rgba(${rgbToCss(primary)}, 0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, PARTICLE_SPRITE_SIZE, PARTICLE_SPRITE_SIZE);
}

function rgbDiff(a: RgbTuple, b: RgbTuple): number {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

/**
 * Ultra-smooth 60 FPS adaptive vertical-ray spectrum wave (bounded compact strip).
 * - Uses two pre-rendered 4×128 offscreen ray sprites blitted with `ctx.drawImage(...)` (< 1ms/frame).
 * - Rebuilds sprites ONLY when extracted/crossfaded RGB colors shift noticeably.
 * - ZERO `ctx.shadowBlur`, ZERO `ctx.filter`, ZERO `mix-blend-screen`, ZERO React setState in rAF.
 * - Smoothly collapses to a calm horizontal line and halts rAF completely when paused/silent/hidden/off.
 */
export function SpectrumWaveLayer({
  mode,
  intensityPct,
  track,
  lyricsHint,
  isPlaying,
  isVisible,
  adaptivePalette,
}: SpectrumWaveLayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const artColorsRef = useRef<ArtworkColors | null>(null);
  const metaMoodRef = useRef<LightingMood>('romantic');
  const wakeRef = useRef<(() => void) | null>(null);

  // Pre-allocated math buffers & 60-particle pool (zero GC churn inside rAF)
  const upperHeightsRef = useRef<Float32Array>(new Float32Array(RAY_COUNT));
  const lowerHeightsRef = useRef<Float32Array>(new Float32Array(RAY_COUNT));
  const spineYRef = useRef<Float32Array>(new Float32Array(RAY_COUNT));
  const rayXRef = useRef<Float32Array>(new Float32Array(RAY_COUNT));
  const pXRef = useRef<Float32Array>(new Float32Array(PARTICLE_COUNT));
  const pYRef = useRef<Float32Array>(new Float32Array(PARTICLE_COUNT));
  const pVxRef = useRef<Float32Array>(new Float32Array(PARTICLE_COUNT));
  const pVyRef = useRef<Float32Array>(new Float32Array(PARTICLE_COUNT));
  const pLifeRef = useRef<Float32Array>(new Float32Array(PARTICLE_COUNT));
  const pSizeRef = useRef<Float32Array>(new Float32Array(PARTICLE_COUNT));
  const bellRef = useRef<Float32Array | null>(null);

  const propsRef = useRef({ mode, intensityPct, isPlaying, isVisible, adaptivePalette });
  propsRef.current = { mode, intensityPct, isPlaying, isVisible, adaptivePalette };

  // Precompute asymmetric soft bell/Hann window + subtle flanking peak weights once
  if (!bellRef.current) {
    const w = new Float32Array(RAY_COUNT);
    for (let i = 0; i < RAY_COUNT; i += 1) {
      const u = i / (RAY_COUNT - 1); // 0..1
      const hann = 0.5 - 0.5 * Math.cos(Math.PI * 2 * u);
      const centerLobe = Math.exp(-Math.pow((u - 0.5) / 0.16, 2));
      const leftLobe = Math.exp(-Math.pow((u - 0.27) / 0.11, 2)) * 0.62;
      const rightLobe = Math.exp(-Math.pow((u - 0.74) / 0.12, 2)) * 0.56;
      w[i] = Math.min(1.0, hann * 0.34 + centerLobe * 0.68 + leftLobe + rightLobe);
    }
    bellRef.current = w;
  }

  // Wake paused rAF loop whenever play state, intensity, or mode updates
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

  // Single stable rAF loop + singleton visualizerBridge lease
  useEffect(() => {
    if (mode === 'off' || !isVisible) {
      wakeRef.current = null;
      return;
    }

    acquireVisualizer();

    // Two tiny pre-rendered 4×128 offscreen ray sprites + one 16×16 particle sprite
    const upperSprite = document.createElement('canvas');
    upperSprite.width = SPRITE_W;
    upperSprite.height = SPRITE_H;
    const upperCtx = upperSprite.getContext('2d');

    const lowerSprite = document.createElement('canvas');
    lowerSprite.width = SPRITE_W;
    lowerSprite.height = SPRITE_H;
    const lowerCtx = lowerSprite.getContext('2d');

    const particleSprite = document.createElement('canvas');
    particleSprite.width = PARTICLE_SPRITE_SIZE;
    particleSprite.height = PARTICLE_SPRITE_SIZE;
    const particleCtx = particleSprite.getContext('2d');

    let disposed = false;
    let rafId = 0;
    let lastW = 0;
    let lastH = 0;
    let barW = 1.6;
    let centerY = 104;
    let maxUpPx = 76;
    let maxDownPx = 36;
    let lastTs = performance.now();
    let spinePhase = 0;
    let settledFrames = 0;
    let beatArmed = true;
    let pCursor = 0;

    // Crossfaded wave colors (~1.2s smooth transition)
    let curPrimary: RgbTuple = [94, 181, 255];
    let curSecondary: RgbTuple = [46, 214, 161];
    let curCore: RgbTuple = [215, 240, 255];
    let bakedPrimary: RgbTuple = [-1, -1, -1];
    let bakedSecondary: RgbTuple = [-1, -1, -1];
    let initializedColors = false;
    let lastSpriteBakeAt = 0;
    let spineGlowCss = `rgba(${rgbToCss(curCore)}, 0.24)`;
    let spineCoreCss = `rgba(${rgbToCss(curCore)}, 0.90)`;

    const upperH = upperHeightsRef.current;
    const lowerH = lowerHeightsRef.current;
    const spineY = spineYRef.current;
    const rayX = rayXRef.current;
    const pX = pXRef.current;
    const pY = pYRef.current;
    const pVx = pVxRef.current;
    const pVy = pVyRef.current;
    const pLife = pLifeRef.current;
    const pSize = pSizeRef.current;
    const bell = bellRef.current!;

    const updateSpritesIfNeeded = (now: number, force = false) => {
      if (!upperCtx || !lowerCtx) return;
      const changed =
        force ||
        rgbDiff(curPrimary, bakedPrimary) >= 3 ||
        rgbDiff(curSecondary, bakedSecondary) >= 3;
      if (!changed) return;
      if (!force && now - lastSpriteBakeAt < 70) return;

      lastSpriteBakeAt = now;
      bakedPrimary = [curPrimary[0], curPrimary[1], curPrimary[2]];
      bakedSecondary = [curSecondary[0], curSecondary[1], curSecondary[2]];
      paintUpperSprite(upperCtx, curPrimary, curCore);
      paintLowerSprite(lowerCtx, curSecondary, curCore);
      if (particleCtx) paintParticleSprite(particleCtx, curPrimary, curCore);
      spineGlowCss = `rgba(${rgbToCss(curPrimary)}, 0.28)`;
      spineCoreCss = `rgba(${rgbToCss(curCore)}, 0.92)`;
    };

    const spawnBurst = (cssW: number) => {
      const burstCount = 12;
      const centerX = cssW * 0.5;
      for (let b = 0; b < burstCount; b += 1) {
        const idx = pCursor;
        pCursor = (pCursor + 1) % PARTICLE_COUNT;
        const spread = (Math.random() - 0.5) * Math.min(180, cssW * 0.36);
        pX[idx] = centerX + spread;
        pY[idx] = centerY - 6 - Math.random() * maxUpPx * 0.6;
        pVx[idx] = spread * 0.38 + (Math.random() - 0.5) * 40;
        pVy[idx] = -(58 + Math.random() * 115);
        pLife[idx] = PARTICLE_LIFE_MS;
        pSize[idx] = 4 + Math.random() * 6;
      }
    };

    const drawStaticCalmLine = (ctx: CanvasRenderingContext2D, cssW: number, cssH: number) => {
      ctx.clearRect(0, 0, cssW, cssH);
      ctx.beginPath();
      ctx.moveTo(10, centerY);
      ctx.lineTo(cssW - 10, centerY);
      ctx.lineWidth = 4;
      ctx.strokeStyle = spineGlowCss;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(10, centerY);
      ctx.lineTo(cssW - 10, centerY);
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = spineCoreCss;
      ctx.stroke();
    };

    const measure = (canvas: HTMLCanvasElement): CanvasRenderingContext2D | null => {
      const cssW = canvas.clientWidth || window.innerWidth;
      const cssH = canvas.clientHeight || 164;
      const ctx = canvas.getContext('2d', { alpha: true });
      if (!ctx) return null;

      if (Math.abs(cssW - lastW) > 2 || Math.abs(cssH - lastH) > 2) {
        const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
        canvas.width = Math.max(1, Math.round(cssW * dpr));
        canvas.height = Math.max(1, Math.round(cssH * dpr));
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        lastW = cssW;
        lastH = cssH;

        const padX = 10;
        const usableW = Math.max(1, cssW - padX * 2);
        const step = usableW / (RAY_COUNT - 1);
        barW = Math.max(1.35, Math.min(2.0, step * 0.56));
        for (let i = 0; i < RAY_COUNT; i += 1) {
          rayX[i] = padX + i * step - barW * 0.5;
        }
        // Leave top headroom so upward particles and tall center kicks never clip
        centerY = Math.round(cssH * 0.68);
        maxUpPx = Math.max(24, centerY - 24);
        maxDownPx = Math.max(12, cssH - centerY - 10);
      }
      return ctx;
    };

    const startLoop = () => {
      if (disposed || document.hidden || rafId !== 0) return;
      settledFrames = 0;
      lastTs = performance.now();
      rafId = window.requestAnimationFrame(draw);
    };
    wakeRef.current = startLoop;

    const handleVisibility = () => {
      if (!document.hidden) {
        startLoop();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const draw = (now: number) => {
      rafId = 0;
      if (disposed || document.hidden) return;

      const canvas = canvasRef.current;
      const { mode: curMode, intensityPct: curPct, isPlaying: playing, adaptivePalette: pal } =
        propsRef.current;
      if (!canvas || curMode === 'off') return;

      const ctx = measure(canvas);
      if (!ctx) return;

      const dtMs = Math.min(50, Math.max(1, now - lastTs));
      const dt = dtMs / 1000;
      lastTs = now;

      const snap = visualizerBridge.step(now, playing, metaMoodRef.current);
      const rawBeat = playing ? Math.max(0, Math.min(1, snap.beat)) : 0;
      const activeMood = classifyLiveMood(
        metaMoodRef.current,
        snap.calmness,
        snap.energy,
        rawBeat,
        snap.liveFrames,
      );
      visualizerBridge.setMood(activeMood);

      // Trigger particle burst when beat crosses above 0.75; re-arm below 0.5
      if (playing && beatArmed && rawBeat > 0.75) {
        beatArmed = false;
        spawnBurst(lastW);
      } else if (!beatArmed && rawBeat < 0.5) {
        beatArmed = true;
      }

      const art = artColorsRef.current || {
        primary: pal.primaryRgb.split(',').map(Number) as RgbTuple,
        secondary: pal.secondaryRgb.split(',').map(Number) as RgbTuple,
        shadow: pal.tertiaryRgb.split(',').map(Number) as RgbTuple,
      };
      const targetWave = buildWavePalette(activeMood, art);

      if (!initializedColors) {
        curPrimary = targetWave.primary;
        curSecondary = targetWave.secondary;
        curCore = targetWave.core;
        initializedColors = true;
        updateSpritesIfNeeded(now, true);
      } else {
        // ~1.2s smooth crossfade on track/mood change
        const colorAlpha = 1 - Math.exp(-dt / 0.42);
        curPrimary = mixRgb(curPrimary, targetWave.primary, colorAlpha);
        curSecondary = mixRgb(curSecondary, targetWave.secondary, colorAlpha);
        curCore = mixRgb(curCore, targetWave.core, colorAlpha);
        updateSpritesIfNeeded(now, false);
      }

      const userGain = Math.max(0.5, Math.min(1.6, curPct / 140));
      const modeScale = curMode === 'subtle' ? 0.62 : 1.0;
      const moodScale = activeMood === 'hype' ? 1.08 : activeMood === 'sad' ? 0.72 : 0.88;
      const gain = userGain * modeScale * moodScale;

      // Subtle spline undulation locked to vocal mid & energy (freezes smoothly when silent/paused)
      const spineSpeed = activeMood === 'sad' ? 1.1 : activeMood === 'hype' ? 2.6 : 1.8;
      spinePhase += dt * spineSpeed * (0.25 + snap.energy * 1.45);
      const spineAmp = (activeMood === 'sad' ? 5.5 : 8.0) * (snap.mid * 0.65 + snap.energy * 0.35) * modeScale;

      const kickRipple = snap.rippleBuffer;
      const midRipple = snap.midRippleBuffer;
      const half = (RAY_COUNT - 1) * 0.5;
      const envBoost = snap.bass * 0.52 + rawBeat * 0.62 + snap.energy * 0.22;

      let maxActiveHeight = 0;

      for (let i = 0; i < RAY_COUNT; i += 1) {
        const distFromCenter = Math.abs(i - half);
        const normDist = distFromCenter / half; // 0 center -> 1 edge
        const u = i / (RAY_COUNT - 1);
        const ringIdx = Math.min(RIPPLE_RING_SIZE - 1, Math.floor(normDist * (RIPPLE_RING_SIZE - 1)));
        const kImp = kickRipple[ringIdx];
        const mImp = midRipple[ringIdx];

        // Center ~20 rays flare sharply on bass + beat; flanks ripple outward with distance delay
        const centerBand = distFromCenter <= 11 ? 1 - (distFromCenter / 11) * 0.55 : 0;
        const centerKick = centerBand * (rawBeat * 0.92 + snap.bass * 0.72);
        const sideAsym = u < 0.5 ? 1.0 + 0.14 * Math.sin(u * Math.PI * 5 + 0.4) : 0.94 + 0.16 * Math.cos(u * Math.PI * 4.5);
        const fineHarmonic =
          0.78 + 0.22 * Math.sin(i * 0.47 + spinePhase * 0.9) * (0.25 + snap.mid * 0.75);

        const rawAmp =
          playing
            ? (kImp * 0.58 + mImp * 0.34 + centerKick * 0.74 + envBoost * 0.14) *
              bell[i] *
              sideAsym *
              fineHarmonic *
              gain
            : 0;

        const targetUp = Math.min(maxUpPx, Math.max(0, rawAmp * maxUpPx * 1.12));
        // Mirror reflection (~38–45% height, softer downward dip)
        const mirrorRatio = 0.40 + 0.05 * Math.sin(u * Math.PI * 3);
        const targetDown = Math.min(maxDownPx, targetUp * mirrorRatio);

        // Crisp local follow-through (no mushy lag)
        const curU = upperH[i];
        const nextU = targetUp >= curU ? curU + (targetUp - curU) * 0.78 : curU * 0.80;
        const curD = lowerH[i];
        const nextD = targetDown >= curD ? curD + (targetDown - curD) * 0.74 : curD * 0.78;
        upperH[i] = nextU < 0.4 && targetUp === 0 ? 0 : nextU;
        lowerH[i] = nextD < 0.3 && targetDown === 0 ? 0 : nextD;

        if (upperH[i] > maxActiveHeight) maxActiveHeight = upperH[i];

        // Undulating spine curve guided by vocal mid & energy
        const edgePin = Math.sin(u * Math.PI);
        spineY[i] =
          centerY +
          (Math.sin(u * Math.PI * 3 + spinePhase) * 0.65 +
            Math.cos(u * Math.PI * 5 - spinePhase * 0.7) * 0.35) *
            spineAmp *
            edgePin;
      }

      ctx.clearRect(0, 0, lastW, lastH);

      // Blit all 104 crisp upper & lower vertical light rays via offscreen sprites (zero shadowBlur!)
      for (let i = 0; i < RAY_COUNT; i += 1) {
        const sy = spineY[i];
        const x = rayX[i];
        const uh = upperH[i];
        const dh = lowerH[i];
        if (uh >= 0.8) {
          ctx.drawImage(upperSprite, 0, 0, SPRITE_W, SPRITE_H, x, sy - uh, barW, uh);
        }
        if (dh >= 0.6) {
          ctx.drawImage(lowerSprite, 0, 0, SPRITE_W, SPRITE_H, x, sy, barW, dh);
        }
      }

      // Draw preallocated 60-particle pool (single sprite, zero allocations, ~200ms fade)
      let activeParticles = 0;
      for (let p = 0; p < PARTICLE_COUNT; p += 1) {
        const life = pLife[p];
        if (life <= 0) continue;
        const nextLife = life - dtMs;
        if (nextLife <= 0) {
          pLife[p] = 0;
          continue;
        }
        activeParticles += 1;
        pLife[p] = nextLife;
        const nx = pX[p] + pVx[p] * dt;
        const ny = pY[p] + pVy[p] * dt;
        pX[p] = nx;
        pY[p] = ny;
        pVy[p] *= 0.94;
        const alpha = nextLife / PARTICLE_LIFE_MS;
        const sz = pSize[p] * (0.65 + alpha * 0.45);
        ctx.globalAlpha = alpha * (curMode === 'subtle' ? 0.65 : 0.92);
        ctx.drawImage(particleSprite, nx - sz * 0.5, ny - sz * 0.5, sz, sz);
      }
      ctx.globalAlpha = 1;

      // 2 lightweight translucent spline strokes along the undulating center spine (no shadowBlur!)
      const traceSpine = () => {
        ctx.beginPath();
        ctx.moveTo(rayX[0] + barW * 0.5, spineY[0]);
        for (let i = 1; i < RAY_COUNT - 1; i += 1) {
          const xc = (rayX[i] + rayX[i + 1]) * 0.5 + barW * 0.5;
          const yc = (spineY[i] + spineY[i + 1]) * 0.5;
          ctx.quadraticCurveTo(rayX[i] + barW * 0.5, spineY[i], xc, yc);
        }
        const lastIdx = RAY_COUNT - 1;
        ctx.lineTo(rayX[lastIdx] + barW * 0.5, spineY[lastIdx]);
      };

      traceSpine();
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.strokeStyle = spineGlowCss;
      ctx.stroke();

      traceSpine();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = spineCoreCss;
      ctx.stroke();

      // When paused or silent, smoothly collapse to thin horizontal line & STOP rAF completely (0% CPU)
      if (!playing && maxActiveHeight < 0.7 && activeParticles === 0 && snap.isSettled) {
        settledFrames += 1;
        if (settledFrames >= 4) {
          drawStaticCalmLine(ctx, lastW, lastH);
          return;
        }
      } else {
        settledFrames = 0;
      }

      if (!disposed && !document.hidden) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    startLoop();

    return () => {
      disposed = true;
      wakeRef.current = null;
      document.removeEventListener('visibilitychange', handleVisibility);
      if (rafId) window.cancelAnimationFrame(rafId);
      releaseVisualizer();
    };
  }, [mode, isVisible]);

  if (mode === 'off' || !isVisible) return null;

  return (
    <div
      aria-hidden="true"
      className="relative w-full h-[164px] shrink-0 overflow-hidden pointer-events-none"
      style={{ contain: 'strict', willChange: 'transform' }}
    >
      <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />
    </div>
  );
}
