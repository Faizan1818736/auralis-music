import { useEffect, useState } from 'react';
import { makeFallbackArtwork } from '../utils/format';

interface TrackArtworkProps {
  src: string;
  fallbackSrc?: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  isActive?: boolean;
  isPlaying?: boolean;
}

export function TrackArtwork({
  src,
  fallbackSrc,
  alt,
  className = '',
  imgClassName = '',
  isActive = false,
  isPlaying = false,
}: TrackArtworkProps) {
  const [stage, setStage] = useState<'primary' | 'original' | 'monogram'>('primary');

  useEffect(() => {
    setStage(src ? 'primary' : fallbackSrc ? 'original' : 'monogram');
  }, [src, fallbackSrc]);

  const activeSrc =
    stage === 'primary'
      ? src
      : stage === 'original' && fallbackSrc && fallbackSrc !== src
        ? fallbackSrc
        : makeFallbackArtwork(alt);

  const handleError = () => {
    if (stage === 'primary' && fallbackSrc && fallbackSrc !== src) {
      setStage('original');
    } else if (stage !== 'monogram') {
      setStage('monogram');
    }
  };

  return (
    <div className={`relative overflow-hidden bg-white/5 shrink-0 ${className}`}>
      <img
        src={activeSrc}
        alt={alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={handleError}
        className={`h-full w-full object-cover ${imgClassName}`}
      />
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
}
