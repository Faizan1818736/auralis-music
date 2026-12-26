import type { ExtractedPalette, Track } from '../types/music';
import { getCachedTrackMoodFeatures } from '../services/reccoBeatsApi';

export type LightingMood = 'sad' | 'romantic' | 'hype';

export type RgbTuple = [number, number, number];

export interface ArtworkColors {
  primary: RgbTuple;
  secondary: RgbTuple;
  shadow: RgbTuple;
}

export interface MoodPalette {
  mood: LightingMood;
  c1: RgbTuple;
  c2: RgbTuple;
  c3: RgbTuple;
  baseBrightness: number;
  breathPeriodSec: number;
  beatGain: number;
}

const SAD_RE =
  /\b(sad|heartbreak|broken|alone|lonely|cry|tears|dard|tanhai|judai|bewafa|alvida|khamoshi|yaad|miss\s+you|goodbye|hurt|pain|regret|grief|sorrow|melanchol|slowed|reverb|empty|numb|goodbye|farewell|lost|raining|rain\s+song|dark)\b/i;

const ROMANTIC_RE =
  /\b(love|romantic|ishq|pyaar|pyar|mohabbat|dil|sanam|jaan|acoustic|unplugged|lo-?fi|chill|soft|lullaby|midnight|sunset|warm|velvet|gentle|ballad|dreamy|serenade|moonlight|whisper|tender|intimate|guitar|piano|mehboob|saath|tum|khwab)\b/i;

const HYPE_RE =
  /\b(party|dance|club|remix|dj|phonk|bass|drop|edm|trap|workout|gym|hype|banger|anthem|nach|beat|electro|techno|house|rave|drill|rap|hip\s*hop|fast|sped\s*up|turbo|energy|lit|fire|crazy|rock|metal)\b/i;

const artworkColorCache = new Map<string, ArtworkColors>();

export function parseRgbString(rgbStr: string | undefined, fallback: RgbTuple): RgbTuple {
  if (!rgbStr) return fallback;
  const parts = rgbStr.split(',').map((n) => Math.max(0, Math.min(255, Math.round(Number(n.trim())))));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return fallback;
  return [parts[0], parts[1], parts[2]];
}

export function mixRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

export function rgbToCss(c: RgbTuple): string {
  return `${c[0]}, ${c[1]}, ${c[2]}`;
}

function rgbSaturation(c: RgbTuple): number {
  const max = Math.max(c[0], c[1], c[2]) / 255;
  const min = Math.min(c[0], c[1], c[2]) / 255;
  if (max <= 0) return 0;
  return (max - min) / max;
}

function boostSaturation(c: RgbTuple, amount = 0.25): RgbTuple {
  const lum = c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114;
  return [
    Math.max(0, Math.min(255, Math.round(lum + (c[0] - lum) * (1 + amount)))),
    Math.max(0, Math.min(255, Math.round(lum + (c[1] - lum) * (1 + amount)))),
    Math.max(0, Math.min(255, Math.round(lum + (c[2] - lum) * (1 + amount)))),
  ];
}

function fallbackColorsFromPalette(palette: ExtractedPalette): ArtworkColors {
  const primary = parseRgbString(palette.primaryRgb, [94, 181, 255]);
  const secondary = parseRgbString(palette.secondaryRgb, [46, 214, 161]);
  const shadow = mixRgb(parseRgbString(palette.tertiaryRgb, [24, 34, 68]), [12, 16, 30], 0.55);
  return { primary, secondary, shadow };
}

/**
 * Extracts 3 colors (primary, secondary, shadow tone) from artwork via a tiny 24x24 canvas.
 * Cached per track ID; cleanly falls back to the active Auralis theme palette on CORS errors.
 */
export async function extractArtworkMoodColors(
  trackId: string,
  artworkUrl: string | undefined,
  fallbackPalette: ExtractedPalette,
): Promise<ArtworkColors> {
  if (trackId && artworkColorCache.has(trackId)) {
    return artworkColorCache.get(trackId)!;
  }
  const fallback = fallbackColorsFromPalette(fallbackPalette);
  if (!artworkUrl) return fallback;

  return new Promise<ArtworkColors>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    let done = false;
    const finish = (colors: ArtworkColors) => {
      if (done) return;
      done = true;
      if (trackId) {
        if (artworkColorCache.size > 80) {
          const oldest = artworkColorCache.keys().next().value;
          if (oldest) artworkColorCache.delete(oldest);
        }
        artworkColorCache.set(trackId, colors);
      }
      resolve(colors);
    };

    const timer = window.setTimeout(() => finish(fallback), 2500);

    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const size = 24;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          finish(fallback);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        // Simple 6-bucket hue/lum selection for dominant vibrant + secondary + shadow tone
        const buckets = new Map<number, { r: number; g: number; b: number; w: number; n: number }>();
        let darkR = 0;
        let darkG = 0;
        let darkB = 0;
        let darkN = 0;

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const a = data[i + 3];
          if (a < 180) continue;
          const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;

          if (lum < 0.28) {
            darkR += r;
            darkG += g;
            darkB += b;
            darkN += 1;
            continue;
          }
          if (lum > 0.92) continue;

          const sat = rgbSaturation([r, g, b]);
          const qKey = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
          const weight = 0.35 + sat * 1.65;
          const cur = buckets.get(qKey);
          if (cur) {
            cur.r += r * weight;
            cur.g += g * weight;
            cur.b += b * weight;
            cur.w += weight;
            cur.n += 1;
          } else {
            buckets.set(qKey, { r: r * weight, g: g * weight, b: b * weight, w: weight, n: 1 });
          }
        }

        const ranked = Array.from(buckets.values())
          .sort((a, b) => b.w - a.w)
          .map((e) => [
            Math.round(e.r / e.w),
            Math.round(e.g / e.w),
            Math.round(e.b / e.w),
          ] as RgbTuple);

        const primary = ranked[0] ? boostSaturation(ranked[0], 0.18) : fallback.primary;
        let secondary = ranked[1] ? boostSaturation(ranked[1], 0.15) : fallback.secondary;
        // Ensure secondary is visibly distinct from primary
        if (
          Math.abs(secondary[0] - primary[0]) +
            Math.abs(secondary[1] - primary[1]) +
            Math.abs(secondary[2] - primary[2]) <
          65
        ) {
          secondary = ranked[2] || mixRgb(primary, fallback.secondary, 0.55);
        }

        const shadow: RgbTuple =
          darkN > 0
            ? [Math.round(darkR / darkN), Math.round(darkG / darkN), Math.round(darkB / darkN)]
            : mixRgb(primary, [10, 14, 28], 0.72);

        finish({ primary, secondary, shadow });
      } catch {
        // CORS taint or decode error -> clean fallback
        finish(fallback);
      }
    };

    img.onerror = () => {
      window.clearTimeout(timer);
      finish(fallback);
    };

    img.src = artworkUrl;
  });
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): RgbTuple {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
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
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function liftVividGlowRgb(c: RgbTuple): RgbTuple {
  const [h, s, l] = rgbToHsl(c[0], c[1], c[2]);
  const nextS = Math.max(0.7, Math.min(0.95, s));
  const nextL = Math.max(0.5, Math.min(0.65, l));
  return hslToRgb(h, nextS, nextL);
}

const glowColorCache = new Map<string, RgbTuple>();

/**
 * Samples artwork once per track on a 32x32 offscreen canvas (separate CORS Image).
 * Lifts vivid dominant color to saturation >= 70% and lightness 50–65%.
 * Falls back to the provided theme accent RGB on failure or near-grayscale art.
 */
export async function extractVibrantGlowColor(
  trackId: string,
  artworkUrl: string | undefined,
  fallbackAccentRgb: RgbTuple,
): Promise<RgbTuple> {
  if (trackId && glowColorCache.has(trackId)) {
    return glowColorCache.get(trackId)!;
  }
  if (!artworkUrl) return liftVividGlowRgb(fallbackAccentRgb);

  return new Promise<RgbTuple>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    let settled = false;
    const finish = (rgb: RgbTuple, cacheIt: boolean) => {
      if (settled) return;
      settled = true;
      if (cacheIt && trackId) {
        if (glowColorCache.size > 100) {
          const oldest = glowColorCache.keys().next().value;
          if (oldest) glowColorCache.delete(oldest);
        }
        glowColorCache.set(trackId, rgb);
      }
      resolve(rgb);
    };

    const timer = window.setTimeout(() => finish(liftVividGlowRgb(fallbackAccentRgb), false), 2500);

    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const size = 32;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          finish(liftVividGlowRgb(fallbackAccentRgb), false);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let wSum = 0;
        let vividPixels = 0;

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 180) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const [, s, l] = rgbToHsl(r, g, b);
          if (l < 0.14 || l > 0.92) continue;
          if (s >= 0.18) {
            vividPixels += 1;
            const w = s * s * (1 - Math.abs(l - 0.5) * 1.4) + 0.05;
            rSum += r * w;
            gSum += g * w;
            bSum += b * w;
            wSum += w;
          }
        }

        // Near-grayscale artwork -> fall back cleanly to active theme accent
        if (vividPixels < 12 || wSum <= 0.1) {
          finish(liftVividGlowRgb(fallbackAccentRgb), true);
          return;
        }

        const avg: RgbTuple = [
          Math.round(rSum / wSum),
          Math.round(gSum / wSum),
          Math.round(bSum / wSum),
        ];
        finish(liftVividGlowRgb(avg), true);
      } catch {
        finish(liftVividGlowRgb(fallbackAccentRgb), false);
      }
    };

    img.onerror = () => {
      window.clearTimeout(timer);
      finish(liftVividGlowRgb(fallbackAccentRgb), false);
    };

    img.src = artworkUrl;
  });
}

/**
 * Computes static metadata mood bias from title/artist/album/lyrics text
 * optionally refined by non-blocking cached ReccoBeats audio features.
 */
export function detectMetadataMood(track: Track | null, lyricsHint?: string): LightingMood {
  if (!track) return 'romantic';
  const haystack = `${track.title || ''} ${track.artist || ''} ${track.album || ''} ${(lyricsHint || '').slice(0, 260)}`;

  let sadScore = SAD_RE.test(haystack) ? 2 : 0;
  let romScore = ROMANTIC_RE.test(haystack) ? 2 : 0;
  let hypeScore = HYPE_RE.test(haystack) ? 2 : 0;

  // Extra gentle cues
  if (/arijit|atif|jubin|darshan|jagjit|shreya/i.test(track.artist || '')) {
    romScore += 1;
  }
  if (/slowed|reverb|sad|hurt/i.test(track.title || '')) {
    sadScore += 2;
  }
  if (/phonk|remix|dj|club|workout/i.test(track.title || '')) {
    hypeScore += 2;
  }

  // Non-blocking ReccoBeats cached audio features refinement
  const feat = getCachedTrackMoodFeatures(track);
  if (feat) {
    if (typeof feat.valence === 'number' && typeof feat.energy === 'number') {
      if (feat.valence < 0.35 && feat.energy < 0.52) sadScore += 2.2;
      else if (feat.energy >= 0.72 && (feat.tempo ?? 0) >= 112) hypeScore += 2.4;
      else if ((feat.acousticness ?? 0) >= 0.45 || (feat.valence >= 0.35 && feat.energy < 0.65)) {
        romScore += 1.8;
      }
    }
  }

  if (sadScore > romScore && sadScore >= hypeScore) return 'sad';
  if (hypeScore > romScore && hypeScore > sadScore) return 'hype';
  if (romScore > 0) return 'romantic';
  return 'romantic';
}

/**
 * Classifies live lighting mood by blending metadata prior with native audio `calmness`,
 * `energy`, and `beat` density.
 */
export function classifyLiveMood(
  metaMood: LightingMood,
  calmness: number,
  energy: number,
  beat: number,
  hasLiveSignal: boolean,
): LightingMood {
  if (!hasLiveSignal) return metaMood;

  let sad = metaMood === 'sad' ? 0.42 : 0.08;
  let romantic = metaMood === 'romantic' ? 0.38 : 0.14;
  let hype = metaMood === 'hype' ? 0.42 : 0.08;

  // Calm / quiet / slow passages strongly push toward `sad`
  if (calmness > 0.62 && energy < 0.38) {
    sad += 0.55 * (calmness - 0.5);
  } else if (calmness > 0.48) {
    romantic += 0.32;
  }

  // Energetic, beat-dense passages push toward `hype`
  if (energy > 0.55 || (calmness < 0.38 && beat > 0.3)) {
    hype += 0.55 * Math.max(energy - 0.4, 0.25);
  }

  // Balanced warm passages favor `romantic`
  if (calmness >= 0.35 && calmness <= 0.68 && energy >= 0.24 && energy <= 0.62) {
    romantic += 0.26;
  }

  if (sad >= romantic && sad >= hype) return 'sad';
  if (hype >= romantic && hype > sad) return 'hype';
  return 'romantic';
}

/**
 * Generates mood-specific target RGB triples & motion profile from extracted artwork colors.
 */
export function buildMoodPalette(mood: LightingMood, art: ArtworkColors): MoodPalette {
  if (mood === 'sad') {
    // Rich, unmistakably visible deep indigo / ocean-blue / cool violet mist
    return {
      mood: 'sad',
      c1: mixRgb([58, 108, 255], boostSaturation(art.primary, 0.25), 0.28),
      c2: mixRgb([36, 152, 232], boostSaturation(art.secondary, 0.2), 0.24),
      c3: mixRgb([118, 78, 238], art.shadow, 0.18),
      baseBrightness: 0.68, // clearly visible 0.55–0.80 mist presence
      breathPeriodSec: 6.4,
      beatGain: 0.28, // gentle surge, zero harsh strobing
    };
  }

  if (mood === 'hype') {
    // Boosted-saturation vibrant album-art colors with punchy beat response
    return {
      mood: 'hype',
      c1: boostSaturation(art.primary, 0.52),
      c2: boostSaturation(art.secondary, 0.48),
      c3: boostSaturation(mixRgb(art.primary, art.secondary, 0.5), 0.45),
      baseBrightness: 0.96,
      breathPeriodSec: 3.1,
      beatGain: 1.0,
    };
  }

  // Romantic / Acoustic / Lo-Fi: luminous warm amber, rose, and copper aurora waves
  return {
    mood: 'romantic',
    c1: mixRgb([255, 148, 86], boostSaturation(art.primary, 0.3), 0.34), // warm copper / amber
    c2: mixRgb([246, 98, 146], boostSaturation(art.secondary, 0.28), 0.30), // luminous rose
    c3: mixRgb([196, 86, 186], art.primary, 0.26), // velvet dusk glow
    baseBrightness: 0.80,
    breathPeriodSec: 4.8,
    beatGain: 0.58,
  };
}

function rgbToHsl(c: RgbTuple): [number, number, number] {
  const r = c[0] / 255;
  const g = c[1] / 255;
  const b = c[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): RgbTuple {
  const hue = ((h % 1) + 1) % 1;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const conv = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [Math.round(conv(hue + 1 / 3) * 255), Math.round(conv(hue) * 255), Math.round(conv(hue - 1 / 3) * 255)];
}

export interface WaveColorPair {
  primary: RgbTuple;
  secondary: RgbTuple;
  core: RgbTuple;
}

/**
 * Ensures two vivid, harmonious yet contrasting RGB colors derived from the active song's artwork
 * so even dark or muted album covers produce crisp, luminous vertical light rays.
 */
export function buildWavePalette(mood: LightingMood, art: ArtworkColors): WaveColorPair {
  const [h1, s1, l1] = rgbToHsl(art.primary);
  const [h2, s2, l2] = rgbToHsl(art.secondary);

  const satFloor = mood === 'hype' ? 0.78 : mood === 'sad' ? 0.62 : 0.70;
  const lumMin = mood === 'sad' ? 0.50 : 0.56;
  const lumMax = mood === 'hype' ? 0.68 : 0.64;

  const pH = mood === 'sad' ? h1 * 0.35 + 0.60 * 0.65 : h1;
  const pS = Math.max(satFloor, Math.min(0.96, s1 + 0.22));
  const pL = Math.max(lumMin, Math.min(lumMax, l1 + 0.14));

  // If artwork secondary hue is too close to primary, shift ~0.16..0.38 around the wheel for crisp contrast
  let hueDiff = Math.abs(h2 - pH);
  if (hueDiff > 0.5) hueDiff = 1 - hueDiff;
  const secHue =
    hueDiff < 0.08
      ? mood === 'sad'
        ? pH - 0.12
        : pH + 0.28
      : mood === 'sad'
        ? h2 * 0.35 + 0.52 * 0.65
        : h2;
  const secS = Math.max(satFloor * 0.92, Math.min(0.95, s2 + 0.20));
  const secL = Math.max(lumMin - 0.02, Math.min(lumMax - 0.02, l2 + 0.12));

  const primary = hslToRgb(pH, pS, pL);
  const secondary = hslToRgb(secHue, secS, secL);
  const core = mixRgb(mixRgb(primary, secondary, 0.45), [255, 255, 255], 0.62);

  return { primary, secondary, core };
}
