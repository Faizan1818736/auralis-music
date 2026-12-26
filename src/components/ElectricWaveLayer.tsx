import { useEffect, useRef } from 'react';
import type { ExtractedPalette, ReactiveLightsMode, Track } from '../types/music';
import { acquireVisualizer, releaseVisualizer, visualizerBridge } from '../services/visualizerBridge';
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

interface ElectricWaveLayerProps {
  mode: ReactiveLightsMode;
  intensityPct: number;
  track: Track;
  lyricsHint?: string;
  isPlaying: boolean;
  isVisible: boolean;
  adaptivePalette: ExtractedPalette;
}

interface LightningBolt {
  points: Array<{ x: number; y: number }>;
  branches: Array<Array<{ x: number; y: number }>>;
  bornAt: number;
  durationMs: number;
  color: string;
}

interface PerimeterSample {
  x: number;
  y: number;
  nx: number; // inward normal x
  ny: number; // inward normal y
  s: number;  // normalized distance 0..1 around perimeter
}

/**
 * Generates ordered points & inward normals along a rounded rectangle perimeter
 * so plasma waves wrap seamlessly around all 4 rounded phone corners.
 */
function buildRoundedRectPerimeter(w: number, h: number, r: number, count: number): PerimeterSample[] {
  const rad = Math.min(r, w * 0.25, h * 0.25);
  const straightW = Math.max(0, w - 2 * rad);
  const straightH = Math.max(0, h - 2 * rad);
  const arcLen = 0.5 * Math.PI * rad;
  const total = 2 * straightW + 2 * straightH + 4 * arcLen;
  const pts: PerimeterSample[] = [];

  for (let i = 0; i < count; i += 1) {
    const s = i / count;
    let d = s * total;
    let x = 0;
    let y = 0;
    let nx = 0;
    let ny = 1;

    if (d < straightW) {
      // Top edge left -> right
      x = rad + d;
      y = 0;
      nx = 0;
      ny = 1;
    } else if ((d -= straightW) < arcLen) {
      // Top-right corner
      const ang = -Math.PI / 2 + (d / arcLen) * (Math.PI / 2);
      x = w - rad + Math.cos(ang) * rad;
      y = rad + Math.sin(ang) * rad;
      nx = -Math.cos(ang);
      ny = -Math.sin(ang);
    } else if ((d -= arcLen) < straightH) {
      // Right edge top -> bottom
      x = w;
      y = rad + d;
      nx = -1;
      ny = 0;
    } else if ((d -= straightH) < arcLen) {
      // Bottom-right corner
      const ang = (d / arcLen) * (Math.PI / 2);
      x = w - rad + Math.cos(ang) * rad;
      y = h - rad + Math.sin(ang) * rad;
      nx = -Math.cos(ang);
      ny = -Math.sin(ang);
    } else if ((d -= arcLen) < straightW) {
      // Bottom edge right -> left
      x = w - rad - d;
      y = h;
      nx = 0;
      ny = -1;
    } else if ((d -= straightW) < arcLen) {
      // Bottom-left corner
      const ang = Math.PI / 2 + (d / arcLen) * (Math.PI / 2);
      x = rad + Math.cos(ang) * rad;
      y = h - rad + Math.sin(ang) * rad;
      nx = -Math.cos(ang);
      ny = -Math.sin(ang);
    } else if ((d -= arcLen) < straightH) {
      // Left edge bottom -> top
      x = 0;
      y = h - rad - d;
      nx = 1;
      ny = 0;
    } else {
      // Top-left corner
      d -= straightH;
      const frac = arcLen > 0 ? Math.min(1, d / arcLen) : 0;
      const ang = Math.PI + frac * (Math.PI / 2);
      x = rad + Math.cos(ang) * rad;
      y = rad + Math.sin(ang) * rad;
      nx = -Math.cos(ang);
      ny = -Math.sin(ang);
    }

    pts.push({ x, y, nx, ny, s });
  }
  return pts;
}

function buildBoltAlongSamples(
  samples: PerimeterSample[],
  startIdx: number,
  span: number,
  maxJaggedPx: number,
): { main: Array<{ x: number; y: number }>; branch: Array<{ x: number; y: number }> } {
  const n = samples.length;
  const main: Array<{ x: number; y: number }> = [];
  const segs = 10;
  for (let i = 0; i <= segs; i += 1) {
    const t = i / segs;
    const idx = (startIdx + Math.floor(t * span)) % n;
    const p = samples[idx];
    const env = Math.sin(t * Math.PI);
    const jitter = (Math.random() - 0.15) * maxJaggedPx * env + 4;
    main.push({ x: p.x + p.nx * jitter, y: p.y + p.ny * jitter });
  }
  const branch: Array<{ x: number; y: number }> = [];
  const forkAt = main[Math.floor(segs * (0.3 + Math.random() * 0.35))];
  if (forkAt) {
    const midP = samples[(startIdx + Math.floor(span * 0.5)) % n];
    branch.push({ x: forkAt.x, y: forkAt.y });
    let bx = forkAt.x;
    let by = forkAt.y;
    for (let k = 1; k <= 4; k += 1) {
      bx += midP.nx * (6 + Math.random() * 14) + (Math.random() - 0.5) * 18;
      by += midP.ny * (6 + Math.random() * 14) + (Math.random() - 0.5) * 18;
      branch.push({ x: bx, y: by });
    }
  }
  return { main, branch };
}

/**
 * Full-screen Electric Wave + Beat-Synced Corner/Edge Lightning perimeter canvas.
 * - Subscribes exclusively via singleton `visualizerBridge` (never calls native plugin directly).
 * - ONE stable requestAnimationFrame loop reading dynamic state from refs.
 * - Only resizes canvas dimensions when width/height changes by > 2px (`dpr` capped at 1.5).
 * - Suspends loop cleanly when paused, hidden (`document.hidden`), minimized, or `'off'`.
 */
export function ElectricWaveLayer({
  mode,
  intensityPct,
  track,
  lyricsHint,
  isPlaying,
  isVisible,
  adaptivePalette,
}: ElectricWaveLayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const artColorsRef = useRef<ArtworkColors | null>(null);
  const metaMoodRef = useRef<LightingMood>('romantic');
  const wakeRef = useRef<(() => void) | null>(null);
  const propsRef = useRef({ mode, intensityPct, isPlaying, isVisible, adaptivePalette });
  propsRef.current = { mode, intensityPct, isPlaying, isVisible, adaptivePalette };

  // Wake paused rAF loop whenever playback state or intensity/mode changes
  useEffect(() => {
    wakeRef.current?.();
  }, [isPlaying, intensityPct, mode]);

  // Extract artwork colors & metadata mood bias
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

  // Single stable canvas loop + singleton bridge lease
  useEffect(() => {
    if (mode === 'off' || !isVisible) {
      wakeRef.current = null;
      return;
    }

    acquireVisualizer();
    let disposed = false;
    let rafId = 0;
    let lastW = 0;
    let lastH = 0;
    let samples: PerimeterSample[] = [];
    let bolts: LightningBolt[] = [];
    let lastBoltAt = 0;

    let curC1: RgbTuple = [94, 181, 255];
    let curC2: RgbTuple = [46, 214, 161];
    let curC3: RgbTuple = [120, 90, 246];
    let curBright = 0.8;
    let curBeatGain = 0.6;
    let initialized = false;
    let lastTs = performance.now();
    let phase = 0;
    let restingDim = propsRef.current.isPlaying ? 1 : 0.24;
    let pausedSettledFrames = 0;

    const startLoop = () => {
      if (disposed || document.hidden || rafId !== 0) return;
      pausedSettledFrames = 0;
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

      if (!canvas || curMode === 'off') {
        rafId = 0;
        return;
      }

      const cssW = canvas.clientWidth || window.innerWidth;
      const cssH = canvas.clientHeight || window.innerHeight;
      if (Math.abs(cssW - lastW) > 2 || Math.abs(cssH - lastH) > 2) {
        const dpr = Math.min(1.5, window.devicePixelRatio || 1);
        canvas.width = Math.max(1, Math.round(cssW * dpr));
        canvas.height = Math.max(1, Math.round(cssH * dpr));
        lastW = cssW;
        lastH = cssH;
        const ctx = canvas.getContext('2d');
        ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
        samples = buildRoundedRectPerimeter(cssW, cssH, 34, 148);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx || samples.length === 0) {
        rafId = window.requestAnimationFrame(draw);
        return;
      }

      const dt = Math.min(0.08, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const frame = visualizerBridge.step(now, playing, metaMoodRef.current);
      const mood = classifyLiveMood(
        metaMoodRef.current,
        frame.calmness,
        frame.energy,
        frame.beat,
        frame.liveFrames,
      );
      visualizerBridge.setMood(mood);

      const art = artColorsRef.current || {
        primary: pal.primaryRgb.split(',').map(Number) as RgbTuple,
        secondary: pal.secondaryRgb.split(',').map(Number) as RgbTuple,
        shadow: pal.tertiaryRgb.split(',').map(Number) as RgbTuple,
      };
      const targetPal = buildMoodPalette(mood, art);
      if (!initialized) {
        curC1 = targetPal.c1;
        curC2 = targetPal.c2;
        curC3 = targetPal.c3;
        curBright = targetPal.baseBrightness;
        curBeatGain = targetPal.beatGain;
        initialized = true;
      } else {
        const alpha = 1 - Math.exp(-dt / 0.9);
        curC1 = mixRgb(curC1, targetPal.c1, alpha);
        curC2 = mixRgb(curC2, targetPal.c2, alpha);
        curC3 = mixRgb(curC3, targetPal.c3, alpha);
        curBright += (targetPal.baseBrightness - curBright) * alpha;
        curBeatGain += (targetPal.beatGain - curBeatGain) * alpha;
      }

      const userGain = Math.max(0.5, Math.min(2.0, curPct / 100));
      const modeGain = curMode === 'subtle' ? 0.60 : 1.08;
      const gain = userGain * modeGain;

      const speed =
        mood === 'sad'
          ? 0.95 + frame.mid * 0.9
          : mood === 'hype'
            ? 2.2 + frame.energy * 3.0 + frame.beat * 2.2
            : 1.45 + frame.bass * 1.4;
      phase += dt * speed * (playing ? 1 : 0.25);

      ctx.clearRect(0, 0, cssW, cssH);
      ctx.globalCompositeOperation = 'lighter';

      // Draw dual layered smooth harmonic liquid plasma waves around all 4 edges & rounded corners
      const drawWave = (
        freqA: number,
        freqB: number,
        phaseMul: number,
        baseAmp: number,
        thickness: number,
        colorRgb: RgbTuple,
        alpha: number,
      ) => {
        const n = samples.length;
        ctx.beginPath();
        for (let i = 0; i <= n; i += 1) {
          const p = samples[i % n];
          const theta = p.s * Math.PI * 2;
          const h1 = Math.sin(theta * freqA + phase * phaseMul);
          const h2 = Math.cos(theta * freqB - phase * phaseMul * 0.72);
          const h3 = Math.sin(theta * (freqA + freqB) * 0.5 + phase * 1.4);
          const energyBoost =
            mood === 'sad'
              ? 0.5 + frame.mid * 0.85
              : 0.5 + frame.bass * 0.95 + frame.beat * 0.65 * curBeatGain;
          const amp = Math.max(3, baseAmp * energyBoost * Math.min(1.45, gain));
          const dist = Math.max(1, 2.5 + (0.5 + 0.34 * h1 + 0.24 * h2 + 0.16 * h3) * amp);
          const px = p.x + p.nx * dist;
          const py = p.y + p.ny * dist;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();

        // Soft outer plasma glow stroke
        ctx.lineWidth = thickness * 2.8;
        ctx.strokeStyle = `rgba(${rgbToCss(colorRgb)}, ${(alpha * 0.34).toFixed(3)})`;
        ctx.stroke();

        // Crisp luminous inner wave ribbon
        ctx.lineWidth = thickness;
        ctx.strokeStyle = `rgba(${rgbToCss(colorRgb)}, ${Math.min(0.95, alpha).toFixed(3)})`;
        ctx.stroke();
      };

      const targetDim = playing ? 1 : 0.24;
      restingDim += (targetDim - restingDim) * (1 - Math.exp(-dt / (playing ? 0.22 : 0.35)));
      const wAlpha1 = Math.min(0.92, (0.36 + frame.bass * 0.38 + frame.beat * 0.28) * curBright * gain * 0.72 * restingDim);
      const wAlpha2 = Math.min(0.84, (0.28 + frame.mid * 0.42 + frame.energy * 0.22) * curBright * gain * 0.64 * restingDim);

      drawWave(4, 9, 1.0, mood === 'sad' ? 14 : mood === 'hype' ? 22 : 16, 2.6, curC1, wAlpha1);
      drawWave(6, 13, -1.35, mood === 'sad' ? 11 : mood === 'hype' ? 17 : 13, 1.8, curC2, wAlpha2);

      // Corner & edge lightning arcs on strong beats (NEVER in sad mood!)
      if (
        playing &&
        mood !== 'sad' &&
        (mood === 'hype' ? frame.beat > 0.32 : frame.beat > 0.56) &&
        now - lastBoltAt > (mood === 'hype' ? 210 : 480)
      ) {
        lastBoltAt = now;
        const cornerStarts = [
          Math.floor(samples.length * 0.21), // top-right
          Math.floor(samples.length * 0.46), // bottom-right
          Math.floor(samples.length * 0.71), // bottom-left
          Math.floor(samples.length * 0.96), // top-left
        ];
        const boltCount = mood === 'hype' && curMode === 'vibrant' ? 4 : 2;
        const shuffledCorners = [...cornerStarts].sort(() => Math.random() - 0.5).slice(0, boltCount);
        const span = Math.max(8, Math.floor(samples.length * 0.14));
        const jagged = (mood === 'hype' ? 32 : 20) * Math.min(1.4, userGain);

        for (const startIdx of shuffledCorners) {
          const { main, branch } = buildBoltAlongSamples(samples, startIdx, span, jagged);
          bolts.push({
            points: main,
            branches: branch.length > 1 ? [branch] : [],
            bornAt: now,
            durationMs: 185 + Math.random() * 75,
            color: Math.random() > 0.45 ? rgbToCss(curC1) : rgbToCss(curC2),
          });
        }
      }

      // Render & decay lightning arcs cleanly over ~180–260ms
      if (bolts.length > 0) {
        bolts = bolts.filter((b) => now - b.bornAt < b.durationMs);
        for (const b of bolts) {
          const life = 1 - (now - b.bornAt) / b.durationMs;
          const a = Math.max(0, Math.min(1, life * life * gain * 0.85));

          const strokePoly = (pts: Array<{ x: number; y: number }>, width: number, stroke: string) => {
            if (pts.length < 2) return;
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
            ctx.lineWidth = width;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.strokeStyle = stroke;
            ctx.stroke();
          };

          // Saturated album-art outer glow + bright white-hot inner core
          strokePoly(b.points, 7.5, `rgba(${b.color}, ${(a * 0.42).toFixed(3)})`);
          strokePoly(b.points, 3.2, `rgba(${b.color}, ${(a * 0.85).toFixed(3)})`);
          strokePoly(b.points, 1.35, `rgba(255, 255, 255, ${(a * 0.96).toFixed(3)})`);
          for (const br of b.branches) {
            strokePoly(br, 3.6, `rgba(${b.color}, ${(a * 0.35).toFixed(3)})`);
            strokePoly(br, 1.1, `rgba(255, 255, 255, ${(a * 0.72).toFixed(3)})`);
          }
        }
      }

      // Also draw a subtle ambient perimeter glow on sad mood
      if (mood === 'sad') {
        ctx.globalCompositeOperation = 'screen';
        ctx.lineWidth = 10;
        ctx.strokeStyle = `rgba(${rgbToCss(curC3)}, ${(0.18 * gain * restingDim).toFixed(3)})`;
        ctx.strokeRect(2, 2, cssW - 4, cssH - 4);
      }

      if (!playing) {
        pausedSettledFrames += 1;
        if (pausedSettledFrames > 45 && bolts.length === 0 && Math.abs(restingDim - targetDim) < 0.015) {
          // Settled cleanly while paused: stop rAF until resumed
          return;
        }
      } else {
        pausedSettledFrames = 0;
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
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 w-full h-full z-[2]"
    />
  );
}
