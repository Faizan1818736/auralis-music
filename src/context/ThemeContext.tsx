import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  AppStyleId,
  ExtractedPalette,
  GlassMode,
  LightsStyle,
  ReactiveLightsMode,
  ThemeId,
} from '../types/music';
import { DEFAULT_ADAPTIVE_PALETTE, deterministicPalette, extractPaletteFromImage } from '../utils/colorExtractor';
import { CLOUD_SYNC_EVENT, scheduleCloudPush } from '../services/cloudSyncService';

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  tagline: string;
  baseHex: string;
  accentHex: string;
  secondaryHex: string;
  glowHex: string;
}

export interface AppStyleDefinition {
  id: AppStyleId;
  name: string;
  tagline: string;
}

export const APP_STYLE_OPTIONS: AppStyleDefinition[] = [
  { id: 'auralis_special', name: 'Auralis Special', tagline: 'Obsidian glass & Speed Dial' },
  { id: 'youtube_music', name: 'YouTube Music', tagline: 'OLED black & action pills' },
  { id: 'spotify', name: 'Spotify', tagline: 'Charcoal & 2×3 quick picks' },
  { id: 'vinyl_studio', name: 'Vinyl Studio', tagline: 'Warm matte & spinning disc' },
];

export const THEME_OPTIONS: ThemeDefinition[] = [
  {
    id: 'adaptive',
    name: 'Adaptive',
    tagline: 'Morphs with album art',
    baseHex: '#08090D',
    accentHex: '#5EB5FF',
    secondaryHex: '#2ED6A1',
    glowHex: '#3B6DF6',
  },
  {
    id: 'emerald-luxe',
    name: 'Emerald Luxe',
    tagline: 'Obsidian & studio green',
    baseHex: '#09090B',
    accentHex: '#1ED760',
    secondaryHex: '#10B981',
    glowHex: '#065F46',
  },
  {
    id: 'ios-sapphire',
    name: 'iOS Sapphire',
    tagline: 'Midnight & Apple blue',
    baseHex: '#060913',
    accentHex: '#0A84FF',
    secondaryHex: '#38BDF8',
    glowHex: '#1D4ED8',
  },
  {
    id: 'vinyl-gold',
    name: 'Vinyl Gold',
    tagline: 'Jet black & champagne',
    baseHex: '#080808',
    accentHex: '#F5B952',
    secondaryHex: '#D97706',
    glowHex: '#78350F',
  },
  {
    id: 'amethyst-mist',
    name: 'Amethyst Mist',
    tagline: 'Violet void & magenta mist',
    baseHex: '#08060F',
    accentHex: '#A855F7',
    secondaryHex: '#E879F9',
    glowHex: '#6D28D9',
  },
];

const THEME_STORAGE_KEY = 'auralis_theme';
const GLASS_STORAGE_KEY = 'auralis_glass';
const GLASS_BLUR_STORAGE_KEY = 'auralis_glass_blur';
const APP_STYLE_STORAGE_KEY = 'auralis_app_style';
export const REACTIVE_LIGHTS_STORAGE_KEY = 'auralis_reactive_lights';
export const LIGHTS_INTENSITY_STORAGE_KEY = 'auralis_lights_intensity';
export const LIGHTS_STYLE_STORAGE_KEY = 'auralis_lights_style';
export const DEFAULT_LIGHTS_INTENSITY = 140;
export const DEFAULT_GLASS_BLUR_PX = 18;

interface ThemeContextValue {
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
  appStyle: AppStyleId;
  setAppStyle: (style: AppStyleId) => void;
  glassMode: GlassMode;
  setGlassMode: (mode: GlassMode) => void;
  glassBlurPx: number;
  setGlassBlurPx: (px: number) => void;
  reactiveLightsMode: ReactiveLightsMode;
  setReactiveLightsMode: (mode: ReactiveLightsMode) => void;
  lightsIntensity: number;
  setLightsIntensity: (pct: number) => void;
  lightsStyle: LightsStyle;
  setLightsStyle: (style: LightsStyle) => void;
  adaptivePalette: ExtractedPalette;
  updateAdaptiveFromArtwork: (artworkUrl: string, seed?: string) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readInitialTheme(): ThemeId {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY) as ThemeId | null;
    if (saved && THEME_OPTIONS.some((t) => t.id === saved)) return saved;
  } catch {
    // ignore
  }
  return 'adaptive';
}

function readInitialAppStyle(): AppStyleId {
  try {
    const saved = localStorage.getItem(APP_STYLE_STORAGE_KEY) as AppStyleId | null;
    if (saved && APP_STYLE_OPTIONS.some((l) => l.id === saved)) return saved;
  } catch {
    // ignore
  }
  return 'auralis_special';
}

function readInitialGlass(): GlassMode {
  try {
    const saved = localStorage.getItem(GLASS_STORAGE_KEY) as GlassMode | null;
    if (saved === 'crystal' || saved === 'frosted' || saved === 'oled-solid') return saved;
  } catch {
    // ignore
  }
  return 'frosted';
}

function clampBlurPx(px: number): number {
  if (!Number.isFinite(px)) return DEFAULT_GLASS_BLUR_PX;
  const snapped = Math.round(px / 2) * 2;
  return Math.max(0, Math.min(32, snapped));
}

function readInitialGlassBlur(): number {
  try {
    const raw = localStorage.getItem(GLASS_BLUR_STORAGE_KEY);
    if (raw !== null) {
      return clampBlurPx(parseInt(raw, 10));
    }
  } catch {
    // ignore
  }
  return DEFAULT_GLASS_BLUR_PX;
}

function readInitialReactiveLights(): ReactiveLightsMode {
  try {
    const saved = localStorage.getItem(REACTIVE_LIGHTS_STORAGE_KEY) as ReactiveLightsMode | null;
    if (saved === 'off' || saved === 'subtle' || saved === 'vibrant') return saved;
  } catch {
    // ignore
  }
  return 'off';
}

function clampLightsIntensity(pct: number): number {
  if (!Number.isFinite(pct)) return DEFAULT_LIGHTS_INTENSITY;
  const snapped = Math.round(pct / 10) * 10;
  return Math.max(50, Math.min(200, snapped));
}

function readInitialLightsIntensity(): number {
  try {
    const raw = localStorage.getItem(LIGHTS_INTENSITY_STORAGE_KEY);
    if (raw !== null) return clampLightsIntensity(parseInt(raw, 10));
  } catch {
    // ignore
  }
  return DEFAULT_LIGHTS_INTENSITY;
}

function readInitialLightsStyle(): LightsStyle {
  try {
    const saved = localStorage.getItem(LIGHTS_STYLE_STORAGE_KEY);
    if (saved === 'wave' || saved === 'aura' || saved === 'both') return saved;
    if (saved === 'electric_waves' || saved === 'waves' || saved === 'corners') {
      localStorage.setItem(LIGHTS_STYLE_STORAGE_KEY, 'wave');
      return 'wave';
    }
  } catch {
    // ignore
  }
  return 'wave';
}

function applyAdaptiveVars(palette: ExtractedPalette) {
  const root = document.documentElement;
  root.style.setProperty('--adaptive-primary', palette.primary);
  root.style.setProperty('--adaptive-secondary', palette.secondary);
  root.style.setProperty('--adaptive-tertiary', palette.tertiary);
  root.style.setProperty('--adaptive-primary-rgb', palette.primaryRgb);
  root.style.setProperty('--adaptive-secondary-rgb', palette.secondaryRgb);
  root.style.setProperty('--adaptive-tertiary-rgb', palette.tertiaryRgb);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeId>(readInitialTheme);
  const [appStyle, setAppStyleState] = useState<AppStyleId>(readInitialAppStyle);
  const [glassMode, setGlassModeState] = useState<GlassMode>(readInitialGlass);
  const [glassBlurPx, setGlassBlurPxState] = useState<number>(readInitialGlassBlur);
  const [reactiveLightsMode, setReactiveLightsModeState] = useState<ReactiveLightsMode>(
    readInitialReactiveLights,
  );
  const [lightsIntensity, setLightsIntensityState] = useState<number>(readInitialLightsIntensity);
  const [lightsStyle, setLightsStyleState] = useState<LightsStyle>(readInitialLightsStyle);
  const [adaptivePalette, setAdaptivePalette] = useState<ExtractedPalette>(DEFAULT_ADAPTIVE_PALETTE);

  const setTheme = useCallback((next: ThemeId) => {
    setThemeState(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    scheduleCloudPush({ prefsChanged: true });
  }, []);

  const setAppStyle = useCallback((next: AppStyleId) => {
    setAppStyleState(next);
    try {
      localStorage.setItem(APP_STYLE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    scheduleCloudPush({ prefsChanged: true });
  }, []);

  const setGlassMode = useCallback((next: GlassMode) => {
    setGlassModeState(next);
    try {
      localStorage.setItem(GLASS_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    scheduleCloudPush({ prefsChanged: true });
  }, []);

  const setGlassBlurPx = useCallback((px: number) => {
    const clamped = clampBlurPx(px);
    setGlassBlurPxState(clamped);
    try {
      localStorage.setItem(GLASS_BLUR_STORAGE_KEY, String(clamped));
    } catch {
      // ignore
    }
    scheduleCloudPush({ prefsChanged: true });
  }, []);

  const setReactiveLightsMode = useCallback((next: ReactiveLightsMode) => {
    setReactiveLightsModeState(next);
    try {
      localStorage.setItem(REACTIVE_LIGHTS_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    scheduleCloudPush({ prefsChanged: true });
  }, []);

  const setLightsIntensity = useCallback((pct: number) => {
    const clamped = clampLightsIntensity(pct);
    setLightsIntensityState(clamped);
    try {
      localStorage.setItem(LIGHTS_INTENSITY_STORAGE_KEY, String(clamped));
    } catch {
      // ignore
    }
    scheduleCloudPush({ prefsChanged: true });
  }, []);

  const setLightsStyle = useCallback((next: LightsStyle) => {
    setLightsStyleState(next);
    try {
      localStorage.setItem(LIGHTS_STYLE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    scheduleCloudPush({ prefsChanged: true });
  }, []);

  useEffect(() => {
    const onCloudSync = () => {
      setThemeState(readInitialTheme());
      setAppStyleState(readInitialAppStyle());
      setGlassModeState(readInitialGlass());
      setGlassBlurPxState(readInitialGlassBlur());
      setReactiveLightsModeState(readInitialReactiveLights());
      setLightsIntensityState(readInitialLightsIntensity());
      setLightsStyleState(readInitialLightsStyle());
    };
    window.addEventListener(CLOUD_SYNC_EVENT, onCloudSync);
    return () => window.removeEventListener(CLOUD_SYNC_EVENT, onCloudSync);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    const def = THEME_OPTIONS.find((t) => t.id === theme);
    if (meta && def) meta.setAttribute('content', def.baseHex);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-app-style', appStyle);
  }, [appStyle]);

  useEffect(() => {
    document.documentElement.setAttribute('data-glass', glassMode);
  }, [glassMode]);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--auralis-glass-blur', `${glassBlurPx}px`);
    if (glassBlurPx === 0) {
      root.setAttribute('data-glass-zero', 'true');
    } else {
      root.removeAttribute('data-glass-zero');
    }
  }, [glassBlurPx]);

  useEffect(() => {
    applyAdaptiveVars(adaptivePalette);
  }, [adaptivePalette]);

  const paletteSeqRef = useRef(0);
  const updateAdaptiveFromArtwork = useCallback((artworkUrl: string, seed = '') => {
    const seq = ++paletteSeqRef.current;
    if (!artworkUrl) {
      setAdaptivePalette(DEFAULT_ADAPTIVE_PALETTE);
      return;
    }
    extractPaletteFromImage(artworkUrl, seed).then((extracted) => {
      if (seq !== paletteSeqRef.current) return;
      setAdaptivePalette(extracted || deterministicPalette(seed));
    });
  }, []);

  const value = useMemo(
    () => ({
      theme,
      setTheme,
      appStyle,
      setAppStyle,
      glassMode,
      setGlassMode,
      glassBlurPx,
      setGlassBlurPx,
      reactiveLightsMode,
      setReactiveLightsMode,
      lightsIntensity,
      setLightsIntensity,
      lightsStyle,
      setLightsStyle,
      adaptivePalette,
      updateAdaptiveFromArtwork,
    }),
    [
      theme,
      setTheme,
      appStyle,
      setAppStyle,
      glassMode,
      setGlassMode,
      glassBlurPx,
      setGlassBlurPx,
      reactiveLightsMode,
      setReactiveLightsMode,
      lightsIntensity,
      setLightsIntensity,
      lightsStyle,
      setLightsStyle,
      adaptivePalette,
      updateAdaptiveFromArtwork,
    ],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}
