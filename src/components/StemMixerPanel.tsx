import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  Download,
  Loader2,
  MicVocal,
  Music,
  Pause,
  Play,
  Scissors,
  Sparkles,
} from 'lucide-react';
import type { Track } from '../types/music';
import {
  NativeAudio,
  StemSplitter,
  type StemCachedResult,
  type StemModelMode,
  type StemModelStatus,
} from '../services/nativePlugins';
import { getOfflineBlobRecord } from '../services/downloadStore';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { formatTime } from '../utils/format';

interface StemMixerPanelProps {
  track: Track;
}

const MIX_PRESETS = [
  { id: 'original', label: 'Original', vocal: 100, music: 100 },
  { id: 'karaoke', label: 'Karaoke', vocal: 0, music: 100 },
  { id: 'acapella', label: 'Acapella', vocal: 100, music: 0 },
  { id: 'practice', label: 'Practice', vocal: 25, music: 100 },
];

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read audio blob'));
    reader.readAsDataURL(blob);
  });
}

function inferExtFromMime(mimeType?: string, title?: string): string {
  const m = (mimeType || '').toLowerCase();
  if (m.includes('webm')) return 'webm';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('wav')) return 'wav';
  if (m.includes('flac')) return 'flac';
  if (m.includes('ogg')) return 'ogg';
  const ext = (title || '').split('.').pop()?.toLowerCase();
  if (ext && ['m4a', 'mp3', 'webm', 'wav', 'flac', 'ogg'].includes(ext)) return ext;
  return 'm4a';
}

export function StemMixerPanel({ track }: StemMixerPanelProps) {
  const { downloadTrack, showToast } = useLibrary();
  const { isPlaying: mainIsPlaying, togglePlayPause: toggleMainPlayPause } = usePlayer();

  const isNative = Capacitor.isNativePlatform();
  const [modelStatus, setModelStatus] = useState<StemModelStatus | null>(null);
  const [cached, setCached] = useState<StemCachedResult | null>(null);
  const [mode, setMode] = useState<StemModelMode>('fast');
  const [loadingStatus, setLoadingStatus] = useState(true);

  const [busyStage, setBusyStage] = useState<string | null>(null);
  const [progressPct, setProgressPct] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Dual-track synchronized audio state
  const vocalAudioRef = useRef<HTMLAudioElement | null>(null);
  const musicAudioRef = useRef<HTMLAudioElement | null>(null);
  const [vocalVol, setVocalVol] = useState(100);
  const [musicVol, setMusicVol] = useState(100);
  const [activePreset, setActivePreset] = useState('original');
  const [mixerPlaying, setMixerPlaying] = useState(false);
  const [mixerTime, setMixerTime] = useState(0);
  const [mixerDuration, setMixerDuration] = useState(0);
  const [savingStem, setSavingStem] = useState<'vocals' | 'music' | null>(null);

  const pauseMixer = () => {
    vocalAudioRef.current?.pause();
    musicAudioRef.current?.pause();
    setMixerPlaying(false);
  };

  useEffect(() => {
    pauseMixer();
    setMixerTime(0);
    setMixerDuration(0);
    setErrorMsg(null);
    setBusyStage(null);
    setProgressPct(0);

    if (!isNative) {
      setLoadingStatus(false);
      return;
    }

    let cancelled = false;
    setLoadingStatus(true);
    Promise.all([
      StemSplitter.getModelStatus().catch(() => null),
      StemSplitter.getCachedStems({ trackId: track.id }).catch(() => ({ exists: false })),
    ])
      .then(([ms, cs]) => {
        if (cancelled) return;
        if (ms) setModelStatus(ms);
        setCached(cs);
      })
      .finally(() => {
        if (!cancelled) setLoadingStatus(false);
      });

    return () => {
      cancelled = true;
    };
  }, [track.id, isNative]);

  // Listen to native model download & split progress events
  useEffect(() => {
    if (!isNative) return;
    const handles: Array<{ remove: () => Promise<void> }> = [];

    StemSplitter.addListener('modelProgress', (ev) => {
      if (typeof ev.percent === 'number') setProgressPct(ev.percent);
      if (ev.stage) setBusyStage(ev.stage);
    })
      .then((h) => handles.push(h))
      .catch(() => {});

    StemSplitter.addListener('splitProgress', (ev) => {
      if (ev.trackId && ev.trackId !== track.id) return;
      if (typeof ev.percent === 'number') setProgressPct(ev.percent);
      if (ev.stage) setBusyStage(ev.stage);
    })
      .then((h) => handles.push(h))
      .catch(() => {});

    return () => {
      handles.forEach((h) => {
        h.remove().catch(() => {});
      });
    };
  }, [isNative, track.id]);

  // Sync stems state to NativeAudio so Smart Audio Offload yields cleanly during stem mixing
  useEffect(() => {
    if (!isNative || typeof NativeAudio.setStemsActive !== 'function') return;
    NativeAudio.setStemsActive({ active: mixerPlaying }).catch(() => {});
    return () => {
      NativeAudio.setStemsActive({ active: false }).catch(() => {});
    };
  }, [isNative, mixerPlaying]);

  // Sync volumes cleanly
  useEffect(() => {
    if (vocalAudioRef.current) vocalAudioRef.current.volume = Math.max(0, Math.min(1, vocalVol / 100));
    if (musicAudioRef.current) musicAudioRef.current.volume = Math.max(0, Math.min(1, musicVol / 100));
  }, [vocalVol, musicVol, cached?.exists]);

  // Sync playback drift (< 60ms) while mixer is running
  useEffect(() => {
    if (!mixerPlaying) return;
    const timer = window.setInterval(() => {
      const v = vocalAudioRef.current;
      const m = musicAudioRef.current;
      if (!v || !m) return;
      setMixerTime(v.currentTime || m.currentTime || 0);
      const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : m.duration;
      if (Number.isFinite(dur) && dur > 0) setMixerDuration(dur);

      const drift = Math.abs(v.currentTime - m.currentTime);
      if (drift > 0.06 && !m.paused && !v.paused) {
        m.currentTime = v.currentTime;
      }
    }, 180);
    return () => window.clearInterval(timer);
  }, [mixerPlaying]);

  useEffect(() => {
    return () => {
      vocalAudioRef.current?.pause();
      musicAudioRef.current?.pause();
    };
  }, []);

  const handleToggleMixerPlay = async () => {
    const v = vocalAudioRef.current;
    const m = musicAudioRef.current;
    if (!v || !m) return;

    if (mixerPlaying) {
      pauseMixer();
      return;
    }

    // Pause main ExoPlayer so streams never overlap
    if (mainIsPlaying) {
      toggleMainPlayPause();
    }

    try {
      m.currentTime = v.currentTime;
      v.volume = Math.max(0, Math.min(1, vocalVol / 100));
      m.volume = Math.max(0, Math.min(1, musicVol / 100));
      await Promise.all([v.play(), m.play()]);
      setMixerPlaying(true);
    } catch (err) {
      showToast(`Mixer play error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSeekMixer = (sec: number) => {
    const v = vocalAudioRef.current;
    const m = musicAudioRef.current;
    setMixerTime(sec);
    if (v) v.currentTime = sec;
    if (m) m.currentTime = sec;
  };

  const handleApplyMixPreset = (presetId: string, vocal: number, music: number) => {
    setActivePreset(presetId);
    setVocalVol(vocal);
    setMusicVol(music);
  };

  const handleSplit = async () => {
    if (!isNative) return;
    setErrorMsg(null);
    setProgressPct(2);
    try {
      // 1. Ensure chosen model is downloaded on-device
      const status = modelStatus || (await StemSplitter.getModelStatus());
      const modelReady = mode === 'fast' ? status.fastReady : status.studioReady;
      if (!modelReady) {
        setBusyStage(
          mode === 'fast'
            ? 'Downloading Fast AI model (~33 MB)…'
            : 'Downloading Studio AI model (~28 MB)…',
        );
        const dl = await StemSplitter.downloadModel({ mode });
        setModelStatus(dl);
      }

      // 2. Ensure audio file is cached offline in IndexedDB
      let offline = await getOfflineBlobRecord(track.id);
      if (!offline?.blob) {
        setBusyStage('Caching audio track offline first…');
        await downloadTrack(track);
        offline = await getOfflineBlobRecord(track.id);
      }
      if (!offline?.blob) {
        throw new Error('Could not cache track audio offline. Check connection and try again.');
      }

      // 3. Encode blob & run on-device sherpa-onnx source separation
      setBusyStage('Preparing audio for on-device separation…');
      setProgressPct(10);
      const base64Data = await blobToBase64(offline.blob);
      const fileExt = inferExtFromMime(offline.mimeType || offline.blob.type, track.title);

      setBusyStage('Separating vocals & music on device…');
      const res = await StemSplitter.splitTrack({
        trackId: track.id,
        mode,
        base64Data,
        fileExt,
      });

      setCached({
        exists: true,
        trackId: res.trackId,
        vocalsPath: res.vocalsPath,
        musicPath: res.musicPath,
        durationSec: res.durationSec,
      });
      setMixerDuration(res.durationSec || track.durationSec || 0);
      setProgressPct(100);
      setBusyStage(null);
      showToast('Vocals & Music split complete!');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      setBusyStage(null);
      showToast(`Split failed: ${msg}`);
    }
  };

  const handleSaveStem = async (stem: 'vocals' | 'music') => {
    setSavingStem(stem);
    try {
      const res = await StemSplitter.saveStemToMusic({
        trackId: track.id,
        stem,
        title: track.title,
        artist: track.artist,
      });
      showToast(`Saved ${stem === 'music' ? 'Instrumental' : 'Vocals'} to ${res.path}`);
    } catch (err) {
      showToast(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingStem(null);
    }
  };

  if (!isNative) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center px-5 gap-3">
        <div className="w-14 h-14 rounded-2xl bg-[rgba(var(--accent-rgb),0.16)] flex items-center justify-center text-[var(--accent-primary)]">
          <Scissors className="w-7 h-7" />
        </div>
        <h3 className="font-display text-lg font-bold text-white">On-Device Vocal & Music Splitter</h3>
        <p className="text-sm text-white/60 max-w-[300px]">
          Powered by <span className="font-mono text-white/85">sherpa-onnx</span> inside the Android APK.
          Split any track into Karaoke, Acapella, or Practice stems directly on your phone with zero cloud uploads.
        </p>
      </div>
    );
  }

  if (loadingStatus) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-2.5 text-white/60">
        <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-primary)]" />
        <p className="text-sm">Checking stem cache…</p>
      </div>
    );
  }

  if (busyStage) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center px-6 gap-4">
        <div className="w-16 h-16 rounded-2xl bg-[rgba(var(--accent-rgb),0.18)] flex items-center justify-center text-[var(--accent-primary)]">
          <Loader2 className="w-8 h-8 animate-spin" />
        </div>
        <div className="space-y-1 max-w-[300px]">
          <p className="font-display text-base font-bold text-white">{busyStage}</p>
          <p className="text-xs text-white/55">Keep Auralis open while processing on-device.</p>
        </div>
        <div className="w-full max-w-[260px] space-y-1.5">
          <div className="h-2 rounded-full bg-white/15 overflow-hidden">
            <div
              className="h-full rounded-full transition-[width] duration-300"
              style={{
                width: `${Math.max(4, Math.min(100, progressPct))}%`,
                background: 'var(--accent-primary)',
              }}
            />
          </div>
          <p className="text-[11px] font-mono text-white/60 tabular-nums">{Math.round(progressPct)}%</p>
        </div>
      </div>
    );
  }

  if (cached?.exists && cached.vocalsPath && cached.musicPath) {
    const vocalsSrc = Capacitor.convertFileSrc(cached.vocalsPath);
    const musicSrc = Capacitor.convertFileSrc(cached.musicPath);
    const dur = Math.max(mixerDuration || cached.durationSec || track.durationSec || 1, 1);

    return (
      <div
        className="h-full overflow-y-auto overscroll-contain no-scrollbar py-1 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] space-y-3.5"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        <audio
          ref={vocalAudioRef}
          src={vocalsSrc}
          preload="auto"
          onEnded={() => pauseMixer()}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setMixerDuration(d);
          }}
        />
        <audio ref={musicAudioRef} src={musicSrc} preload="auto" onEnded={() => pauseMixer()} />

        {/* Dual-Track Transport */}
        <div className="ios-surface rounded-2xl p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--accent-primary)] flex items-center gap-1">
                <Sparkles className="w-3 h-3" />
                Dual-Track Stem Mixer
              </p>
              <p className="text-xs text-white/60 mt-0.5">
                Main player pauses automatically while mixing
              </p>
            </div>
            <button
              type="button"
              onClick={handleToggleMixerPlay}
              className="w-11 h-11 rounded-full bg-accent flex items-center justify-center shadow-lg active:scale-90 transition-transform shrink-0"
              aria-label={mixerPlaying ? 'Pause stem mixer' : 'Play stem mixer'}
            >
              {mixerPlaying ? (
                <Pause className="w-5 h-5" fill="currentColor" />
              ) : (
                <Play className="w-5 h-5 translate-x-[1px]" fill="currentColor" />
              )}
            </button>
          </div>

          <div className="relative h-5 flex items-center">
            <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${Math.min(100, (mixerTime / dur) * 100)}%`,
                  background: 'var(--accent-primary)',
                }}
              />
            </div>
            <input
              type="range"
              min={0}
              max={dur}
              step={0.1}
              value={Math.min(mixerTime, dur)}
              onChange={(e) => handleSeekMixer(Number(e.target.value))}
              aria-label="Stem mixer seek"
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
          </div>
          <div className="flex justify-between text-[10.5px] font-mono text-white/50 tabular-nums -mt-2">
            <span>{formatTime(mixerTime)}</span>
            <span>{formatTime(dur)}</span>
          </div>
        </div>

        {/* 1-Tap Presets */}
        <div className="grid grid-cols-4 gap-1.5">
          {MIX_PRESETS.map((p) => {
            const active = activePreset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handleApplyMixPreset(p.id, p.vocal, p.music)}
                className={`rounded-xl py-2 px-1 text-[11.5px] font-bold border transition-colors active:scale-95 ${
                  active
                    ? 'bg-accent border-transparent shadow'
                    : 'bg-white/[0.06] border-white/10 text-white/80 hover:bg-white/12'
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* Volume Sliders */}
        <div className="ios-surface rounded-2xl p-3.5 space-y-3.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12.5px]">
              <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                <MicVocal className="w-4 h-4 text-[var(--accent-primary)]" />
                Vocals
              </span>
              <span className="font-mono text-white/70 tabular-nums">{vocalVol}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={vocalVol}
              onChange={(e) => {
                setActivePreset('custom');
                setVocalVol(Number(e.target.value));
              }}
              aria-label="Vocals volume"
              className="w-full accent-[var(--accent-primary)] cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12.5px]">
              <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                <Music className="w-4 h-4 text-emerald-400" />
                Music / Instrumental
              </span>
              <span className="font-mono text-white/70 tabular-nums">{musicVol}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={musicVol}
              onChange={(e) => {
                setActivePreset('custom');
                setMusicVol(Number(e.target.value));
              }}
              aria-label="Music volume"
              className="w-full accent-emerald-400 cursor-pointer"
            />
          </div>
        </div>

        {/* Export to Music/Auralis */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={savingStem !== null}
            onClick={() => handleSaveStem('music')}
            className="ios-glass-tile rounded-2xl py-2.5 px-3 text-[12px] font-semibold text-white flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            {savingStem === 'music' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5 text-emerald-400" />
            )}
            Save Instrumental
          </button>

          <button
            type="button"
            disabled={savingStem !== null}
            onClick={() => handleSaveStem('vocals')}
            className="ios-glass-tile rounded-2xl py-2.5 px-3 text-[12px] font-semibold text-white flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            {savingStem === 'vocals' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
            )}
            Save Vocals
          </button>
        </div>

        <button
          type="button"
          onClick={() => setCached({ exists: false })}
          className="w-full text-center text-[11.5px] font-semibold text-white/45 hover:text-white/80 py-1"
        >
          Re-split with another AI model
        </button>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col items-center justify-center text-center px-4 gap-4">
      <div className="w-14 h-14 rounded-2xl bg-[rgba(var(--accent-rgb),0.18)] flex items-center justify-center text-[var(--accent-primary)]">
        <Scissors className="w-7 h-7" />
      </div>

      <div className="space-y-1 max-w-[300px]">
        <h3 className="font-display text-lg font-extrabold text-white">Split Vocals & Music</h3>
        <p className="text-[12.5px] text-white/60">
          Separates stems 100% offline on your phone. Streamed tracks are cached automatically first.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 w-full max-w-[300px]">
        <button
          type="button"
          onClick={() => setMode('fast')}
          className={`rounded-2xl p-3 text-left border transition-colors ${
            mode === 'fast'
              ? 'border-[var(--accent-primary)] bg-[rgba(var(--accent-rgb),0.16)]'
              : 'border-white/10 bg-white/[0.04]'
          }`}
        >
          <p className="text-[13px] font-bold text-white">Fast Mode</p>
          <p className="text-[10.5px] text-white/55 mt-0.5">
            Spleeter FP16 · ~33 MB{modelStatus?.fastReady ? ' · Ready' : ''}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setMode('studio')}
          className={`rounded-2xl p-3 text-left border transition-colors ${
            mode === 'studio'
              ? 'border-[var(--accent-primary)] bg-[rgba(var(--accent-rgb),0.16)]'
              : 'border-white/10 bg-white/[0.04]'
          }`}
        >
          <p className="text-[13px] font-bold text-white">Studio Mode</p>
          <p className="text-[10.5px] text-white/55 mt-0.5">
            UVR MDX-Net · ~28 MB{modelStatus?.studioReady ? ' · Ready' : ''}
          </p>
        </button>
      </div>

      {errorMsg && (
        <p className="text-[11.5px] text-rose-300 bg-rose-500/12 border border-rose-400/25 rounded-xl px-3 py-2 max-w-[320px] break-words">
          {errorMsg}
        </p>
      )}

      <button
        type="button"
        onClick={handleSplit}
        className="inline-flex items-center gap-2 rounded-full px-6 py-3 text-[13.5px] font-bold bg-accent shadow-lg active:scale-95 transition-transform"
      >
        <Scissors className="w-4 h-4" />
        Split Vocals & Music
      </button>
    </div>
  );
}
