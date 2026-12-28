import { useEffect, useRef } from 'react';
import type { ExtractedPalette, ReactiveLightsMode, Track } from '../types/music';
import {
  acquireVisualizer,
  releaseVisualizer,
  RIPPLE_RING_SIZE,
  visualizerBridge,
} from '../services/visualizerBridge';
import { extractAdaptivePalette } from '../utils/colorExtractor';
import {
  classifyLiveMood,
  detectMetadataMood,
  parseRgbString,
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

function paintUpperSprite(
  ctx: CanvasRenderingContext2D,
  pr: number,
  pg: number,
  pb: number,
  hr: number,
  hg: number,
  hb: number,
): void {
  ctx.clearRect(0, 0, SPRITE_W, SPRITE_H);
  const g = ctx.createLinearGradient(0, 0, 0, SPRITE_H);
  g.addColorStop(0.0, `rgba(${pr}, ${pg}, ${pb}, 0)`);
  g.addColorStop(0.24, `rgba(${pr}, ${pg}, ${pb}, 0.62)`);
  g.addColorStop(0.68, `rgba(${pr}, ${pg}, ${pb}, 0.96)`);
  g.addColorStop(0.92, `rgba(${hr}, ${hg}, ${hb}, 0.96)`);
  g.addColorStop(1.0, `rgba(${hr}, ${hg}, ${hb}, 0.88)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, SPRITE_W, SPRITE_H);
}

function paintLowerSprite(
  ctx: CanvasRenderingContext2D,
  sr: number,
  sg: number,
  sb: number,
  hr: number,
  hg: number,
  hb: number,
): void {
  ctx.clearRect(0, 0, SPRITE_W, SPRITE_H);
  const g = ctx.createLinearGradient(0, 0, 0, SPRITE_H);
  g.addColorStop(0.0, `rgba(${hr}, ${hg}, ${hb}, 0.72)`);
  g.addColorStop(0.20, `rgba(${sr}, ${sg}, ${sb}, 0.76)`);
  g.addColorStop(0.62, `rgba(${sr}, ${sg}, ${sb}, 0.30)`);
  g.addColorStop(1.0, `rgba(${sr}, ${sg}, ${sb}, 0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, SPRITE_W, SPRITE_H);
}

function paintParticleSprite(
  ctx: CanvasRenderingContext2D,
  pr: number,
  pg: number,
  pb: number,
  hr: number,
  hg: number,
  hb: number,
): void {
  const half = PARTICLE_SPRITE_SIZE * 0.5;
  ctx.clearRect(0, 0, PARTICLE_SPRITE_SIZE, PARTICLE_SPRITE_SIZE);
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  g.addColorStop(0.0, `rgba(${hr}, ${hg}, ${hb}, 1)`);
  g.addColorStop(0.35, `rgba(${pr}, ${pg}, ${pb}, 0.84)`);
  g.addColorStop(1.0, `rgba(${pr}, ${pg}, ${pb}, 0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, PARTICLE_SPRITE_SIZE, PARTICLE_SPRITE_SIZE);
}

/**
 * Ultra-smooth 60 FPS adaptive vertical-ray spectrum wave (bounded compact strip).
 * - Uses two pre-rendered 4×128 offscreen ray sprites blitted with `ctx.drawImage(...)` (< 1ms/frame).
 * - Zero-allocation Float32Array color lerp (~6%/frame, ~500ms settle) synced to real cover colors.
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
  const metaMoodRef = useRef<LightingMood>('romantic');
  const wakeRef = useRef<(() => void) | null>(null);

  // Zero-allocation color lerp buffers: [pR, pG, pB, sR, sG, sB, hR, hG, hB]
  const currentRgbRef = useRef<Float32Array>(
    new Float32Array([94, 181, 255, 130, 165, 255, 215, 235, 255]),
  );
  const targetRgbRef = useRef<Float32Array>(
    new Float32Array([94, 181, 255, 130, 165, 255, 215, 235, 255]),
  );
  const colorsSeededRef = useRef(false);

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

  // Extract genuine 2-color vibrant palette per track (also refreshes when reopening Now Playing)
  useEffect(() => {
    if (mode === 'off') return;
    let cancelled = false;
    metaMoodRef.current = detectMetadataMood(track, lyricsHint);

    const writeTarget = (p: RgbTuple, s: RgbTuple, h: RgbTuple) => {
      const tgt = targetRgbRef.current;
      tgt[0] = p[0];
      tgt[1] = p[1];
      tgt[2] = p[2];
      tgt[3] = s[0];
      tgt[4] = s[1];
      tgt[5] = s[2];
      tgt[6] = h[0];
      tgt[7] = h[1];
      tgt[8] = h[2];
      if (!colorsSeededRef.current) {
        currentRgbRef.current.set(tgt);
        colorsSeededRef.current = true;
      }
      wakeRef.current?.();
    };

    // Immediately seed from active adaptivePalette so there is zero flash on mount
    const seedP = parseRgbString(adaptivePalette.primaryRgb, [94, 181, 255]);
    const seedS = parseRgbString(adaptivePalette.secondaryRgb, seedP);
    const seedH: RgbTuple = [
      Math.round(seedP[0] + (255 - seedP[0]) * 0.58),
      Math.round(seedP[1] + (255 - seedP[1]) * 0.58),
      Math.round(seedP[2] + (255 - seedP[2]) * 0.58),
    ];
    if (!colorsSeededRef.current) {
      writeTarget(seedP, seedS, seedH);
    }

    extractAdaptivePalette(
      track.artworkUrl || track.originalArtworkUrl,
      track.title || track.id,
    ).then((pal) => {
      if (cancelled) return;
      const p = parseRgbString(pal.primaryRgb, seedP);
      const s = parseRgbString(pal.secondaryRgb, seedS);
      const h = parseRgbString(pal.highlightRgb, seedH);
      writeTarget(p, s, h);
    });

    return () => {
      cancelled = true;
    };
  }, [
    mode,
    isVisible,
    track.id,
    track.artworkUrl,
    track.originalArtworkUrl,
    lyricsHint,
    adaptivePalette.primaryRgb,
    adaptivePalette.secondaryRgb,
  ]);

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

    // Baked rounded integer RGB values for dirty-checking offscreen sprite repaints
    let bakedPR = -1;
    let bakedPG = -1;
    let bakedPB = -1;
    let bakedSR = -1;
    let bakedSG = -1;
    let bakedSB = -1;
    let lastSpriteBakeAt = 0;
    let spineGlowCss = 'rgba(94, 181, 255, 0.28)';
    let spineCoreCss = 'rgba(215, 235, 255, 0.92)';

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
      const cur = currentRgbRef.current;
      const pr = Math.round(cur[0]);
      const pg = Math.round(cur[1]);
      const pb = Math.round(cur[2]);
      const sr = Math.round(cur[3]);
      const sg = Math.round(cur[4]);
      const sb = Math.round(cur[5]);
      const hr = Math.round(cur[6]);
      const hg = Math.round(cur[7]);
      const hb = Math.round(cur[8]);

      const diff =
        Math.abs(pr - bakedPR) +
        Math.abs(pg - bakedPG) +
        Math.abs(pb - bakedPB) +
        Math.abs(sr - bakedSR) +
        Math.abs(sg - bakedSG) +
        Math.abs(sb - bakedSB);
      if (!force && diff < 3) return;
      if (!force && now - lastSpriteBakeAt < 45) return;

      lastSpriteBakeAt = now;
      bakedPR = pr;
      bakedPG = pg;
      bakedPB = pb;
      bakedSR = sr;
      bakedSG = sg;
      bakedSB = sb;
      paintUpperSprite(upperCtx, pr, pg, pb, hr, hg, hb);
      paintLowerSprite(lowerCtx, sr, sg, sb, hr, hg, hb);
      if (particleCtx) paintParticleSprite(particleCtx, pr, pg, pb, hr, hg, hb);
      spineGlowCss = `rgba(${pr}, ${pg}, ${pb}, 0.28)`;
      spineCoreCss = `rgba(${hr}, ${hg}, ${hb}, 0.92)`;
    };
    updateSpritesIfNeeded(performance.now(), true);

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
        // Keep compact top headroom so tall 100% peaks reach ~90-95% of upper height cleanly
        centerY = Math.round(cssH * 0.70);
        maxUpPx = Math.max(24, centerY - 10);
        maxDownPx = Math.max(12, cssH - centerY - 8);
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
      const { mode: curMode, intensityPct: curPct, isPlaying: playing } = propsRef.current;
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

      // Zero-allocation smooth color lerp (~6% per frame at 60 FPS -> ~500ms settle)
      const curRgb = currentRgbRef.current;
      const tgtRgb = targetRgbRef.current;
      const lerpAlpha = Math.min(1, 0.06 * (dtMs / 16.667));
      for (let c = 0; c < 9; c += 1) {
        const diff = tgtRgb[c] - curRgb[c];
        curRgb[c] = Math.abs(diff) < 0.25 ? tgtRgb[c] : curRgb[c] + diff * lerpAlpha;
      }
      updateSpritesIfNeeded(now, false);

      const pctNorm = Math.max(0.45, curPct / 100);
      // Scale ceiling proportionally below 100%; above 100% feed extra punch into soft tanh saturation
      const ampCeiling = maxUpPx * Math.min(1.0, pctNorm);
      const userGain = Math.min(1.48, 0.44 + pctNorm * 0.56);
      const modeScale = curMode === 'subtle' ? 0.72 : 1.0;
      const moodScale = activeMood === 'hype' ? 1.08 : activeMood === 'sad' ? 0.78 : 0.92;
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

        // Smooth tanh soft-knee: loud 100% peaks reach ~90-95% of maxUpPx without hard flat-topping
        const targetUp = rawAmp <= 0 ? 0 : ampCeiling * Math.tanh(rawAmp * 1.5) * 0.96;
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
      className="relative w-full h-[152px] shrink-0 overflow-visible pointer-events-none"
      style={{ contain: 'layout style', willChange: 'transform' }}
    >
      <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />
    </div>
  );
}
