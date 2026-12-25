interface AuralisLogoProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES = {
  sm: 'h-7 w-7 rounded-lg',
  md: 'h-9 w-9 rounded-xl',
  lg: 'h-12 w-12 rounded-xl',
};

export function AuralisLogo({ size = 'sm', className = '' }: AuralisLogoProps) {
  return (
    <img
      src="/logo.png"
      alt="Auralis Music"
      className={`${SIZE_CLASSES[size]} bg-[#FEFEFE] object-contain p-[1px] ring-1 ring-white/15 shadow-md shrink-0 ${className}`}
    />
  );
}
