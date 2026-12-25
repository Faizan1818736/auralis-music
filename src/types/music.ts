export type MusicSource = 'saavn' | 'youtube' | 'local';

export type AudioQuality = '320k' | '160k' | '96k';

export type SearchFilter = 'all' | 'saavn' | 'youtube';

export type ThemeId =
  | 'adaptive'
  | 'emerald-luxe'
  | 'ios-sapphire'
  | 'vinyl-gold'
  | 'amethyst-mist';

export type GlassMode = 'crystal' | 'frosted' | 'oled-solid';

export type RepeatMode = 'off' | 'all' | 'one';

export type AppTab = 'home' | 'search' | 'library' | 'settings';

export interface Track {
  id: string;
  source: MusicSource;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  artworkUrl: string;
  /** Original un-upgraded artwork URL for fallback before monogram SVG. */
  originalArtworkUrl?: string;
  /** Raw JioSaavn song ID for on-demand song.getDetails resolution. */
  saavnId?: string;
  /** Resolved playable audio URL (for JioSaavn decrypted immediately or on demand; for YouTube resolved on play). */
  streamUrl: string;
  /** Display badge such as "320k", "160k", "96k", or "YT". */
  qualityLabel: string;
  /** Available bitrate fallbacks sorted by preferred quality (e.g. 320k -> 160k -> 96k -> 48k). */
  fallbackUrls?: { url: string; quality: AudioQuality | '48k' }[];
  /** Raw video ID for YouTube tracks to resolve/refresh audio stream. */
  videoId?: string;
  /** Optional raw encrypted media URL for re-decrypting if needed. */
  encryptedMediaUrl?: string;
  /** Year or extra metadata. */
  year?: string;
  language?: string;
  /** Original JioSaavn flag indicating 320 kbps availability. */
  has320k?: boolean;
  /** Subtle source label for badges. */
  sourceDetail?: string;
}

export interface Playlist {
  id: string;
  name: string;
  description?: string;
  tracks: Track[];
  createdAt: number;
  updatedAt: number;
}

export interface LyricsLine {
  timeSec: number;
  text: string;
}

export type LyricsSourceId = 'lrclib' | 'kugou' | 'ytmusic' | 'jiosaavn' | 'lyricsovh' | 'none';

export interface LyricsData {
  synced: boolean;
  lines: LyricsLine[];
  plainText?: string;
  source: LyricsSourceId;
  sourceLabel?: string;
  trackName?: string;
  artistName?: string;
}

export interface AppSettings {
  preferredQuality: AudioQuality;
  saavnApiOverride: string;
  pipedInstances: string;
  autoFallback: boolean;
  saveToPhoneStorage: boolean;
  reduceBlur: boolean;
  preferredRefreshHz: number;
}

export interface HomeSection {
  id: string;
  title: string;
  subtitle?: string;
  tracks: Track[];
}

export interface ExtractedPalette {
  primary: string;
  secondary: string;
  tertiary: string;
  primaryRgb: string;
  secondaryRgb: string;
  tertiaryRgb: string;
}
