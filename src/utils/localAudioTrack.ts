import { Capacitor } from '@capacitor/core';
import type { Track } from '../types/music';
import { LocalAudio, type DeviceAudioItem } from '../services/nativePlugins';
import {
  normalizeMediaText,
  primaryArtistToken,
  registerLocalAlbumArtCollisions,
  toWebViewImageSrc,
} from '../services/localArtwork';

let cachedDeviceTracks: Track[] = [];

/**
 * Convert a native MediaStore or external ACTION_VIEW audio item into a Track.
 * Keeps streamUrl as raw content:// or file:// URI so Media3 ExoPlayer plays it natively
 * with background service, lock-screen controls, EQ, and live SpectrumWaveLayer waves.
 * Converts albumArtUri via Capacitor.convertFileSrc() for WebView <img> compatibility.
 */
export function deviceAudioToTrack(item: DeviceAudioItem): Track {
  const folder = (item.folder || '').trim();
  return {
    id: item.id,
    source: 'local',
    title: item.title || 'Untitled Audio',
    artist: item.artist || 'Local Audio',
    album: item.album || '',
    durationSec: Number.isFinite(item.duration) && item.duration > 0 ? Math.round(item.duration) : 0,
    artworkUrl: toWebViewImageSrc(item.albumArtUri),
    streamUrl: item.uri,
    qualityLabel: 'Local',
    sourceDetail: folder || 'Phone',
  };
}

export function setScannedDeviceTracks(tracks: Track[]): void {
  cachedDeviceTracks = tracks;
  registerLocalAlbumArtCollisions(tracks);
}

export function getScannedDeviceTracks(): Track[] {
  return cachedDeviceTracks;
}

/**
 * Finds a matching local/device offline track for a streaming track by normalized title
 * (and artist overlap when both have valid non-generic artists).
 * Used when offline so tapping a Speed Dial/Home track with a local copy plays immediately.
 */
export async function findMatchingLocalOfflineTrack(target: Track): Promise<Track | null> {
  const targetTitle = normalizeMediaText(target.title);
  if (!targetTitle || targetTitle.length < 3) return null;
  const targetArtist = primaryArtistToken(target.artist);

  // Lazy silent scan on native Android if user already granted audio permission
  if (cachedDeviceTracks.length === 0 && Capacitor.isNativePlatform()) {
    try {
      const perm = await LocalAudio.checkPermission();
      if (perm.granted) {
        const res = await LocalAudio.scanLocalAudio({ minDurationSec: 15 });
        if (res.permissionGranted && Array.isArray(res.tracks)) {
          setScannedDeviceTracks(res.tracks.map(deviceAudioToTrack));
        }
      }
    } catch {
      // ignore scan error during offline fallback check
    }
  }

  let titleOnlyFallback: Track | null = null;
  for (const cand of cachedDeviceTracks) {
    const candTitle = normalizeMediaText(cand.title);
    if (!candTitle || candTitle !== targetTitle) continue;
    const candArtist = primaryArtistToken(cand.artist);
    if (targetArtist && candArtist) {
      if (
        candArtist === targetArtist ||
        candArtist.includes(targetArtist) ||
        targetArtist.includes(candArtist)
      ) {
        return cand;
      }
    } else if (!titleOnlyFallback && targetTitle.length >= 4) {
      titleOnlyFallback = cand;
    }
  }

  return titleOnlyFallback;
}
