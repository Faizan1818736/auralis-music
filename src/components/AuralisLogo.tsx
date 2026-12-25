interface AuralisLogoProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES = {
  sm: 'h-7 w-7 rounded-lg',
  md: 'h-10 w-10 rounded-xl',
  lg: 'h-12 w-12 rounded-xl',
};

export function AuralisLogo({ size = 'sm', className = '' }: AuralisLogoProps) {
  return (
    <img
      src="/auralis-logo.png"
      alt="Auralis Music"
      className={`${SIZE_CLASSES[size]} object-cover border border-amber-200/20 shadow-[0_0_18px_rgba(168,85,247,0.35)] shrink-0 ${className}`}
    />
  );
}
