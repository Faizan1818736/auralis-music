import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { VoiceInput } from './nativePlugins';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getWebSpeechCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function isVoiceInputSupported(): boolean {
  if (Capacitor.isNativePlatform()) return true;
  return Boolean(getWebSpeechCtor());
}

export interface VoiceSessionCallbacks {
  locale?: string;
  onPartial?: (text: string) => void;
  onResult?: (text: string) => void;
  onError?: (message: string, permanentlyDenied: boolean) => void;
  onEnd?: () => void;
}

export interface VoiceSessionController {
  stop: (cancel?: boolean) => void;
}

export async function openVoiceAppSettings(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await VoiceInput.openAppSettings();
  } catch {
    // ignore
  }
}

export async function startVoiceSession(
  callbacks: VoiceSessionCallbacks,
): Promise<VoiceSessionController> {
  const locale = callbacks.locale || 'en-IN';

  if (Capacitor.isNativePlatform()) {
    if (!Capacitor.isPluginAvailable('VoiceInput') || typeof VoiceInput?.startListening !== 'function') {
      callbacks.onError?.('Update Auralis APK to use voice search', false);
      callbacks.onEnd?.();
      return { stop: () => {} };
    }

    let ended = false;
    let handles: PluginListenerHandle[] = [];

    const cleanup = () => {
      const toRemove = handles;
      handles = [];
      for (const h of toRemove) {
        void h.remove().catch(() => {});
      }
    };

    const finish = () => {
      if (ended) return;
      ended = true;
      cleanup();
      callbacks.onEnd?.();
    };

    try {
      const [hPartial, hResult, hError, hEnd] = await Promise.all([
        VoiceInput.addListener('voicePartial', (ev) => {
          if (!ended && ev.text) callbacks.onPartial?.(ev.text);
        }),
        VoiceInput.addListener('voiceResult', (ev) => {
          if (!ended && ev.text) callbacks.onResult?.(ev.text);
        }),
        VoiceInput.addListener('voiceError', (ev) => {
          if (!ended) {
            callbacks.onError?.(
              ev.message || 'Voice input failed',
              Boolean(ev.permanentlyDenied),
            );
          }
          finish();
        }),
        VoiceInput.addListener('voiceEnd', () => {
          finish();
        }),
      ]);
      handles = [hPartial, hResult, hError, hEnd];

      const res = await VoiceInput.startListening({ locale });
      if (!res.started && !ended) {
        if (res.message) {
          callbacks.onError?.(res.message, Boolean(res.permanentlyDenied));
        }
        finish();
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const friendlyMsg = /not implemented|unimplemented/i.test(rawMsg)
        ? 'Update Auralis APK to use voice search'
        : rawMsg || 'Could not start microphone';
      if (!ended) {
        callbacks.onError?.(friendlyMsg, false);
      }
      finish();
    }

    return {
      stop: (cancel = false) => {
        if (ended) return;
        void VoiceInput.stopListening({ cancel }).catch(() => {});
        if (cancel) {
          finish();
        }
      },
    };
  }

  // Desktop web fallback via Web Speech API
  const Ctor = getWebSpeechCtor();
  if (!Ctor) {
    callbacks.onError?.('Voice input is not supported in this browser.', false);
    callbacks.onEnd?.();
    return { stop: () => {} };
  }

  let ended = false;
  let lastTranscript = '';
  let rec: SpeechRecognitionLike | null = null;

  const finish = () => {
    if (ended) return;
    ended = true;
    rec = null;
    callbacks.onEnd?.();
  };

  try {
    rec = new Ctor();
    rec.lang = locale;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    rec.onresult = (ev) => {
      let combined = '';
      for (let i = 0; i < ev.results.length; i += 1) {
        combined += ev.results[i][0]?.transcript || '';
      }
      const clean = combined.trim();
      if (clean) {
        lastTranscript = clean;
        callbacks.onPartial?.(clean);
      }
    };

    rec.onerror = (ev) => {
      const code = ev.error || '';
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        callbacks.onError?.('Microphone permission denied. Allow mic access in browser settings.', true);
      } else if (code !== 'aborted' && code !== 'no-speech') {
        callbacks.onError?.(`Voice input error: ${code}`, false);
      }
      finish();
    };

    rec.onend = () => {
      if (!ended && lastTranscript) {
        callbacks.onResult?.(lastTranscript);
      }
      finish();
    };

    rec.start();
  } catch (err) {
    callbacks.onError?.(err instanceof Error ? err.message : 'Microphone unavailable', false);
    finish();
  }

  return {
    stop: (cancel = false) => {
      if (ended) return;
      try {
        if (cancel) {
          lastTranscript = '';
          rec?.abort();
          finish();
        } else {
          rec?.stop();
        }
      } catch {
        finish();
      }
    },
  };
}
