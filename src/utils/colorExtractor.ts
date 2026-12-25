import type { ExtractedPalette } from '../types/music';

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

function makePaletteFromHues(h1: number, s1: number, l1: number): ExtractedPalette {
  const primarySat = clamp(s1, 0.58, 0.92);
  const primaryLight = clamp(l1, 0.52, 0.68);
  const [r1, g1, b1] = hslToRgb(h1, primarySat, primaryLight);
  const [r2, g2, b2] = hslToRgb(h1 + 36, clamp(primarySat * 0.9, 0.5, 0.88), clamp(primaryLight - 0.1, 0.36, 0.56));
  const [r3, g3, b3] = hslToRgb(h1 - 42, clamp(primarySat * 0.78, 0.4, 0.78), clamp(primaryLight - 0.18, 0.28, 0.46));

  return {
    primary: `rgb(${r1}, ${g1}, ${b1})`,
    secondary: `rgb(${r2}, ${g2}, ${b2})`,
    tertiary: `rgb(${r3}, ${g3}, ${b3})`,
    primaryRgb: `${r1}, ${g1}, ${b1}`,
    secondaryRgb: `${r2}, ${g2}, ${b2}`,
    tertiaryRgb: `${r3}, ${g3}, ${b3}`,
  };
}

const DEFAULT_ADAPTIVE_PALETTE: ExtractedPalette = {
  primary: '#5eb5ff',
  secondary: '#2ed6a1',
  tertiary: '#3b6df6',
  primaryRgb: '94, 181, 255',
  secondaryRgb: '46, 214, 161',
  tertiaryRgb: '59, 109, 246',
};

export function deterministicPalette(seed: string): ExtractedPalette {
  if (!seed) return DEFAULT_ADAPTIVE_PALETTE;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hue = Math.abs(hash) % 360;
  // Avoid washed-out lime/brown extremes for classy dark glass look
  const sat = 0.68 + ((Math.abs(hash >> 4) % 20) / 100);
  const light = 0.56 + ((Math.abs(hash >> 8) % 10) / 100);
  return makePaletteFromHues(hue, sat, light);
}

const paletteCache = new Map<string, ExtractedPalette>();

export async function extractPaletteFromImage(
  imageUrl: string,
  fallbackSeed = '',
): Promise<ExtractedPalette> {
  if (!imageUrl) return deterministicPalette(fallbackSeed);
  const cached = paletteCache.get(imageUrl);
  if (cached) return cached;

  return new Promise<ExtractedPalette>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    const timer = window.setTimeout(() => {
      const fb = deterministicPalette(fallbackSeed || imageUrl);
      paletteCache.set(imageUrl, fb);
      resolve(fb);
    }, 3500);

    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const size = 36;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('No 2D context');

        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        // Hue histogram (12 buckets of 30 deg) weighted by vibrancy
        const buckets = Array.from({ length: 12 }, () => ({
          weight: 0,
          hSin: 0,
          hCos: 0,
          sSum: 0,
          lSum: 0,
        }));

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 180) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const [h, s, l] = rgbToHsl(r, g, b);
          // Skip near-black, near-white, and dull grey pixels
          if (l < 0.1 || l > 0.9 || s < 0.14) continue;

          const lumWeight = 1 - Math.abs(l - 0.52) * 1.4;
          const weight = (s * 1.8 + 0.25) * Math.max(0.15, lumWeight);
          const idx = Math.floor(h / 30) % 12;
          const rad = (h * Math.PI) / 180;
          buckets[idx].weight += weight;
          buckets[idx].hSin += Math.sin(rad) * weight;
          buckets[idx].hCos += Math.cos(rad) * weight;
          buckets[idx].sSum += s * weight;
          buckets[idx].lSum += l * weight;
        }

        const sorted = [...buckets].sort((a, b) => b.weight - a.weight);
        if (sorted[0].weight <= 0.1) {
          const fb = deterministicPalette(fallbackSeed || imageUrl);
          paletteCache.set(imageUrl, fb);
          resolve(fb);
          return;
        }

        const top = sorted[0];
        const h1 = ((Math.atan2(top.hSin, top.hCos) * 180) / Math.PI + 360) % 360;
        const s1 = clamp(top.sSum / top.weight, 0.58, 0.9);
        const l1 = clamp(top.lSum / top.weight, 0.5, 0.65);

        const palette = makePaletteFromHues(h1, s1, l1);

        // If there is a distinct secondary vibrant hue, use it for richer ambient refraction
        const second = sorted.find((b, idx) => {
          if (idx === 0 || b.weight < top.weight * 0.28) return false;
          const bh = ((Math.atan2(b.hSin, b.hCos) * 180) / Math.PI + 360) % 360;
          const diff = Math.min(Math.abs(bh - h1), 360 - Math.abs(bh - h1));
          return diff > 35;
        });

        if (second) {
          const h2 = ((Math.atan2(second.hSin, second.hCos) * 180) / Math.PI + 360) % 360;
          const [r2, g2, b2] = hslToRgb(h2, clamp(second.sSum / second.weight, 0.55, 0.88), 0.52);
          palette.secondary = `rgb(${r2}, ${g2}, ${b2})`;
          palette.secondaryRgb = `${r2}, ${g2}, ${b2}`;
        }

        paletteCache.set(imageUrl, palette);
        resolve(palette);
      } catch {
        const fb = deterministicPalette(fallbackSeed || imageUrl);
        paletteCache.set(imageUrl, fb);
        resolve(fb);
      }
    };

    img.onerror = () => {
      window.clearTimeout(timer);
      const fb = deterministicPalette(fallbackSeed || imageUrl);
      paletteCache.set(imageUrl, fb);
      resolve(fb);
    };

    img.src = imageUrl;
  });
}

export { DEFAULT_ADAPTIVE_PALETTE };
