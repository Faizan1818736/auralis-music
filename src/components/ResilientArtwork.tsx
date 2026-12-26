import { memo, useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Music } from 'lucide-react';
import type { MusicSource } from '../types/music';
import { updateStoredTrackArtwork } from '../services/statsStore';

export interface ResilientArtworkProps {
  src: string;
  fallbackSrc?: string;
  alt: string;
  trackId?: string;
  source?: MusicSource;
  title?: string;
  artist?: string;
  className?: string;
  imgClassName?: string;
  isActive?: boolean;
  isPlaying?: boolean;
  retryKey?: number;
  onResolvedSrc?: (workingUrl: string) => void;
}

const MAX_RESCUED_CACHE = 80;
const rescuedDataUriCache = new Map<string, string>();
const YT_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

// Global retry bus so Home pull-to-refresh immediately retries any failed covers
let globalRetryTick = 0;
const retryListeners = new Set<(tick: number) => void>();

export function triggerGlobalArtworkRetry(): void {
  globalRetryTick += 1;
  for (const cb of retryListeners) {
    try {
      cb(globalRetryTick);
    } catch {
      // ignore listener errors
    }
  }
}

function getRescuedCached(url: string): string | undefined {
  const val = rescuedDataUriCache.get(url);
  if (!val) return undefined;
  rescuedDataUriCache.delete(url);
  rescuedDataUriCache.set(url, val);
  return val;
}

function setRescuedCached(url: string, dataUri: string): void {
  if (rescuedDataUriCache.has(url)) {
    rescuedDataUriCache.delete(url);
  } else if (rescuedDataUriCache.size >= MAX_RESCUED_CACHE) {
    const oldest = rescuedDataUriCache.keys().next().value;
    if (oldest) rescuedDataUriCache.delete(oldest);
  }
  rescuedDataUriCache.set(url, dataUri);
}

function isPipedProxyUrl(url: string): boolean {
  return /pipedproxy|\/streams\/|pipedapi\.|kavin\.rocks/i.test(url);
}

function normalizeHttps(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:')) return trimmed;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  return trimmed.replace(/^http:\/\//i, 'https://');
}

function extractYouTubeVideoId(
  src?: string,
  fallbackSrc?: string,
  trackId?: string,
  source?: MusicSource,
): string | null {
  if (trackId) {
    const stripped = trackId.replace(/^yt_/, '').trim();
    if (YT_ID_RE.test(stripped) && (source === 'youtube' || trackId.startsWith('yt_'))) {
      return stripped;
    }
  }
  for (const u of [src, fallbackSrc]) {
    if (!u) continue;
    const match = u.match(/(?:ytimg\.com\/vi(?:_webp)?\/|youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    if (match?.[1] && YT_ID_RE.test(match[1])) {
      return match[1];
    }
  }
  return null;
}

function buildArtworkCandidates(
  rawSrc?: string,
  rawFallback?: string,
  trackId?: string,
  source?: MusicSource,
): string[] {
  const list: string[] = [];
  const push = (u?: string) => {
    if (!u) return;
    const norm = normalizeHttps(u);
    if (!norm) return;
    if (isPipedProxyUrl(norm)) return;
    if (!list.includes(norm)) list.push(norm);
  };

  push(rawSrc);
  push(rawFallback);

  // Normalize lh3.googleusercontent.com sizing if malformed or overly large
  for (const base of [rawSrc, rawFallback]) {
    if (!base) continue;
    const norm = normalizeHttps(base);
    if (norm.includes('lh3.googleusercontent.com')) {
      const stripped = norm.replace(/=[^/?#]+$/, '');
      if (stripped && stripped !== norm) {
        push(`${stripped}=w544-h544-l90-rj`);
      } else if (!/=w\d+-h\d+/.test(norm)) {
        push(`${norm}=w544-h544-l90-rj`);
      }
    }
  }

  // YouTube multi-tier fallback chain
  const videoId = extractYouTubeVideoId(rawSrc, rawFallback, trackId, source);
  if (videoId) {
    push(`https://i.ytimg.com/vi/${videoId}/sddefault.jpg`);
    push(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`);
    push(`https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`);
  }

  // JioSaavn resolution step-down chain
  for (const base of [rawSrc, rawFallback]) {
    if (!base) continue;
    const norm = normalizeHttps(base);
    if (norm.includes('saavncdn.com')) {
      const hasSize = /\d+x\d+/.test(norm);
      if (hasSize) {
        push(norm.replace(/\d+x\d+/g, '500x500'));
        push(norm.replace(/\d+x\d+/g, '150x150'));
        push(norm.replace(/\d+x\d+/g, '50x50'));
      }
    }
  }

  return list;
}

function isLetterboxed4x3YtThumb(url: string): boolean {
  return /ytimg\.com\/vi\/[a-zA-Z0-9_-]{11}\/(hqdefault|sddefault)\.jpg/i.test(url);
}

async function rescueArtworkViaNativeHttp(url: string): Promise<string | null> {
  if (!Capacitor.isNativePlatform() || !/^https?:\/\//i.test(url)) return null;
  const cached = getRescuedCached(url);
  if (cached) return cached;
  try {
    const res = await CapacitorHttp.get({
      url,
      responseType: 'blob',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36',
      },
      connectTimeout: 6000,
      readTimeout: 6000,
    });
    if (res.status < 200 || res.status >= 300 || !res.data) return null;
    if (typeof res.data !== 'string') return null;
    const clean = res.data.replace(/\s+/g, '');
    if (!clean) return null;
    if (clean.startsWith('data:')) {
      setRescuedCached(url, clean);
      return clean;
    }
    const rawCt = (res.headers?.['content-type'] || res.headers?.['Content-Type'] || 'image/jpeg')
      .split(';')[0]
      .trim();
    const mime = rawCt.startsWith('image/') ? rawCt : 'image/jpeg';
    const dataUri = `data:${mime};base64,${clean}`;
    setRescuedCached(url, dataUri);
    return dataUri;
  } catch {
    return null;
  }
}

export const ResilientArtwork = memo(function ResilientArtwork({
  src,
  fallbackSrc,
  alt,
  trackId,
  source,
  className = '',
  imgClassName = '',
  isActive = false,
  isPlaying = false,
  retryKey = 0,
  onResolvedSrc,
}: ResilientArtworkProps) {
  const candidates = useMemo(
    () => buildArtworkCandidates(src, fallbackSrc, trackId, source),
    [src, fallbackSrc, trackId, source],
  );
  const candidatesKey = candidates.join('|');

  const [idx, setIdx] = useState(0);
  const [rescuedUri, setRescuedUri] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failedAll, setFailedAll] = useState(false);
  const [globalTick, setGlobalTick] = useState(globalRetryTick);

  const retriedOnceRef = useRef(false);
  const rescueTriedRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const reportedSrcRef = useRef('');

  useEffect(() => {
    mountedRef.current = true;
    const onGlobalRetry = (t: number) => setGlobalTick(t);
    retryListeners.add(onGlobalRetry);
    return () => {
      mountedRef.current = false;
      retryListeners.delete(onGlobalRetry);
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, []);

  // Reset candidate index cleanly whenever src, trackId, or retry ticks change
  useEffect(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    retriedOnceRef.current = false;
    rescueTriedRef.current = false;
    reportedSrcRef.current = '';
    setRescuedUri(null);
    setIdx(0);
    setFailedAll(candidates.length === 0);
    const first = candidates[0] || '';
    setLoaded(first.startsWith('data:'));
  }, [candidatesKey, trackId, retryKey, globalTick]);

  // Automatically retry failed artwork when connectivity returns
  useEffect(() => {
    if (!failedAll) return;
    const onOnline = () => {
      if (!mountedRef.current) return;
      retriedOnceRef.current = false;
      rescueTriedRef.current = false;
      setRescuedUri(null);
      setIdx(0);
      setFailedAll(candidates.length === 0);
      setLoaded(false);
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [failedAll, candidates.length]);

  const currentUrl = rescuedUri || candidates[idx] || '';
  const shouldCrop4x3 = Boolean(!rescuedUri && currentUrl && isLetterboxed4x3YtThumb(currentUrl));

  const advanceOrRescue = () => {
    if (idx + 1 < candidates.length) {
      setLoaded(false);
      setIdx((prev) => prev + 1);
      return;
    }

    // Transient drop auto-retry once after 1500ms
    if (!retriedOnceRef.current && candidates.length > 0) {
      retriedOnceRef.current = true;
      retryTimerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) return;
        setLoaded(false);
        setIdx(0);
      }, 1500);
      return;
    }

    // Final native CapacitorHttp base64 rescue
    if (!rescueTriedRef.current && Capacitor.isNativePlatform() && candidates.length > 0) {
      rescueTriedRef.current = true;
      const targetUrl =
        candidates.find((u) => u.includes('hqdefault.jpg') || u.includes('500x500')) ||
        candidates[0];
      void rescueArtworkViaNativeHttp(targetUrl).then((dataUri) => {
        if (!mountedRef.current) return;
        if (dataUri) {
          setRescuedUri(dataUri);
          setLoaded(false);
          setFailedAll(false);
        } else {
          setFailedAll(true);
          setLoaded(true);
        }
      });
      return;
    }

    setFailedAll(true);
    setLoaded(true);
  };

  const handleLoad = (e: SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    // Catch YouTube's silent 120×90 gray 404 placeholder and advance immediately
    if (
      !rescuedUri &&
      currentUrl.includes('ytimg.com') &&
      img.naturalWidth <= 120 &&
      img.naturalHeight <= 90
    ) {
      advanceOrRescue();
      return;
    }

    setLoaded(true);
    setFailedAll(false);

    // Self-heal when a fallback URL succeeded after primary failed
    const primaryNorm = normalizeHttps(src || '');
    const healedUrl = rescuedUri || currentUrl;
    if (
      healedUrl &&
      healedUrl !== primaryNorm &&
      reportedSrcRef.current !== healedUrl
    ) {
      reportedSrcRef.current = healedUrl;
      onResolvedSrc?.(healedUrl);
      if (trackId && !healedUrl.startsWith('data:')) {
        updateStoredTrackArtwork(trackId, healedUrl);
      }
    }
  };

  return (
    <div className={`relative overflow-hidden bg-white/[0.05] shrink-0 ${className}`}>
      {!loaded && !failedAll && (
        <div
          aria-hidden="true"
          className="absolute inset-0 artwork-shimmer pointer-events-none"
        />
      )}

      {failedAll || !currentUrl ? (
        <div
          aria-label={alt}
          className="h-full w-full flex items-center justify-center"
          style={{
            background:
              'linear-gradient(135deg, rgba(var(--accent-primary-rgb), 0.28) 0%, rgba(16, 18, 28, 0.96) 100%)',
          }}
        >
          <Music className="w-[38%] h-[38%] max-w-[44px] max-h-[44px] text-white/60" />
        </div>
      ) : (
        <img
          src={currentUrl}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={handleLoad}
          onError={advanceOrRescue}
          className={`h-full w-full object-cover transition-opacity duration-300 ${
            loaded ? 'opacity-100' : 'opacity-0'
          } ${shouldCrop4x3 ? 'scale-[1.35]' : ''} ${imgClassName}`}
        />
      )}

      {isActive && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/45">
          <div className="flex items-end gap-[3px] h-4">
            <span
              className={`w-[3px] h-full rounded-full bg-[var(--accent-primary)] ${
                isPlaying ? 'eq-bar' : 'scale-y-[0.35]'
              }`}
            />
            <span
              className={`w-[3px] h-full rounded-full bg-[var(--accent-primary)] ${
                isPlaying ? 'eq-bar' : 'scale-y-[0.6]'
              }`}
            />
            <span
              className={`w-[3px] h-full rounded-full bg-[var(--accent-primary)] ${
                isPlaying ? 'eq-bar' : 'scale-y-[0.4]'
              }`}
            />
          </div>
        </div>
      )}
    </div>
  );
});
