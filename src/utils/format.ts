const HTML_ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#039;': "'",
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
  '&ndash;': '–',
  '&mdash;': '—',
  '&hellip;': '…',
};

export function decodeHtmlEntities(input: string | undefined | null): string {
  if (!input) return '';
  let str = String(input);
  // Decode numeric entities
  str = str.replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)));
  str = str.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  // Decode named entities
  str = str.replace(/&(?:amp|lt|gt|quot|apos|nbsp|ndash|mdash|hellip|#0?39);/g, (m) => HTML_ENTITY_MAP[m] ?? m);
  return str.trim();
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return 'Late night listening';
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  if (hour < 21) return 'Good evening';
  return 'Good night';
}

export function normalizeCompare(text: string): string {
  return decodeHtmlEntities(text)
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function generateId(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function safeStorageGet<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function safeStorageSet<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

export function makeFallbackArtwork(title: string, seed = 0): string {
  const palettes = [
    ['#1ed760', '#0a3d24'],
    ['#0a84ff', '#0b1e48'],
    ['#f5b952', '#3d2808'],
    ['#a855f7', '#2c104c'],
    ['#ff5e7e', '#3e0e1e'],
    ['#22d3ee', '#0a3040'],
  ];
  const hash = (title + seed).split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const [c1, c2] = palettes[Math.abs(hash) % palettes.length];
  const initials = (title || 'A')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${c1}" />
        <stop offset="100%" stop-color="${c2}" />
      </linearGradient>
    </defs>
    <rect width="500" height="500" fill="url(#bg)"/>
    <circle cx="390" cy="110" r="170" fill="rgba(255,255,255,0.12)"/>
    <circle cx="110" cy="400" r="140" fill="rgba(0,0,0,0.22)"/>
    <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle"
      font-family="Inter, sans-serif" font-weight="800" font-size="140"
      fill="rgba(255,255,255,0.92)">${initials || '♪'}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
