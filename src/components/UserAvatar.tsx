import { useEffect, useState } from 'react';
import { User as UserIcon } from 'lucide-react';

export interface AvatarUserLike {
  photoURL?: string | null;
  displayName?: string | null;
  email?: string | null;
}

interface UserAvatarProps {
  user: AvatarUserLike | null | undefined;
  size: number;
  className?: string;
}

function getInitial(user: AvatarUserLike | null | undefined): string | null {
  const name = (user?.displayName || '').trim();
  if (name) return name.charAt(0).toUpperCase();
  const email = (user?.email || '').trim();
  if (email) return email.charAt(0).toUpperCase();
  return null;
}

/**
 * Strictly sized circular user avatar preventing Google 96×96 profile images
 * from ever overflowing flex headers, cards, or modals.
 */
export function UserAvatar({ user, size, className = '' }: UserAvatarProps) {
  const photoURL = user?.photoURL?.trim() || '';
  const [imgFailed, setImgFailed] = useState(false);

  // Reset image error state whenever photoURL changes
  useEffect(() => {
    setImgFailed(false);
  }, [photoURL]);

  const showImage = Boolean(photoURL) && !imgFailed;
  const initial = getInitial(user);
  const fontSize = Math.max(11, Math.round(size * 0.42));
  const iconSize = Math.max(14, Math.round(size * 0.46));

  return (
    <span
      className={`shrink-0 rounded-full overflow-hidden p-0 flex items-center justify-center bg-[rgba(var(--accent-rgb),0.18)] text-[var(--accent-primary)] font-bold select-none ${className}`}
      style={{
        width: size,
        height: size,
        minWidth: size,
        minHeight: size,
        maxWidth: size,
        maxHeight: size,
        border: '1px solid rgba(255, 255, 255, 0.16)',
      }}
      aria-hidden="true"
    >
      {showImage ? (
        <img
          src={photoURL}
          alt={user?.displayName || user?.email || 'Account'}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
          }}
        />
      ) : initial ? (
        <span style={{ fontSize, lineHeight: 1 }}>{initial}</span>
      ) : (
        <UserIcon style={{ width: iconSize, height: iconSize }} />
      )}
    </span>
  );
}
