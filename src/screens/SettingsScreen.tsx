import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  Database,
  Download,
  Eye,
  EyeOff,
  Gauge,
  Layers,
  LayoutGrid,
  Loader2,
  Palette,
  Radio,
  RefreshCw,
  Scissors,
  Server,
  ShieldCheck,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
  Zap,
} from 'lucide-react';
import { AuralisLogo } from '../components/AuralisLogo';
import type { AudioQuality, GlassMode, SourceMode } from '../types/music';
import { APP_STYLE_OPTIONS, THEME_OPTIONS, useTheme } from '../context/ThemeContext';
import { useLibrary } from '../context/LibraryContext';
import {
  DEFAULT_SAAVN_ENDPOINT,
  runApiAndAudioDiagnostic,
  type DiagnosticResult,
} from '../services/saavnApi';
import {
  DEFAULT_PIPED_INSTANCES,
  runYouTubeDiagnostic,
  type YouTubeDiagnosticResult,
} from '../services/youtubeApi';
import {
  checkForOtaUpdate,
  getActiveBundleId,
  restartToApplyOtaUpdate,
  type OtaCheckResult,
} from '../services/otaUpdater';
import {
  applyDeviceRefreshRate,
  queryDeviceRefreshRates,
  StemSplitter,
  type StemModelMode,
  type StemModelStatus,
} from '../services/nativePlugins';
import { formatBytes } from '../services/downloadStore';
import {
  GEMINI_MODEL_PRESETS,
  getGeminiApiKey,
  getGeminiModel,
  setGeminiApiKey,
  setGeminiModel,
  testGeminiConnection,
  type GeminiTestResult,
} from '../services/geminiApi';
import { Capacitor } from '@capacitor/core';

const SOURCE_MODE_OPTIONS: { id: SourceMode; label: string; desc: string }[] = [
  { id: 'both', label: 'Both', desc: 'Smart Mix · YT radio' },
  { id: 'youtube', label: 'YouTube Only', desc: 'No JioSaavn calls' },
  { id: 'jiosaavn', label: 'JioSaavn Only', desc: 'No YouTube calls' },
];

const GLASS_OPTIONS: { id: GlassMode; label: string; desc: string }[] = [
  { id: 'crystal', label: 'Crystal', desc: 'Ultra translucent' },
  { id: 'frosted', label: 'Frosted', desc: 'iPhone default' },
  { id: 'oled-solid', label: 'Solid OLED', desc: 'Max contrast' },
];

const QUALITY_OPTIONS: { id: AudioQuality; label: string; desc: string }[] = [
  { id: '320k', label: '320 kbps', desc: 'Extreme studio master' },
  { id: '160k', label: '160 kbps', desc: 'Balanced high quality' },
  { id: '96k', label: '96 kbps', desc: 'Data saver' },
];

export function SettingsScreen() {
  const { theme, setTheme, appStyle, setAppStyle, glassMode, setGlassMode } = useTheme();
  const { settings, updateSettings, showToast, openEq } = useLibrary();

  const [testing, setTesting] = useState(false);
  const [diag, setDiag] = useState<DiagnosticResult | null>(null);
  const [ytDiag, setYtDiag] = useState<YouTubeDiagnosticResult | null>(null);

  const [bundleId, setBundleId] = useState('...');
  const [checkingOta, setCheckingOta] = useState(false);
  const [otaResult, setOtaResult] = useState<OtaCheckResult | null>(null);

  const [supportedHz, setSupportedHz] = useState<number[]>([120, 90, 60]);
  const [activeHz, setActiveHz] = useState<number | null>(null);
  const [nativeDisplay, setNativeDisplay] = useState(false);

  // AI Stem Models state
  const isNative = Capacitor.isNativePlatform();
  const [stemStatus, setStemStatus] = useState<StemModelStatus | null>(null);
  const [stemBusy, setStemBusy] = useState<string | null>(null);
  const [stemProgress, setStemProgress] = useState(0);

  // Gemini BYOK AI state
  const [geminiKey, setGeminiKeyInput] = useState(() => getGeminiApiKey());
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [geminiModel, setGeminiModelInput] = useState(() => getGeminiModel());
  const [testingGemini, setTestingGemini] = useState(false);
  const [geminiTestRes, setGeminiTestRes] = useState<GeminiTestResult | null>(null);

  useEffect(() => {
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
    if (isNative) {
      StemSplitter.getModelStatus()
        .then(setStemStatus)
        .catch(() => {});
      let handle: { remove: () => Promise<void> } | null = null;
      StemSplitter.addListener('modelProgress', (ev) => {
        if (typeof ev.percent === 'number') setStemProgress(ev.percent);
        if (ev.stage) setStemBusy(ev.stage);
      })
        .then((h) => {
          handle = h;
        })
        .catch(() => {});
      return () => {
        handle?.remove().catch(() => {});
      };
    }
  }, []);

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

  const backupFileInputRef = useRef<HTMLInputElement | null>(null);

  const BACKUP_KEYS = [
    'auralis_liked_songs',
    'auralis_pinned_tracks',
    'auralis_playlists',
    'auralis_recently_played',
    'auralis_recent_searches',
    'auralis_settings',
    'auralis_source_mode',
    'auralis_theme',
    'auralis_app_style',
    'auralis_glass',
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
        // Explicitly never import Gemini API key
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

  const handleSelectRefreshRate = async (hz: number) => {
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

  const handleCheckOta = async () => {
    setCheckingOta(true);
    setOtaResult(null);
    try {
      const res = await checkForOtaUpdate();
      setOtaResult(res);
      setBundleId(res.currentBundleId);
    } finally {
      setCheckingOta(false);
    }
  };

  return (
    <div className="pt-safe px-4 pb-44 space-y-5">
      <header className="pt-2 pb-1">
        <h1 className="font-display text-[28px] sm:text-[32px] font-extrabold tracking-tight text-white">
          Settings
        </h1>
        <p className="text-[13px] text-white/55 mt-0.5">
          Display refresh rate, smoothness, themes, downloads & updates
        </p>
      </header>

      {/* 1. Performance & Display Refresh Rate */}
      <section className="ios-surface rounded-[26px] p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Gauge className="w-4 h-4 text-[var(--accent-primary)]" />
            <h2 className="font-display text-[16px] font-bold text-white">Display Refresh Rate</h2>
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
                className={`flex-1 min-w-[70px] rounded-2xl py-2.5 px-3 text-center text-[13px] font-bold transition-colors transition-transform active:scale-95 border tabular-nums ${
                  active
                    ? 'bg-accent border-transparent shadow-md'
                    : 'bg-white/[0.05] border-white/10 text-white/80 hover:bg-white/10'
                }`}
              >
                {hz === 0 ? 'Auto' : `${hz} Hz`}
              </button>
            );
          })}
        </div>

        {!nativeDisplay && (
          <p className="text-[11px] text-white/45 -mt-2">
            Rates auto-detect from your phone display inside the Android APK.
          </p>
        )}

        <label className="flex items-center justify-between gap-3 pt-3 border-t border-white/10 cursor-pointer">
          <div className="flex items-center gap-2.5">
            <Zap className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div>
              <p className="text-[13.5px] font-semibold text-white">Reduce Glass Blur (Max FPS)</p>
              <p className="text-[11.5px] text-white/55">
                Disables backdrop blur everywhere for locked ultra-snappy scrolling
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.reduceBlur}
            onClick={() => updateSettings({ reduceBlur: !settings.reduceBlur })}
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
              settings.reduceBlur ? 'bg-[var(--accent-primary)]' : 'bg-white/18'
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

      {/* 1b. Music Sources */}
      <section className="ios-surface rounded-[26px] p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Radio className="w-4 h-4 text-[var(--accent-primary)]" />
          <h2 className="font-display text-[16px] font-bold text-white">Music Sources</h2>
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
                  updateSettings({ sourceMode: opt.id });
                  showToast(
                    opt.id === 'both'
                      ? 'Music Sources: Both (Smart Mix)'
                      : opt.id === 'youtube'
                        ? 'Music Sources: YouTube Only'
                        : 'Music Sources: JioSaavn Only',
                  );
                }}
                className={`rounded-2xl py-2.5 px-2 text-center transition-colors transition-transform active:scale-95 border ${
                  active
                    ? 'bg-accent border-transparent shadow-md'
                    : 'bg-white/[0.05] border-white/10 text-white/80 hover:bg-white/10'
                }`}
              >
                <p className="text-[12.5px] font-bold leading-tight">{opt.label}</p>
                <p
                  className={`text-[10px] mt-0.5 leading-tight ${
                    active ? 'opacity-85' : 'text-white/50'
                  }`}
                >
                  {opt.desc}
                </p>
              </button>
            );
          })}
        </div>

        <p className="text-[11px] text-white/50 leading-snug">
          {(settings.sourceMode || 'both') === 'both'
            ? 'Uses both APIs with strict cross-API dedupe and YouTube RDAMVM for Up Next.'
            : settings.sourceMode === 'youtube'
              ? 'All JioSaavn API calls are disabled across Search, Home, Radio, and playback.'
              : 'All YouTube API calls are disabled across Search, Home, Radio, and playback.'}
        </p>
      </section>

      {/* 2. App Updates (OTA) */}
      <section className="ios-surface rounded-[26px] p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Sparkles className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display text-[15px] font-bold text-white leading-tight">
                App Updates
              </h2>
              <p className="text-[11.5px] text-white/55 truncate">
                Current version: <span className="font-mono text-white/80">{bundleId}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            id="check-ota-btn"
            disabled={checkingOta}
            onClick={handleCheckOta}
            className="shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-bold ios-glass-tile text-white disabled:opacity-60"
          >
            {checkingOta ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            {checkingOta ? 'Checking…' : 'Check for Updates'}
          </button>
        </div>

        {otaResult && (
          <div
            className={`rounded-2xl p-3 text-[12px] border flex items-center justify-between gap-3 ${
              otaResult.status === 'update-ready'
                ? 'bg-emerald-500/12 border-emerald-400/30 text-emerald-100'
                : otaResult.status === 'error'
                  ? 'bg-rose-500/12 border-rose-400/25 text-rose-100'
                  : 'bg-white/[0.05] border-white/10 text-white/80'
            }`}
          >
            <p className="min-w-0 break-words">{otaResult.message}</p>
            {otaResult.status === 'update-ready' && (
              <button
                type="button"
                onClick={() => restartToApplyOtaUpdate()}
                className="shrink-0 rounded-full px-3 py-1.5 text-[11.5px] font-bold bg-emerald-400 text-[#05140a] active:scale-95 transition-transform"
              >
                Restart to Apply
              </button>
            )}
          </div>
        )}
      </section>

      {/* 3. Visual Theme Picker */}
      <section className="ios-surface rounded-[26px] p-4">
        <div className="flex items-center gap-2 mb-3.5">
          <Palette className="w-4 h-4 text-[var(--accent-primary)]" />
          <h2 className="font-display text-[16px] font-bold text-white">Theme</h2>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          {THEME_OPTIONS.map((t) => {
            const active = theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                id={`theme-${t.id}`}
                onClick={() => setTheme(t.id)}
                className={`relative rounded-2xl p-2.5 text-left transition-colors transition-transform active:scale-[0.97] border ${
                  active
                    ? 'border-[var(--accent-primary)] bg-white/10 shadow-[0_0_20px_rgba(var(--accent-rgb),0.22)]'
                    : 'border-white/10 bg-white/[0.04] hover:bg-white/[0.08]'
                }`}
              >
                <div
                  className="relative h-14 w-full rounded-xl overflow-hidden mb-2 border border-white/10"
                  style={{
                    background: `radial-gradient(circle at 20% 20%, ${t.accentHex}88 0%, transparent 55%), radial-gradient(circle at 85% 80%, ${t.secondaryHex}66 0%, transparent 60%), ${t.baseHex}`,
                  }}
                >
                  <div className="absolute inset-x-2 bottom-2 h-4 rounded-lg bg-black/45 border border-white/15 flex items-center px-1.5 gap-1">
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
                <p className="text-[11px] text-white/50 truncate mt-0.5">{t.tagline}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3b. App Style Picker (Separate from Color Themes) */}
      <section className="ios-surface rounded-[26px] p-4">
        <div className="flex items-center gap-2 mb-3.5">
          <LayoutGrid className="w-4 h-4 text-[var(--accent-primary)]" />
          <h2 className="font-display text-[16px] font-bold text-white">App Style</h2>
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
                  <p className="text-[13.5px] font-bold text-white leading-tight">{styleOpt.name}</p>
                  {active && <Check className="w-3.5 h-3.5 text-[var(--accent-primary)] shrink-0" />}
                </div>
                <p className="text-[11px] text-white/55 mt-1">{styleOpt.tagline}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3c. Equalizer & Bass Boost */}
      <section className="ios-surface rounded-[26px] p-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <SlidersHorizontal className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
          <div className="min-w-0">
            <h2 className="font-display text-[15px] font-bold text-white leading-tight">
              Equalizer & Bass Boost
            </h2>
            <p className="text-[11.5px] text-white/55 truncate">
              Native Android AudioFX presets & bands
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={openEq}
          className="shrink-0 rounded-full px-4 py-2 text-[12px] font-bold bg-accent active:scale-95 transition-transform"
        >
          Open EQ
        </button>
      </section>

      {/* 3d. AI Stem Models (sherpa-onnx) */}
      <section className="ios-surface rounded-[26px] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Scissors className="w-4 h-4 text-[var(--accent-primary)]" />
            <h2 className="font-display text-[16px] font-bold text-white">AI Stem Models</h2>
          </div>
          {stemStatus && (
            <span className="text-[11px] font-mono text-white/60">
              {formatBytes(stemStatus.totalBytes)}
            </span>
          )}
        </div>

        <p className="text-[11.5px] text-white/55 -mt-1">
          On-device <span className="font-mono text-white/75">sherpa-onnx</span> weights downloaded
          on demand (not bundled inside the APK).
        </p>

        {!isNative ? (
          <p className="text-[11.5px] text-white/50 rounded-xl bg-white/[0.04] border border-white/10 p-3">
            Available inside the Android APK.
          </p>
        ) : (
          <>
            {stemBusy && (
              <div className="rounded-xl bg-white/[0.05] border border-white/10 p-3 space-y-1.5">
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="font-semibold text-white truncate">{stemBusy}</span>
                  <span className="font-mono text-[var(--accent-primary)]">{Math.round(stemProgress)}%</span>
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
                <p className="text-[10.5px] text-white/55 mt-0.5">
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
                <p className="text-[10.5px] text-white/55 mt-0.5">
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
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-2xl py-2 text-[12px] font-semibold text-rose-300 bg-rose-500/12 border border-rose-400/25 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete AI Models & Cached Stems ({formatBytes(stemStatus.totalBytes)})
              </button>
            )}
          </>
        )}
      </section>

      {/* 3e. Gemini AI (Optional BYOK) */}
      <section className="ios-surface rounded-[26px] p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--accent-primary)]" />
            <h2 className="font-display text-[16px] font-bold text-white">Gemini AI (Optional)</h2>
          </div>
          {geminiKey && (
            <button
              type="button"
              onClick={() => handleSaveGeminiKey('')}
              className="text-[11px] font-semibold text-rose-300 hover:text-rose-200"
            >
              Clear Key
            </button>
          )}
        </div>

        <p className="text-[11.5px] text-white/55 -mt-1.5">
          Stored strictly on-device in localStorage. Unlocks Ask AI DJ, Organize with AI, Lyrics
          Explain & Translate, and Wrapped AI Vibe Titles.
        </p>

        <div className="relative">
          <input
            type={showGeminiKey ? 'text' : 'password'}
            value={geminiKey}
            onChange={(e) => handleSaveGeminiKey(e.target.value)}
            placeholder="Paste Gemini API key (Google AI Studio)"
            autoComplete="off"
            className="w-full rounded-2xl bg-white/[0.06] border border-white/12 pl-3.5 pr-11 py-2.5 text-[13px] text-white placeholder:text-white/35 focus:outline-none focus:border-[var(--accent-primary)]"
          />
          <button
            type="button"
            onClick={() => setShowGeminiKey((s) => !s)}
            aria-label={showGeminiKey ? 'Hide API key' : 'Show API key'}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-white/55 hover:text-white"
          >
            {showGeminiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>

        <div className="space-y-2">
          <p className="text-[11.5px] font-semibold text-white/75">Model</p>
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
                  <p className="text-[10px] text-white/55 mt-0.5">{preset.desc}</p>
                </button>
              );
            })}
          </div>
          <input
            type="text"
            value={geminiModel}
            onChange={(e) => handleSaveGeminiModel(e.target.value)}
            placeholder="Custom model ID (e.g. gemini-3.5-flash-lite)"
            className="w-full rounded-2xl bg-white/[0.06] border border-white/12 px-3.5 py-2 text-[12px] font-mono text-white placeholder:text-white/35 focus:outline-none focus:border-[var(--accent-primary)]"
          />
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={testingGemini || !geminiKey.trim()}
            onClick={handleTestGemini}
            className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[12px] font-bold bg-accent disabled:opacity-45"
          >
            {testingGemini && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {testingGemini ? 'Testing…' : 'Test Gemini Connection'}
          </button>
        </div>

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
      </section>

      {/* 4. Glass Mode */}
      <section className="ios-surface rounded-[26px] p-4">
        <div className="flex items-center gap-2 mb-3.5">
          <Layers className="w-4 h-4 text-[var(--accent-primary)]" />
          <h2 className="font-display text-[16px] font-bold text-white">Glass Mode</h2>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {GLASS_OPTIONS.map((opt) => {
            const active = glassMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                id={`glass-${opt.id}`}
                onClick={() => setGlassMode(opt.id)}
                className={`rounded-2xl py-3 px-2 text-center transition-colors transition-transform active:scale-95 border ${
                  active
                    ? 'bg-accent border-transparent shadow-md'
                    : 'bg-white/[0.05] border-white/10 text-white/80 hover:bg-white/10'
                }`}
              >
                <p className="text-[13px] font-bold leading-tight">{opt.label}</p>
                <p className={`text-[10.5px] mt-0.5 ${active ? 'opacity-80' : 'text-white/50'}`}>
                  {opt.desc}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* 5. Audio Quality, Phone Downloads & Smart Replace */}
      <section className="ios-surface rounded-[26px] p-4 space-y-3.5">
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[var(--accent-primary)]" />
          <h2 className="font-display text-[16px] font-bold text-white">
            Audio & Downloads
          </h2>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {QUALITY_OPTIONS.map((opt) => {
            const active = settings.preferredQuality === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  updateSettings({ preferredQuality: opt.id });
                  showToast(`Preferred quality set to ${opt.label}`);
                }}
                className={`rounded-2xl py-3 px-2 text-center transition-colors transition-transform active:scale-95 border ${
                  active
                    ? 'bg-accent border-transparent shadow-md'
                    : 'bg-white/[0.05] border-white/10 text-white/80 hover:bg-white/10'
                }`}
              >
                <p className="text-[13px] font-bold leading-tight">{opt.label}</p>
                <p className={`text-[10px] mt-0.5 leading-tight ${active ? 'opacity-80' : 'text-white/50'}`}>
                  {opt.desc}
                </p>
              </button>
            );
          })}
        </div>

        <label className="flex items-center justify-between gap-3 pt-3 border-t border-white/10 cursor-pointer">
          <div className="flex items-center gap-2.5">
            <Download className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div>
              <p className="text-[13.5px] font-semibold text-white">
                Save Downloads to Phone Storage
              </p>
              <p className="text-[11.5px] text-white/55">
                Copies songs into <span className="font-mono">Music/Auralis</span> via MediaStore
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.saveToPhoneStorage}
            onClick={() => updateSettings({ saveToPhoneStorage: !settings.saveToPhoneStorage })}
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
              settings.saveToPhoneStorage ? 'bg-[var(--accent-primary)]' : 'bg-white/18'
            }`}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                settings.saveToPhoneStorage ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </label>

        <label className="flex items-center justify-between gap-3 pt-3 border-t border-white/10 cursor-pointer">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div>
              <p className="text-[13.5px] font-semibold text-white">Smart Replace Auto-Recovery</p>
              <p className="text-[11.5px] text-white/55">
                Strict fallback on JioSaavn failure (off by default; never auto-swaps YouTube tracks)
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.autoFallback}
            onClick={() => updateSettings({ autoFallback: !settings.autoFallback })}
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
              settings.autoFallback ? 'bg-[var(--accent-primary)]' : 'bg-white/18'
            }`}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                settings.autoFallback ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </label>
      </section>

      {/* 6. Diagnostics */}
      <section className="ios-surface rounded-[26px] p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Activity className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display text-[15px] font-bold text-white leading-tight">
                Diagnostics
              </h2>
              <p className="text-[11.5px] text-white/55 truncate">
                Test JioSaavn 320k & YouTube InnerTube Range check
              </p>
            </div>
          </div>

          <button
            type="button"
            id="test-api-btn"
            disabled={testing}
            onClick={handleTestApi}
            className="shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-bold bg-accent active:scale-95 transition-transform disabled:opacity-60"
          >
            {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
            {testing ? 'Testing…' : 'Test API & Audio'}
          </button>
        </div>

        {diag && (
          <div
            className={`mt-3 rounded-2xl p-3 text-[12px] border space-y-1 ${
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
              <p className="text-white/80 truncate">
                Sample: <span className="font-semibold text-white">{diag.firstTrackTitle}</span>
              </p>
            )}
            {diag.streamStatus && <p className="text-white/70 break-words">{diag.streamStatus}</p>}
          </div>
        )}

        {ytDiag && (
          <div
            className={`mt-2.5 rounded-2xl p-3 text-[12px] border space-y-1.5 ${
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
                ? `YouTube · ${ytDiag.resolver || 'Resolved'}`
                : `YouTube Failed: ${ytDiag.error || ytDiag.rangeMidLabel || ytDiag.rangeStartLabel || 'Unknown error'}`}
            </div>

            <div className="flex flex-wrap gap-1.5 text-[10.5px] font-mono">
              <span
                className={`rounded-full px-2 py-0.5 border ${
                  ytDiag.nativeAudioAvailable
                    ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-200'
                    : 'bg-white/10 border-white/15 text-white/65'
                }`}
              >
                NativeAudio: {ytDiag.nativeAudioAvailable ? 'Ready' : 'Web'}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 border ${
                  ytDiag.cipherAvailable && ytDiag.cipherStatus?.initialized
                    ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-200'
                    : 'bg-white/10 border-white/15 text-white/65'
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
                <span className="rounded-full px-2 py-0.5 border bg-white/10 border-white/15 text-white/80">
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
              <p className="text-white/80 truncate">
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
      </section>

      {/* 7. Optional Manual API Override */}
      <section className="ios-surface rounded-[26px] p-4 space-y-4">
        <div className="flex items-center gap-2">
          <Server className="w-4 h-4 text-[var(--accent-primary)]" />
          <h2 className="font-display text-[16px] font-bold text-white">
            Custom Endpoints (Optional)
          </h2>
        </div>

        <div>
          <label
            htmlFor="saavn-override"
            className="block text-[12.5px] font-semibold text-white/80 mb-1.5"
          >
            JioSaavn API Override (optional)
          </label>
          <input
            id="saavn-override"
            type="url"
            value={settings.saavnApiOverride}
            onChange={(e) => updateSettings({ saavnApiOverride: e.target.value })}
            placeholder={`Default: direct device IP (${DEFAULT_SAAVN_ENDPOINT})`}
            className="w-full rounded-2xl bg-white/[0.06] border border-white/12 px-3.5 py-2.5 text-[13px] text-white placeholder:text-white/35 focus:outline-none focus:border-[var(--accent-primary)]"
          />
        </div>

        <div>
          <label
            htmlFor="piped-override"
            className="block text-[12.5px] font-semibold text-white/80 mb-1.5"
          >
            YouTube Piped Fallback Instances
          </label>
          <textarea
            id="piped-override"
            rows={2}
            value={settings.pipedInstances}
            onChange={(e) => updateSettings({ pipedInstances: e.target.value })}
            placeholder={DEFAULT_PIPED_INSTANCES.slice(0, 2).join('\n')}
            className="w-full rounded-2xl bg-white/[0.06] border border-white/12 px-3.5 py-2.5 text-[12.5px] text-white placeholder:text-white/35 focus:outline-none focus:border-[var(--accent-primary)] resize-none"
          />
        </div>
      </section>

      {/* 8. 1-Tap JSON Backup & Restore (excludes Gemini API key) */}
      <section className="ios-surface rounded-[26px] p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Database className="w-4 h-4 text-[var(--accent-primary)]" />
          <h2 className="font-display text-[16px] font-bold text-white">Backup & Restore</h2>
        </div>
        <p className="text-[11.5px] text-white/55 -mt-1">
          Saves playlists, liked songs, theme/layout preferences, EQ, lyric sync offsets, and
          Monthly/Yearly Wrapped history. Your Gemini API key is excluded for safety.
        </p>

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
            className="ios-glass-tile rounded-2xl py-2.5 px-3 text-[12.5px] font-bold text-white flex items-center justify-center gap-1.5"
          >
            <Download className="w-4 h-4 text-[var(--accent-primary)]" />
            Export JSON
          </button>

          <button
            type="button"
            onClick={() => backupFileInputRef.current?.click()}
            className="ios-glass-tile rounded-2xl py-2.5 px-3 text-[12.5px] font-bold text-white flex items-center justify-center gap-1.5"
          >
            <Upload className="w-4 h-4 text-emerald-400" />
            Import JSON
          </button>
        </div>
      </section>

      {/* 9. About Auralis & Copyright Branding */}
      <section className="ios-surface rounded-[26px] p-4 flex items-center gap-3.5">
        <AuralisLogo size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="font-display text-[15px] font-extrabold text-white leading-tight">
              Auralis Music
            </h2>
            <span className="rounded-full bg-white/10 border border-white/12 px-2 py-[1px] text-[10px] font-mono font-semibold text-white/75">
              {bundleId}
            </span>
          </div>
          <p className="text-[12px] font-medium text-[var(--accent-primary)] mt-0.5">
            Crafted by Faizan
          </p>
          <p className="text-[11px] text-white/50 mt-0.5">
            © 2026 Faizan. All rights reserved.
          </p>
        </div>
      </section>
    </div>
  );
}
