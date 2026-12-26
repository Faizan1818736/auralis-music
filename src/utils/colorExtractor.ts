import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { ExtractedPalette } from '../types/music';

export interface AdaptivePalette extends ExtractedPalette {
  highlight: string;
  ambientGlow: string;
  highlightRgb: string;
  ambientGlowRgb: string;
}

const MAX_CACHE_ENTRIES = 100;
const CANVAS_SIZE = 48;
const HUE_BUCKET_COUNT = 36; // 10 deg each

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h * 360, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = (((h % 360) + 360) % 360) / 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, hn + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, hn) * 255),
    Math.round(hue2rgb(p, q, hn - 1 / 3) * 255),
  ];
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

function makeAdaptivePalette(
  pRgb: [number, number, number],
  sRgb: [number, number, number],
  primaryHue: number,
  primarySat: number,
): AdaptivePalette {
  const [r1, g1, b1] = pRgb;
  const [r2, g2, b2] = sRgb;

  // Highlight: luminous light tint of primary for the center wave spine
  const [hr, hg, hb] = hslToRgb(primaryHue, clamp(primarySat * 0.65, 0.48, 0.62), 0.84);

  // Ambient glow: deep rich primary (~L 0.36) blended subtly with secondary
  const [ar0, ag0, ab0] = hslToRgb(primaryHue, clamp(primarySat, 0.55, 0.9), 0.36);
  const ar = Math.round(ar0 * 0.78 + r2 * 0.22);
  const ag = Math.round(ag0 * 0.78 + g2 * 0.22);
  const ab = Math.round(ab0 * 0.78 + b2 * 0.22);

  return {
    primary: `rgb(${r1}, ${g1}, ${b1})`,
    secondary: `rgb(${r2}, ${g2}, ${b2})`,
    tertiary: `rgb(${ar}, ${ag}, ${ab})`,
    highlight: `rgb(${hr}, ${hg}, ${hb})`,
    ambientGlow: `rgb(${ar}, ${ag}, ${ab})`,
    primaryRgb: `${r1}, ${g1}, ${b1}`,
    secondaryRgb: `${r2}, ${g2}, ${b2}`,
    tertiaryRgb: `${ar}, ${ag}, ${ab}`,
    highlightRgb: `${hr}, ${hg}, ${hb}`,
    ambientGlowRgb: `${ar}, ${ag}, ${ab}`,
  };
}

function makeMonochromeAnalogous(h1: number, s1: number, l1: number): AdaptivePalette {
  const pS = clamp(s1, 0.65, 0.92);
  const pL = clamp(l1, 0.52, 0.68);
  const [r1, g1, b1] = hslToRgb(h1, pS, pL);
  // Tight harmonious analogous shade (±20 deg, NEVER +90..120 deg into unrelated green!)
  const sH = (h1 + 20) % 360;
  const sS = clamp(pS * 0.92, 0.58, 0.88);
  const sL = pL > 0.6 ? pL - 0.1 : pL + 0.06;
  const [r2, g2, b2] = hslToRgb(sH, sS, clamp(sL, 0.44, 0.68));
  return makeAdaptivePalette([r1, g1, b1], [r2, g2, b2], h1, pS);
}

const DEFAULT_ADAPTIVE_PALETTE: AdaptivePalette = makeMonochromeAnalogous(210, 0.82, 0.60);

export function deterministicPalette(seed: string): AdaptivePalette {
  if (!seed) return DEFAULT_ADAPTIVE_PALETTE;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hue = Math.abs(hash) % 360;
  const sat = 0.72 + ((Math.abs(hash >> 4) % 18) / 100);
  const light = 0.56 + ((Math.abs(hash >> 8) % 10) / 100);
  return makeMonochromeAnalogous(hue, sat, light);
}

// LRU palette cache (max 100 URLs)
const paletteCache = new Map<string, AdaptivePalette>();

function cacheGet(key: string): AdaptivePalette | undefined {
  const val = paletteCache.get(key);
  if (!val) return undefined;
  // Refresh LRU recency
  paletteCache.delete(key);
  paletteCache.set(key, val);
  return val;
}

function cacheSet(key: string, val: AdaptivePalette): void {
  if (!key) return;
  if (paletteCache.has(key)) {
    paletteCache.delete(key);
  } else if (paletteCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = paletteCache.keys().next().value;
    if (oldest) paletteCache.delete(oldest);
  }
  paletteCache.set(key, val);
}

/**
 * Loads an image and reads its 48×48 RGBA pixel buffer.
 * First attempts standard CORS-enabled `Image` (`crossOrigin = 'anonymous'`).
 * Returns `null` if blocked by CORS / tainted canvas / timeout.
 */
function readImagePixelsViaCors(imageUrl: string, size = CANVAS_SIZE): Promise<Uint8ClampedArray | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    let settled = false;

    const done = (pixels: Uint8ClampedArray | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(pixels);
    };

    const timer = window.setTimeout(() => done(null), 3200);

    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          done(null);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        // Throws SecurityError when canvas is tainted by missing CDN CORS headers
        const { data } = ctx.getImageData(0, 0, size, size);
        done(data);
      } catch {
        done(null);
      }
    };

    img.onerror = () => done(null);
    img.src = imageUrl;
  });
}

/**
 * Native Android zero-CORS fallback: fetches image bytes via `CapacitorHttp.get`
 * (outside WebView CORS restrictions) and decodes the data URI onto a 48×48 canvas.
 */
async function readImagePixelsViaNativeHttp(
  imageUrl: string,
  size = CANVAS_SIZE,
): Promise<Uint8ClampedArray | null> {
  if (!Capacitor.isNativePlatform() || !/^https?:\/\//i.test(imageUrl)) {
    return null;
  }
  try {
    const res = await CapacitorHttp.get({
      url: imageUrl,
      responseType: 'blob',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36',
      },
      connectTimeout: 5500,
      readTimeout: 5500,
    });
    if (res.status < 200 || res.status >= 300 || !res.data) return null;

    let dataUrl = '';
    if (typeof res.data === 'string') {
      const clean = res.data.replace(/\s+/g, '');
      if (clean.startsWith('data:')) {
        dataUrl = clean;
      } else {
        const rawCt =
          (res.headers?.['content-type'] || res.headers?.['Content-Type'] || 'image/jpeg')
            .split(';')[0]
            .trim() || 'image/jpeg';
        const mime = rawCt.startsWith('image/') ? rawCt : 'image/jpeg';
        dataUrl = `data:${mime};base64,${clean}`;
      }
    } else if (res.data instanceof Blob) {
      dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(res.data);
      });
    }

    if (!dataUrl) return null;

    return await new Promise<Uint8ClampedArray | null>((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      let settled = false;
      const done = (px: Uint8ClampedArray | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(px);
      };
      const timer = window.setTimeout(() => done(null), 2500);

      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) {
            done(null);
            return;
          }
          ctx.drawImage(img, 0, 0, size, size);
          const { data } = ctx.getImageData(0, 0, size, size);
          done(data);
        } catch {
          done(null);
        }
      };
      img.onerror = () => done(null);
      img.src = dataUrl;
    });
  } catch {
    return null;
  }
}

/**
 * Extracts a genuine 2-color vibrant adaptive palette from a 48×48 RGBA pixel grid
 * using 36-bucket (10°) HSL hue quantization.
 */
function quantizePixelsToPalette(data: Uint8ClampedArray): AdaptivePalette | null {
  const buckets = Array.from({ length: HUE_BUCKET_COUNT }, () => ({
    count: 0,
    weight: 0,
    hSin: 0,
    hCos: 0,
    sSum: 0,
    lSum: 0,
    vibSum: 0,
  }));

  let totalColorfulWeight = 0;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 180) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const [h, s, l] = rgbToHsl(r, g, b);

    // Filter out near-black, near-white, and dull gray pixels
    if (l < 0.12 || l > 0.90 || s < 0.16) continue;

    // Favor rich mid-bright luminance (0.32..0.72)
    let vibranceFactor = 1.0;
    if (l < 0.32) {
      vibranceFactor = 0.45 + ((l - 0.12) / 0.20) * 0.55;
    } else if (l > 0.72) {
      vibranceFactor = 0.45 + ((0.90 - l) / 0.18) * 0.55;
    } else {
      vibranceFactor = 1.0 + (1 - Math.abs(l - 0.52) / 0.20) * 0.25;
    }

    // Down-weight muted beige / skin-tone noise so bold crimson, blue, cyan, gold win
    let pixelWeight = 1.0 * vibranceFactor;
    if (h >= 15 && h <= 42 && s < 0.42) {
      pixelWeight *= 0.28;
    }

    const idx = Math.floor(h / 10) % HUE_BUCKET_COUNT;
    const bucket = buckets[idx];
    const rad = (h * Math.PI) / 180;
    bucket.count += 1;
    bucket.weight += pixelWeight;
    bucket.hSin += Math.sin(rad) * pixelWeight;
    bucket.hCos += Math.cos(rad) * pixelWeight;
    bucket.sSum += s * pixelWeight;
    bucket.lSum += l * pixelWeight;
    bucket.vibSum += vibranceFactor * pixelWeight;
    totalColorfulWeight += pixelWeight;
  }

  if (totalColorfulWeight < 4) return null;

  const scored = buckets
    .map((b) => {
      if (b.weight <= 0) return null;
      const avgSat = b.sSum / b.weight;
      const avgLum = b.lSum / b.weight;
      const avgVib = b.vibSum / b.weight;
      const hue = ((Math.atan2(b.hSin, b.hCos) * 180) / Math.PI + 360) % 360;
      const popShare = b.weight / totalColorfulWeight;
      // Exact requested scoring: populationWeight * (avgSaturation ^ 1.8) * vibranceFactor
      const score = popShare * Math.pow(avgSat, 1.8) * avgVib;
      return { hue, avgSat, avgLum, popShare, score };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return null;

  // Primary color: highest-scoring bucket, lifted into neon-friendly dark-UI range
  const top = scored[0];
  const pH = top.hue;
  const pS = clamp(Math.max(top.avgSat, 0.65), 0.65, 0.94);
  const pL = clamp(top.avgLum, 0.52, 0.68);
  const pRgb = hslToRgb(pH, pS, pL);

  // Secondary color: highest-scoring REAL second bucket (>= 2.5% population, >= 32° away)
  const second = scored.find(
    (entry) => entry.popShare >= 0.025 && hueDistance(entry.hue, pH) >= 32,
  );

  if (second) {
    const sH = second.hue;
    const sS = clamp(Math.max(second.avgSat, 0.62), 0.62, 0.92);
    const sL = clamp(second.avgLum, 0.50, 0.66);
    const sRgb = hslToRgb(sH, sS, sL);
    return makeAdaptivePalette(pRgb, sRgb, pH, pS);
  }

  // Truly monochrome cover fallback: tight analogous shade (±20°), NEVER +90°..+120° green!
  return makeMonochromeAnalogous(pH, pS, pL);
}

/**
 * CORS-proof adaptive palette extractor:
 * 1. Checks in-memory LRU cache (max 100 URLs).
 * 2. Tries CORS `Image` -> 48×48 offscreen canvas.
 * 3. Falls back to `CapacitorHttp.get` base64 data URI on native Android so YouTube & JioSaavn
 *    covers ALWAYS yield real pixels with zero SecurityError fallbacks.
 */
export async function extractAdaptivePalette(
  imageUrl: string | undefined,
  fallbackSeed = '',
): Promise<AdaptivePalette> {
  if (!imageUrl) return deterministicPalette(fallbackSeed);
  const cached = cacheGet(imageUrl);
  if (cached) return cached;

  let pixels: Uint8ClampedArray | null = null;

  // Data URLs decode locally with zero CORS issues
  if (imageUrl.startsWith('data:')) {
    pixels = await readImagePixelsViaCors(imageUrl, CANVAS_SIZE);
  } else {
    pixels = await readImagePixelsViaCors(imageUrl, CANVAS_SIZE);
    if (!pixels && Capacitor.isNativePlatform()) {
      pixels = await readImagePixelsViaNativeHttp(imageUrl, CANVAS_SIZE);
    }
  }

  const palette = pixels ? quantizePixelsToPalette(pixels) : null;
  if (palette) {
    cacheSet(imageUrl, palette);
    return palette;
  }

  const fb = deterministicPalette(fallbackSeed || imageUrl);
  // Only cache fallback when we're not on native waiting for transient network error
  if (!Capacitor.isNativePlatform() || !/^https?:\/\//i.test(imageUrl)) {
    cacheSet(imageUrl, fb);
  }
  return fb;
}

export async function extractPaletteFromImage(
  imageUrl: string,
  fallbackSeed = '',
): Promise<AdaptivePalette> {
  return extractAdaptivePalette(imageUrl, fallbackSeed);
}

export { DEFAULT_ADAPTIVE_PALETTE };
