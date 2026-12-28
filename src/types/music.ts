export type MusicSource = 'saavn' | 'youtube' | 'local';

export type AudioQuality = '320k' | '160k' | '96k';

export type SearchFilter = 'all' | 'saavn' | 'youtube';

export type SearchCategory = 'all' | 'songs' | 'videos' | 'artists' | 'albums' | 'playlists';

export type SourceMode = 'both' | 'youtube' | 'jiosaavn';

export type ThemeId =
  | 'adaptive'
  | 'emerald-luxe'
  | 'ios-sapphire'
  | 'vinyl-gold'
  | 'amethyst-mist';

export type AppStyleId = 'auralis_special' | 'youtube_music' | 'spotify' | 'vinyl_studio';

export type GlassMode = 'crystal' | 'frosted' | 'oled-solid';

export type ReactiveLightsMode = 'off' | 'subtle' | 'vibrant';

export type AlgoMode = 'youtube' | 'spotify' | 'hybrid';

export type RepeatMode = 'off' | 'all' | 'one';

export type LoudnessLevel = 'quiet' | 'normal' | 'loud';

export type AppTab = 'home' | 'search' | 'library' | 'settings';

export interface Track {
  id: string;
  source: MusicSource;
  title: string;
  artist: string;
  /** Optional structured artists metadata (with browseId/provider when known). */
  artists?: { name: string; browseId?: string; provider?: CatalogProvider }[];
  album: string;
  durationSec: number;
  artworkUrl: string;
  /** Original un-upgraded artwork URL for fallback before monogram SVG. */
  originalArtworkUrl?: string;
  /** Offline-cached square JPEG data URL (stored in IndexedDB only, never localStorage). */
  localArtwork?: string;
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
  /** Exact User-Agent header required by the resolved stream (used by native ExoPlayer). */
  streamUserAgent?: string;
  /** MIME type of the resolved audio stream (e.g. audio/mp4; codecs="mp4a.40.2"). */
  streamMimeType?: string;
  /** Format itag if resolved from YouTube InnerTube (prefers 140). */
  streamItag?: number;
  /** Epoch milliseconds when a signed stream URL expires (googlevideo expire param). */
  streamExpiresAt?: number;
  /** Which resolver produced the stream URL (e.g. WEB_REMIX, WEB). */
  streamResolver?: string;
  /** Optional HTTP request headers required by ExoPlayer (e.g. Origin/Referer for WEB_REMIX). */
  streamHeaders?: Record<string, string>;
  /** Whether a BotGuard streamingData poToken (&pot=) was appended to this URL. */
  streamPoTokenApplied?: boolean;
  /** Whether signatureCipher deobfuscation ran on this stream. */
  streamCiphered?: boolean;
  /** Whether n-parameter transformation ran on this stream. */
  streamNTransformed?: boolean;
  /** Active signatureTimestamp (sts) sent with the player request. */
  streamSts?: number;
  /** Track loudness metadata in dB (relative to YouTube's -14 LUFS baseline) for native normalization. */
  loudnessDb?: number;
  /** Year or extra metadata. */
  year?: string;
  language?: string;
  /** Original JioSaavn flag indicating 320 kbps availability. */
  has320k?: boolean;
  /** Subtle source label for badges. */
  sourceDetail?: string;
  /** Optional play/view count label parsed from YouTube Music (e.g. "42M plays"). */
  playsLabel?: string;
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
  sourceMode: SourceMode;
  preferredQuality: AudioQuality;
  saavnApiOverride: string;
  pipedInstances: string;
  autoFallback: boolean;
  saveToPhoneStorage: boolean;
  reduceBlur: boolean;
  preferredRefreshHz: number;
  hapticsEnabled?: boolean;
  normalizeVolume?: boolean;
  volumeLevel?: LoudnessLevel;
  audioOffloadEnabled?: boolean;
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

export type CatalogProvider = 'youtube' | 'saavn';

export interface CatalogArtist {
  id: string;
  provider: CatalogProvider;
  browseId: string;
  name: string;
  subtitle?: string;
  artworkUrl: string;
}

export interface CatalogAlbum {
  id: string;
  provider: CatalogProvider;
  browseId: string;
  title: string;
  artist: string;
  year?: string;
  trackCount?: number;
  artworkUrl: string;
  subtitle?: string;
}

export interface CatalogPlaylist {
  id: string;
  provider: CatalogProvider;
  browseId: string;
  title: string;
  author?: string;
  trackCount?: number;
  artworkUrl: string;
  subtitle?: string;
}

export type TopResultItem =
  | { kind: 'song'; track: Track; subtitle: string }
  | { kind: 'video'; track: Track; subtitle: string }
  | { kind: 'artist'; artist: CatalogArtist; subtitle: string }
  | { kind: 'album'; album: CatalogAlbum; subtitle: string }
  | { kind: 'playlist'; playlist: CatalogPlaylist; subtitle: string };

export interface CatalogSearchResult {
  topResult: TopResultItem | null;
  songs: Track[];
  videos: Track[];
  artists: CatalogArtist[];
  albums: CatalogAlbum[];
  playlists: CatalogPlaylist[];
  chipParams: Partial<Record<Exclude<SearchCategory, 'all'>, string>>;
}

export interface CollectionDetail {
  id: string;
  provider: CatalogProvider;
  kind: 'album' | 'playlist';
  title: string;
  subtitle: string;
  artworkUrl: string;
  year?: string;
  trackCount: number;
  tracks: Track[];
  rawCount?: number;
  duplicateCount?: number;
  unavailableCount?: number;
}

export interface ArtistDetail {
  id: string;
  provider: CatalogProvider;
  name: string;
  subtitle?: string;
  artworkUrl: string;
  topSongs: Track[];
  /** Full Top Songs playlist browseId (`VL...` / `VLOLAK5uy_...`) from YouTube Music shelf bottomEndpoint. */
  topSongsBrowseId?: string;
  albums: CatalogAlbum[];
  /** Channel-created playlists ("Playlists by {Artist}"). */
  artistPlaylists?: CatalogPlaylist[];
  /** Official playlists featuring the artist ("Featured on"). */
  featuredPlaylists?: CatalogPlaylist[];
}

