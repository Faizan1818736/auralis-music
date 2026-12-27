import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BatteryCharging,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  Download,
  Eye,
  EyeOff,
  Gauge,
  HardDrive,
  Info,
  Languages,
  Layers,
  LayoutGrid,
  Loader2,
  Moon,
  Music2,
  Palette,
  Radio,
  RefreshCw,
  Search,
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
  LoudnessLevel,
  ReactiveLightsMode,
  SourceMode,
} from '../types/music';
import { APP_STYLE_OPTIONS, THEME_OPTIONS, useTheme } from '../context/ThemeContext';
import { useLibrary } from '../context/LibraryContext';
import { useBackHandler } from '../utils/backNavigation';
import { triggerHaptic } from '../utils/haptics';
import {
  getRomanizeDisplayMode,
  ROMANIZE_MODE_EVENT,
  setRomanizeDisplayMode,
  type RomanizeDisplayMode,
} from '../utils/romanizeLyrics';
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
  type NativePlaybackStateResult,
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

const APP_VERSION_LABEL = 'v1.4.0';
const DEV_OPTIONS_KEY = 'auralis_dev_options';
const DEV_UNLOCK_TAPS = 5;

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
  { id: 'vibrant', label: 'Vibrant', desc: 'Full beat pulse' },
];

const ROMANIZE_OPTIONS: { id: RomanizeDisplayMode; label: string; desc: string }[] = [
  { id: 'original', label: 'Original', desc: 'Native script' },
  { id: 'romanized', label: 'Romanized', desc: 'English letters' },
  { id: 'dual', label: 'Dual', desc: 'Both stacked' },
];

const QUALITY_OPTIONS: { id: AudioQuality; label: string; desc: string }[] = [
  { id: '320k', label: '320 kbps', desc: 'Extreme studio master' },
  { id: '160k', label: '160 kbps', desc: 'Balanced high quality' },
  { id: '96k', label: '96 kbps', desc: 'Data saver' },
];

type SettingsSubPage = 'playback' | 'display' | 'storage' | 'ai' | 'about' | 'developer';

const SUB_PAGE_TITLES: Record<SettingsSubPage, string> = {
  playback: 'Playback & Audio',
  display: 'Content & Display',
  storage: 'Downloads & Storage',
  ai: 'AI & Recommendations',
  about: 'About & Updates',
  developer: 'Developer Options',
};

interface SearchIndexItem {
  label: string;
  desc: string;
  page: SettingsSubPage;
  keywords: string;
  devOnly?: boolean;
}

const SETTINGS_SEARCH_INDEX: SearchIndexItem[] = [
  { label: 'Music Sources', desc: 'Both / YouTube Only / JioSaavn Only', page: 'playback', keywords: 'source api youtube jiosaavn' },
  { label: 'Streaming Quality', desc: '320 / 160 / 96 kbps', page: 'playback', keywords: 'bitrate audio quality kbps' },
  { label: 'Equalizer & Bass Boost', desc: 'Native Android AudioFX presets & bands', page: 'playback', keywords: 'eq equalizer bass preset' },
  { label: 'Normalize Volume', desc: 'Quiet / Normal / Loud loudness matching', page: 'playback', keywords: 'loudness volume normalize lufs' },
  { label: 'Sleep Timer', desc: 'Auto-pause after minutes or end of track', page: 'playback', keywords: 'sleep timer pause fade' },
  { label: 'Battery Saver Audio Offload', desc: 'Hardware DSP when screen is off', page: 'playback', keywords: 'offload battery dsp' },
  { label: 'Smart Replace Auto-Recovery', desc: 'Fallback on JioSaavn failure', page: 'playback', keywords: 'fallback smart replace recovery' },
  { label: 'Not Interested List', desc: 'Manage hidden songs', page: 'playback', keywords: 'hide dismiss dislike radio' },
  { label: 'Color Theme', desc: '5 curated themes', page: 'display', keywords: 'theme adaptive emerald sapphire gold amethyst' },
  { label: 'App Style', desc: 'Auralis Special, YT Music, Spotify, Vinyl', page: 'display', keywords: 'style layout spotify youtube vinyl' },
  { label: 'Glass Mode', desc: 'Crystal, Frosted, Solid OLED', page: 'display', keywords: 'glass crystal frosted oled' },
  { label: 'Reactive Player Lights', desc: 'Wave & beat-reactive artwork motion', page: 'display', keywords: 'wave spectrum lights beat reactive intensity' },
  { label: 'Lyrics & Romanization', desc: 'Original, Romanized or Dual script', page: 'display', keywords: 'lyrics romanize urdu hindi punjabi transliteration aa' },
  { label: 'Haptic Feedback', desc: 'Vibration on taps and switches', page: 'display', keywords: 'haptic vibration touch' },
  { label: 'Save Downloads to Phone Storage', desc: 'Export tagged songs to Music/Auralis', page: 'storage', keywords: 'download offline storage m4a music folder' },
  { label: 'Backup & Restore', desc: 'Export / Import JSON backup', page: 'storage', keywords: 'backup restore export import json' },
  { label: 'Clear Search & Listening History', desc: 'Reset searches, stats & Speed Dial cache', page: 'storage', keywords: 'clear history cache reset search stats' },
  { label: 'Recommendation Algorithm', desc: 'YT Radio, Spotify-Style or Hybrid', page: 'ai', keywords: 'recommendation algorithm radio hybrid spotify reccobeats' },
  { label: 'Gemini API Key & Model', desc: 'BYOK key for AI DJ & Explain Lyrics', page: 'ai', keywords: 'gemini ai dj key model explain' },
  { label: 'App Version & OTA Updates', desc: `Version ${APP_VERSION_LABEL} & update checker`, page: 'about', keywords: 'version update ota about bundle developer' },
  { label: 'Display Refresh Rate', desc: 'Auto, 120 Hz, 90 Hz, 60 Hz', page: 'developer', keywords: 'refresh rate hz 120 90 60 fps display', devOnly: true },
  { label: 'Glass Blur Intensity', desc: '0–32px blur slider', page: 'developer', keywords: 'blur slider glass px fps', devOnly: true },
  { label: 'Reduce Glass Blur (Max FPS)', desc: 'Disable backdrop blur for max FPS', page: 'developer', keywords: 'reduce blur max fps performance', devOnly: true },
  { label: 'Native Audio Engine Diagnostics', desc: 'Queue, MediaSession, Offload, PCM & Visualizer Feed', page: 'developer', keywords: 'diagnostics native exoplayer pcm offload visualizer feed', devOnly: true },
  { label: 'API Diagnostics & Endpoints', desc: 'Range checks, reset YT session, custom URLs', page: 'developer', keywords: 'api diagnostics range youtube piped jiosaavn override', devOnly: true },
  { label: 'Google Sign-In Diagnostics', desc: 'Auth Web Client ID & last error log', page: 'developer', keywords: 'google auth login error 28444', devOnly: true },
];

function readDevOptionsEnabled(): boolean {
  try {
    return localStorage.getItem(DEV_OPTIONS_KEY) === 'true';
  } catch {
    return false;
  }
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
  } = useTheme();
  const {
    settings,
    updateSettings,
    showToast,
    openEq,
    openSleepTimer,
    downloads,
    totalDownloadBytes,
    clearAllHistory,
  } = useLibrary();

  // Drill-down navigation state (auto-resets to null whenever user leaves & returns to Settings)
  const [activeSubPage, setActiveSubPage] = useState<SettingsSubPage | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [devOptionsEnabled, setDevOptionsEnabled] = useState<boolean>(readDevOptionsEnabled);
  const [romanizeMode, setRomanizeModeState] = useState<RomanizeDisplayMode>(() =>
    getRomanizeDisplayMode(),
  );
  const versionTapCountRef = useRef(0);
  const versionTapTimerRef = useRef<number | null>(null);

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

  const isNative = Capacitor.isNativePlatform();

  // Hardware/gesture Back inside any Settings sub-page returns to root Settings first (above Tab Return priority 20)
  useBackHandler(activeSubPage !== null && !notInterestedOpen, 35, () => {
    setActiveSubPage(null);
    return true;
  });

  useBackHandler(notInterestedOpen, 85, () => {
    setNotInterestedOpen(false);
    return true;
  });

  // Always start cleanly at root menu scrolled to top whenever Settings opens
  useEffect(() => {
    setActiveSubPage(null);
    setSearchQuery('');
    window.scrollTo({ top: 0, behavior: 'auto' });
    return () => {
      if (versionTapTimerRef.current !== null) {
        window.clearTimeout(versionTapTimerRef.current);
      }
    };
  }, []);

  const openSubPage = (page: SettingsSubPage) => {
    triggerHaptic('light');
    setActiveSubPage(page);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  useEffect(() => {
    if (!isNative || activeSubPage !== 'developer') return;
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
  }, [
    isNative,
    activeSubPage,
    nativeQueueArmed,
    settings.normalizeVolume,
    settings.volumeLevel,
    settings.audioOffloadEnabled,
  ]);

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
    const onRomanizeEvt = (e: Event) => {
      const next = (e as CustomEvent<RomanizeDisplayMode>).detail;
      if (next === 'original' || next === 'romanized' || next === 'dual') {
        setRomanizeModeState(next);
      }
    };
    window.addEventListener(ROMANIZE_MODE_EVENT, onRomanizeEvt);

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
    return () => {
      unsubOta();
      unsubSig();
      unsubNi();
      unsubAlgo();
      unsubRecDiag();
      unsubAuthDiag();
      unsubNativeQ();
      window.removeEventListener(ROMANIZE_MODE_EVENT, onRomanizeEvt);
    };
  }, []);

  const handleVersionTap = () => {
    triggerHaptic('light');
    if (devOptionsEnabled) {
      showToast('Developer Options already enabled');
      return;
    }
    versionTapCountRef.current += 1;
    if (versionTapTimerRef.current !== null) {
      window.clearTimeout(versionTapTimerRef.current);
    }
    versionTapTimerRef.current = window.setTimeout(() => {
      versionTapCountRef.current = 0;
    }, 2500);

    const remaining = DEV_UNLOCK_TAPS - versionTapCountRef.current;
    if (remaining <= 0) {
      versionTapCountRef.current = 0;
      try {
        localStorage.setItem(DEV_OPTIONS_KEY, 'true');
      } catch {
        // ignore
      }
      setDevOptionsEnabled(true);
      showToast('Developer Options enabled');
    } else if (remaining <= 2) {
      showToast(
        `${remaining} ${remaining === 1 ? 'tap' : 'taps'} away from Developer Options`,
        { durationMs: 1400 },
      );
    }
  };

  const handleDisableDevOptions = () => {
    triggerHaptic('light');
    try {
      localStorage.setItem(DEV_OPTIONS_KEY, 'false');
    } catch {
      // ignore
    }
    setDevOptionsEnabled(false);
    setActiveSubPage(null);
    showToast('Developer Options hidden');
  };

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
    'auralis_romanize_lyrics',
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

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return SETTINGS_SEARCH_INDEX.filter((item) => {
      if (item.devOnly && !devOptionsEnabled) return false;
      return (
        item.label.toLowerCase().includes(q) ||
        item.desc.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q)
      );
    });
  }, [searchQuery, devOptionsEnabled]);

  const effectiveBlurLabel = settings.reduceBlur || glassBlurPx === 0 ? 'Off' : `${glassBlurPx}px`;
  const hapticsOn = settings.hapticsEnabled ?? true;
  const activeStyleName =
    APP_STYLE_OPTIONS.find((s) => s.id === appStyle)?.name || 'Auralis Special';
  const activeThemeName = THEME_OPTIONS.find((t) => t.id === theme)?.name || 'Adaptive';
  const activeSourceName =
    SOURCE_MODE_OPTIONS.find((s) => s.id === (settings.sourceMode || 'both'))?.label || 'Both';
  const activeAlgoName =
    ALGO_MODE_OPTIONS.find((a) => a.id === algoMode)?.label || 'Hybrid';
  const activeRomanizeLabel =
    ROMANIZE_OPTIONS.find((r) => r.id === romanizeMode)?.label || 'Original';

  const renderMenuRow = (
    page: SettingsSubPage,
    title: string,
    subtitle: string,
    Icon: typeof Palette,
    accentClass?: string,
  ) => (
    <button
      key={page}
      type="button"
      onClick={() => openSubPage(page)}
      className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-white/[0.04] active:bg-white/[0.07] transition-colors"
    >
      <div className="flex items-center gap-3.5 min-w-0">
        <div
          className={`w-10 h-10 rounded-xl border border-white/10 flex items-center justify-center shrink-0 ${
            accentClass || 'bg-[rgba(var(--accent-rgb),0.16)] text-[var(--accent-primary)]'
          }`}
        >
          <Icon className="w-[18px] h-[18px]" />
        </div>
        <div className="min-w-0">
          <p className="font-display text-[15px] font-bold text-white leading-tight truncate">
            {title}
          </p>
          <p className="text-[11.5px] text-white/62 truncate mt-0.5">{subtitle}</p>
        </div>
      </div>
      <ChevronRight className="w-4 h-4 text-white/45 shrink-0" />
    </button>
  );

  return (
    <div className="px-4 pb-dock space-y-4">
      {/* Sticky Safe-Area Top Header (never scrolls behind Android status bar icons) */}
      <header
        className="sticky top-0 z-30 -mx-4 px-4 pb-3 border-b border-white/[0.07]"
        style={{
          paddingTop: 'calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 0.65rem)',
          backgroundColor: 'var(--bg-base, #08090d)',
        }}
      >
        {activeSubPage ? (
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setActiveSubPage(null);
              }}
              aria-label="Back to Settings"
              className="w-9 h-9 -ml-1 rounded-full flex items-center justify-center text-white/90 hover:bg-white/10 active:scale-95 transition-transform shrink-0"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <h1 className="font-display text-[21px] sm:text-[23px] font-extrabold tracking-tight text-white truncate">
              {SUB_PAGE_TITLES[activeSubPage]}
            </h1>
          </div>
        ) : (
          <div>
            <h1 className="font-display text-[26px] sm:text-[30px] font-extrabold tracking-tight text-white leading-tight">
              Settings
            </h1>
          </div>
        )}
      </header>

      {/* =====================================================================
          ROOT MENU (Spotify / YouTube Music Style)
         ===================================================================== */}
      {activeSubPage === null && (
        <div className="space-y-4 animate-fade-in">
          {/* 1. Compact Account & Cloud Sync Card */}
          <AccountCard />

          {/* 2. Quick Search Bar */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-white/45" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search settings…"
              aria-label="Search settings"
              className="w-full rounded-2xl bg-white/[0.07] border border-white/10 pl-10 pr-10 py-2.5 text-[13.5px] font-medium text-white placeholder:text-white/45 focus:outline-none focus:border-[var(--accent-primary)]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear settings search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full text-white/55 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {searchQuery.trim() ? (
            <section className="ios-surface rounded-[24px] overflow-hidden divide-y divide-white/[0.08]">
              {searchResults.length === 0 ? (
                <p className="p-6 text-center text-sm text-white/55">
                  No settings match &ldquo;{searchQuery.trim()}&rdquo;
                </p>
              ) : (
                searchResults.map((item) => (
                  <button
                    key={`${item.page}_${item.label}`}
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      openSubPage(item.page);
                    }}
                    className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-white/[0.05] active:bg-white/[0.08] transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-[14px] font-semibold text-white truncate">{item.label}</p>
                      <p className="text-[11.5px] text-white/60 truncate mt-0.5">
                        {SUB_PAGE_TITLES[item.page]} · {item.desc}
                      </p>
                    </div>
                    <ChevronRight className="w-4 h-4 text-white/45 shrink-0" />
                  </button>
                ))
              )}
            </section>
          ) : (
            <section className="ios-surface rounded-[26px] overflow-hidden divide-y divide-white/[0.07]">
              {renderMenuRow(
                'playback',
                'Playback & Audio',
                `${activeSourceName} · ${settings.preferredQuality} · EQ & loudness`,
                Music2,
              )}
              {renderMenuRow(
                'display',
                'Content & Display',
                `${activeThemeName} · ${activeStyleName} · Lyrics: ${activeRomanizeLabel}`,
                Palette,
              )}
              {renderMenuRow(
                'storage',
                'Downloads & Storage',
                `${downloads.length} offline · ${formatBytes(totalDownloadBytes)} · Backup`,
                HardDrive,
              )}
              {renderMenuRow(
                'ai',
                'AI & Recommendations',
                `${activeAlgoName} · ${geminiKey ? 'Gemini connected' : 'Optional BYOK key'}`,
                Sparkles,
              )}
              {renderMenuRow(
                'about',
                'About & Updates',
                `${APP_VERSION_LABEL} (${bundleId}) · Check updates`,
                Info,
              )}
              {devOptionsEnabled &&
                renderMenuRow(
                  'developer',
                  'Developer Options',
                  'Audio diagnostics, refresh rate & blur tuning',
                  Code2,
                  'bg-amber-500/15 text-amber-300',
                )}
            </section>
          )}
        </div>
      )}

      {/* =====================================================================
          SUB-PAGE 1: PLAYBACK & AUDIO
         ===================================================================== */}
      {activeSubPage === 'playback' && (
        <section className="ios-surface rounded-[26px] p-4 space-y-5 animate-fade-in">
          {/* Music Sources */}
          <div className="space-y-2.5">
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

          {/* Sleep Timer */}
          <div className="flex items-center justify-between gap-3 pt-3 border-t border-white/10">
            <div className="flex items-center gap-2.5 min-w-0">
              <Moon className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
              <div className="min-w-0">
                <p className="text-[13.5px] font-semibold text-white">Sleep Timer</p>
                <p className="text-[11.5px] text-white/65 truncate">
                  Auto-pause with smooth fade-out or end of track
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={openSleepTimer}
              className="shrink-0 min-h-[40px] rounded-full px-4 py-2 text-[12px] font-bold ios-glass-tile text-white active:scale-95 transition-transform"
            >
              Set Timer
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
        </section>
      )}

      {/* =====================================================================
          SUB-PAGE 2: CONTENT & DISPLAY
         ===================================================================== */}
      {activeSubPage === 'display' && (
        <section className="ios-surface rounded-[26px] p-4 space-y-5 animate-fade-in">
          {/* Lyrics & Romanization Default Mode */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <Languages className="w-4 h-4 text-[var(--accent-primary)]" />
              <h3 className="text-[13.5px] font-bold text-white">Lyrics & Romanization</h3>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {ROMANIZE_OPTIONS.map((opt) => {
                const active = romanizeMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    id={`romanize-mode-${opt.id}`}
                    onClick={() => {
                      triggerHaptic('light');
                      setRomanizeModeState(opt.id);
                      setRomanizeDisplayMode(opt.id);
                      showToast(`Lyrics script: ${opt.label}`);
                    }}
                    className={`rounded-2xl py-2.5 px-2 min-h-[54px] text-center transition-colors transition-transform active:scale-95 border ${
                      active
                        ? 'bg-accent border-transparent shadow-md'
                        : 'bg-white/[0.05] border-white/10 text-white/85 hover:bg-white/10'
                    }`}
                  >
                    <p className="text-[12.5px] font-bold leading-tight">{opt.label}</p>
                    <p className={`text-[10px] mt-0.5 ${active ? 'opacity-85' : 'text-white/65'}`}>
                      {opt.desc}
                    </p>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-white/55 leading-snug">
              Transliterates Urdu, Hindi, Punjabi & non-Latin lyrics phonetically into English letters without changing meaning.
            </p>
          </div>

          {/* Reactive Player Lights (Wave + Beat-Reactive Artwork) */}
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
              Live spectrum wave & beat-reactive album cover via read-only Media3 audio tap (no mic permission).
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
          </div>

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
        </section>
      )}

      {/* =====================================================================
          SUB-PAGE 3: DOWNLOADS & STORAGE
         ===================================================================== */}
      {activeSubPage === 'storage' && (
        <section className="ios-surface rounded-[26px] p-4 space-y-5 animate-fade-in">
          {/* Storage Usage Overview */}
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.05] border border-white/10 p-3.5">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-[rgba(var(--accent-rgb),0.16)] flex items-center justify-center text-[var(--accent-primary)] shrink-0">
                <HardDrive className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-[14px] font-bold text-white">Offline Library</p>
                <p className="text-[12px] text-white/65 truncate">
                  {downloads.length} {downloads.length === 1 ? 'song' : 'songs'} ·{' '}
                  {formatBytes(totalDownloadBytes)} cached
                </p>
              </div>
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 cursor-pointer">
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

          {/* 1-Tap JSON Backup & Restore */}
          <div className="space-y-3 pt-3 border-t border-white/10">
            <div>
              <h3 className="text-[13.5px] font-bold text-white">Backup & Restore</h3>
              <p className="text-[11.5px] text-white/65 mt-0.5">
                Saves playlists, liked songs, theme/layout/blur preferences, EQ, lyric sync offsets,
                romanization mode, and Wrapped history. Gemini API key is excluded for safety.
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

          {/* Clear Search & Listening History */}
          <div className="flex items-center justify-between gap-3 pt-3 border-t border-white/10">
            <div className="flex items-center gap-2.5 min-w-0">
              <Trash2 className="w-4 h-4 text-rose-300 shrink-0" />
              <div className="min-w-0">
                <p className="text-[13.5px] font-semibold text-white">Clear Search & History</p>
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
        </section>
      )}

      {/* =====================================================================
          SUB-PAGE 4: AI & RECOMMENDATIONS
         ===================================================================== */}
      {activeSubPage === 'ai' && (
        <section className="ios-surface rounded-[26px] p-4 space-y-5 animate-fade-in">
          {/* Recommendation Algorithm */}
          <div className="space-y-2.5">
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

          {/* Gemini BYOK AI */}
          <div className="space-y-3.5 pt-3 border-t border-white/10">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[12px] text-white/65">
                Stored strictly on-device in localStorage. Unlocks Ask AI DJ, Organize with AI,
                Lyrics Explain & Translate, and Wrapped AI Vibe Titles.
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
        </section>
      )}

      {/* =====================================================================
          SUB-PAGE 5: ABOUT & UPDATES (5-Tap Hidden Developer Options Unlock)
         ===================================================================== */}
      {activeSubPage === 'about' && (
        <div className="space-y-4 animate-fade-in">
          <section className="ios-surface rounded-[26px] p-4 space-y-3">
            <div className="flex items-center gap-3.5">
              <AuralisLogo size="lg" />
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-[17px] font-extrabold text-white leading-tight">
                  Auralis Music
                </h2>
                <p className="text-[12.5px] font-medium text-[var(--accent-primary)] mt-0.5">
                  Crafted by Faizan
                </p>
                <p className="text-[11px] text-white/60 mt-0.5">
                  © 2026 Faizan. All rights reserved.
                </p>
              </div>
            </div>

            {/* 5-Tap App Version Row */}
            <button
              type="button"
              id="app-version-unlock-row"
              onClick={handleVersionTap}
              className="w-full rounded-2xl bg-white/[0.05] border border-white/10 px-3.5 py-3 flex items-center justify-between gap-3 text-left active:bg-white/[0.1] transition-colors select-none"
            >
              <div>
                <p className="text-[13px] font-bold text-white">App Version</p>
                <p className="text-[11px] text-white/55 font-mono mt-0.5">
                  {APP_VERSION_LABEL} · Bundle {bundleId}
                </p>
              </div>
              {devOptionsEnabled && (
                <span className="rounded-full bg-amber-500/15 border border-amber-400/30 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                  Dev On
                </span>
              )}
            </button>
          </section>

          {/* OTA App Updates (core logic 100% untouched) */}
          <section className="ios-surface rounded-[26px] p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-[14px] font-bold text-white leading-tight">App Updates</h3>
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
          </section>
        </div>
      )}

      {/* =====================================================================
          SUB-PAGE 6: HIDDEN DEVELOPER OPTIONS
         ===================================================================== */}
      {activeSubPage === 'developer' && devOptionsEnabled && (
        <div className="space-y-4 animate-fade-in">
          {/* Master Toggle */}
          <section className="ios-surface rounded-[26px] p-4">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div className="flex items-center gap-2.5 min-w-0">
                <Code2 className="w-4 h-4 text-amber-300 shrink-0" />
                <div className="min-w-0">
                  <p className="text-[13.5px] font-bold text-white">Show Developer Options</p>
                  <p className="text-[11.5px] text-white/60">
                    Turn off to hide this menu (re-enable with 5 taps on App Version)
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={devOptionsEnabled}
                onClick={handleDisableDevOptions}
                className="relative w-12 h-7 rounded-full transition-colors shrink-0 bg-amber-400"
              >
                <span className="absolute top-1 left-1 w-5 h-5 rounded-full bg-white shadow transition-transform translate-x-5" />
              </button>
            </label>
          </section>

          {/* Rendering & Performance Tuning */}
          <section className="ios-surface rounded-[26px] p-4 space-y-5">
            {/* Display Refresh Rate (single-line pills via whitespace-nowrap) */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Gauge className="w-4 h-4 text-[var(--accent-primary)]" />
                  <h3 className="text-[13.5px] font-bold text-white">Display Refresh Rate</h3>
                </div>
                {nativeDisplay && activeHz && (
                  <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-bold text-[var(--accent-primary)] tabular-nums whitespace-nowrap">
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
                      className={`flex-1 min-w-[74px] min-h-[42px] whitespace-nowrap rounded-2xl py-2 px-3 text-center text-[13px] font-bold transition-colors transition-transform active:scale-95 border tabular-nums ${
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
                  <p className="text-[13.5px] font-semibold text-white">
                    Reduce Glass Blur (Max FPS)
                  </p>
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
          </section>

          {/* Native Audio Engine & API Diagnostics */}
          <section className="ios-surface rounded-[26px] p-4 space-y-3">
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
                      {nativeEngineDiag?.title ||
                        (nativeEngineDiag?.trackId ? nativeEngineDiag.trackId : 'Idle')}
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
                  <p className="break-words">
                    Visualizer Feed:{' '}
                    <span className="text-white font-semibold">
                      {lightsSignal?.active && lightsSignal.liveFrames ? 'Active' : 'Idle'}
                    </span>
                    {' · '}Source:{' '}
                    <span className="text-white font-semibold">
                      {lightsSignal?.source && lightsSignal.source !== 'None'
                        ? lightsSignal.source
                        : 'PCM/WebAudio'}
                    </span>
                    {' · '}Peak:{' '}
                    <span className="text-white font-semibold">
                      {(lightsSignal?.peak ?? 0).toFixed(2)}
                    </span>
                    {nativeEngineDiag?.sampleRateHz
                      ? ` · ${Math.round(nativeEngineDiag.sampleRateHz / 100) / 10}kHz`
                      : ''}
                    {nativeEngineDiag?.pcmEncoding !== undefined && nativeEngineDiag.pcmEncoding > 0
                      ? ` (enc ${nativeEngineDiag.pcmEncoding})`
                      : ''}
                  </p>
                </div>
              ) : (
                <p className="text-[11px] font-mono text-white/60">
                  Web Preview (HTML5 audio — native ExoPlayer runs on Android APK)
                </p>
              )}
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
                {diag.streamStatus && (
                  <p className="text-white/75 break-words">{diag.streamStatus}</p>
                )}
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
                    <p
                      key={`${entry.ts}-${idx}`}
                      className="text-white/75 break-words leading-snug"
                    >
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
          </section>

          {/* Custom Endpoints */}
          <section className="ios-surface rounded-[26px] p-4 space-y-3.5">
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
          </section>
        </div>
      )}

      {/* Not Interested Management Modal */}
      {notInterestedOpen && (
        <div
          className="fixed inset-0 z-[140] flex items-end sm:items-center justify-center bg-black/70 animate-fade-in sm:p-4"
          onClick={() => setNotInterestedOpen(false)}
        >
          <div
            className="w-full max-w-[460px] max-h-[82dvh] flex flex-col ios-glass-strong rounded-t-3xl sm:rounded-3xl p-5 animate-slide-up"
            style={{ paddingBottom: 'calc(max(env(safe-area-inset-bottom, 0px), 56px) + 16px)' }}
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
