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
}

export interface NativeAudioPluginInterface {
  load(options: {
    url: string;
    userAgent?: string;
    headers?: Record<string, string>;
    autoPlay?: boolean;
    startPositionSec?: number;
  }): Promise<{ loaded: boolean }>;
  play(): Promise<{ isPlaying: boolean }>;
  pause(): Promise<{ isPlaying: boolean }>;
  stop(): Promise<{ stopped: boolean }>;
  seek(options: { positionSec: number }): Promise<{ currentTime: number }>;
  setVolume(options: { volume: number }): Promise<{ volume: number }>;
  getState(): Promise<NativeAudioStateEvent>;
  addListener(
    eventName: 'stateChange',
    listenerFunc: (data: NativeAudioStateEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'timeUpdate',
    listenerFunc: (data: NativeAudioTimeEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'ended',
    listenerFunc: (data: Record<string, never>) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'error',
    listenerFunc: (data: NativeAudioErrorEvent) => void,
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

export const DisplayRefresh = registerPlugin<DisplayRefreshPluginInterface>('DisplayRefresh');
export const LocalDownload = registerPlugin<LocalDownloadPluginInterface>('LocalDownload');
export const NativeAudio = registerPlugin<NativeAudioPluginInterface>('NativeAudio');
export const YouTubeCipher = registerPlugin<YouTubeCipherPluginInterface>('YouTubeCipher');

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
