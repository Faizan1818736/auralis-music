import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, Clock, Download, Flame, Loader2, Share2, Sparkles, X } from 'lucide-react';
import {
  computeWrappedSummary,
  getAvailableWrappedPeriods,
  type WrappedMode,
} from '../services/statsStore';
import { generateWrappedVibeTitle, hasGeminiKey } from '../services/geminiApi';
import { useTheme } from '../context/ThemeContext';
import { useLibrary } from '../context/LibraryContext';
import { useBackHandler } from '../utils/backNavigation';
import { TrackArtwork } from './TrackArtwork';

interface WrappedModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const SLIDE_COUNT = 6;

export function WrappedModal({ isOpen, onClose }: WrappedModalProps) {
  const { adaptivePalette } = useTheme();
  const { showToast } = useLibrary();

  const [mode, setMode] = useState<WrappedMode>('monthly');
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [slideIdx, setSlideIdx] = useState(0);
  const [aiVibeTitle, setAiVibeTitle] = useState<string | null>(null);
  const [loadingVibe, setLoadingVibe] = useState(false);

  const touchStartXRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useBackHandler(isOpen, 100, () => {
    onClose();
    return true;
  });

  const periods = useMemo(() => (isOpen ? getAvailableWrappedPeriods(mode) : []), [isOpen, mode]);

  useEffect(() => {
    if (periods.length > 0 && !periods.some((p) => p.key === selectedKey)) {
      setSelectedKey(periods[0].key);
    }
  }, [periods, selectedKey]);

  useEffect(() => {
    if (isOpen) {
      setSlideIdx(0);
      setAiVibeTitle(null);
    }
  }, [isOpen, mode, selectedKey]);

  const activePeriod = periods.find((p) => p.key === selectedKey) || periods[0];
  const summary = useMemo(
    () => (activePeriod ? computeWrappedSummary(activePeriod, mode) : null),
    [activePeriod, mode],
  );

  // Draw high-res 1080x1920 Shareable Wrapped Card on slide 6
  useEffect(() => {
    if (!isOpen || slideIdx !== 5 || !summary) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = 1080;
    const H = 1920;
    canvas.width = W;
    canvas.height = H;

    // Background gradient
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#070910');
    bg.addColorStop(0.5, `rgba(${adaptivePalette.primaryRgb}, 0.42)`);
    bg.addColorStop(1, '#05060b');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Ambient glow circle
    const orb = ctx.createRadialGradient(W * 0.2, H * 0.18, 40, W * 0.2, H * 0.18, 620);
    orb.addColorStop(0, `rgba(${adaptivePalette.secondaryRgb}, 0.42)`);
    orb.addColorStop(1, 'transparent');
    ctx.fillStyle = orb;
    ctx.fillRect(0, 0, W, H);

    // Card frame
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 4;
    ctx.strokeRect(56, 56, W - 112, H - 112);

    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.font = '700 32px Inter, sans-serif';
    ctx.fillText('AURALIS WRAPPED', 110, 170);

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 72px "Plus Jakarta Sans", Inter, sans-serif';
    ctx.fillText(summary.periodLabel, 110, 265);

    ctx.fillStyle = `rgb(${adaptivePalette.primaryRgb})`;
    ctx.font = '800 44px Inter, sans-serif';
    ctx.fillText(aiVibeTitle || summary.personaTitle, 110, 345);

    // Stats row
    const stats = [
      { label: 'MINUTES', value: String(summary.totalMinutes) },
      { label: 'PLAYS', value: String(summary.totalPlays) },
      { label: 'ACTIVE DAYS', value: String(summary.activeDays) },
    ];
    stats.forEach((s, i) => {
      const x = 110 + i * 295;
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(x, 420, 260, 185);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 66px Inter, sans-serif';
      ctx.fillText(s.value, x + 28, 520);
      ctx.fillStyle = 'rgba(255,255,255,0.58)';
      ctx.font = '700 24px Inter, sans-serif';
      ctx.fillText(s.label, x + 28, 568);
    });

    // Top 5 songs
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.font = '700 28px Inter, sans-serif';
    ctx.fillText('TOP TRACKS', 110, 725);
    summary.topSongs.slice(0, 5).forEach((s, i) => {
      const y = 805 + i * 112;
      ctx.fillStyle = `rgb(${adaptivePalette.primaryRgb})`;
      ctx.font = '800 38px Inter, sans-serif';
      ctx.fillText(`${i + 1}`, 110, y);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 36px Inter, sans-serif';
      ctx.fillText(s.title.slice(0, 28), 170, y);
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.font = '500 26px Inter, sans-serif';
      ctx.fillText(`${s.artist.slice(0, 34)} · ${s.playCount} plays`, 170, y + 38);
    });

    // Top artists
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.font = '700 28px Inter, sans-serif';
    ctx.fillText('TOP ARTISTS', 110, 1420);
    summary.topArtists.slice(0, 3).forEach((a, i) => {
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 36px Inter, sans-serif';
      ctx.fillText(`${i + 1}. ${a.artist.slice(0, 26)} (${a.playCount})`, 110, 1495 + i * 62);
    });

    // Footer
    ctx.fillStyle = 'rgba(255,255,255,0.48)';
    ctx.font = '600 26px Inter, sans-serif';
    ctx.fillText('Peak Vibe: ' + summary.peakTimeLabel, 110, 1740);
    ctx.fillText('auralis · crafted by faizan', 110, 1795);
  }, [isOpen, slideIdx, summary, adaptivePalette, aiVibeTitle]);

  if (!isOpen || !summary) return null;

  const goPrev = () => setSlideIdx((i) => Math.max(0, i - 1));
  const goNext = () => setSlideIdx((i) => Math.min(SLIDE_COUNT - 1, i + 1));

  const handleGenerateVibeTitle = async () => {
    setLoadingVibe(true);
    try {
      const desc = `Period: ${summary.periodLabel}. Total minutes: ${summary.totalMinutes}. Top track: ${summary.topTrack?.title || 'None'}. Top artists: ${summary.topArtists.map((a) => a.artist).join(', ')}. Peak time: ${summary.peakTimeLabel}.`;
      const title = await generateWrappedVibeTitle(desc);
      setAiVibeTitle(title);
      showToast(`AI Vibe: ${title}`);
    } catch (err) {
      showToast(`AI Vibe failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingVibe(false);
    }
  };

  const handleSaveOrShareCard = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Could not render image');
      const file = new File([blob], `auralis-wrapped-${summary.periodLabel.replace(/\s+/g, '-').toLowerCase()}.png`, {
        type: 'image/png',
      });
      if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: `Auralis Wrapped — ${summary.periodLabel}`,
        });
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast('Wrapped card saved!');
    } catch (err) {
      showToast(`Share failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const hoursText =
    summary.totalMinutes >= 60
      ? `${(summary.totalMinutes / 60).toFixed(1)} hrs`
      : `${summary.totalMinutes} min`;

  return (
    <div
      className="fixed inset-0 z-[120] flex flex-col bg-[#06070b] text-white overflow-hidden animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="Auralis Wrapped"
      onTouchStart={(e) => {
        touchStartXRef.current = e.touches[0].clientX;
      }}
      onTouchEnd={(e) => {
        if (touchStartXRef.current === null) return;
        const dx = e.changedTouches[0].clientX - touchStartXRef.current;
        touchStartXRef.current = null;
        if (dx < -45) goNext();
        else if (dx > 45) goPrev();
      }}
    >
      {/* Dynamic theme gradient backdrop */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background: `radial-gradient(circle at 20% 15%, rgba(${adaptivePalette.primaryRgb}, 0.45) 0%, transparent 55%), radial-gradient(circle at 85% 82%, rgba(${adaptivePalette.secondaryRgb}, 0.35) 0%, transparent 58%), #06070b`,
        }}
      />

      {/* Top story progress bars & controls */}
      <div className="relative z-20 pt-safe px-4 space-y-3 shrink-0">
        <div className="flex gap-1.5 pt-2">
          {Array.from({ length: SLIDE_COUNT }).map((_, i) => (
            <button
              key={i}
              type="button"
              aria-label={`Slide ${i + 1}`}
              onClick={() => setSlideIdx(i)}
              className="h-1 flex-1 rounded-full bg-white/20 overflow-hidden"
            >
              <div
                className={`h-full rounded-full transition-[width] duration-300 ${
                  i <= slideIdx ? 'w-full bg-white' : 'w-0'
                }`}
              />
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {(['monthly', 'yearly'] as WrappedMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`rounded-full px-3 py-1 text-[11.5px] font-bold capitalize border transition-colors ${
                  mode === m
                    ? 'bg-white text-[#06070b] border-transparent'
                    : 'bg-white/10 text-white/75 border-white/15'
                }`}
              >
                {m}
              </button>
            ))}

            {periods.length > 0 && (
              <select
                value={selectedKey}
                onChange={(e) => setSelectedKey(e.target.value)}
                aria-label="Select wrapped period"
                className="rounded-full bg-white/10 border border-white/15 px-3 py-1 text-[11.5px] font-semibold text-white focus:outline-none"
              >
                {periods.map((p) => (
                  <option key={p.key} value={p.key} className="bg-[#11131a] text-white">
                    {p.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close wrapped"
            className="p-2 rounded-full bg-white/12 text-white/85 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Tap zones for previous/next (left/right edges) */}
      <div className="relative z-10 flex-1 min-h-0 flex flex-col justify-center px-6 pb-safe overflow-y-auto no-scrollbar">
        <button
          type="button"
          aria-label="Previous slide"
          onClick={goPrev}
          className="fixed left-0 top-28 bottom-16 w-[22%] z-10 opacity-0"
        />
        <button
          type="button"
          aria-label="Next slide"
          onClick={goNext}
          className="fixed right-0 top-28 bottom-16 w-[22%] z-10 opacity-0"
        />

        <div className="relative z-20 mx-auto w-full max-w-[440px] py-4">
          {summary.totalPlays === 0 && slideIdx < 5 ? (
            <div className="ios-surface rounded-[28px] p-8 text-center space-y-3">
              <Calendar className="w-10 h-10 mx-auto text-white/35" />
              <h2 className="font-display text-2xl font-extrabold">
                Still warming up {summary.periodLabel}
              </h2>
              <p className="text-sm text-white/65">
                Play songs for at least 25 seconds to unlock your Wrapped stats, top artists, and
                shareable story card.
              </p>
            </div>
          ) : (
            <>
              {slideIdx === 0 && (
                <div className="text-center space-y-6 animate-fade-in">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-white/12 border border-white/15 px-3.5 py-1 text-[11px] font-bold uppercase tracking-widest">
                    <Sparkles className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                    Auralis Wrapped · {summary.periodLabel}
                  </span>
                  <h2 className="font-display text-[44px] sm:text-[52px] font-extrabold leading-[1.05] tracking-tight">
                    {hoursText}
                  </h2>
                  <p className="text-[15px] text-white/70">
                    spent lost in sound across{' '}
                    <span className="font-bold text-white">{summary.totalPlays}</span> plays and{' '}
                    <span className="font-bold text-white">{summary.activeDays}</span> active{' '}
                    {summary.activeDays === 1 ? 'day' : 'days'}.
                  </p>
                  <p className="text-[12px] text-white/45 pt-4">Tap right or swipe to continue →</p>
                </div>
              )}

              {slideIdx === 1 && summary.topTrack && (
                <div className="text-center space-y-5 animate-fade-in">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-widest text-[var(--accent-primary)]">
                    <Flame className="w-4 h-4" />
                    Your #1 Track
                  </span>
                  <TrackArtwork
                    src={summary.topTrack.artwork}
                    alt={summary.topTrack.title}
                    className="w-52 h-52 mx-auto rounded-[28px] shadow-2xl border border-white/15"
                  />
                  <div>
                    <h2 className="font-display text-2xl font-extrabold leading-tight">
                      {summary.topTrack.title}
                    </h2>
                    <p className="text-sm text-white/65 mt-1">{summary.topTrack.artist}</p>
                  </div>
                  <div className="inline-flex items-center gap-4 rounded-2xl bg-white/[0.08] border border-white/12 px-5 py-2.5 text-sm font-bold tabular-nums">
                    <span>{summary.topTrack.playCount} plays</span>
                    <span className="text-white/30">•</span>
                    <span>{summary.topTrack.minutes} min</span>
                  </div>
                </div>
              )}

              {slideIdx === 2 && (
                <div className="space-y-4 animate-fade-in">
                  <h2 className="font-display text-2xl font-extrabold text-center">
                    Top 5 Songs
                  </h2>
                  <div className="space-y-2">
                    {summary.topSongs.map((s, i) => (
                      <div
                        key={s.trackId}
                        className="ios-surface rounded-2xl p-2.5 flex items-center gap-3"
                      >
                        <span className="w-7 text-center font-display text-lg font-extrabold text-[var(--accent-primary)] tabular-nums shrink-0">
                          {i + 1}
                        </span>
                        <TrackArtwork
                          src={s.artwork}
                          alt={s.title}
                          className="w-12 h-12 rounded-xl"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-bold text-white">{s.title}</p>
                          <p className="truncate text-xs text-white/60">{s.artist}</p>
                        </div>
                        <span className="text-xs font-bold text-white/75 tabular-nums pr-1 shrink-0">
                          {s.playCount}×
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {slideIdx === 3 && (
                <div className="space-y-4 animate-fade-in">
                  <h2 className="font-display text-2xl font-extrabold text-center">
                    Top Artists
                  </h2>
                  {summary.topArtists[0] && (
                    <div className="ios-surface rounded-[26px] p-4 flex items-center gap-3.5 border border-white/15">
                      <TrackArtwork
                        src={summary.topArtists[0].artwork}
                        alt={summary.topArtists[0].artist}
                        className="w-16 h-16 rounded-full border border-white/20"
                      />
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--accent-primary)]">
                          #1 Artist Spotlight
                        </p>
                        <p className="truncate font-display text-xl font-extrabold">
                          {summary.topArtists[0].artist}
                        </p>
                        <p className="text-xs text-white/60">
                          {summary.topArtists[0].playCount} plays · {summary.topArtists[0].minutes} min
                        </p>
                      </div>
                    </div>
                  )}
                  <div className="space-y-2">
                    {summary.topArtists.slice(1).map((a, i) => (
                      <div
                        key={a.artist}
                        className="flex items-center justify-between rounded-2xl bg-white/[0.06] px-4 py-2.5"
                      >
                        <span className="font-semibold text-sm truncate">
                          {i + 2}. {a.artist}
                        </span>
                        <span className="text-xs font-bold text-white/65 tabular-nums shrink-0">
                          {a.playCount} plays
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {slideIdx === 4 && (
                <div className="text-center space-y-5 animate-fade-in">
                  <Clock className="w-10 h-10 mx-auto text-[var(--accent-primary)]" />
                  <div>
                    <p className="text-[11.5px] font-bold uppercase tracking-widest text-white/55">
                      Peak Vibe · {summary.peakTimeLabel}
                    </p>
                    <h2 className="font-display text-3xl font-extrabold mt-1">
                      {aiVibeTitle || summary.personaTitle}
                    </h2>
                    <p className="text-sm text-white/68 mt-2">{summary.peakTimeDesc}</p>
                  </div>

                  <div className="ios-surface rounded-2xl p-4 space-y-2.5 text-left">
                    <div className="flex justify-between text-xs font-bold">
                      <span className="text-[var(--accent-primary)]">
                        JioSaavn 320K · {summary.sourceSplit.saavnPct}%
                      </span>
                      <span className="text-rose-300">
                        YouTube · {summary.sourceSplit.ytPct}%
                      </span>
                    </div>
                    <div className="h-3 rounded-full bg-white/12 overflow-hidden flex">
                      <div
                        className="h-full bg-[var(--accent-primary)]"
                        style={{ width: `${summary.sourceSplit.saavnPct}%` }}
                      />
                      <div
                        className="h-full bg-rose-400"
                        style={{ width: `${summary.sourceSplit.ytPct}%` }}
                      />
                    </div>
                    {summary.sourceSplit.localPlays > 0 && (
                      <p className="text-[11px] text-white/50">
                        + {summary.sourceSplit.localPlays} local device plays
                      </p>
                    )}
                  </div>
                </div>
              )}

              {slideIdx === 5 && (
                <div className="flex flex-col items-center gap-3.5 animate-fade-in">
                  <canvas
                    ref={canvasRef}
                    className="w-[220px] sm:w-[240px] aspect-[9/16] rounded-2xl border border-white/15 shadow-2xl"
                  />
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={handleSaveOrShareCard}
                      className="inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-[13px] font-bold bg-accent shadow-lg active:scale-95 transition-transform"
                    >
                      {typeof navigator.share === 'function' ? (
                        <Share2 className="w-4 h-4" />
                      ) : (
                        <Download className="w-4 h-4" />
                      )}
                      Save / Share Card
                    </button>

                    {hasGeminiKey() && (
                      <button
                        type="button"
                        disabled={loadingVibe}
                        onClick={handleGenerateVibeTitle}
                        className="inline-flex items-center gap-1.5 rounded-full px-4 py-2.5 text-[12.5px] font-semibold ios-glass-tile text-white disabled:opacity-50"
                      >
                        {loadingVibe ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                        )}
                        AI Vibe Title
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Bottom Slide Navigation Pill */}
      <div className="relative z-20 pb-safe px-6 flex items-center justify-between max-w-[440px] mx-auto w-full pb-4">
        <button
          type="button"
          onClick={goPrev}
          disabled={slideIdx === 0}
          className="rounded-full px-4 py-2 text-xs font-bold bg-white/10 disabled:opacity-25"
        >
          Back
        </button>
        <span className="text-[11.5px] font-mono text-white/55 tabular-nums">
          {slideIdx + 1} / {SLIDE_COUNT}
        </span>
        <button
          type="button"
          onClick={slideIdx === SLIDE_COUNT - 1 ? onClose : goNext}
          className="rounded-full px-4 py-2 text-xs font-bold bg-white text-[#06070b]"
        >
          {slideIdx === SLIDE_COUNT - 1 ? 'Done' : 'Next'}
        </button>
      </div>
    </div>
  );
}
