import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Capacitor } from '@capacitor/core';
import { RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { NativeAudio, type EqualizerState } from '../services/nativePlugins';
import { useLibrary } from '../context/LibraryContext';
import { useBackHandler } from '../utils/backNavigation';
import { safeStorageGet, safeStorageSet } from '../utils/format';
import { CLOUD_SYNC_EVENT, scheduleCloudPush } from '../services/cloudSyncService';

const EQ_STORAGE_KEY = 'auralis_eq_state';

const EQ_PRESET_NAMES = [
  'Flat',
  'Bass Boost',
  'Vocal',
  'Rock',
  'Pop',
  'Electronic',
  'Car Audio',
];

const FALLBACK_BANDS = [
  { index: 0, centerHz: 60, label: '60 Hz', levelMb: 0 },
  { index: 1, centerHz: 230, label: '230 Hz', levelMb: 0 },
  { index: 2, centerHz: 910, label: '910 Hz', levelMb: 0 },
  { index: 3, centerHz: 3600, label: '3.6 kHz', levelMb: 0 },
  { index: 4, centerHz: 14000, label: '14 kHz', levelMb: 0 },
];

const FALLBACK_PRESET_OFFSETS: Record<string, { bands: number[]; bass: number }> = {
  Flat: { bands: [0, 0, 0, 0, 0], bass: 0 },
  'Bass Boost': { bands: [600, 350, 0, 50, 100], bass: 750 },
  Vocal: { bands: [-200, 100, 450, 350, 100], bass: 120 },
  Rock: { bands: [450, 200, -150, 300, 500], bass: 350 },
  Pop: { bands: [-100, 250, 450, 250, -50], bass: 250 },
  Electronic: { bands: [550, 250, 0, 350, 500], bass: 650 },
  'Car Audio': { bands: [500, 250, -100, 200, 350], bass: 700 },
};

const DEFAULT_EQ_STATE: EqualizerState = {
  supported: false,
  enabled: false,
  bassBoost: 0,
  preset: 'Flat',
  minLevelMb: -1500,
  maxLevelMb: 1500,
  bands: FALLBACK_BANDS,
  presets: EQ_PRESET_NAMES,
};

interface EqualizerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function EqualizerModal({ isOpen, onClose }: EqualizerModalProps) {
  const { showToast } = useLibrary();
  const [eqState, setEqState] = useState<EqualizerState>(() =>
    safeStorageGet<EqualizerState>(EQ_STORAGE_KEY, DEFAULT_EQ_STATE),
  );
  const [isNative, setIsNative] = useState(false);

  useBackHandler(isOpen, 100, () => {
    onClose();
    return true;
  });

  useEffect(() => {
    if (!isOpen) return;
    if (!Capacitor.isNativePlatform()) {
      setIsNative(false);
      return;
    }
    setIsNative(true);
    NativeAudio.getEqualizerState()
      .then((nativeState) => {
        if (nativeState && nativeState.bands?.length > 0) {
          setEqState(nativeState);
          safeStorageSet(EQ_STORAGE_KEY, nativeState);
        }
      })
      .catch(() => {
        // Keep persisted preview state if audio session isn't ready yet
      });
  }, [isOpen]);

  useEffect(() => {
    const onCloudSync = () => {
      setEqState(safeStorageGet<EqualizerState>(EQ_STORAGE_KEY, DEFAULT_EQ_STATE));
    };
    window.addEventListener(CLOUD_SYNC_EVENT, onCloudSync);
    return () => window.removeEventListener(CLOUD_SYNC_EVENT, onCloudSync);
  }, []);

  if (!isOpen) return null;

  const persistLocal = (next: EqualizerState) => {
    setEqState(next);
    safeStorageSet(EQ_STORAGE_KEY, next);
    scheduleCloudPush({ prefsChanged: true });
  };

  const handleToggleEnabled = async () => {
    const nextEnabled = !eqState.enabled;
    const optimistic: EqualizerState = { ...eqState, enabled: nextEnabled };
    persistLocal(optimistic);
    if (isNative) {
      try {
        const res = await NativeAudio.setEqualizerEnabled({ enabled: nextEnabled });
        persistLocal(res);
      } catch {
        // ignore if audio session not attached yet
      }
    }
    showToast(nextEnabled ? 'Equalizer enabled' : 'Equalizer bypassed');
  };

  const handlePreset = async (name: string) => {
    if (isNative) {
      try {
        const res = await NativeAudio.applyPreset({ name });
        persistLocal(res);
        showToast(`EQ preset: ${name}`);
        return;
      } catch {
        // fall through to optimistic update
      }
    }
    const offset = FALLBACK_PRESET_OFFSETS[name] || FALLBACK_PRESET_OFFSETS.Flat;
    const next: EqualizerState = {
      ...eqState,
      enabled: name === 'Flat' ? eqState.enabled : true,
      preset: name,
      bassBoost: offset.bass,
      bands: eqState.bands.map((b, i) => ({
        ...b,
        levelMb: offset.bands[i] ?? 0,
      })),
    };
    persistLocal(next);
    showToast(`EQ preset: ${name}`);
  };

  const handleBandChange = (bandIndex: number, levelMb: number) => {
    const next: EqualizerState = {
      ...eqState,
      enabled: true,
      preset: 'Custom',
      bands: eqState.bands.map((b) => (b.index === bandIndex ? { ...b, levelMb } : b)),
    };
    persistLocal(next);
    if (isNative) {
      NativeAudio.setBandLevel({ band: bandIndex, levelMb }).catch(() => {});
    }
  };

  const handleBassChange = (strength: number) => {
    const next: EqualizerState = {
      ...eqState,
      enabled: strength > 0 ? true : eqState.enabled,
      bassBoost: strength,
    };
    persistLocal(next);
    if (isNative) {
      NativeAudio.setBassBoost({ strength }).catch(() => {});
    }
  };

  const handleReset = () => {
    void handlePreset('Flat');
  };

  const presets = eqState.presets?.length ? eqState.presets : EQ_PRESET_NAMES;
  const minMb = eqState.minLevelMb ?? -1500;
  const maxMb = eqState.maxLevelMb ?? 1500;
  const bassPct = Math.round(((eqState.bassBoost || 0) / 1000) * 100);

  return createPortal(
    <div
      className="fixed inset-0 z-[135] flex items-end sm:items-center justify-center bg-black/70 animate-fade-in sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[460px] ios-glass-strong rounded-t-3xl sm:rounded-3xl p-5 overflow-y-auto overscroll-contain no-scrollbar animate-slide-up space-y-5"
        style={{
          WebkitOverflowScrolling: 'touch',
          maxHeight: '82dvh',
          paddingBottom: 'calc(max(env(safe-area-inset-bottom, 0px), 56px) + 16px)',
        }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Equalizer and Bass Boost"
      >
        <div className="mx-auto -mt-1 h-1 w-10 rounded-full bg-white/25 sm:hidden" />

        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[rgba(var(--accent-rgb),0.2)] text-[var(--accent-primary)] flex items-center justify-center">
              <SlidersHorizontal className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-[17px] font-extrabold text-white leading-tight">
                Equalizer & Bass Boost
              </h2>
              <p className="text-[11.5px] text-white/55">
                {isNative
                  ? eqState.supported
                    ? 'Native Android AudioFX active'
                    : 'Will attach when ExoPlayer plays'
                  : 'Preview mode (native AudioFX in Android APK)'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              role="switch"
              aria-checked={eqState.enabled}
              aria-label="Toggle equalizer"
              onClick={handleToggleEnabled}
              className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${
                eqState.enabled ? 'bg-[var(--accent-primary)]' : 'bg-white/18'
              }`}
            >
              <span
                className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                  eqState.enabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close equalizer"
              className="p-2 rounded-full bg-white/10 text-white/75 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Presets */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11.5px] font-bold uppercase tracking-wider text-white/55">
              Presets
            </span>
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-white/60 hover:text-white"
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((name) => {
              const active = eqState.preset === name;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => handlePreset(name)}
                  className={`rounded-full px-3 py-1.5 text-[12px] font-semibold transition-colors transition-transform active:scale-95 border ${
                    active
                      ? 'bg-accent border-transparent shadow'
                      : 'bg-white/[0.06] border-white/10 text-white/80 hover:bg-white/12'
                  }`}
                >
                  {name}
                </button>
              );
            })}
          </div>
        </div>

        {/* Frequency Bands */}
        <div
          className={`rounded-2xl bg-white/[0.04] border border-white/10 p-4 space-y-3 transition-opacity ${
            eqState.enabled ? 'opacity-100' : 'opacity-50'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-mono text-white/50">
            <span>{(minMb / 100).toFixed(0)} dB</span>
            <span className="uppercase tracking-wider text-white/65 font-sans font-bold">
              Frequency Bands
            </span>
            <span>+{(maxMb / 100).toFixed(0)} dB</span>
          </div>

          <div className="space-y-3">
            {eqState.bands.map((band) => {
              const db = (band.levelMb / 100).toFixed(1);
              const pct = ((band.levelMb - minMb) / Math.max(1, maxMb - minMb)) * 100;
              return (
                <div key={band.index} className="flex items-center gap-3">
                  <span className="w-14 text-[11.5px] font-semibold text-white/80 tabular-nums shrink-0">
                    {band.label}
                  </span>
                  <div className="relative flex-1 h-5 flex items-center">
                    <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${pct}%`,
                          background: 'var(--accent-primary)',
                        }}
                      />
                    </div>
                    <input
                      type="range"
                      aria-label={`${band.label} band`}
                      min={minMb}
                      max={maxMb}
                      step={50}
                      value={band.levelMb}
                      onChange={(e) => handleBandChange(band.index, Number(e.target.value))}
                      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    />
                  </div>
                  <span className="w-12 text-right text-[11px] font-mono text-white/70 tabular-nums shrink-0">
                    {band.levelMb > 0 ? `+${db}` : db}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Bass Boost Slider */}
        <div
          className={`rounded-2xl bg-white/[0.04] border border-white/10 p-4 space-y-2 transition-opacity ${
            eqState.enabled ? 'opacity-100' : 'opacity-50'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-bold text-white">Bass Boost</span>
            <span className="text-[12px] font-mono font-bold text-[var(--accent-primary)] tabular-nums">
              {bassPct}%
            </span>
          </div>
          <div className="relative h-6 flex items-center">
            <div className="w-full h-2 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${bassPct}%`,
                  background:
                    'linear-gradient(90deg, rgba(var(--accent-rgb), 0.7), var(--accent-primary))',
                }}
              />
            </div>
            <input
              type="range"
              aria-label="Bass Boost strength"
              min={0}
              max={1000}
              step={25}
              value={eqState.bassBoost || 0}
              onChange={(e) => handleBassChange(Number(e.target.value))}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
