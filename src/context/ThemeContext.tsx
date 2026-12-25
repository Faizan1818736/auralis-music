import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ExtractedPalette, GlassMode, LayoutThemeId, ThemeId } from '../types/music';
import { DEFAULT_ADAPTIVE_PALETTE, deterministicPalette, extractPaletteFromImage } from '../utils/colorExtractor';

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  tagline: string;
  baseHex: string;
  accentHex: string;
  secondaryHex: string;
  glowHex: string;
}

export interface LayoutDefinition {
  id: LayoutThemeId;
  name: string;
  tagline: string;
}

export const LAYOUT_OPTIONS: LayoutDefinition[] = [
  { id: 'liquid-glass', name: 'Liquid Glass', tagline: 'Floating dock & ambient glow' },
  { id: 'vinyl-studio', name: 'Vinyl Studio', tagline: 'Spinning disc & editorial cards' },
  { id: 'poster-luxe', name: 'Poster Luxe', tagline: 'Full-bleed hero artwork' },
  { id: 'minimal-zen', name: 'Minimal Zen', tagline: 'OLED clean & oversized controls' },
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
const LAYOUT_STORAGE_KEY = 'auralis_layout_theme';

interface ThemeContextValue {
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
  layoutTheme: LayoutThemeId;
  setLayoutTheme: (layout: LayoutThemeId) => void;
  glassMode: GlassMode;
  setGlassMode: (mode: GlassMode) => void;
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

function readInitialLayout(): LayoutThemeId {
  try {
    const saved = localStorage.getItem(LAYOUT_STORAGE_KEY) as LayoutThemeId | null;
    if (saved && LAYOUT_OPTIONS.some((l) => l.id === saved)) return saved;
  } catch {
    // ignore
  }
  return 'liquid-glass';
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
  const [layoutTheme, setLayoutThemeState] = useState<LayoutThemeId>(readInitialLayout);
  const [glassMode, setGlassModeState] = useState<GlassMode>(readInitialGlass);
  const [adaptivePalette, setAdaptivePalette] = useState<ExtractedPalette>(DEFAULT_ADAPTIVE_PALETTE);

  const setTheme = useCallback((next: ThemeId) => {
    setThemeState(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const setLayoutTheme = useCallback((next: LayoutThemeId) => {
    setLayoutThemeState(next);
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const setGlassMode = useCallback((next: GlassMode) => {
    setGlassModeState(next);
    try {
      localStorage.setItem(GLASS_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    const def = THEME_OPTIONS.find((t) => t.id === theme);
    if (meta && def) meta.setAttribute('content', def.baseHex);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-layout', layoutTheme);
  }, [layoutTheme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-glass', glassMode);
  }, [glassMode]);

  useEffect(() => {
    applyAdaptiveVars(adaptivePalette);
  }, [adaptivePalette]);

  const updateAdaptiveFromArtwork = useCallback((artworkUrl: string, seed = '') => {
    if (!artworkUrl) {
      setAdaptivePalette(DEFAULT_ADAPTIVE_PALETTE);
      return;
    }
    if (seed) {
      setAdaptivePalette((prev) => prev);
    }
    extractPaletteFromImage(artworkUrl, seed).then((extracted) => {
      setAdaptivePalette(extracted || deterministicPalette(seed));
    });
  }, []);

  const value = useMemo(
    () => ({
      theme,
      setTheme,
      layoutTheme,
      setLayoutTheme,
      glassMode,
      setGlassMode,
      adaptivePalette,
      updateAdaptiveFromArtwork,
    }),
    [theme, setTheme, layoutTheme, setLayoutTheme, glassMode, setGlassMode, adaptivePalette, updateAdaptiveFromArtwork],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}
