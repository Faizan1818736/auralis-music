import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface DisplayRefreshInfo {
  currentHz: number;
  preferredHz: number;
  supportedRates: number[];
}

export interface DisplayRefreshPluginInterface {
  getSupportedRefreshRates(): Promise<DisplayRefreshInfo>;
  setRefreshRate(options: { hz: number }): Promise<{ hz: number; applied: boolean }>;
}

export interface LocalSaveResult {
  saved: boolean;
  fileName: string;
  path: string;
  bytesWritten: number;
}

export interface LocalDownloadPluginInterface {
  saveUrlToMusic(options: {
    url: string;
    fileName: string;
    title: string;
    artist: string;
    mimeType: string;
  }): Promise<LocalSaveResult>;
  saveBase64ToMusic(options: {
    base64Data: string;
    fileName: string;
    title: string;
    artist: string;
    mimeType: string;
  }): Promise<LocalSaveResult>;
}

export interface NativeAudioStateEvent {
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  playbackState?: number;
  hasMedia?: boolean;
  url?: string;
  pausedAtEndOfMediaItem?: boolean;
}

export interface NativeAudioTimeEvent {
  currentTime: number;
  duration: number;
}

export interface NativeAudioErrorEvent {
  code: number;
  errorCodeName?: string;
  httpStatus?: number;
  message: string;
  autoSkipped?: boolean;
}

export interface NativeQueueTrackInput {
  id: string;
  url: string;
  title?: string;
  artist?: string;
  artwork?: string;
  duration?: number;
  loudnessDb?: number;
  source?: 'youtube' | 'jiosaavn' | 'local';
  userAgent?: string;
  headers?: Record<string, string>;
}

export interface NativeMediaItemTransitionEvent {
  trackId: string;
  title?: string;
  artist?: string;
  duration: number;
  position: number;
  isPlaying: boolean;
  reason?: number;
}

export interface NativeTrackErrorSkippedEvent {
  trackId: string;
  nextTrackId?: string;
  message: string;
  httpStatus?: number;
}

export interface NativePlaybackStateResult {
  trackId: string;
  title?: string;
  artist?: string;
  artwork?: string;
  isPlaying: boolean;
  isBuffering: boolean;
  position: number;
  duration: number;
  currentIndex: number;
  queuedTrackIds: string[];
  completedTrackIds?: string[];
  pausedAtEndOfMediaItem?: boolean;
  audioOffloadActive?: boolean;
  audioOffloadEnabled?: boolean;
  pcmEncoding?: number;
  sampleRateHz?: number;
  appliedLoudnessDb?: number;
  loudnessNormEnabled?: boolean;
  loudnessNormLevel?: 'quiet' | 'normal' | 'loud';
  audioSessionId?: number;
}

export interface AudioVisualizerFrameEvent {
  bass: number;
  mid: number;
  energy: number;
  beat: number;
  calmness: number;
  timestampMs?: number;
}

export interface EqualizerBand {
  index: number;
  centerHz: number;
  label: string;
  levelMb: number;
}

export interface EqualizerState {
  supported: boolean;
  enabled: boolean;
  bassBoost: number;
  preset: string;
  minLevelMb: number;
  maxLevelMb: number;
  bands: EqualizerBand[];
  presets: string[];
}

export interface NativeAudioPluginInterface {
  load(options: {
    url: string;
    id?: string;
    title?: string;
    artist?: string;
    artwork?: string;
    duration?: number;
    loudnessDb?: number;
    source?: 'youtube' | 'jiosaavn' | 'local';
    userAgent?: string;
    headers?: Record<string, string>;
    autoPlay?: boolean;
    startPositionSec?: number;
  }): Promise<{ loaded: boolean }>;
  setUpcomingQueue(options: {
    tracks: NativeQueueTrackInput[];
  }): Promise<{ queuedCount: number; queuedTrackIds: string[] }>;
  getPlaybackState(options?: { clearCompleted?: boolean }): Promise<NativePlaybackStateResult>;
  updateMetadata(options: {
    id?: string;
    title?: string;
    artist?: string;
    artwork?: string;
    duration?: number;
  }): Promise<{ updated: boolean }>;
  setLoudnessNormalization(options: {
    enabled: boolean;
    level: 'quiet' | 'normal' | 'loud';
  }): Promise<{ enabled: boolean; level: 'quiet' | 'normal' | 'loud'; appliedLoudnessDb: number }>;
  setAudioOffloadEnabled(options: {
    enabled: boolean;
  }): Promise<{ enabled: boolean; active: boolean }>;
  setAppForeground(options: {
    isForeground: boolean;
  }): Promise<{ isForeground: boolean; audioOffloadActive: boolean }>;
  setFadeVolume(options: { factor: number }): Promise<{ factor: number }>;
  setPauseAtEndOfMediaItems(options: {
    enabled: boolean;
  }): Promise<{ enabled: boolean }>;
  skipNext(): Promise<{ skipped: boolean; trackId?: string }>;
  skipPrevious(): Promise<{ skipped: boolean; trackId?: string }>;
  play(): Promise<{ isPlaying: boolean }>;
  pause(): Promise<{ isPlaying: boolean }>;
  stop(): Promise<{ stopped: boolean }>;
  seek(options: { positionSec: number }): Promise<{ currentTime: number }>;
  setVolume(options: { volume: number }): Promise<{ volume: number }>;
  setRepeatMode(options: { mode: 'off' | 'all' | 'one' }): Promise<{ mode: string }>;
  setVisualizerActive(options: { active: boolean }): Promise<{ active: boolean }>;
  getState(): Promise<NativeAudioStateEvent>;
  getEqualizerState(): Promise<EqualizerState>;
  setEqualizerEnabled(options: { enabled: boolean }): Promise<EqualizerState>;
  setBandLevel(options: { band: number; levelMb: number }): Promise<EqualizerState>;
  setBassBoost(options: { strength: number }): Promise<EqualizerState>;
  applyPreset(options: { name: string }): Promise<EqualizerState>;
  addListener(
    eventName: 'stateChange',
    listenerFunc: (data: NativeAudioStateEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'timeUpdate',
    listenerFunc: (data: NativeAudioTimeEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'mediaItemTransition',
    listenerFunc: (data: NativeMediaItemTransitionEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'trackErrorSkipped',
    listenerFunc: (data: NativeTrackErrorSkippedEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'ended',
    listenerFunc: (data: Record<string, never>) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'error',
    listenerFunc: (data: NativeAudioErrorEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioVisualizerFrame',
    listenerFunc: (data: AudioVisualizerFrameEvent) => void,
  ): Promise<PluginListenerHandle>;
}

export interface YouTubeCipherStatus {
  initialized: boolean;
  configCount: number;
  configEpoch: number;
  configSource: string;
  poTokenReady: boolean;
  playerHash?: string;
  cachedSts?: number;
  lastError?: string;
}

export interface PoTokenResponse {
  ok: boolean;
  playerRequestPoToken?: string;
  streamingDataPoToken?: string;
  videoId?: string;
  error?: string;
}

export interface DeobfuscateStreamResponse {
  ok: boolean;
  url?: string;
  ciphered?: boolean;
  nTransformed?: boolean;
  sts?: number;
  playerHash?: string;
  error?: string;
}

export interface StreamRejectedResponse {
  configChanged: boolean;
  configEpoch?: number;
  configCount?: number;
  configSource?: string;
  error?: string;
}

export interface YouTubeCipherPluginInterface {
  getStatus(): Promise<YouTubeCipherStatus>;
  getSignatureTimestamp(): Promise<{ ok: boolean; sts?: number; playerHash?: string }>;
  getPoToken(options: {
    visitorData: string;
    videoId?: string;
    forceRefresh?: boolean;
  }): Promise<PoTokenResponse>;
  deobfuscateStream(options: {
    url?: string;
    signatureCipher?: string;
    videoId: string;
  }): Promise<DeobfuscateStreamResponse>;
  onStreamRejected(): Promise<StreamRejectedResponse>;
}

export interface VoiceInputPartialEvent {
  text: string;
}

export interface VoiceInputResultEvent {
  text: string;
}

export interface VoiceInputErrorEvent {
  code: number;
  message: string;
  permanentlyDenied?: boolean;
}

export interface VoiceInputPluginInterface {
  checkPermission(): Promise<{
    granted: boolean;
    permanentlyDenied: boolean;
    available: boolean;
  }>;
  startListening(options?: { locale?: string }): Promise<{
    started: boolean;
    mode?: string;
    permanentlyDenied?: boolean;
    message?: string;
  }>;
  stopListening(options?: { cancel?: boolean }): Promise<{ stopped: boolean }>;
  openAppSettings(): Promise<{ opened: boolean }>;
  addListener(
    eventName: 'voicePartial',
    listenerFunc: (data: VoiceInputPartialEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'voiceResult',
    listenerFunc: (data: VoiceInputResultEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'voiceError',
    listenerFunc: (data: VoiceInputErrorEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'voiceEnd',
    listenerFunc: (data: Record<string, never>) => void,
  ): Promise<PluginListenerHandle>;
}

export interface DeviceAudioItem {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  uri: string;
  albumArtUri: string;
  folder: string;
  sizeBytes: number;
  dateAdded: number;
}

export interface LocalAudioPluginInterface {
  checkPermission(): Promise<{ granted: boolean }>;
  openAppSettings(): Promise<{ opened: boolean }>;
  scanLocalAudio(options?: { minDurationSec?: number }): Promise<{
    permissionGranted: boolean;
    tracks: DeviceAudioItem[];
    count: number;
  }>;
  consumePendingExternalAudio(): Promise<{ track: DeviceAudioItem | null }>;
  addListener(
    eventName: 'localAudioOpened',
    listenerFunc: (data: DeviceAudioItem) => void,
  ): Promise<PluginListenerHandle>;
}

export interface YouTubeAuthLoginResult {
  cancelled?: boolean;
  cookie?: string;
  visitorData?: string;
  dataSyncId?: string;
  accountName?: string;
}

export interface YouTubeAuthInnerTubeResult {
  status: number;
  data: string;
}

export interface YouTubeAuthPluginInterface {
  login(): Promise<YouTubeAuthLoginResult>;
  logout(): Promise<{ cleared: boolean }>;
  innerTubePost(options: {
    url: string;
    body: Record<string, unknown>;
    headers: Record<string, string>;
    timeoutMs?: number;
  }): Promise<YouTubeAuthInnerTubeResult>;
  innerTubeGet(options: {
    url: string;
    headers: Record<string, string>;
    timeoutMs?: number;
  }): Promise<YouTubeAuthInnerTubeResult>;
}

export const DisplayRefresh = registerPlugin<DisplayRefreshPluginInterface>('DisplayRefresh');
export const LocalDownload = registerPlugin<LocalDownloadPluginInterface>('LocalDownload');
export const NativeAudio = registerPlugin<NativeAudioPluginInterface>('NativeAudio');
export const YouTubeCipher = registerPlugin<YouTubeCipherPluginInterface>('YouTubeCipher');
export const VoiceInput = registerPlugin<VoiceInputPluginInterface>('VoiceInput');
export const LocalAudio = registerPlugin<LocalAudioPluginInterface>('LocalAudio');
export const YouTubeAuth = registerPlugin<YouTubeAuthPluginInterface>('YouTubeAuth');

export function isPluginAvailable(name: string): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable(name);
}

export async function queryDeviceRefreshRates(): Promise<DisplayRefreshInfo | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    return await DisplayRefresh.getSupportedRefreshRates();
  } catch {
    return null;
  }
}

export async function applyDeviceRefreshRate(hz: number): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const res = await DisplayRefresh.setRefreshRate({ hz });
    return Boolean(res.applied);
  } catch {
    return false;
  }
}
