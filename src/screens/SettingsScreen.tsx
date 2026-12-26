import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  BatteryCharging,
  Check,
  CheckCircle2,
  ChevronDown,
  Database,
  Download,
  Eye,
  EyeOff,
  Gauge,
  HardDrive,
  Layers,
  LayoutGrid,
  Loader2,
  Music2,
  Palette,
  Radio,
  RefreshCw,
  Scissors,
  Server,
  ShieldCheck,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  ThumbsDown,
  Trash2,
  Upload,
  Vibrate,
  Volume2,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { AuralisLogo } from '../components/AuralisLogo';
import { AccountCard } from '../components/AccountCard';
import type {
  AlgoMode,
  AudioQuality,
  GlassMode,
  LightsStyle,
  LoudnessLevel,
  ReactiveLightsMode,
  SourceMode,
} from '../types/music';
import { APP_STYLE_OPTIONS, THEME_OPTIONS, useTheme } from '../context/ThemeContext';
import { useLibrary } from '../context/LibraryContext';
import { triggerHaptic } from '../utils/haptics';
import {
  DEFAULT_SAAVN_ENDPOINT,
  runApiAndAudioDiagnostic,
  type DiagnosticResult,
} from '../services/saavnApi';
import {
  DEFAULT_PIPED_INSTANCES,
  getYouTubeDiagLog,
  resetYouTubeSession,
  runYouTubeDiagnostic,
  type YouTubeDiagnosticResult,
} from '../services/youtubeApi';
import {
  checkForOtaUpdate,
  getActiveBundleId,
  getOtaState,
  restartToApplyOtaUpdate,
  subscribeOtaState,
  type OtaUiState,
} from '../services/otaUpdater';
import {
  subscribeReactiveLightsSignal,
  type ReactiveLightsSignal,
} from '../services/visualizerBridge';
import {
  clearNotInterested,
  getDismissedTracks,
  subscribeNotInterested,
  unhideTrack,
  type DismissedTrack,
} from '../services/notInterestedStore';
import {
  getAlgoMode,
  getRecommendationDiagnostics,
  setAlgoMode,
  subscribeAlgoMode,
  subscribeRecommendationDiagnostics,
  type RecommendationDiagnostics,
} from '../services/recommendationEngine';
import {
  clearLastAuthError,
  getLastAuthError,
  subscribeLastAuthError,
  type AuthErrorDiagnostic,
} from '../services/authService';
import { GOOGLE_WEB_CLIENT_ID } from '../services/firebaseConfig';
import {
  getNativeQueueArmedCount,
  subscribeNativeQueueArmedCount,
} from '../context/PlayerContext';
import {
  applyDeviceRefreshRate,
  NativeAudio,
  queryDeviceRefreshRates,
  StemSplitter,
  type NativePlaybackStateResult,
  type StemModelMode,
  type StemModelStatus,
} from '../services/nativePlugins';
import { formatBytes } from '../services/downloadStore';
import {
  GEMINI_MODEL_PRESETS,
  getGeminiApiKey,
  getGeminiModel,
  listGeminiModels,
  setGeminiApiKey,
  setGeminiModel,
  testGeminiConnection,
  type GeminiTestResult,
} from '../services/geminiApi';
import { Capacitor } from '@capacitor/core';

const LOUDNESS_LEVEL_OPTIONS: { id: LoudnessLevel; label: string; desc: string }[] = [
  { id: 'quiet', label: 'Quiet', desc: '-3 dB target' },
  { id: 'normal', label: 'Normal', desc: '0 dB (-14 LUFS)' },
  { id: 'loud', label: 'Loud', desc: '+3 dB boost' },
];

const SOURCE_MODE_OPTIONS: { id: SourceMode; label: string; desc: string }[] = [
  { id: 'both', label: 'Both', desc: 'Smart Mix · YT radio' },
  { id: 'youtube', label: 'YouTube Only', desc: 'No JioSaavn calls' },
  { id: 'jiosaavn', label: 'JioSaavn Only', desc: 'No YouTube calls' },
];

const ALGO_MODE_OPTIONS: { id: AlgoMode; label: string; desc: string }[] = [
  { id: 'youtube', label: 'YT Radio', desc: 'RDAMVM autoplay' },
  { id: 'spotify', label: 'Spotify-Style', desc: 'Taste & reco' },
  { id: 'hybrid', label: 'Hybrid', desc: '65/35 blended' },
];

const GLASS_OPTIONS: { id: GlassMode; label: string; desc: string }[] = [
  { id: 'crystal', label: 'Crystal', desc: 'Ultra translucent' },
  { id: 'frosted', label: 'Frosted', desc: 'iPhone default' },
  { id: 'oled-solid', label: 'Solid OLED', desc: 'Max contrast' },
];

const REACTIVE_LIGHTS_OPTIONS: { id: ReactiveLightsMode; label: string; desc: string }[] = [
  { id: 'off', label: 'Off', desc: '0% overhead' },
  { id: 'subtle', label: 'Subtle', desc: 'Gentle glow' },
  { id: 'vibrant', label: 'Vibrant', desc: 'Full beat aura' },
];

const LIGHTS_STYLE_OPTIONS: { id: LightsStyle; label: string; desc: string }[] = [
  { id: 'wave', label: 'Wave', desc: 'Spectrum rays' },
  { id: 'aura', label: 'Aura', desc: 'Soft halo' },
  { id: 'both', label: 'Both', desc: 'Halo + wave' },
];

const QUALITY_OPTIONS: { id: AudioQuality; label: string; desc: string }[] = [
  { id: '320k', label: '320 kbps', desc: 'Extreme studio master' },
  { id: '160k', label: '160 kbps', desc: 'Balanced high quality' },
  { id: '96k', label: '96 kbps', desc: 'Data saver' },
];

type SettingsSectionId = 'display' | 'music' | 'storage' | 'ai' | 'updates' | 'diagnostics';

const SECTIONS_STORAGE_KEY = 'auralis_settings_sections';

const DEFAULT_OPEN_SECTIONS: Record<SettingsSectionId, boolean> = {
  display: true,
  music: true,
  storage: false,
  ai: false,
  updates: false,
  diagnostics: false,
};

function readInitialOpenSections(): Record<SettingsSectionId, boolean> {
  try {
    const raw = localStorage.getItem(SECTIONS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<SettingsSectionId, boolean>>;
      return { ...DEFAULT_OPEN_SECTIONS, ...parsed };
    }
  } catch {
    // ignore
  }
  return DEFAULT_OPEN_SECTIONS;
}

interface AccordionSectionProps {
  title: string;
  subtitle: string;
  icon: typeof Palette;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
}

function AccordionSection({
  title,
  subtitle,
  icon: Icon,
  isOpen,
  onToggle,
  children,
}: AccordionSectionProps) {
  return (
    <section className="ios-surface rounded-[26px] overflow-hidden">
      <button
        type="button"
        onClick={() => {
          triggerHaptic('light');
          onToggle();
        }}
        aria-expanded={isOpen}
        className="w-full min-h-[60px] px-4 py-3.5 flex items-center justify-between gap-3 text-left active:bg-white/[0.04] transition-colors"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[rgba(var(--accent-rgb),0.16)] border border-white/10 flex items-center justify-center text-[var(--accent-primary)] shrink-0">
            <Icon className="w-[18px] h-[18px]" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display text-[15.5px] font-bold text-white leading-tight truncate">
              {title}
            </h2>
            <p className="text-[11.5px] text-white/65 truncate mt-0.5">{subtitle}</p>
          </div>
        </div>
        <ChevronDown
          className={`w-5 h-5 text-white/65 shrink-0 transition-transform duration-300 ${
            isOpen ? 'rotate-180' : 'rotate-0'
          }`}
        />
      </button>

      <div className="accordion-grid" data-open={isOpen ? 'true' : 'false'}>
        <div className="accordion-inner">
          <div className="px-4 pb-4 pt-1 space-y-5 border-t border-white/10">{children}</div>
        </div>
      </div>
    </section>
  );
}

export function SettingsScreen() {
  const {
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
  } = useTheme();
  const { settings, updateSettings, showToast, openEq, downloads, totalDownloadBytes, clearAllHistory } =
    useLibrary();

  const [openSections, setOpenSections] = useState<Record<SettingsSectionId, boolean>>(
    readInitialOpenSections,
  );

  const toggleSection = (id: SettingsSectionId) => {
    setOpenSections((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem(SECTIONS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const [testing, setTesting] = useState(false);
  const [diag, setDiag] = useState<DiagnosticResult | null>(null);
  const [ytDiag, setYtDiag] = useState<YouTubeDiagnosticResult | null>(null);
  const [resettingYt, setResettingYt] = useState(false);

  const [bundleId, setBundleId] = useState(() => getOtaState().currentBundleId);
  const [otaState, setOtaState] = useState<OtaUiState>(() => getOtaState());
  const [lightsSignal, setLightsSignal] = useState<ReactiveLightsSignal | null>(null);
  const [dismissedTracks, setDismissedTracks] = useState<DismissedTrack[]>(() =>
    getDismissedTracks(),
  );
  const [notInterestedOpen, setNotInterestedOpen] = useState(false);
  const [algoMode, setAlgoModeState] = useState<AlgoMode>(() => getAlgoMode());
  const [recDiag, setRecDiag] = useState<RecommendationDiagnostics>(() =>
    getRecommendationDiagnostics(),
  );
  const [authDiag, setAuthDiag] = useState<AuthErrorDiagnostic | null>(() => getLastAuthError());
  const [nativeQueueArmed, setNativeQueueArmed] = useState<number>(() =>
    getNativeQueueArmedCount(),
  );
  const [nativeEngineDiag, setNativeEngineDiag] = useState<NativePlaybackStateResult | null>(null);

  const [supportedHz, setSupportedHz] = useState<number[]>([120, 90, 60]);
  const [activeHz, setActiveHz] = useState<number | null>(null);
  const [nativeDisplay, setNativeDisplay] = useState(false);

  // AI Stem Models state
  const isNative = Capacitor.isNativePlatform();

  useEffect(() => {
    if (!isNative || !openSections.diagnostics) return;
    if (typeof NativeAudio.getPlaybackState !== 'function') return;
    let cancelled = false;
    const poll = () => {
      NativeAudio.getPlaybackState({ clearCompleted: false })
        .then((res) => {
          if (!cancelled && res) setNativeEngineDiag(res);
        })
        .catch(() => {});
    };
    poll();
    const timer = window.setInterval(poll, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isNative, openSections.diagnostics, nativeQueueArmed, settings.normalizeVolume, settings.volumeLevel, settings.audioOffloadEnabled]);
  const [stemStatus, setStemStatus] = useState<StemModelStatus | null>(null);
  const [stemBusy, setStemBusy] = useState<string | null>(null);
  const [stemProgress, setStemProgress] = useState(0);

  // Gemini BYOK AI state
  const [geminiKey, setGeminiKeyInput] = useState(() => getGeminiApiKey());
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [geminiModel, setGeminiModelInput] = useState(() => getGeminiModel());
  const [testingGemini, setTestingGemini] = useState(false);
  const [geminiTestRes, setGeminiTestRes] = useState<GeminiTestResult | null>(null);
  const [loadingGeminiModels, setLoadingGeminiModels] = useState(false);
  const [liveGeminiModels, setLiveGeminiModels] = useState<string[]>([]);
  const [geminiModelsError, setGeminiModelsError] = useState<string | null>(null);

  const backupFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const unsubOta = subscribeOtaState((next) => {
      setOtaState(next);
      if (next.currentBundleId) setBundleId(next.currentBundleId);
    });
    const unsubSig = subscribeReactiveLightsSignal((sig) => {
      setLightsSignal(sig);
    });
    const unsubNi = subscribeNotInterested(() => {
      setDismissedTracks([...getDismissedTracks()]);
    });
    const unsubAlgo = subscribeAlgoMode(setAlgoModeState);
    const unsubRecDiag = subscribeRecommendationDiagnostics(setRecDiag);
    const unsubAuthDiag = subscribeLastAuthError(setAuthDiag);
    const unsubNativeQ = subscribeNativeQueueArmedCount(setNativeQueueArmed);

    getActiveBundleId().then(setBundleId);
    queryDeviceRefreshRates().then((info) => {
      if (info && info.supportedRates.length > 0) {
        setNativeDisplay(true);
        setSupportedHz(info.supportedRates);
        setActiveHz(info.currentHz);
        if (info.preferredHz !== settings.preferredRefreshHz) {
          updateSettings({ preferredRefreshHz: info.preferredHz });
        }
      }
    });
    let stemHandle: { remove: () => Promise<void> } | null = null;
    if (isNative) {
      StemSplitter.getModelStatus()
        .then(setStemStatus)
        .catch(() => {});
      StemSplitter.addListener('modelProgress', (ev) => {
        if (typeof ev.percent === 'number') setStemProgress(ev.percent);
        if (ev.stage) setStemBusy(ev.stage);
      })
        .then((h) => {
          stemHandle = h;
        })
        .catch(() => {});
    }
    return () => {
      unsubOta();
      unsubSig();
      unsubNi();
      unsubAlgo();
      unsubRecDiag();
      unsubAuthDiag();
      unsubNativeQ();
      stemHandle?.remove().catch(() => {});
    };
  }, []);

  const handleBlurSliderChange = (nextPx: number) => {
    setGlassBlurPx(nextPx);
    if (nextPx > 0 && settings.reduceBlur) {
      updateSettings({ reduceBlur: false });
    }
  };

  const handleToggleReduceBlur = () => {
    triggerHaptic('light');
    const nextReduce = !settings.reduceBlur;
    updateSettings({ reduceBlur: nextReduce });
    if (!nextReduce && glassBlurPx === 0) {
      setGlassBlurPx(18);
    }
  };

  const handleDownloadStemModel = async (mode: StemModelMode) => {
    if (!isNative) return;
    setStemProgress(2);
    setStemBusy(mode === 'fast' ? 'Downloading Fast model…' : 'Downloading Studio model…');
    try {
      const res = await StemSplitter.downloadModel({ mode });
      setStemStatus(res);
      showToast(`${mode === 'fast' ? 'Fast' : 'Studio'} AI model ready`);
    } catch (err) {
      showToast(`Model download failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setStemBusy(null);
      setStemProgress(0);
    }
  };

  const handleDeleteStemModels = async () => {
    if (!isNative) return;
    try {
      const res = await StemSplitter.deleteModels({ clearCache: true });
      setStemStatus(res);
      showToast('Deleted AI stem models & cache');
    } catch (err) {
      showToast(`Delete failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveGeminiKey = (val: string) => {
    setGeminiKeyInput(val);
    setGeminiApiKey(val);
    setGeminiTestRes(null);
  };

  const handleSaveGeminiModel = (val: string) => {
    setGeminiModelInput(val);
    setGeminiModel(val);
    setGeminiTestRes(null);
  };

  const BACKUP_KEYS = [
    'auralis_liked_songs',
    'auralis_pinned_tracks',
    'auralis_playlists',
    'auralis_recently_played',
    'auralis_recent_searches',
    'auralis_settings',
    'auralis_source_mode',
    'auralis_algo_mode',
    'auralis_theme',
    'auralis_app_style',
    'auralis_glass',
    'auralis_glass_blur',
    'auralis_reactive_lights',
    'auralis_lights_intensity',
    'auralis_lights_style',
    'auralis_not_interested_v1',
    'auralis_eq_state',
    'auralis_lyrics_offsets',
    'auralis_play_stats',
    'auralis_play_history',
    'auralis_made_for_you',
  ] as const;

  const handleExportBackup = () => {
    try {
      const data: Record<string, string> = {};
      for (const key of BACKUP_KEYS) {
        if (key === ('auralis_gemini_api_key' as string)) continue;
        const val = localStorage.getItem(key);
        if (val !== null) data[key] = val;
      }
      const payload = {
        app: 'auralis-music',
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        data,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const dateTag = new Date().toISOString().slice(0, 10);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `auralis-backup-${dateTag}.json`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast(`Exported backup (${Object.keys(data).length} items, API key excluded)`);
    } catch (err) {
      showToast(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleImportBackup = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { app?: string; data?: Record<string, unknown> };
      const map = parsed && typeof parsed.data === 'object' && parsed.data ? parsed.data : parsed;
      let restored = 0;
      const allowed = new Set<string>(BACKUP_KEYS);
      for (const [k, v] of Object.entries(map)) {
        if (!allowed.has(k) || k === 'auralis_gemini_api_key') continue;
        if (typeof v === 'string') {
          localStorage.setItem(k, v);
          restored += 1;
        }
      }
      if (restored === 0) {
        showToast('No compatible Auralis backup entries found in file');
        return;
      }
      showToast(`Restored ${restored} items — reloading…`);
      window.setTimeout(() => window.location.reload(), 900);
    } catch (err) {
      showToast(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleTestGemini = async () => {
    setTestingGemini(true);
    setGeminiTestRes(null);
    try {
      const res = await testGeminiConnection(geminiKey, geminiModel);
      setGeminiTestRes(res);
    } finally {
      setTestingGemini(false);
    }
  };

  const handleRefreshGeminiModels = async () => {
    setLoadingGeminiModels(true);
    setGeminiModelsError(null);
    try {
      const res = await listGeminiModels(geminiKey);
      if (res.ok) {
        setLiveGeminiModels(res.models);
        showToast(`Loaded ${res.models.length} available Gemini models`);
      } else {
        setLiveGeminiModels([]);
        setGeminiModelsError(res.error || 'Failed to fetch model list');
      }
    } finally {
      setLoadingGeminiModels(false);
    }
  };

  const handleSelectRefreshRate = async (hz: number) => {
    triggerHaptic('light');
    updateSettings({ preferredRefreshHz: hz });
    const ok = await applyDeviceRefreshRate(hz);
    if (ok) {
      showToast(hz === 0 ? 'Refresh rate set to Auto' : `Display target set to ${hz} Hz`);
      queryDeviceRefreshRates().then((info) => {
        if (info) setActiveHz(info.currentHz);
      });
    } else {
      showToast(hz === 0 ? 'Auto refresh rate saved for Android app' : `${hz} Hz saved for Android app`);
    }
  };

  const handleTestApi = async () => {
    setTesting(true);
    setDiag(null);
    setYtDiag(null);
    try {
      const [saavnRes, youtubeRes] = await Promise.all([
        runApiAndAudioDiagnostic(settings.saavnApiOverride),
        runYouTubeDiagnostic(settings.pipedInstances),
      ]);
      setDiag(saavnRes);
      setYtDiag(youtubeRes);
    } finally {
      setTesting(false);
    }
  };

  const handleResetYouTubeSession = async () => {
    if (resettingYt) return;
    setResettingYt(true);
    try {
      const res = await resetYouTubeSession({ refreshVisitor: true });
      showToast(
        res.visitorDataRefreshed
          ? 'YouTube session reset & visitorData refreshed'
          : 'YouTube session & stale cache cleared',
      );
    } catch (err) {
      showToast(`Reset failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setResettingYt(false);
    }
  };

  const handleCheckOta = async () => {
    if (otaState.phase === 'update-ready') {
      await restartToApplyOtaUpdate();
      return;
    }
    try {
      const res = await checkForOtaUpdate();
      setBundleId(res.currentBundleId);
    } catch {
      // handled inside otaUpdater state store
    }
  };

  const effectiveBlurLabel = settings.reduceBlur || glassBlurPx === 0 ? 'Off' : `${glassBlurPx}px`;
  const hapticsOn = settings.hapticsEnabled ?? true;
  const activeStyleName =
    APP_STYLE_OPTIONS.find((s) => s.id === appStyle)?.name || 'Auralis Special';
  const activeThemeName = THEME_OPTIONS.find((t) => t.id === theme)?.name || 'Adaptive';
  const activeSourceName =
    SOURCE_MODE_OPTIONS.find((s) => s.id === (settings.sourceMode || 'both'))?.label || 'Both';

  return (
    <div className="pt-safe px-4 pb-dock space-y-3.5">
      <header className="pt-2 pb-1">
        <h1 className="font-display text-[28px] sm:text-[32px] font-extrabold tracking-tight text-white">
          Settings
        </h1>
        <p className="text-[13px] text-white/65 mt-0.5">
          Appearance, playback, storage, AI & diagnostics
        </p>
      </header>

      {/* Account & Cloud Sync */}
      <AccountCard />

      {/* 1. Display & Appearance */}
      <AccordionSection
        title="Display & Appearance"
        subtitle={`${activeThemeName} · ${activeStyleName} · Blur ${effectiveBlurLabel}`}
        icon={Palette}
        isOpen={openSections.display}
        onToggle={() => toggleSection('display')}
      >
        {/* Display Refresh Rate */}
        <div className="space-y-2.5 pt-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Gauge className="w-4 h-4 text-[var(--accent-primary)]" />
              <h3 className="text-[13.5px] font-bold text-white">Display Refresh Rate</h3>
            </div>
            {nativeDisplay && activeHz && (
              <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-bold text-[var(--accent-primary)] tabular-nums">
                {activeHz} Hz active
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {[0, ...supportedHz].map((hz) => {
              const active = settings.preferredRefreshHz === hz;
              return (
                <button
                  key={hz}
                  type="button"
                  id={`refresh-${hz}`}
                  onClick={() => handleSelectRefreshRate(hz)}
                  className={`flex-1 min-w-[68px] min-h-[42px] rounded-2xl py-2 px-3 text-center text-[13px] font-bold transition-colors transition-transform active:scale-95 border tabular-nums ${
                    active
                      ? 'bg-accent border-transparent shadow-md'
                      : 'bg-white/[0.05] border-white/10 text-white/85 hover:bg-white/10'
                  }`}
                >
                  {hz === 0 ? 'Auto' : `${hz} Hz`}
                </button>
              );
            })}
          </div>
          {!nativeDisplay && (
            <p className="text-[11px] text-white/65">
              Rates auto-detect from your phone display inside the Android APK.
            </p>
          )}
        </div>

        {/* Live Glass Blur Intensity Slider */}
        <div className="space-y-2.5 pt-3 border-t border-white/10">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-[var(--accent-primary)]" />
              <h3 className="text-[13.5px] font-bold text-white">Glass Blur Intensity</h3>
            </div>
            <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11.5px] font-mono font-bold text-[var(--accent-primary)] tabular-nums">
              {effectiveBlurLabel}
            </span>
          </div>
          <input
            id="glass-blur-slider"
            type="range"
            min={0}
            max={32}
            step={2}
            value={settings.reduceBlur ? 0 : glassBlurPx}
            onChange={(e) => handleBlurSliderChange(Number(e.target.value))}
            aria-label="Glass Blur Intensity"
            className="w-full h-2 rounded-full appearance-none bg-white/15 accent-[var(--accent-primary)] cursor-pointer"
          />
          <div className="flex items-center justify-between text-[11px] text-white/65 tabular-nums">
            <span>Off (0px)</span>
            <span>Default (18px)</span>
            <span>Max (32px)</span>
          </div>
        </div>

        {/* Reduce Glass Blur Toggle */}
        <label className="flex items-center justify-between gap-3 pt-3 border-t border-white/10 cursor-pointer">
          <div className="flex items-center gap-2.5 min-w-0">
            <Zap className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-white">Reduce Glass Blur (Max FPS)</p>
              <p className="text-[11.5px] text-white/65">
                Disables backdrop blur everywhere for ultra-snappy scrolling
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.reduceBlur}
            onClick={handleToggleReduceBlur}
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
              settings.reduceBlur ? 'bg-[var(--accent-primary)]' : 'bg-white/20'
            }`}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                settings.reduceBlur ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </label>

        {/* Haptic Feedback Toggle */}
        <label className="flex items-center justify-between gap-3 pt-3 border-t border-white/10 cursor-pointer">
          <div className="flex items-center gap-2.5 min-w-0">
            <Vibrate className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-white">Haptic Feedback</p>
              <p className="text-[11.5px] text-white/65">
                Subtle vibration on Pin, Play Next, Like & switches
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={hapticsOn}
            onClick={() => {
              const next = !hapticsOn;
              updateSettings({ hapticsEnabled: next });
              if (next) {
                try {
                  navigator.vibrate?.(10);
                } catch {
                  // ignore
                }
              }
            }}
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
              hapticsOn ? 'bg-[var(--accent-primary)]' : 'bg-white/20'
            }`}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                hapticsOn ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </label>

        {/* Liquid Glass Mode */}
        <div className="space-y-2.5 pt-3 border-t border-white/10">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[var(--accent-primary)]" />
            <h3 className="text-[13.5px] font-bold text-white">Glass Mode</h3>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {GLASS_OPTIONS.map((opt) => {
              const active = glassMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  id={`glass-${opt.id}`}
                  onClick={() => {
                    triggerHaptic('light');
                    setGlassMode(opt.id);
                  }}
                  className={`rounded-2xl py-2.5 px-2 min-h-[54px] text-center transition-colors transition-transform active:scale-95 border ${
                    active
                      ? 'bg-accent border-transparent shadow-md'
                      : 'bg-white/[0.05] border-white/10 text-white/85 hover:bg-white/10'
                  }`}
                >
                  <p className="text-[13px] font-bold leading-tight">{opt.label}</p>
                  <p className={`text-[10.5px] mt-0.5 ${active ? 'opacity-85' : 'text-white/65'}`}>
                    {opt.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Reactive Player Lights (default OFF -> 0% CPU overhead) */}
        <div className="space-y-2.5 pt-3 border-t border-white/10">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--accent-primary)]" />
              <h3 className="text-[13.5px] font-bold text-white">Reactive Player Lights</h3>
            </div>
            <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-white/75">
              {reactiveLightsMode}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {REACTIVE_LIGHTS_OPTIONS.map((opt) => {
              const active = reactiveLightsMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  id={`reactive-lights-${opt.id}`}
                  onClick={() => {
                    triggerHaptic('light');
                    setReactiveLightsMode(opt.id);
                    showToast(`Reactive Player Lights: ${opt.label}`);
                  }}
                  className={`rounded-2xl py-2.5 px-2 min-h-[54px] text-center transition-colors transition-transform active:scale-95 border ${
                    active
                      ? 'bg-accent border-transparent shadow-md'
                      : 'bg-white/[0.05] border-white/10 text-white/85 hover:bg-white/10'
                  }`}
                >
                  <p className="text-[13px] font-bold leading-tight">{opt.label}</p>
                  <p className={`text-[10.5px] mt-0.5 ${active ? 'opacity-85' : 'text-white/65'}`}>
                    {opt.desc}
                  </p>
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-white/55 leading-snug">
            Live beat & mood lighting in Now Playing via read-only Media3 audio tap (no mic permission).
          </p>

          {/* Light Brightness / Intensity Slider */}
          <div className="space-y-2 pt-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="lights-intensity-slider"
                className="text-[12.5px] font-semibold text-white/90"
              >
                Light Brightness / Intensity
              </label>
              <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-mono font-bold text-[var(--accent-primary)] tabular-nums">
                {lightsIntensity}%
              </span>
            </div>
            <input
              id="lights-intensity-slider"
              type="range"
              min={50}
              max={200}
              step={10}
              value={lightsIntensity}
              onChange={(e) => setLightsIntensity(Number(e.target.value))}
              aria-label="Light Brightness / Intensity"
              className="w-full h-2 rounded-full appearance-none bg-white/15 accent-[var(--accent-primary)] cursor-pointer"
            />
            <div className="flex items-center justify-between text-[10.5px] text-white/55 tabular-nums">
              <span>50%</span>
              <span>Default (140%)</span>
              <span>200%</span>
            </div>
          </div>

          {/* Light Style Selector */}
          <div className="space-y-2 pt-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[12.5px] font-semibold text-white/90">Light Style</p>
              <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-white/75">
                {LIGHTS_STYLE_OPTIONS.find((s) => s.id === lightsStyle)?.label || 'Wave'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {LIGHTS_STYLE_OPTIONS.map((opt) => {
                const active = lightsStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    id={`lights-style-${opt.id}`}
                    onClick={() => {
                      triggerHaptic('light');
                      setLightsStyle(opt.id);
                      showToast(`Light Style: ${opt.label}`);
                    }}
                    className={`rounded-2xl py-2.5 px-2 min-h-[54px] text-center transition-colors transition-transform active:scale-95 border ${
                      active
                        ? 'bg-accent border-transparent shadow-md'
                        : 'bg-white/[0.05] border-white/10 text-white/85 hover:bg-white/10'
                    }`}
                  >
                    <p className="text-[12px] font-bold leading-tight">{opt.label}</p>
                    <p className={`text-[10px] mt-0.5 ${active ? 'opacity-85' : 'text-white/65'}`}>
                      {opt.desc}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Color Theme */}
        <div className="space-y-2.5 pt-3 border-t border-white/10">
          <div className="flex items-center gap-2">
            <Palette className="w-4 h-4 text-[var(--accent-primary)]" />
            <h3 className="text-[13.5px] font-bold text-white">Color Theme</h3>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {THEME_OPTIONS.map((t) => {
              const active = theme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  id={`theme-${t.id}`}
                  onClick={() => {
                    triggerHaptic('light');
                    setTheme(t.id);
                  }}
                  className={`relative rounded-2xl p-2.5 text-left transition-colors transition-transform active:scale-[0.97] border ${
                    active
                      ? 'border-[var(--accent-primary)] bg-white/10 shadow-[0_0_20px_rgba(var(--accent-rgb),0.22)]'
                      : 'border-white/10 bg-white/[0.04] hover:bg-white/[0.08]'
                  }`}
                >
                  <div
                    className="relative h-12 w-full rounded-xl overflow-hidden mb-2 border border-white/10"
                    style={{
                      background: `radial-gradient(circle at 20% 20%, ${t.accentHex}88 0%, transparent 55%), radial-gradient(circle at 85% 80%, ${t.secondaryHex}66 0%, transparent 60%), ${t.baseHex}`,
                    }}
                  >
                    <div className="absolute inset-x-2 bottom-1.5 h-3.5 rounded-lg bg-black/45 border border-white/15 flex items-center px-1.5 gap-1">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: t.accentHex }}
                      />
                      <span className="h-1 flex-1 rounded-full bg-white/25" />
                    </div>
                    {active && (
                      <span
                        className="absolute top-1.5 right-1.5 h-5 w-5 rounded-full flex items-center justify-center shadow"
                        style={{ backgroundColor: t.accentHex, color: '#05080d' }}
                      >
                        <Check className="w-3 h-3" strokeWidth={3} />
                      </span>
                    )}
                  </div>
                  <p className="text-[13px] font-bold text-white leading-tight">{t.name}</p>
                  <p className="text-[11px] text-white/65 truncate mt-0.5">{t.tagline}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* App Style */}
        <div className="space-y-2.5 pt-3 border-t border-white/10">
          <div className="flex items-center gap-2">
            <LayoutGrid className="w-4 h-4 text-[var(--accent-primary)]" />
            <h3 className="text-[13.5px] font-bold text-white">App Style</h3>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {APP_STYLE_OPTIONS.map((styleOpt) => {
              const active = appStyle === styleOpt.id;
              return (
                <button
                  key={styleOpt.id}
                  type="button"
                  id={`style-${styleOpt.id}`}
                  onClick={() => {
                    triggerHaptic('light');
                    setAppStyle(styleOpt.id);
                    showToast(`App Style: ${styleOpt.name}`);
                  }}
                  className={`rounded-2xl p-3 text-left transition-colors transition-transform active:scale-[0.97] border ${
                    active
                      ? 'border-[var(--accent-primary)] bg-[rgba(var(--accent-rgb),0.16)]'
                      : 'border-white/10 bg-white/[0.04] hover:bg-white/[0.08]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[13.5px] font-bold text-white leading-tight">
                      {styleOpt.name}
                    </p>
                    {active && (
                      <Check className="w-3.5 h-3.5 text-[var(--accent-primary)] shrink-0" />
                    )}
                  </div>
                  <p className="text-[11px] text-white/65 mt-1">{styleOpt.tagline}</p>
                </button>
              );
            })}
          </div>
        </div>
      </AccordionSection>

      {/* 2. Music & Playback */}
      <AccordionSection
        title="Music & Playback"
        subtitle={`${activeSourceName} · Equalizer & auto-recovery`}
        icon={Music2}
        isOpen={openSections.music}
        onToggle={() => toggleSection('music')}
      >
        {/* Music Sources */}
        <div className="space-y-2.5 pt-2">
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 text-[var(--accent-primary)]" />
            <h3 className="text-[13.5px] font-bold text-white">Music Sources</h3>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {SOURCE_MODE_OPTIONS.map((opt) => {
              const active = (settings.sourceMode || 'both') === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  id={`source-mode-${opt.id}`}
                  onClick={() => {
                    triggerHaptic('light');
                    updateSettings({ sourceMode: opt.id });
                    showToast(
                      opt.id === 'both'
                        ? 'Music Sources: Both (Smart Mix)'
                        : opt.id === 'youtube'
                          ? 'Music Sources: YouTube Only'
                          : 'Music Sources: JioSaavn Only',
                    );
                  }}
                  className={`rounded-2xl py-2.5 px-2 min-h-[54px] text-center transition-colors transition-transform active:scale-95 border ${
                    active
                      ? 'bg-accent border-transparent shadow-md'
                      : 'bg-white/[0.05] border-white/10 text-white/85 hover:bg-white/10'
                  }`}
                >
                  <p className="text-[12.5px] font-bold leading-tight">{opt.label}</p>
                  <p
                    className={`text-[10px] mt-0.5 leading-tight ${
                      active ? 'opacity-85' : 'text-white/65'
                    }`}
                  >
                    {opt.desc}
                  </p>
                </button>
              );
            })}
          </div>
          <p className="text-[11.5px] text-white/65 leading-snug">
            {(settings.sourceMode || 'both') === 'both'
              ? 'Uses both APIs with strict cross-API dedupe and YouTube RDAMVM for Up Next.'
              : settings.sourceMode === 'youtube'
                ? 'All JioSaavn API calls are disabled across Search, Home, Radio, and playback.'
                : 'All YouTube API calls are disabled across Search, Home, Radio, and playback.'}
          </p>
        </div>

        {/* Recommendation Algorithm */}
        <div className="space-y-2.5 pt-3 border-t border-white/10">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--accent-primary)]" />
            <h3 className="text-[13.5px] font-bold text-white">Recommendation Algorithm</h3>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {ALGO_MODE_OPTIONS.map((opt) => {
              const active = algoMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  id={`algo-mode-${opt.id}`}
                  onClick={() => {
                    triggerHaptic('light');
                    setAlgoMode(opt.id);
                    showToast(
                      opt.id === 'youtube'
                        ? 'Autoplay: YouTube Radio'
                        : opt.id === 'spotify'
                          ? 'Autoplay: Spotify-Style Taste Engine'
                          : 'Autoplay: Hybrid (YT + Taste)',
                    );
                  }}
                  className={`rounded-2xl py-2.5 px-2 min-h-[54px] text-center transition-colors transition-transform active:scale-95 border ${
                    active
                      ? 'bg-accent border-transparent shadow-md'
                      : 'bg-white/[0.05] border-white/10 text-white/85 hover:bg-white/10'
                  }`}
                >
                  <p className="text-[12.5px] font-bold leading-tight">{opt.label}</p>
                  <p
                    className={`text-[10px] mt-0.5 leading-tight ${
                      active ? 'opacity-85' : 'text-white/65'
                    }`}
                  >
                    {opt.desc}
                  </p>
                </button>
              );
            })}
          </div>
          <p className="text-[11.5px] text-white/65 leading-snug">
            {algoMode === 'hybrid'
              ? 'Blends YouTube RDAMVM (65%) with language-safe taste discovery (35%) using history seeds and strict foreign-track guards.'
              : algoMode === 'spotify'
                ? 'Uses JioSaavn native reco, multi-seed YouTube history, and ISRC/script-guarded ReccoBeats vibe reranking.'
                : 'Uses YouTube RDAMVM radio directly with language safety, Not Interested filtering, and artist spacing.'}
          </p>
        </div>

        {/* Streaming Quality */}
        <div className="space-y-2.5 pt-3 border-t border-white/10">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-[var(--accent-primary)]" />
            <h3 className="text-[13.5px] font-bold text-white">Preferred Streaming Quality</h3>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {QUALITY_OPTIONS.map((opt) => {
              const active = settings.preferredQuality === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    updateSettings({ preferredQuality: opt.id });
                    showToast(`Preferred quality set to ${opt.label}`);
                  }}
                  className={`rounded-2xl py-2.5 px-2 min-h-[54px] text-center transition-colors transition-transform active:scale-95 border ${
                    active
                      ? 'bg-accent border-transparent shadow-md'
                      : 'bg-white/[0.05] border-white/10 text-white/85 hover:bg-white/10'
                  }`}
                >
                  <p className="text-[13px] font-bold leading-tight">{opt.label}</p>
                  <p
                    className={`text-[10px] mt-0.5 leading-tight ${
                      active ? 'opacity-85' : 'text-white/65'
                    }`}
                  >
                    {opt.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Equalizer & Bass Boost */}
        <div className="flex items-center justify-between gap-3 pt-3 border-t border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <SlidersHorizontal className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-white">Equalizer & Bass Boost</p>
              <p className="text-[11.5px] text-white/65 truncate">
                Native Android AudioFX presets & bands
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={openEq}
            className="shrink-0 min-h-[40px] rounded-full px-4 py-2 text-[12px] font-bold bg-accent active:scale-95 transition-transform"
          >
            Open EQ
          </button>
        </div>

        {/* Spotify-Style Loudness Normalization */}
        <div className="space-y-2.5 pt-3 border-t border-white/10">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Volume2 className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
              <div className="min-w-0">
                <p className="text-[13.5px] font-semibold text-white">Normalize Volume</p>
                <p className="text-[11.5px] text-white/65">
                  Matches loudness across YouTube & JioSaavn tracks
                </p>
              </div>
            </div>
            <button
              type="button"
              id="toggle-normalize-volume"
              role="switch"
              aria-checked={settings.normalizeVolume !== false}
              onClick={() => {
                triggerHaptic('light');
                updateSettings({ normalizeVolume: settings.normalizeVolume === false });
              }}
              className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
                settings.normalizeVolume !== false ? 'bg-[var(--accent-primary)]' : 'bg-white/20'
              }`}
            >
              <span
                className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                  settings.normalizeVolume !== false ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          {settings.normalizeVolume !== false && (
            <div className="grid grid-cols-3 gap-2">
              {LOUDNESS_LEVEL_OPTIONS.map((opt) => {
                const active = (settings.volumeLevel || 'normal') === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    id={`volume-level-${opt.id}`}
                    onClick={() => {
                      triggerHaptic('light');
                      updateSettings({ volumeLevel: opt.id });
                      showToast(`Volume level: ${opt.label}`);
                    }}
                    className={`rounded-2xl py-2 px-2 min-h-[48px] text-center transition-colors transition-transform active:scale-95 border ${
                      active
                        ? 'bg-accent border-transparent shadow-md'
                        : 'bg-white/[0.05] border-white/10 text-white/85 hover:bg-white/10'
                    }`}
                  >
                    <p className="text-[12.5px] font-bold leading-tight">{opt.label}</p>
                    <p
                      className={`text-[10px] mt-0.5 leading-tight ${
                        active ? 'opacity-85' : 'text-white/65'
                      }`}
                    >
                      {opt.desc}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Smart Screen-Off Battery Saver Audio Offload */}
        <label className="flex items-center justify-between gap-3 pt-3 border-t border-white/10 cursor-pointer">
          <div className="flex items-center gap-2.5 min-w-0">
            <BatteryCharging className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-white">Battery Saver Audio Offload</p>
              <p className="text-[11.5px] text-white/65">
                Uses hardware DSP when screen is off & EQ/visualizer are inactive
              </p>
            </div>
          </div>
          <button
            type="button"
            id="toggle-audio-offload"
            role="switch"
            aria-checked={settings.audioOffloadEnabled !== false}
            onClick={() => {
              triggerHaptic('light');
              updateSettings({ audioOffloadEnabled: settings.audioOffloadEnabled === false });
            }}
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
              settings.audioOffloadEnabled !== false ? 'bg-[var(--accent-primary)]' : 'bg-white/20'
            }`}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                settings.audioOffloadEnabled !== false ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </label>

        {/* Smart Replace Auto-Recovery */}
        <label className="flex items-center justify-between gap-3 pt-3 border-t border-white/10 cursor-pointer">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShieldCheck className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-white">Smart Replace Auto-Recovery</p>
              <p className="text-[11.5px] text-white/65">
                Strict fallback on JioSaavn failure (off by default; never auto-swaps YouTube tracks)
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.autoFallback}
            onClick={() => {
              triggerHaptic('light');
              updateSettings({ autoFallback: !settings.autoFallback });
            }}
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
              settings.autoFallback ? 'bg-[var(--accent-primary)]' : 'bg-white/20'
            }`}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                settings.autoFallback ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </label>

        {/* Not Interested List Manager */}
        <div className="flex items-center justify-between gap-3 pt-3 border-t border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <ThumbsDown className="w-4 h-4 text-rose-300 shrink-0" />
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-white">Not Interested List</p>
              <p className="text-[11.5px] text-white/65 truncate">
                {dismissedTracks.length === 0
                  ? 'No hidden songs'
                  : `${dismissedTracks.length} hidden ${dismissedTracks.length === 1 ? 'song' : 'songs'} · filtered from Home & radio`}
              </p>
            </div>
          </div>
          <button
            type="button"
            id="manage-not-interested-btn"
            onClick={() => setNotInterestedOpen(true)}
            className="shrink-0 min-h-[40px] rounded-full px-4 py-2 text-[12px] font-bold ios-glass-tile text-white active:scale-95 transition-transform"
          >
            Manage ({dismissedTracks.length})
          </button>
        </div>

        {/* Clear Search & Listening History */}
        <div className="flex items-center justify-between gap-3 pt-3 border-t border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <Trash2 className="w-4 h-4 text-rose-300 shrink-0" />
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-white">Clear Search & Listening History</p>
              <p className="text-[11.5px] text-white/65 truncate">
                Resets searches, play stats, pinned Speed Dial & cached shelves
              </p>
            </div>
          </div>
          <button
            type="button"
            id="clear-all-history-btn"
            onClick={() => {
              if (
                window.confirm(
                  'Clear all recent searches, listening stats, pinned Speed Dial items, and cached Home shelves? Your playlists, likes, and downloads will stay safe.',
                )
              ) {
                clearAllHistory();
              }
            }}
            className="shrink-0 min-h-[40px] rounded-full px-4 py-2 text-[12px] font-bold bg-rose-500/18 border border-rose-400/30 text-rose-100 hover:bg-rose-500/28 active:scale-95 transition-transform"
          >
            Clear
          </button>
        </div>
      </AccordionSection>

      {/* 3. Downloads & Storage */}
      <AccordionSection
        title="Downloads & Storage"
        subtitle={`${downloads.length} offline · ${formatBytes(totalDownloadBytes)}`}
        icon={HardDrive}
        isOpen={openSections.storage}
        onToggle={() => toggleSection('storage')}
      >
        <label className="flex items-center justify-between gap-3 pt-2 cursor-pointer">
          <div className="flex items-center gap-2.5 min-w-0">
            <Download className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-white">
                Save Downloads to Phone Storage
              </p>
              <p className="text-[11.5px] text-white/65">
                Saves tagged songs with cover art into{' '}
                <span className="font-mono">Music/Auralis</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.saveToPhoneStorage}
            onClick={() => {
              triggerHaptic('light');
              updateSettings({ saveToPhoneStorage: !settings.saveToPhoneStorage });
            }}
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
              settings.saveToPhoneStorage ? 'bg-[var(--accent-primary)]' : 'bg-white/20'
            }`}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                settings.saveToPhoneStorage ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </label>

        {/* AI Stem Models (sherpa-onnx) */}
        <div className="space-y-3 pt-3 border-t border-white/10">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Scissors className="w-4 h-4 text-[var(--accent-primary)]" />
              <h3 className="text-[13.5px] font-bold text-white">AI Stem Models</h3>
            </div>
            {stemStatus && (
              <span className="text-[11px] font-mono text-white/65">
                {formatBytes(stemStatus.totalBytes)}
              </span>
            )}
          </div>
          <p className="text-[11.5px] text-white/65">
            On-device <span className="font-mono text-white/85">sherpa-onnx</span> weights downloaded
            on demand (not bundled inside the APK).
          </p>

          {!isNative ? (
            <p className="text-[11.5px] text-white/65 rounded-xl bg-white/[0.04] border border-white/10 p-3">
              Available inside the Android APK.
            </p>
          ) : (
            <>
              {stemBusy && (
                <div className="rounded-xl bg-white/[0.05] border border-white/10 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="font-semibold text-white truncate">{stemBusy}</span>
                    <span className="font-mono text-[var(--accent-primary)]">
                      {Math.round(stemProgress)}%
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/15 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-300"
                      style={{ width: `${Math.max(4, Math.min(100, stemProgress))}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={Boolean(stemBusy)}
                  onClick={() => handleDownloadStemModel('fast')}
                  className="rounded-2xl p-3 text-left border border-white/12 bg-white/[0.05] hover:bg-white/10 disabled:opacity-50"
                >
                  <p className="text-[12.5px] font-bold text-white">Fast Mode</p>
                  <p className="text-[10.5px] text-white/65 mt-0.5">
                    {stemStatus?.fastReady
                      ? `Ready · ${formatBytes(stemStatus.fastBytes)}`
                      : 'Download (~33 MB)'}
                  </p>
                </button>

                <button
                  type="button"
                  disabled={Boolean(stemBusy)}
                  onClick={() => handleDownloadStemModel('studio')}
                  className="rounded-2xl p-3 text-left border border-white/12 bg-white/[0.05] hover:bg-white/10 disabled:opacity-50"
                >
                  <p className="text-[12.5px] font-bold text-white">Studio Mode</p>
                  <p className="text-[10.5px] text-white/65 mt-0.5">
                    {stemStatus?.studioReady
                      ? `Ready · ${formatBytes(stemStatus.studioBytes)}`
                      : 'Download (~28 MB)'}
                  </p>
                </button>
              </div>

              {stemStatus && stemStatus.totalBytes > 0 && (
                <button
                  type="button"
                  disabled={Boolean(stemBusy)}
                  onClick={handleDeleteStemModels}
                  className="w-full min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-2xl py-2 text-[12px] font-semibold text-rose-300 bg-rose-500/12 border border-rose-400/25 hover:bg-rose-500/20 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete AI Models & Cached Stems ({formatBytes(stemStatus.totalBytes)})
                </button>
              )}
            </>
          )}
        </div>
      </AccordionSection>

      {/* 4. AI Features */}
      <AccordionSection
        title="AI Features"
        subtitle={geminiKey ? `Gemini connected · ${geminiModel}` : 'Optional Gemini API key (BYOK)'}
        icon={Sparkles}
        isOpen={openSections.ai}
        onToggle={() => toggleSection('ai')}
      >
        <div className="space-y-3.5 pt-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] text-white/65">
              Stored strictly on-device in localStorage. Unlocks Ask AI DJ, Organize with AI, Lyrics
              Explain & Translate, and Wrapped AI Vibe Titles.
            </p>
            {geminiKey && (
              <button
                type="button"
                onClick={() => handleSaveGeminiKey('')}
                className="shrink-0 text-[11.5px] font-semibold text-rose-300 hover:text-rose-200 px-2 py-1"
              >
                Clear Key
              </button>
            )}
          </div>

          <div className="relative">
            <input
              type={showGeminiKey ? 'text' : 'password'}
              value={geminiKey}
              onChange={(e) => handleSaveGeminiKey(e.target.value)}
              placeholder="Paste Gemini API key (Google AI Studio)"
              autoComplete="new-password"
              spellCheck={false}
              className="w-full rounded-2xl bg-white/[0.06] border border-white/12 pl-3.5 pr-12 py-2.5 text-[13px] text-white placeholder:text-white/40 focus:outline-none focus:border-[var(--accent-primary)]"
            />
            <button
              type="button"
              onClick={() => setShowGeminiKey((s) => !s)}
              aria-label={showGeminiKey ? 'Hide API key' : 'Show API key'}
              className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[40px] min-h-[40px] flex items-center justify-center text-white/65 hover:text-white"
            >
              {showGeminiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[12px] font-semibold text-white/80">Model</p>
              <button
                type="button"
                disabled={loadingGeminiModels || !geminiKey.trim()}
                onClick={handleRefreshGeminiModels}
                className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-semibold ios-glass-tile text-white/90 disabled:opacity-45"
              >
                {loadingGeminiModels ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <RefreshCw className="w-3 h-3" />
                )}
                {loadingGeminiModels ? 'Refreshing…' : 'Refresh Models'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {GEMINI_MODEL_PRESETS.map((preset) => {
                const active = geminiModel === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSaveGeminiModel(preset.id)}
                    className={`rounded-2xl p-2.5 text-left border transition-colors ${
                      active
                        ? 'border-[var(--accent-primary)] bg-[rgba(var(--accent-rgb),0.16)]'
                        : 'border-white/10 bg-white/[0.04]'
                    }`}
                  >
                    <p className="text-[11.5px] font-mono font-bold text-white truncate">
                      {preset.label}
                    </p>
                    <p className="text-[10px] text-white/65 mt-0.5">{preset.desc}</p>
                  </button>
                );
              })}
            </div>
            {geminiModelsError && (
              <p className="text-[11px] text-rose-300 bg-rose-500/12 border border-rose-400/25 rounded-xl px-3 py-2">
                {geminiModelsError}
              </p>
            )}
            {liveGeminiModels.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[10.5px] text-white/65">
                  Live models available on your key ({liveGeminiModels.length}):
                </p>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto no-scrollbar">
                  {liveGeminiModels.map((modelId) => {
                    const active = geminiModel === modelId;
                    return (
                      <button
                        key={modelId}
                        type="button"
                        onClick={() => handleSaveGeminiModel(modelId)}
                        className={`rounded-full px-2.5 py-1 text-[10.5px] font-mono font-semibold border transition-colors ${
                          active
                            ? 'bg-accent border-transparent'
                            : 'bg-white/[0.06] border-white/12 text-white/85 hover:bg-white/12'
                        }`}
                      >
                        {modelId}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <input
              type="text"
              value={geminiModel}
              onChange={(e) => handleSaveGeminiModel(e.target.value)}
              placeholder="Custom model ID (e.g. gemini-3.5-flash-lite)"
              className="w-full rounded-2xl bg-white/[0.06] border border-white/12 px-3.5 py-2 text-[12px] font-mono text-white placeholder:text-white/40 focus:outline-none focus:border-[var(--accent-primary)]"
            />
          </div>

          <button
            type="button"
            disabled={testingGemini || !geminiKey.trim()}
            onClick={handleTestGemini}
            className="min-h-[42px] inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[12px] font-bold bg-accent disabled:opacity-45"
          >
            {testingGemini && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {testingGemini ? 'Testing…' : 'Test Gemini Connection'}
          </button>

          {geminiTestRes && (
            <div
              className={`rounded-2xl p-3 text-[12px] border flex items-center gap-2 ${
                geminiTestRes.ok
                  ? 'bg-emerald-500/12 border-emerald-400/25 text-emerald-100'
                  : 'bg-rose-500/12 border-rose-400/25 text-rose-100'
              }`}
            >
              {geminiTestRes.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
              )}
              <span className="break-words">{geminiTestRes.message}</span>
            </div>
          )}
        </div>
      </AccordionSection>

      {/* 5. Updates & Backup */}
      <AccordionSection
        title="Updates & Backup"
        subtitle={`Version ${bundleId} · Export / Import JSON`}
        icon={Database}
        isOpen={openSections.updates}
        onToggle={() => toggleSection('updates')}
      >
        {/* OTA App Updates */}
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-[13.5px] font-bold text-white leading-tight">App Updates</h3>
              <p className="text-[11.5px] text-white/65 truncate mt-0.5">
                Current bundle: <span className="font-mono text-white/85">{bundleId}</span>
              </p>
            </div>

            <button
              type="button"
              id="check-ota-btn"
              disabled={otaState.phase === 'checking' || otaState.phase === 'downloading'}
              onClick={handleCheckOta}
              className={`shrink-0 min-h-[40px] inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-bold active:scale-95 transition-transform disabled:opacity-75 ${
                otaState.phase === 'update-ready'
                  ? 'bg-emerald-400 text-[#05140a]'
                  : 'ios-glass-tile text-white'
              }`}
            >
              {otaState.phase === 'checking' || otaState.phase === 'downloading' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              {otaState.phase === 'checking'
                ? 'Checking…'
                : otaState.phase === 'downloading'
                  ? `Downloading ${otaState.progressPct}%…`
                  : otaState.phase === 'update-ready'
                    ? 'Restart to Apply'
                    : otaState.phase === 'up-to-date'
                      ? 'Up to date'
                      : 'Check Updates'}
            </button>
          </div>

          {otaState.phase === 'downloading' && (
            <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full transition-[width] duration-200"
                style={{
                  width: `${Math.max(4, Math.min(100, otaState.progressPct))}%`,
                  background:
                    'linear-gradient(90deg, var(--accent-primary), var(--accent-secondary))',
                }}
              />
            </div>
          )}

          {otaState.message && otaState.phase !== 'idle' && (
            <div
              className={`rounded-2xl p-3 text-[12px] border flex items-center justify-between gap-3 ${
                otaState.phase === 'update-ready'
                  ? 'bg-emerald-500/12 border-emerald-400/30 text-emerald-100'
                  : otaState.phase === 'error'
                    ? 'bg-rose-500/12 border-rose-400/25 text-rose-100'
                    : 'bg-white/[0.05] border-white/10 text-white/80'
              }`}
            >
              <p className="min-w-0 break-words">{otaState.message}</p>
              {otaState.phase === 'update-ready' && (
                <button
                  type="button"
                  onClick={() => restartToApplyOtaUpdate()}
                  className="shrink-0 rounded-full px-3 py-1.5 text-[11.5px] font-bold bg-emerald-400 text-[#05140a] active:scale-95 transition-transform"
                >
                  Restart
                </button>
              )}
            </div>
          )}
        </div>

        {/* 1-Tap JSON Backup & Restore */}
        <div className="space-y-3 pt-3 border-t border-white/10">
          <div>
            <h3 className="text-[13.5px] font-bold text-white">Backup & Restore</h3>
            <p className="text-[11.5px] text-white/65 mt-0.5">
              Saves playlists, liked songs, theme/layout/blur preferences, EQ, lyric sync offsets,
              and Wrapped history. Gemini API key is excluded for safety.
            </p>
          </div>

          <input
            ref={backupFileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImportBackup(file);
              e.target.value = '';
            }}
          />

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleExportBackup}
              className="ios-glass-tile min-h-[44px] rounded-2xl py-2.5 px-3 text-[12.5px] font-bold text-white flex items-center justify-center gap-1.5"
            >
              <Download className="w-4 h-4 text-[var(--accent-primary)]" />
              Export JSON
            </button>

            <button
              type="button"
              onClick={() => backupFileInputRef.current?.click()}
              className="ios-glass-tile min-h-[44px] rounded-2xl py-2.5 px-3 text-[12.5px] font-bold text-white flex items-center justify-center gap-1.5"
            >
              <Upload className="w-4 h-4 text-emerald-400" />
              Import JSON
            </button>
          </div>
        </div>
      </AccordionSection>

      {/* 6. Diagnostics & Developer */}
      <AccordionSection
        title="Diagnostics & Developer"
        subtitle="API range checks & custom endpoints"
        icon={Activity}
        isOpen={openSections.diagnostics}
        onToggle={() => toggleSection('diagnostics')}
      >
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-[13.5px] font-bold text-white leading-tight">API Diagnostics</h3>
              <p className="text-[11.5px] text-white/65 truncate mt-0.5">
                Test JioSaavn & YouTube InnerTube Range checks
              </p>
            </div>

            <button
              type="button"
              id="test-api-btn"
              disabled={testing}
              onClick={handleTestApi}
              className="shrink-0 min-h-[40px] inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-bold bg-accent active:scale-95 transition-transform disabled:opacity-60"
            >
              {testing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Activity className="w-3.5 h-3.5" />
              )}
              {testing ? 'Testing…' : 'Test API & Audio'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              id="reset-yt-session-btn"
              disabled={resettingYt}
              onClick={handleResetYouTubeSession}
              className="min-h-[38px] inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-semibold ios-glass-tile text-white hover:bg-white/15 active:scale-95 transition-transform disabled:opacity-60"
            >
              {resettingYt ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-primary)]" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
              )}
              {resettingYt ? 'Resetting…' : 'Reset YouTube Session'}
            </button>
          </div>

          {/* Live Reactive Lights Signal Status */}
          <div className="rounded-2xl p-3 text-[12px] border border-white/10 bg-white/[0.04] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11.5px] font-bold text-white/90">Reactive Lights Signal</p>
              <p className="text-[11px] font-mono text-white/65 truncate mt-0.5">
                {reactiveLightsMode === 'off'
                  ? 'Off (0% overhead)'
                  : lightsSignal?.active && lightsSignal.liveFrames
                    ? `Native Frames: Active (Bass ${Math.round(lightsSignal.bass * 100)}% / Beat ${Math.round(lightsSignal.beat * 100)}%)${lightsSignal.framesPerSec > 0 ? ` · ${lightsSignal.framesPerSec}fps` : ''}`
                    : 'No Native Frames'}
              </p>
            </div>
            <span
              className={`shrink-0 h-2.5 w-2.5 rounded-full ${
                reactiveLightsMode === 'off'
                  ? 'bg-white/25'
                  : lightsSignal?.active && lightsSignal.liveFrames
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                    : 'bg-amber-400/85'
              }`}
            />
          </div>

          {/* Live Recommendation Engine Status */}
          <div className="rounded-2xl p-3 text-[12px] border border-white/10 bg-white/[0.04] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11.5px] font-bold text-white/90">Recommendation Engine</p>
              <p className="text-[11px] font-mono text-white/65 truncate mt-0.5">
                {`${
                  recDiag.mode === 'hybrid'
                    ? 'Hybrid'
                    : recDiag.mode === 'spotify'
                      ? 'Spotify'
                      : 'YT Radio'
                } · ${
                  recDiag.lastStatus === 'ok'
                    ? 'ReccoBeats: OK'
                    : recDiag.lastStatus === 'fallback'
                      ? 'Fallback → YT Radio'
                      : recDiag.lastStatus === 'yt_only'
                        ? 'YT Radio only'
                        : 'Idle'
                } · Neg seeds: ${recDiag.negativeSeedCount}`}
              </p>
              {recDiag.lastReason && (
                <p className="text-[10.5px] text-white/50 truncate mt-0.5">
                  {recDiag.lastReason}
                </p>
              )}
            </div>
            <span
              className={`shrink-0 h-2.5 w-2.5 rounded-full ${
                recDiag.lastStatus === 'ok'
                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                  : recDiag.lastStatus === 'fallback'
                    ? 'bg-amber-400/85'
                    : 'bg-white/35'
              }`}
            />
          </div>

          {/* Unified Native Audio Engine Diagnostics Card */}
          <div className="rounded-2xl p-3 text-[12px] border border-white/10 bg-white/[0.04] space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11.5px] font-bold text-white/90">Native Audio Engine</p>
              <span
                className={`shrink-0 h-2.5 w-2.5 rounded-full ${
                  !isNative
                    ? 'bg-white/25'
                    : nativeQueueArmed > 0
                      ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                      : 'bg-amber-400/85'
                }`}
              />
            </div>
            {isNative ? (
              <div className="space-y-1 text-[11px] font-mono text-white/75">
                <p className="break-words">
                  Native ExoPlayer Queue:{' '}
                  <span className="text-white font-semibold">
                    {nativeQueueArmed} {nativeQueueArmed === 1 ? 'track' : 'tracks'} armed
                  </span>
                </p>
                <p className="break-words">
                  MediaSession Active Track:{' '}
                  <span className="text-white font-semibold">
                    {nativeEngineDiag?.title || (nativeEngineDiag?.trackId ? nativeEngineDiag.trackId : 'Idle')}
                  </span>
                </p>
                <p className="break-words">
                  Loudness Normalization:{' '}
                  <span className="text-white font-semibold">
                    {(nativeEngineDiag?.loudnessNormEnabled ?? settings.normalizeVolume !== false)
                      ? `On (${(nativeEngineDiag?.appliedLoudnessDb ?? 0) >= 0 ? '+' : ''}${(nativeEngineDiag?.appliedLoudnessDb ?? 0).toFixed(1)} dB applied)`
                      : 'Off'}
                  </span>
                </p>
                <p className="break-words">
                  Audio Offload:{' '}
                  <span className="text-white font-semibold">
                    {nativeEngineDiag?.audioOffloadActive
                      ? 'Active'
                      : 'Standby (Foreground or DSP active)'}
                  </span>
                </p>
              </div>
            ) : (
              <p className="text-[11px] font-mono text-white/60">
                Web Preview (HTML5 audio — native ExoPlayer runs on Android APK)
              </p>
            )}
          </div>

          {/* Google Sign-In Diagnostics */}
          <div className="rounded-2xl p-3 text-[12px] border border-white/10 bg-white/[0.04] space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11.5px] font-bold text-white/90">Google Sign-In Diagnostics</p>
              {authDiag && (
                <button
                  type="button"
                  onClick={() => clearLastAuthError()}
                  className="text-[10.5px] font-semibold text-white/55 hover:text-white"
                >
                  Clear
                </button>
              )}
            </div>
            <p className="text-[10.5px] font-mono text-white/60 truncate">
              Web ID: {GOOGLE_WEB_CLIENT_ID.slice(0, 18)}…{GOOGLE_WEB_CLIENT_ID.slice(-28)}
            </p>
            {authDiag ? (
              <div className="rounded-xl bg-rose-500/12 border border-rose-400/25 px-2.5 py-2 space-y-0.5">
                <p className="text-[11px] font-semibold text-rose-100">
                  {authDiag.code ? `Error ${authDiag.code}` : 'Last Error'} ·{' '}
                  {new Date(authDiag.at).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </p>
                <p className="text-[10.5px] font-mono text-rose-200/85 break-words leading-snug">
                  {authDiag.raw}
                </p>
              </div>
            ) : (
              <p className="text-[11px] text-white/55">No recent Google Sign-In errors logged.</p>
            )}
          </div>

          {diag && (
            <div
              className={`rounded-2xl p-3 text-[12px] border space-y-1 ${
                diag.ok
                  ? 'bg-emerald-500/10 border-emerald-400/25 text-emerald-100'
                  : 'bg-rose-500/12 border-rose-400/25 text-rose-100'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold">
                {diag.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                )}
                {diag.ok
                  ? `JioSaavn · HTTP ${diag.httpStatus} · ${diag.count} tracks (${diag.mode})`
                  : `JioSaavn Failed (${diag.mode}): ${diag.error}`}
              </div>
              {diag.firstTrackTitle && (
                <p className="text-white/85 truncate">
                  Sample: <span className="font-semibold text-white">{diag.firstTrackTitle}</span>
                </p>
              )}
              {diag.streamStatus && <p className="text-white/75 break-words">{diag.streamStatus}</p>}
            </div>
          )}

          {ytDiag && (
            <div
              className={`rounded-2xl p-3 text-[12px] border space-y-1.5 ${
                ytDiag.ok
                  ? 'bg-emerald-500/10 border-emerald-400/25 text-emerald-100'
                  : 'bg-rose-500/12 border-rose-400/25 text-rose-100'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold">
                {ytDiag.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                )}
                {ytDiag.ok
                  ? `YouTube · Client: ${ytDiag.resolver || 'Resolved'}`
                  : `YouTube Failed: ${ytDiag.error || ytDiag.rangeMidLabel || ytDiag.rangeStartLabel || 'Unknown error'}`}
              </div>

              <div className="flex flex-wrap gap-1.5 text-[10.5px] font-mono">
                {ytDiag.resolver && (
                  <span className="rounded-full px-2 py-0.5 border bg-[rgba(var(--accent-rgb),0.16)] border-[var(--accent-primary)]/35 text-white">
                    Client: {ytDiag.resolver}
                  </span>
                )}
                <span
                  className={`rounded-full px-2 py-0.5 border ${
                    ytDiag.nativeAudioAvailable
                      ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-200'
                      : 'bg-white/10 border-white/15 text-white/70'
                  }`}
                >
                  NativeAudio: {ytDiag.nativeAudioAvailable ? 'Ready' : 'Web'}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 border ${
                    ytDiag.cipherAvailable && ytDiag.cipherStatus?.initialized
                      ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-200'
                      : 'bg-white/10 border-white/15 text-white/70'
                  }`}
                >
                  YouTubeCipher:{' '}
                  {ytDiag.cipherAvailable
                    ? ytDiag.cipherStatus?.initialized
                      ? `${ytDiag.cipherStatus.configCount} cfgs (${ytDiag.cipherStatus.configSource})`
                      : 'Init failed'
                    : 'Web'}
                </span>
                {typeof ytDiag.poTokenApplied === 'boolean' && (
                  <span
                    className={`rounded-full px-2 py-0.5 border ${
                      ytDiag.poTokenApplied
                        ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-200'
                        : 'bg-amber-500/15 border-amber-400/30 text-amber-200'
                    }`}
                  >
                    PO Token: {ytDiag.poTokenApplied ? 'OK (&pot=)' : 'Missing'}
                  </span>
                )}
                {typeof ytDiag.ciphered === 'boolean' && (
                  <span className="rounded-full px-2 py-0.5 border bg-white/10 border-white/15 text-white/85">
                    {ytDiag.ciphered ? 'Sig deciphered' : 'Direct URL'}
                    {ytDiag.nTransformed ? ' + n-transformed' : ''}
                    {typeof ytDiag.sts === 'number' ? ` · sts ${ytDiag.sts}` : ''}
                  </span>
                )}
              </div>

              {ytDiag.poTokenError && !ytDiag.poTokenApplied && (
                <p className="text-amber-200/90 text-[11px] break-words">
                  PO Token error: {ytDiag.poTokenError}
                </p>
              )}
              {ytDiag.cipherStatus?.lastError && !ytDiag.ok && (
                <p className="text-rose-200/90 text-[11px] break-words">
                  Cipher status error: {ytDiag.cipherStatus.lastError}
                </p>
              )}
              {ytDiag.sampleTitle && (
                <p className="text-white/85 truncate">
                  Sample: <span className="font-semibold text-white">{ytDiag.sampleTitle}</span>
                </p>
              )}
              {(ytDiag.mimeType || ytDiag.bitrateLabel) && (
                <p className="text-white/75 break-words font-mono text-[11px]">
                  {ytDiag.mimeType || 'audio'}
                  {ytDiag.itag ? ` · itag ${ytDiag.itag}` : ''}
                  {ytDiag.bitrateLabel ? ` · ${ytDiag.bitrateLabel}` : ''}
                  {ytDiag.playerHash ? ` · player ${ytDiag.playerHash}` : ''}
                  {typeof ytDiag.expiresInMin === 'number' ? ` · exp ${ytDiag.expiresInMin}m` : ''}
                </p>
              )}
              {ytDiag.rangeStartLabel && (
                <p className="text-white/75 break-words font-mono text-[11px]">
                  Range 0–1 KiB: {ytDiag.rangeStartLabel}
                </p>
              )}
              {ytDiag.rangeMidLabel && (
                <p className="text-white/75 break-words font-mono text-[11px]">
                  Range 1.5 MiB: {ytDiag.rangeMidLabel}
                </p>
              )}
            </div>
          )}

          {(() => {
            const log = getYouTubeDiagLog();
            if (log.length === 0) return null;
            return (
              <div className="rounded-2xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[11px] font-mono space-y-1">
                <p className="font-sans text-[10.5px] font-bold uppercase tracking-wider text-white/55">
                  Recent Resolver Events
                </p>
                {log.slice(0, 8).map((entry, idx) => (
                  <p key={`${entry.ts}-${idx}`} className="text-white/75 break-words leading-snug">
                    <span className="text-white/45">
                      {new Date(entry.ts).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>{' '}
                    {entry.message}
                  </p>
                ))}
              </div>
            );
          })()}
        </div>

        {/* Custom Endpoints */}
        <div className="space-y-3.5 pt-3 border-t border-white/10">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-[var(--accent-primary)]" />
            <h3 className="text-[13.5px] font-bold text-white">Custom Endpoints (Optional)</h3>
          </div>

          <div>
            <label
              htmlFor="saavn-override"
              className="block text-[12px] font-semibold text-white/80 mb-1.5"
            >
              JioSaavn API Override (optional)
            </label>
            <input
              id="saavn-override"
              type="url"
              value={settings.saavnApiOverride}
              onChange={(e) => updateSettings({ saavnApiOverride: e.target.value })}
              placeholder={`Default: direct device IP (${DEFAULT_SAAVN_ENDPOINT})`}
              className="w-full rounded-2xl bg-white/[0.06] border border-white/12 px-3.5 py-2.5 text-[13px] text-white placeholder:text-white/40 focus:outline-none focus:border-[var(--accent-primary)]"
            />
          </div>

          <div>
            <label
              htmlFor="piped-override"
              className="block text-[12px] font-semibold text-white/80 mb-1.5"
            >
              YouTube Piped Fallback Instances
            </label>
            <textarea
              id="piped-override"
              rows={2}
              value={settings.pipedInstances}
              onChange={(e) => updateSettings({ pipedInstances: e.target.value })}
              placeholder={DEFAULT_PIPED_INSTANCES.slice(0, 2).join('\n')}
              className="w-full rounded-2xl bg-white/[0.06] border border-white/12 px-3.5 py-2.5 text-[12.5px] text-white placeholder:text-white/40 focus:outline-none focus:border-[var(--accent-primary)] resize-none"
            />
          </div>
        </div>
      </AccordionSection>

      {/* About Auralis & Copyright Branding */}
      <section className="ios-surface rounded-[26px] p-4 flex items-center gap-3.5">
        <AuralisLogo size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="font-display text-[15px] font-extrabold text-white leading-tight">
              Auralis Music
            </h2>
            <span className="rounded-full bg-white/10 border border-white/12 px-2 py-[1px] text-[10px] font-mono font-semibold text-white/80">
              {bundleId}
            </span>
          </div>
          <p className="text-[12px] font-medium text-[var(--accent-primary)] mt-0.5">
            Crafted by Faizan
          </p>
          <p className="text-[11px] text-white/65 mt-0.5">
            © 2026 Faizan. All rights reserved.
          </p>
        </div>
      </section>

      {/* Not Interested Management Modal */}
      {notInterestedOpen && (
        <div
          className="fixed inset-0 z-[140] flex items-end sm:items-center justify-center bg-black/70 animate-fade-in sm:p-4"
          onClick={() => setNotInterestedOpen(false)}
        >
          <div
            className="w-full max-w-[460px] max-h-[82dvh] flex flex-col ios-glass-strong rounded-t-3xl sm:rounded-3xl p-5 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] animate-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/25 sm:hidden" />
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10">
              <div>
                <h3 className="text-[17px] font-bold text-white">Not Interested List</h3>
                <p className="text-xs text-white/60">
                  Hidden from Speed Dial, Home shelves & YouTube radio
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNotInterestedOpen(false)}
                aria-label="Close hidden tracks list"
                className="p-2 rounded-full bg-white/10 text-white/75 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar py-3 space-y-2">
              {dismissedTracks.length === 0 ? (
                <p className="py-10 text-center text-sm text-white/55">
                  No hidden tracks right now.
                </p>
              ) : (
                dismissedTracks.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.06] border border-white/10 px-3.5 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-semibold text-white">
                        {item.title}
                      </p>
                      <p className="truncate text-[11.5px] text-white/60">{item.artist}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        unhideTrack(item.id);
                        showToast(`Unhid "${item.title}"`);
                      }}
                      className="shrink-0 rounded-full bg-white/12 hover:bg-white/20 px-3 py-1.5 text-[11.5px] font-bold text-white"
                    >
                      Unhide
                    </button>
                  </div>
                ))
              )}
            </div>

            {dismissedTracks.length > 0 && (
              <div className="pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => {
                    clearNotInterested();
                    showToast('Cleared Not Interested list');
                  }}
                  className="w-full min-h-[42px] rounded-2xl bg-rose-500/18 border border-rose-400/30 text-[13px] font-bold text-rose-100 hover:bg-rose-500/25 active:scale-[0.98] transition-transform"
                >
                  Clear All ({dismissedTracks.length})
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
