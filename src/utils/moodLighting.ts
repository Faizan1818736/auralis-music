import type { ExtractedPalette, Track } from '../types/music';
import { getCachedTrackMoodFeatures } from '../services/reccoBeatsApi';
import { extractAdaptivePalette } from './colorExtractor';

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
  const secondary = parseRgbString(palette.secondaryRgb, primary);
  const shadow = mixRgb(parseRgbString(palette.tertiaryRgb, [24, 34, 68]), [12, 16, 30], 0.55);
  return { primary, secondary, shadow };
}

/**
 * Extracts authentic 3 colors (primary, secondary, ambient shadow) via the CORS-proof
 * 36-bucket HSL extractor (uses CapacitorHttp fallback on native Android).
 */
export async function extractArtworkMoodColors(
  trackId: string,
  artworkUrl: string | undefined,
  fallbackPalette: ExtractedPalette,
): Promise<ArtworkColors> {
  const cacheKey = artworkUrl || trackId;
  if (cacheKey && artworkColorCache.has(cacheKey)) {
    return artworkColorCache.get(cacheKey)!;
  }
  const fallback = fallbackColorsFromPalette(fallbackPalette);
  if (!artworkUrl) return fallback;

  try {
    const pal = await extractAdaptivePalette(artworkUrl, trackId);
    const colors: ArtworkColors = {
      primary: parseRgbString(pal.primaryRgb, fallback.primary),
      secondary: parseRgbString(pal.secondaryRgb, fallback.secondary),
      shadow: parseRgbString(pal.ambientGlowRgb, fallback.shadow),
    };
    if (cacheKey) {
      if (artworkColorCache.size >= 100) {
        const oldest = artworkColorCache.keys().next().value;
        if (oldest) artworkColorCache.delete(oldest);
      }
      artworkColorCache.set(cacheKey, colors);
    }
    return colors;
  } catch {
    return fallback;
  }
}

function liftVividGlowRgb(c: RgbTuple): RgbTuple {
  const [h, s, l] = rgbToHsl(c);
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
  const cacheKey = artworkUrl || trackId;
  if (cacheKey && glowColorCache.has(cacheKey)) {
    return glowColorCache.get(cacheKey)!;
  }
  if (!artworkUrl) return liftVividGlowRgb(fallbackAccentRgb);

  try {
    const pal = await extractAdaptivePalette(artworkUrl, trackId);
    const rgb = parseRgbString(pal.primaryRgb, liftVividGlowRgb(fallbackAccentRgb));
    if (cacheKey) {
      if (glowColorCache.size >= 100) {
        const oldest = glowColorCache.keys().next().value;
        if (oldest) glowColorCache.delete(oldest);
      }
      glowColorCache.set(cacheKey, rgb);
    }
    return rgb;
  } catch {
    return liftVividGlowRgb(fallbackAccentRgb);
  }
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
    return {
      mood: 'sad',
      c1: boostSaturation(art.primary, 0.22),
      c2: boostSaturation(art.secondary, 0.20),
      c3: mixRgb(art.shadow, art.primary, 0.35),
      baseBrightness: 0.68,
      breathPeriodSec: 6.4,
      beatGain: 0.28,
    };
  }

  if (mood === 'hype') {
    return {
      mood: 'hype',
      c1: boostSaturation(art.primary, 0.45),
      c2: boostSaturation(art.secondary, 0.40),
      c3: boostSaturation(mixRgb(art.primary, art.secondary, 0.5), 0.38),
      baseBrightness: 0.96,
      breathPeriodSec: 3.1,
      beatGain: 1.0,
    };
  }

  return {
    mood: 'romantic',
    c1: boostSaturation(art.primary, 0.28),
    c2: boostSaturation(art.secondary, 0.25),
    c3: mixRgb(art.primary, art.secondary, 0.5),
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
 * Preserves the cover's authentic primary and secondary colors with zero artificial
 * large hue rotations (monochrome covers shift only ±20° analogous, never into neon green).
 */
export function buildWavePalette(_mood: LightingMood, art: ArtworkColors): WaveColorPair {
  const [h1, s1, l1] = rgbToHsl(art.primary);
  const [h2, s2, l2] = rgbToHsl(art.secondary);

  const pS = Math.max(0.65, Math.min(0.94, s1));
  const pL = Math.max(0.52, Math.min(0.68, l1));

  let hueDiff = Math.abs(h2 - h1);
  if (hueDiff > 0.5) hueDiff = 1 - hueDiff;
  // Only shift tight ±20° (0.055) analogous if secondary is effectively identical to primary
  const secHue = hueDiff < 0.04 ? (h1 + 20 / 360) % 1 : h2;
  const secS = Math.max(0.62, Math.min(0.92, s2));
  const secL = Math.max(0.50, Math.min(0.66, l2));

  const primary = hslToRgb(h1, pS, pL);
  const secondary = hslToRgb(secHue, secS, secL);
  const core = hslToRgb(h1, Math.min(0.62, Math.max(0.48, pS * 0.65)), 0.84);

  return { primary, secondary, core };
}
