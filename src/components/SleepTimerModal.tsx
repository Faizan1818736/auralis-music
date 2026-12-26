import { useEffect, useState } from 'react';
import { Clock, Moon, Plus, X } from 'lucide-react';
import { sleepTimerService, type SleepTimerSnapshot } from '../services/sleepTimerService';
import { useBackHandler } from '../utils/backNavigation';
import { triggerHaptic } from '../utils/haptics';

interface SleepTimerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onToast?: (message: string) => void;
}

const PRESET_MINUTES = [15, 30, 45, 60] as const;

export function SleepTimerModal({ isOpen, onClose, onToast }: SleepTimerModalProps) {
  const [snap, setSnap] = useState<SleepTimerSnapshot>(() => sleepTimerService.getSnapshot());

  useEffect(() => sleepTimerService.subscribe(setSnap), []);

  useBackHandler(isOpen, 105, () => {
    onClose();
    return true;
  });

  if (!isOpen) return null;

  const isActive = snap.mode !== 'off';

  return (
    <div
      className="fixed inset-0 z-[145] flex items-end sm:items-center justify-center bg-black/70 animate-fade-in sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[420px] ios-glass-strong rounded-t-3xl sm:rounded-3xl p-5 max-h-[82dvh] overflow-y-auto overscroll-contain animate-slide-up"
        style={{ paddingBottom: 'calc(max(env(safe-area-inset-bottom, 0px), 56px) + 16px)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/25 sm:hidden" />

        <div className="flex items-center justify-between gap-2 pb-4 border-b border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[rgba(var(--accent-rgb),0.18)] border border-white/10 flex items-center justify-center text-[var(--accent-primary)] shrink-0">
              <Moon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-[17px] font-bold text-white leading-tight">Sleep Timer</h3>
              <p className="text-[11.5px] text-white/60 mt-0.5 truncate">
                {isActive
                  ? snap.mode === 'end_of_track'
                    ? 'Pauses cleanly when this track finishes'
                    : snap.inFadeOut
                      ? `Fading out… ${snap.label}`
                      : `Pauses in ${snap.label} (8s soft fade)`
                  : 'Fade out smoothly and pause automatically'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sleep timer"
            className="p-2 rounded-full bg-white/10 text-white/75 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5">
          {PRESET_MINUTES.map((mins) => (
            <button
              key={mins}
              type="button"
              onClick={() => {
                triggerHaptic('light');
                sleepTimerService.startFixed(mins);
                onToast?.(`Sleep timer set for ${mins} min`);
                onClose();
              }}
              className="ios-glass-tile min-h-[52px] rounded-2xl px-4 py-3 text-left flex items-center justify-between hover:bg-white/14 active:scale-[0.97] transition-transform"
            >
              <span className="text-[14.5px] font-bold text-white">{mins} min</span>
              <Clock className="w-4 h-4 text-white/55" />
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => {
            triggerHaptic('light');
            sleepTimerService.startEndOfTrack();
            onToast?.('Sleep timer: End of current track');
            onClose();
          }}
          className={`mt-2.5 w-full min-h-[50px] rounded-2xl px-4 py-3 flex items-center justify-between border active:scale-[0.98] transition-transform ${
            snap.mode === 'end_of_track'
              ? 'bg-[rgba(var(--accent-rgb),0.22)] border-[var(--accent-primary)]/45 text-white'
              : 'ios-glass-tile border-white/10 text-white/95'
          }`}
        >
          <span className="text-[14px] font-bold">End of Current Track</span>
          <Moon className="w-4 h-4 text-[var(--accent-primary)]" />
        </button>

        {isActive && (
          <div className="mt-3 pt-3 border-t border-white/10 flex items-center gap-2">
            {snap.mode === 'fixed' && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  sleepTimerService.extend(5);
                  onToast?.('Extended sleep timer by +5 min');
                }}
                className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-2xl bg-[rgba(var(--accent-rgb),0.18)] border border-[var(--accent-primary)]/35 text-[13px] font-bold text-white active:scale-95 transition-transform"
              >
                <Plus className="w-4 h-4 text-[var(--accent-primary)]" />
                +5 min
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                sleepTimerService.cancel();
                onToast?.('Sleep timer turned off');
                onClose();
              }}
              className="flex-1 min-h-[44px] rounded-2xl bg-rose-500/18 border border-rose-400/30 text-[13px] font-bold text-rose-100 active:scale-95 transition-transform"
            >
              Turn Off Timer
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
