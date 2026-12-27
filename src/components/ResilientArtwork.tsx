import { memo, useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Music } from 'lucide-react';
import type { MusicSource } from '../types/music';
import { updateStoredTrackArtwork } from '../services/statsStore';
import {
  isWebViewLocalOrInlineUrl,
  resolveLocalTrackArtwork,
  toWebViewImageSrc,
} from '../services/localArtwork';

export interface ResilientArtworkProps {
  src: string;
  fallbackSrc?: string;
  alt: string;
  trackId?: string;
  source?: MusicSource;
  title?: string;
  artist?: string;
  album?: string;
  folder?: string;
  localUri?: string;
  priorityLocalArt?: boolean;
  className?: string;
  imgClassName?: string;
  isActive?: boolean;
  isPlaying?: boolean;
  retryKey?: number;
  onResolvedSrc?: (workingUrl: string) => void;
}

const MAX_RESCUED_CACHE = 80;
const MAX_LOADED_CACHE = 500;
const rescuedDataUriCache = new Map<string, string>();
const loadedArtworkUrls = new Set<string>();
const YT_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

// Global retry bus so Home pull-to-refresh retries ONLY failed/unloaded covers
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

function markUrlLoaded(url: string): void {
  if (!url || isWebViewLocalOrInlineUrl(url)) return;
  if (loadedArtworkUrls.has(url)) {
    loadedArtworkUrls.delete(url);
    loadedArtworkUrls.add(url);
    return;
  }
  if (loadedArtworkUrls.size >= MAX_LOADED_CACHE) {
    const oldest = loadedArtworkUrls.values().next().value;
    if (oldest) loadedArtworkUrls.delete(oldest);
  }
  loadedArtworkUrls.add(url);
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
  return toWebViewImageSrc(raw);
}

function isVerifiedInlineOrRemoteImage(url: string): boolean {
  if (!url) return false;
  if (url.startsWith('data:image/') || url.startsWith('blob:')) return true;
  if (/^https?:\/\//i.test(url) && !url.includes('/_capacitor_content_/') && !url.includes('/_capacitor_file_/')) {
    return true;
  }
  return false;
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
    const match = u.match(
      /(?:ytimg\.com\/vi(?:_webp)?\/|youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/,
    );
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
    if (!isWebViewLocalOrInlineUrl(norm) && isPipedProxyUrl(norm)) return;
    if (!list.includes(norm)) list.push(norm);
  };

  if (source === 'local') {
    // Only use verified inline/remote covers (e.g. IndexedDB saved localArtwork) directly.
    // MediaStore albumArtUris go through resolveLocalTrackArtwork (Tier 3 after embedded + cache).
    for (const candidate of [rawSrc, rawFallback]) {
      const norm = normalizeHttps(candidate || '');
      if (isVerifiedInlineOrRemoteImage(norm)) {
        push(norm);
      }
    }
    return list;
  }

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
      if (/\d+x\d+/.test(norm)) {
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

function isUrlInstantlyReady(url: string): boolean {
  if (!url) return false;
  return url.startsWith('data:') || url.startsWith('blob:') || loadedArtworkUrls.has(url);
}

async function rescueArtworkViaNativeHttp(url: string): Promise<string | null> {
  if (
    !Capacitor.isNativePlatform() ||
    !/^https?:\/\//i.test(url) ||
    isWebViewLocalOrInlineUrl(url)
  ) {
    return null;
  }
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
  title,
  artist,
  album,
  folder,
  localUri,
  priorityLocalArt = false,
  className = '',
  imgClassName = '',
  isActive = false,
  isPlaying = false,
  retryKey = 0,
  onResolvedSrc,
}: ResilientArtworkProps) {
  const normalizedSrc = useMemo(() => normalizeHttps(src || ''), [src]);
  const candidates = useMemo(
    () => buildArtworkCandidates(src, fallbackSrc, trackId, source),
    [src, fallbackSrc, trackId, source],
  );
  const candidatesKey = candidates.join('|');
  const firstCandidate = candidates[0] || '';
  const initialLoaded = isUrlInstantlyReady(firstCandidate);
  const startsLocalResolve = source === 'local' && candidates.length === 0;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [idx, setIdx] = useState(0);
  const [rescuedUri, setRescuedUri] = useState<string | null>(null);
  const [isLoaded, setIsLoaded] = useState(initialLoaded);
  const [hasFailed, setHasFailed] = useState(candidates.length === 0 && !startsLocalResolve);
  const [needsLocalFallback, setNeedsLocalFallback] = useState(startsLocalResolve);
  const localFallbackTriedRef = useRef(false);

  // Refs for strict failed-only retry guard without stale closures
  const statusRef = useRef({
    isLoaded: initialLoaded,
    hasFailed: candidates.length === 0 && !startsLocalResolve,
    prevKey: `${trackId || ''}::${normalizedSrc}::${localUri || ''}`,
    prevRetryKey: retryKey,
  });
  statusRef.current.isLoaded = isLoaded;
  statusRef.current.hasFailed = hasFailed;

  const retriedOnceRef = useRef(false);
  const rescueTriedRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const reportedSrcRef = useRef('');

  const retryIfFailed = useRef<() => void>(() => {});
  retryIfFailed.current = () => {
    // STRICT GUARD: never wipe, flash, or re-fetch already-loaded healthy artwork
    if (statusRef.current.isLoaded && !statusRef.current.hasFailed) return;
    const domImg = imgRef.current;
    if (domImg?.complete && domImg.naturalWidth > 120) {
      if (domImg.currentSrc) markUrlLoaded(domImg.currentSrc);
      setHasFailed(false);
      setIsLoaded(true);
      return;
    }
    if (candidates.length === 0 && source !== 'local') return;

    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    retriedOnceRef.current = false;
    rescueTriedRef.current = false;
    localFallbackTriedRef.current = false;
    reportedSrcRef.current = '';
    setRescuedUri(null);
    setIdx(0);
    setHasFailed(false);
    setNeedsLocalFallback(source === 'local' && candidates.length === 0);
    setIsLoaded(isUrlInstantlyReady(candidates[0] || ''));
  };

  // Subscribe to global retry bus (ignores healthy loaded images completely!)
  useEffect(() => {
    mountedRef.current = true;
    const onGlobalRetry = () => {
      if (!mountedRef.current) return;
      retryIfFailed.current();
    };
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

  // Reset ONLY when normalized artwork URL, trackId, or localUri genuinely changes
  useEffect(() => {
    const identityKey = `${trackId || ''}::${normalizedSrc}::${localUri || ''}`;
    if (statusRef.current.prevKey === identityKey) {
      // Same track & URL — if explicit retryKey changed, retry ONLY if currently failed
      if (statusRef.current.prevRetryKey !== retryKey) {
        statusRef.current.prevRetryKey = retryKey;
        retryIfFailed.current();
      }
      return;
    }

    statusRef.current.prevKey = identityKey;
    statusRef.current.prevRetryKey = retryKey;

    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    retriedOnceRef.current = false;
    rescueTriedRef.current = false;
    localFallbackTriedRef.current = false;
    reportedSrcRef.current = '';
    setRescuedUri(null);

    // If a known-good fallback or primary URL is already cached as loaded, jump straight to it with zero flash
    const cachedLoadedIdx = candidates.findIndex((u) => isUrlInstantlyReady(u));
    if (cachedLoadedIdx >= 0) {
      setIdx(cachedLoadedIdx);
      setHasFailed(false);
      setIsLoaded(true);
      setNeedsLocalFallback(false);
      return;
    }

    const willResolveLocal = source === 'local' && candidates.length === 0;
    setIdx(0);
    setHasFailed(candidates.length === 0 && !willResolveLocal);
    setIsLoaded(false);
    setNeedsLocalFallback(willResolveLocal);
  }, [normalizedSrc, trackId, localUri, source, candidatesKey, retryKey, candidates]);

  // Lazy 4-tier local resolution: embedded (head+tail) -> cache match -> trusted albumArtUri -> icon
  useEffect(() => {
    if (source !== 'local' || !needsLocalFallback || localFallbackTriedRef.current) return;
    if (!localUri && !title && !normalizedSrc) {
      setHasFailed(true);
      setNeedsLocalFallback(false);
      return;
    }

    let cancelled = false;
    const run = () => {
      if (cancelled || localFallbackTriedRef.current) return;
      localFallbackTriedRef.current = true;
      void resolveLocalTrackArtwork({
        uri: localUri,
        albumArtUri: normalizedSrc,
        title,
        artist,
        album,
        folder,
      }).then((resolved) => {
        if (cancelled || !mountedRef.current) return;
        if (resolved) {
          setRescuedUri(resolved);
          setHasFailed(false);
          setIsLoaded(true);
          setNeedsLocalFallback(false);
          onResolvedSrc?.(resolved);
        } else {
          setHasFailed(true);
          setIsLoaded(false);
          setNeedsLocalFallback(false);
        }
      });
    };

    if (priorityLocalArt || isActive || typeof IntersectionObserver !== 'function') {
      run();
      return () => {
        cancelled = true;
      };
    }

    const el = containerRef.current;
    if (!el) {
      run();
      return () => {
        cancelled = true;
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          run();
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(el);

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [
    source,
    needsLocalFallback,
    localUri,
    normalizedSrc,
    title,
    artist,
    album,
    folder,
    priorityLocalArt,
    isActive,
    onResolvedSrc,
  ]);

  // Synchronously flip isLoaded=true if DOM <img> already completed from browser cache
  useEffect(() => {
    const img = imgRef.current;
    const activeUrl = rescuedUri || candidates[idx] || '';
    if (
      !isLoaded &&
      !hasFailed &&
      img?.complete &&
      img.naturalWidth > (activeUrl.includes('ytimg.com') ? 120 : 0)
    ) {
      if (activeUrl) markUrlLoaded(activeUrl);
      setIsLoaded(true);
      setHasFailed(false);
    }
  }, [isLoaded, hasFailed, rescuedUri, candidates, idx]);

  // Automatically retry genuinely failed artwork when connectivity returns
  useEffect(() => {
    if (!hasFailed || source === 'local') return;
    const onOnline = () => {
      if (!mountedRef.current) return;
      retryIfFailed.current();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [hasFailed, source]);

  const currentUrl = rescuedUri || candidates[idx] || '';
  const shouldCrop4x3 = Boolean(!rescuedUri && currentUrl && isLetterboxed4x3YtThumb(currentUrl));

  const advanceOrRescue = () => {
    if (idx + 1 < candidates.length) {
      setIsLoaded(isUrlInstantlyReady(candidates[idx + 1] || ''));
      setIdx((prev) => prev + 1);
      return;
    }

    if (source === 'local') {
      if (!localFallbackTriedRef.current && (localUri || title)) {
        setNeedsLocalFallback(true);
      } else {
        setHasFailed(true);
        setIsLoaded(false);
      }
      return;
    }

    // Transient drop auto-retry once after 1500ms
    if (!retriedOnceRef.current && candidates.length > 0) {
      retriedOnceRef.current = true;
      retryTimerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) return;
        setIsLoaded(false);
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
          setIsLoaded(true);
          setHasFailed(false);
        } else {
          setHasFailed(true);
          setIsLoaded(false);
        }
      });
      return;
    }

    setHasFailed(true);
    setIsLoaded(false);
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

    const healedUrl = rescuedUri || currentUrl;
    if (healedUrl) markUrlLoaded(healedUrl);
    setIsLoaded(true);
    setHasFailed(false);

    // Self-heal when a fallback URL succeeded after primary failed
    if (
      healedUrl &&
      healedUrl !== normalizedSrc &&
      reportedSrcRef.current !== healedUrl
    ) {
      reportedSrcRef.current = healedUrl;
      onResolvedSrc?.(healedUrl);
      if (trackId && !isWebViewLocalOrInlineUrl(healedUrl)) {
        updateStoredTrackArtwork(trackId, healedUrl);
      }
    }
  };

  return (
    <div ref={containerRef} className={`relative overflow-hidden bg-white/[0.05] shrink-0 ${className}`}>
      {!isLoaded && !hasFailed && (
        <div
          aria-hidden="true"
          className="absolute inset-0 artwork-shimmer pointer-events-none"
        />
      )}

      {hasFailed || !currentUrl ? (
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
          ref={imgRef}
          src={currentUrl}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={handleLoad}
          onError={advanceOrRescue}
          className={`h-full w-full object-cover transition-opacity duration-200 ${
            isLoaded ? 'opacity-100' : 'opacity-0'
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
