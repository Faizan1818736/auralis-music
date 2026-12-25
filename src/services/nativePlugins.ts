import { Capacitor, registerPlugin } from '@capacitor/core';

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

export const DisplayRefresh = registerPlugin<DisplayRefreshPluginInterface>('DisplayRefresh');
export const LocalDownload = registerPlugin<LocalDownloadPluginInterface>('LocalDownload');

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
