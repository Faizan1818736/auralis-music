import type { Track } from '../types/music';
import type { DeviceAudioItem } from '../services/nativePlugins';

/**
 * Convert a native MediaStore or external ACTION_VIEW audio item into a Track.
 * Keeps streamUrl as raw content:// or file:// URI so Media3 ExoPlayer plays it natively
 * with background service, lock-screen controls, EQ, and live SpectrumWaveLayer waves.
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
    artworkUrl: item.albumArtUri || '',
    streamUrl: item.uri,
    qualityLabel: 'Local',
    sourceDetail: folder || 'Phone',
  };
}
