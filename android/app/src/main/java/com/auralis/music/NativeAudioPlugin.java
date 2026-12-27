package com.auralis.music;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.audiofx.BassBoost;
import android.media.audiofx.Equalizer;
import android.media.audiofx.LoudnessEnhancer;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.LruCache;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.Timeline;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.audio.TeeAudioProcessor;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.source.MediaSource;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;

@OptIn(markerClass = UnstableApi.class)
@CapacitorPlugin(name = "NativeAudio")
public class NativeAudioPlugin extends Plugin {

    private static final long PROGRESS_INTERVAL_MS = 250L;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 20000;
    private static final int MAX_COMPLETED_BUFFER = 50;
    private static final String EQ_PREFS_NAME = "auralis_eq_prefs";
    private static final String AUDIO_PREFS_NAME = "auralis_audio_prefs";
    private static final double JIOSAAVN_DEFAULT_LOUDNESS_DB = 2.0;

    private static final String[] PRESET_NAMES = new String[] {
        "Flat",
        "Bass Boost",
        "Vocal",
        "Rock",
        "Pop",
        "Electronic",
        "Car Audio",
    };

    private static final class TrackMeta {
        final String id;
        final String title;
        final String artist;
        final String artworkUrl;
        final long durationMs;
        @Nullable final Double loudnessDb;
        final String source;

        TrackMeta(
            String id,
            String title,
            String artist,
            String artworkUrl,
            long durationMs,
            @Nullable Double loudnessDb,
            String source
        ) {
            this.id = id != null ? id : "";
            this.title = title != null ? title : "";
            this.artist = artist != null ? artist : "";
            this.artworkUrl = artworkUrl != null ? artworkUrl : "";
            this.durationMs = Math.max(0L, durationMs);
            this.loudnessDb = (loudnessDb != null && Double.isFinite(loudnessDb)) ? loudnessDb : null;
            this.source = (source != null && !source.trim().isEmpty()) ? source.trim().toLowerCase() : "youtube";
        }
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService artworkExecutor = Executors.newSingleThreadExecutor();
    private final AtomicLong artworkRequestSeq = new AtomicLong(0L);
    private final LruCache<String, Bitmap> artworkCache = new LruCache<>(12);
    private final ConcurrentHashMap<String, TrackMeta> trackMetadataById = new ConcurrentHashMap<>();
    private final Deque<String> completedTrackIds = new ArrayDeque<>();
    private final Object completedLock = new Object();

    private ExoPlayer player;
    private String currentUrl = "";
    private String currentTrackId = "";
    private String currentTitle = "";
    private String currentArtist = "";
    private String currentArtworkUrl = "";
    private long currentDurationMs = 0L;
    @Nullable private Double currentLoudnessDb = null;
    private String currentSource = "youtube";
    @Nullable private Bitmap currentArtworkBitmap = null;
    private String lastFetchedArtworkUrl = "";

    // Explicit 3-layer volume composition: effective = userVolume * normalizationVolumeFactor * fadeVolumeFactor
    private float userVolume = 1.0f;
    private float normalizationVolumeFactor = 1.0f;
    private float fadeVolumeFactor = 1.0f;

    private int currentRepeatMode = Player.REPEAT_MODE_OFF;
    private boolean isTickerRunning = false;
    private int consecutiveQueueErrors = 0;
    private boolean pauseAtEndOfMediaItems = false;
    private boolean lastPausedAtEndOfMediaItem = false;
    private float playbackSpeed = 1.0f;

    // Non-blocking read-only Media3 audio tap for reactive beat/mood lighting (default OFF)
    private AuralisAudioAnalyzerSink analyzerSink;
    private volatile boolean jsVisualizerRequested = false;
    private volatile boolean appInForeground = true;

    // Android built-in Equalizer, BassBoost & LoudnessEnhancer attached dynamically to ExoPlayer's audioSessionId
    private Equalizer equalizer;
    private BassBoost bassBoost;
    private LoudnessEnhancer loudnessEnhancer;
    private int attachedAudioSessionId = C.AUDIO_SESSION_ID_UNSET;
    private boolean eqEnabled = false;
    private int bassBoostStrength = 0;
    private String eqPreset = "Flat";
    private short[] savedBandLevels = new short[0];

    // Spotify-style Loudness Normalization
    private boolean loudnessNormEnabled = true;
    private String loudnessNormLevel = "normal"; // "quiet" | "normal" | "loud"
    private int currentLoudnessGainMb = 0;
    private double appliedLoudnessDb = 0.0;

    // Smart Screen-Off Audio Offload (API 29+)
    private boolean audioOffloadEnabled = true;
    private boolean audioOffloadActive = false;

    private final Runnable progressTicker = new Runnable() {
        @Override
        public void run() {
            if (player != null && player.isPlaying()) {
                emitTimeUpdate();
                mainHandler.postDelayed(this, PROGRESS_INTERVAL_MS);
            } else {
                isTickerRunning = false;
            }
        }
    };

    private final AuralisPlaybackService.PlaybackActionCallback serviceActionCallback =
        new AuralisPlaybackService.PlaybackActionCallback() {
            @Override
            public void onPlay() {
                runOnUi(() -> performPlay());
            }

            @Override
            public void onPause() {
                runOnUi(() -> performPause());
            }

            @Override
            public void onNext() {
                runOnUi(() -> performSkipNext());
            }

            @Override
            public void onPrevious() {
                runOnUi(() -> performSkipPrevious());
            }

            @Override
            public void onSeekTo(long positionMs) {
                runOnUi(() -> {
                    if (player != null) {
                        long target = Math.max(0L, positionMs);
                        long dur = player.getDuration();
                        if (dur != C.TIME_UNSET && dur > 0L && target > dur) {
                            target = dur;
                        }
                        player.seekTo(target);
                        pushNotificationImmediate();
                        emitTimeUpdate();
                    }
                });
            }

            @Override
            public void onStop() {
                runOnUi(() -> performStop());
            }

            @Override
            public boolean isActivelyPlaying() {
                return player != null && (player.isPlaying() || player.getPlayWhenReady());
            }
        };

    @Override
    public void load() {
        super.load();
        loadSavedEqPrefs();
        loadSavedAudioPrefs();
        AuralisPlaybackService.setActionCallback(serviceActionCallback);
    }

    private void loadSavedEqPrefs() {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(EQ_PREFS_NAME, Context.MODE_PRIVATE);
            eqEnabled = prefs.getBoolean("enabled", false);
            bassBoostStrength = Math.max(0, Math.min(1000, prefs.getInt("bassBoost", 0)));
            eqPreset = prefs.getString("preset", "Flat");
            String csv = prefs.getString("bandLevels", "");
            if (csv != null && !csv.isEmpty()) {
                String[] parts = csv.split(",");
                short[] levels = new short[parts.length];
                for (int i = 0; i < parts.length; i++) {
                    try {
                        levels[i] = Short.parseShort(parts[i].trim());
                    } catch (NumberFormatException ignored) {
                        levels[i] = 0;
                    }
                }
                savedBandLevels = levels;
            }
        } catch (Exception ignored) {
        }
    }

    private void persistEqPrefs() {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(EQ_PREFS_NAME, Context.MODE_PRIVATE);
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < savedBandLevels.length; i++) {
                if (i > 0) sb.append(',');
                sb.append(savedBandLevels[i]);
            }
            prefs.edit()
                .putBoolean("enabled", eqEnabled)
                .putInt("bassBoost", bassBoostStrength)
                .putString("preset", eqPreset)
                .putString("bandLevels", sb.toString())
                .apply();
        } catch (Exception ignored) {
        }
    }

    private void loadSavedAudioPrefs() {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(AUDIO_PREFS_NAME, Context.MODE_PRIVATE);
            loudnessNormEnabled = prefs.getBoolean("loudnessNormEnabled", true);
            String lvl = prefs.getString("loudnessNormLevel", "normal");
            loudnessNormLevel = normalizeLevelName(lvl);
            audioOffloadEnabled = prefs.getBoolean("audioOffloadEnabled", true);
        } catch (Exception ignored) {
        }
    }

    private void persistAudioPrefs() {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(AUDIO_PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                .putBoolean("loudnessNormEnabled", loudnessNormEnabled)
                .putString("loudnessNormLevel", loudnessNormLevel)
                .putBoolean("audioOffloadEnabled", audioOffloadEnabled)
                .apply();
        } catch (Exception ignored) {
        }
    }

    private String normalizeLevelName(@Nullable String raw) {
        if ("quiet".equalsIgnoreCase(raw)) return "quiet";
        if ("loud".equalsIgnoreCase(raw)) return "loud";
        return "normal";
    }

    private double getTargetOffsetDb() {
        if ("quiet".equals(loudnessNormLevel)) return -3.0;
        if ("loud".equals(loudnessNormLevel)) return 3.0;
        return 0.0;
    }

    private void applyEffectiveVolume() {
        float effective = userVolume * normalizationVolumeFactor * fadeVolumeFactor;
        if (!Float.isFinite(effective)) effective = 1.0f;
        effective = Math.max(0.0f, Math.min(1.0f, effective));
        if (player != null) {
            player.setVolume(effective);
        }
    }

    private void applyLoudnessNormalizationForCurrentTrack() {
        if (!loudnessNormEnabled) {
            normalizationVolumeFactor = 1.0f;
            currentLoudnessGainMb = 0;
            appliedLoudnessDb = 0.0;
            applyLoudnessEnhancerHardware(0, false);
            applyEffectiveVolume();
            return;
        }

        double effectiveTrackDb;
        if (currentLoudnessDb != null && Double.isFinite(currentLoudnessDb)) {
            effectiveTrackDb = currentLoudnessDb;
        } else if ("jiosaavn".equals(currentSource) || "saavn".equals(currentSource)) {
            effectiveTrackDb = JIOSAAVN_DEFAULT_LOUDNESS_DB;
        } else {
            effectiveTrackDb = 0.0;
        }

        double targetDb = getTargetOffsetDb();
        double deltaDb = Math.max(-10.0, Math.min(6.0, targetDb - effectiveTrackDb));
        appliedLoudnessDb = Math.round(deltaDb * 10.0) / 10.0;

        if (deltaDb <= 0.0) {
            normalizationVolumeFactor = (float) Math.max(0.32, Math.min(1.0, Math.pow(10.0, deltaDb / 20.0)));
            currentLoudnessGainMb = 0;
            applyLoudnessEnhancerHardware(0, false);
        } else {
            normalizationVolumeFactor = 1.0f;
            currentLoudnessGainMb = Math.max(0, Math.min(600, (int) Math.round(deltaDb * 100.0)));
            applyLoudnessEnhancerHardware(currentLoudnessGainMb, currentLoudnessGainMb > 0);
        }
        applyEffectiveVolume();
    }

    private void applyLoudnessEnhancerHardware(int gainMb, boolean enabled) {
        if (loudnessEnhancer == null) return;
        try {
            loudnessEnhancer.setTargetGain(Math.max(0, Math.min(600, gainMb)));
            loudnessEnhancer.setEnabled(enabled && gainMb > 0);
        } catch (Exception ignored) {
        }
    }

    private boolean isAudioOffloadEligible() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false;
        if (!audioOffloadEnabled) return false;
        if (appInForeground || jsVisualizerRequested) return false;
        if (eqEnabled || bassBoostStrength > 0) return false;
        if (Math.abs(playbackSpeed - 1.0f) >= 0.01f) return false;
        if (currentLoudnessGainMb > 0) return false;
        return true;
    }

    private void applyAudioOffloadPreference(boolean allowWhilePlaying) {
        if (player == null) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            audioOffloadActive = false;
            return;
        }
        boolean desired = isAudioOffloadEligible();
        boolean wasOffloadActive = audioOffloadActive;
        if (desired == wasOffloadActive) return;

        // Zero mid-song stutter rule: only enable offload on track change / paused / idle,
        // EXCEPT when turning offload OFF so visualizer/EQ/boost resume immediately!
        if (desired && !allowWhilePlaying && player.isPlaying()) {
            return;
        }

        try {
            TrackSelectionParameters.AudioOffloadPreferences offloadPrefs =
                new TrackSelectionParameters.AudioOffloadPreferences.Builder()
                    .setAudioOffloadMode(
                        desired
                            ? TrackSelectionParameters.AudioOffloadPreferences.AUDIO_OFFLOAD_MODE_ENABLED
                            : TrackSelectionParameters.AudioOffloadPreferences.AUDIO_OFFLOAD_MODE_DISABLED
                    )
                    .setIsGaplessSupportRequired(true)
                    .setIsSpeedChangeSupportRequired(false)
                    .build();

            TrackSelectionParameters params = player.getTrackSelectionParameters()
                .buildUpon()
                .setAudioOffloadPreferences(offloadPrefs)
                .build();
            player.setTrackSelectionParameters(params);
            audioOffloadActive = desired;

            // Force Media3 out of an active hardware-offloaded AudioTrack back into TeeAudioProcessor
            if (!desired && wasOffloadActive && player.isPlaying()) {
                long posMs = Math.max(0L, player.getCurrentPosition());
                player.seekTo(posMs);
            }
        } catch (Exception ignored) {
            audioOffloadActive = false;
        }
    }

    private void releaseAudioEffects() {
        if (equalizer != null) {
            try {
                equalizer.release();
            } catch (Exception ignored) {
            }
            equalizer = null;
        }
        if (bassBoost != null) {
            try {
                bassBoost.release();
            } catch (Exception ignored) {
            }
            bassBoost = null;
        }
        if (loudnessEnhancer != null) {
            try {
                loudnessEnhancer.release();
            } catch (Exception ignored) {
            }
            loudnessEnhancer = null;
        }
        attachedAudioSessionId = C.AUDIO_SESSION_ID_UNSET;
    }

    private void attachAudioEffectsIfNeeded(int sessionId) {
        if (sessionId == C.AUDIO_SESSION_ID_UNSET || sessionId <= 0) {
            return;
        }
        if (sessionId == attachedAudioSessionId && equalizer != null && loudnessEnhancer != null) {
            return;
        }
        releaseAudioEffects();
        attachedAudioSessionId = sessionId;

        try {
            equalizer = new Equalizer(0, sessionId);
            short numBands = equalizer.getNumberOfBands();
            if (savedBandLevels.length != numBands) {
                savedBandLevels = getPresetLevelsForBands(eqPreset, equalizer);
            }
            for (short b = 0; b < numBands; b++) {
                short clamped = clampBandLevel(equalizer, savedBandLevels[b]);
                savedBandLevels[b] = clamped;
                equalizer.setBandLevel(b, clamped);
            }
            equalizer.setEnabled(eqEnabled);
        } catch (Exception ignored) {
            equalizer = null;
        }

        try {
            bassBoost = new BassBoost(0, sessionId);
            if (bassBoost.getStrengthSupported()) {
                bassBoost.setStrength((short) Math.max(0, Math.min(1000, bassBoostStrength)));
            }
            bassBoost.setEnabled(eqEnabled && bassBoostStrength > 0);
        } catch (Exception ignored) {
            bassBoost = null;
        }

        try {
            loudnessEnhancer = new LoudnessEnhancer(sessionId);
            applyLoudnessEnhancerHardware(currentLoudnessGainMb, loudnessNormEnabled && currentLoudnessGainMb > 0);
        } catch (Exception ignored) {
            loudnessEnhancer = null;
        }
    }

    private short clampBandLevel(Equalizer eq, int levelMb) {
        short[] range = eq.getBandLevelRange();
        int min = range[0];
        int max = range[1];
        return (short) Math.max(min, Math.min(max, levelMb));
    }

    private short[] getPresetLevelsForBands(String presetName, Equalizer eq) {
        short numBands = eq.getNumberOfBands();
        short[] result = new short[numBands];
        int[] curve;
        switch (presetName != null ? presetName : "Flat") {
            case "Bass Boost":
                curve = new int[] { 700, 500, 100, -100, 0 };
                break;
            case "Vocal":
                curve = new int[] { -200, 0, 450, 500, 150 };
                break;
            case "Rock":
                curve = new int[] { 550, 300, -150, 350, 550 };
                break;
            case "Pop":
                curve = new int[] { 200, 450, 300, 100, 350 };
                break;
            case "Electronic":
                curve = new int[] { 650, 350, -100, 400, 600 };
                break;
            case "Car Audio":
                curve = new int[] { 750, 450, -50, 300, 450 };
                break;
            default:
                curve = new int[] { 0, 0, 0, 0, 0 };
                break;
        }

        for (short i = 0; i < numBands; i++) {
            float pos = numBands == 1 ? 0f : (float) i / (float) (numBands - 1);
            float idxF = pos * (curve.length - 1);
            int low = (int) Math.floor(idxF);
            int high = Math.min(curve.length - 1, low + 1);
            float frac = idxF - low;
            int interp = Math.round(curve[low] * (1f - frac) + curve[high] * frac);
            result[i] = clampBandLevel(eq, interp);
        }
        return result;
    }

    private int getSuggestedBassBoostForPreset(String presetName) {
        switch (presetName != null ? presetName : "Flat") {
            case "Bass Boost":
                return 650;
            case "Electronic":
                return 450;
            case "Car Audio":
                return 550;
            case "Rock":
                return 300;
            case "Pop":
                return 200;
            case "Vocal":
                return 0;
            default:
                return 0;
        }
    }

    private String formatBandLabel(int centerFreqHz) {
        if (centerFreqHz >= 1000) {
            float khz = centerFreqHz / 1000f;
            if (Math.abs(khz - Math.round(khz)) < 0.05f) {
                return Math.round(khz) + " kHz";
            }
            return String.format(java.util.Locale.US, "%.1f kHz", khz);
        }
        return centerFreqHz + " Hz";
    }

    private JSObject buildEqualizerStateObject() {
        JSObject obj = new JSObject();
        obj.put("enabled", eqEnabled);
        obj.put("bassBoost", bassBoostStrength);
        obj.put("preset", eqPreset);

        JSArray presetsArr = new JSArray();
        for (String name : PRESET_NAMES) {
            presetsArr.put(name);
        }
        obj.put("presets", presetsArr);

        JSArray bandsArr = new JSArray();
        if (equalizer != null) {
            try {
                short[] range = equalizer.getBandLevelRange();
                short numBands = equalizer.getNumberOfBands();
                obj.put("supported", true);
                obj.put("minLevelMb", (int) range[0]);
                obj.put("maxLevelMb", (int) range[1]);
                for (short b = 0; b < numBands; b++) {
                    JSObject band = new JSObject();
                    int centerHz = equalizer.getCenterFreq(b) / 1000;
                    band.put("index", (int) b);
                    band.put("centerHz", centerHz);
                    band.put("label", formatBandLabel(centerHz));
                    band.put("levelMb", (int) equalizer.getBandLevel(b));
                    bandsArr.put(band);
                }
            } catch (Exception ignored) {
                obj.put("supported", false);
                obj.put("minLevelMb", -1500);
                obj.put("maxLevelMb", 1500);
            }
        } else {
            obj.put("supported", true);
            obj.put("minLevelMb", -1500);
            obj.put("maxLevelMb", 1500);
            int[] defaultFreqs = new int[] { 60, 230, 910, 3600, 14000 };
            for (int i = 0; i < defaultFreqs.length; i++) {
                JSObject band = new JSObject();
                band.put("index", i);
                band.put("centerHz", defaultFreqs[i]);
                band.put("label", formatBandLabel(defaultFreqs[i]));
                int lvl = i < savedBandLevels.length ? savedBandLevels[i] : 0;
                band.put("levelMb", lvl);
                bandsArr.put(band);
            }
        }
        obj.put("bands", bandsArr);
        return obj;
    }

    private void runOnUi(Runnable action) {
        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(action);
        } else {
            mainHandler.post(action);
        }
    }

    private void startTicker() {
        if (!isTickerRunning) {
            isTickerRunning = true;
            mainHandler.removeCallbacks(progressTicker);
            mainHandler.post(progressTicker);
        }
    }

    private void stopTicker() {
        isTickerRunning = false;
        mainHandler.removeCallbacks(progressTicker);
    }

    private double getSafeDurationSec() {
        if (player == null) return 0.0;
        long durMs = player.getDuration();
        if (durMs == C.TIME_UNSET || durMs < 0) return 0.0;
        return durMs / 1000.0;
    }

    private long getSafeDurationMs(@Nullable MediaItem item) {
        if (player != null) {
            long durMs = player.getDuration();
            if (durMs != C.TIME_UNSET && durMs > 0L) {
                return durMs;
            }
        }
        if (currentDurationMs > 0L) {
            return currentDurationMs;
        }
        if (item != null && item.mediaMetadata != null) {
            if (item.mediaMetadata.durationMs != null && item.mediaMetadata.durationMs > 0L) {
                return item.mediaMetadata.durationMs;
            }
            if (item.mediaMetadata.extras != null) {
                double extraDur = item.mediaMetadata.extras.getDouble("durationSec", 0.0);
                if (extraDur > 0.0) return (long) Math.round(extraDur * 1000.0);
            }
        }
        return 0L;
    }

    private double getSafeCurrentTimeSec() {
        if (player == null) return 0.0;
        long posMs = player.getCurrentPosition();
        if (posMs < 0) return 0.0;
        return posMs / 1000.0;
    }

    private long getSafeCurrentTimeMs() {
        if (player == null) return 0L;
        long posMs = player.getCurrentPosition();
        return Math.max(0L, posMs);
    }

    private String extractTrackId(@Nullable MediaItem item) {
        if (item == null) return "";
        if (item.mediaId != null && !item.mediaId.isEmpty()) {
            return item.mediaId;
        }
        if (item.mediaMetadata != null && item.mediaMetadata.extras != null) {
            String extraId = item.mediaMetadata.extras.getString("trackId");
            if (extraId != null && !extraId.isEmpty()) {
                return extraId;
            }
        }
        return "";
    }

    private double extractDurationSec(@Nullable MediaItem item) {
        long ms = getSafeDurationMs(item);
        return ms > 0L ? ms / 1000.0 : 0.0;
    }

    private void recordCompletedTrackId(@Nullable String trackId) {
        if (trackId == null || trackId.trim().isEmpty()) return;
        String clean = trackId.trim();
        synchronized (completedLock) {
            if (completedTrackIds.size() >= MAX_COMPLETED_BUFFER) {
                completedTrackIds.pollFirst();
            }
            completedTrackIds.addLast(clean);
        }
    }

    private JSArray drainCompletedTrackIds(boolean clear) {
        JSArray out = new JSArray();
        synchronized (completedLock) {
            for (String id : completedTrackIds) {
                out.put(id);
            }
            if (clear) {
                completedTrackIds.clear();
            }
        }
        return out;
    }

    private JSArray collectQueuedTrackIds() {
        JSArray ids = new JSArray();
        if (player == null) return ids;
        int count = player.getMediaItemCount();
        for (int i = 0; i < count; i++) {
            String id = extractTrackId(player.getMediaItemAt(i));
            if (!id.isEmpty()) {
                ids.put(id);
            }
        }
        return ids;
    }

    private void pushNotificationImmediate() {
        if (player == null && currentTitle.isEmpty()) return;
        boolean playing = player != null && player.isPlaying();
        boolean buffering = player != null && player.getPlaybackState() == Player.STATE_BUFFERING;
        boolean hasNext = player != null && player.hasNextMediaItem();
        boolean hasPrev = player != null && player.hasPreviousMediaItem();
        long durMs = getSafeDurationMs(player != null ? player.getCurrentMediaItem() : null);
        long posMs = getSafeCurrentTimeMs();

        AuralisPlaybackService.pushNowPlaying(
            getContext(),
            currentTitle,
            currentArtist,
            currentArtworkBitmap,
            durMs,
            posMs,
            playing,
            buffering,
            hasNext,
            hasPrev
        );
    }

    private void fetchArtworkAsync(@NonNull String targetTrackId, @Nullable String artworkUrl) {
        final String cleanUrl = artworkUrl != null ? artworkUrl.trim() : "";
        final long seq = artworkRequestSeq.incrementAndGet();

        if (
            cleanUrl.isEmpty() ||
            (!cleanUrl.startsWith("http") && !cleanUrl.startsWith("content://") && !cleanUrl.startsWith("file://"))
        ) {
            currentArtworkBitmap = null;
            lastFetchedArtworkUrl = "";
            pushNotificationImmediate();
            return;
        }

        if (cleanUrl.equals(lastFetchedArtworkUrl) && currentArtworkBitmap != null && !currentArtworkBitmap.isRecycled()) {
            pushNotificationImmediate();
            return;
        }

        Bitmap cached = artworkCache.get(cleanUrl);
        if (cached != null && !cached.isRecycled()) {
            currentArtworkBitmap = cached;
            lastFetchedArtworkUrl = cleanUrl;
            pushNotificationImmediate();
            return;
        }

        // Clear stale cover art from the previous track immediately while downloading the new one
        currentArtworkBitmap = null;
        lastFetchedArtworkUrl = "";
        pushNotificationImmediate();

        artworkExecutor.execute(() -> {
            Bitmap downloaded = null;
            HttpURLConnection conn = null;
            try {
                Bitmap raw = null;
                if (cleanUrl.startsWith("content://") || cleanUrl.startsWith("file://")) {
                    try (InputStream in = getContext().getContentResolver().openInputStream(Uri.parse(cleanUrl))) {
                        if (in != null) {
                            raw = BitmapFactory.decodeStream(in);
                        }
                    }
                } else {
                    URL url = new URL(cleanUrl);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setConnectTimeout(6000);
                    conn.setReadTimeout(6000);
                    conn.setInstanceFollowRedirects(true);
                    conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Android) AuralisMusic");
                    conn.connect();
                    int code = conn.getResponseCode();
                    if (code >= 200 && code < 300) {
                        try (InputStream in = conn.getInputStream()) {
                            raw = BitmapFactory.decodeStream(in);
                        }
                    }
                }
                if (raw != null) {
                    // Downscale large images to keep notification IPC memory tiny
                    int maxDim = 512;
                    if (raw.getWidth() > maxDim || raw.getHeight() > maxDim) {
                        float scale = Math.min((float) maxDim / raw.getWidth(), (float) maxDim / raw.getHeight());
                        int nw = Math.max(1, Math.round(raw.getWidth() * scale));
                        int nh = Math.max(1, Math.round(raw.getHeight() * scale));
                        downloaded = Bitmap.createScaledBitmap(raw, nw, nh, true);
                        if (downloaded != raw) {
                            raw.recycle();
                        }
                    } else {
                        downloaded = raw;
                    }
                }
            } catch (Exception ignored) {
                downloaded = null;
            } finally {
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                    }
                }
            }

            final Bitmap finalBitmap = downloaded;
            if (finalBitmap != null) {
                artworkCache.put(cleanUrl, finalBitmap);
            }

            runOnUi(() -> {
                // Race guard: never allow a slow download from an older track to overwrite the active song
                if (seq != artworkRequestSeq.get()) return;
                if (!targetTrackId.equals(currentTrackId)) return;
                currentArtworkBitmap = finalBitmap;
                lastFetchedArtworkUrl = finalBitmap != null ? cleanUrl : "";
                pushNotificationImmediate();
            });
        });
    }

    private void syncActiveTrackMetadataFromMediaItem(@Nullable MediaItem mediaItem) {
        if (mediaItem == null) return;
        String id = extractTrackId(mediaItem);
        TrackMeta stored = !id.isEmpty() ? trackMetadataById.get(id) : null;
        MediaMetadata mm = mediaItem.mediaMetadata;

        currentTrackId = id;
        if (mediaItem.localConfiguration != null && mediaItem.localConfiguration.uri != null) {
            currentUrl = mediaItem.localConfiguration.uri.toString();
        }

        if (stored != null) {
            currentTitle = !stored.title.isEmpty()
                ? stored.title
                : (mm != null && mm.title != null ? mm.title.toString() : "");
            currentArtist = !stored.artist.isEmpty()
                ? stored.artist
                : (mm != null && mm.artist != null ? mm.artist.toString() : "");
            currentArtworkUrl = !stored.artworkUrl.isEmpty()
                ? stored.artworkUrl
                : (mm != null && mm.artworkUri != null ? mm.artworkUri.toString() : "");
            currentDurationMs = stored.durationMs;
            currentLoudnessDb = stored.loudnessDb;
            currentSource = stored.source;
        } else {
            currentTitle = (mm != null && mm.title != null) ? mm.title.toString() : "";
            currentArtist = (mm != null && mm.artist != null) ? mm.artist.toString() : "";
            currentArtworkUrl = (mm != null && mm.artworkUri != null) ? mm.artworkUri.toString() : "";
            if (mm != null && mm.durationMs != null && mm.durationMs > 0L) {
                currentDurationMs = mm.durationMs;
            } else if (mm != null && mm.extras != null) {
                double extraDur = mm.extras.getDouble("durationSec", 0.0);
                currentDurationMs = extraDur > 0.0 ? (long) Math.round(extraDur * 1000.0) : 0L;
            } else {
                currentDurationMs = 0L;
            }
            if (mm != null && mm.extras != null && mm.extras.containsKey("loudnessDb")) {
                double ld = mm.extras.getDouble("loudnessDb", Double.NaN);
                currentLoudnessDb = Double.isFinite(ld) ? ld : null;
            } else {
                currentLoudnessDb = null;
            }
            if (mm != null && mm.extras != null) {
                String s = mm.extras.getString("source");
                currentSource = (s != null && !s.isEmpty()) ? s.toLowerCase() : "youtube";
            } else {
                currentSource = "youtube";
            }
        }
    }

    private Map<String, String> parseHeadersObject(@Nullable JSObject headersObj) {
        Map<String, String> requestHeaders = new HashMap<>();
        if (headersObj != null) {
            Iterator<String> keys = headersObj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = headersObj.getString(k, null);
                if (k != null && !k.trim().isEmpty() && v != null && !v.trim().isEmpty()) {
                    requestHeaders.put(k.trim(), v.trim());
                }
            }
        }
        return requestHeaders;
    }

    private MediaSource buildMediaSource(
        @Nullable String id,
        @NonNull String url,
        @Nullable String title,
        @Nullable String artist,
        @Nullable String artwork,
        double durationSec,
        @Nullable Double loudnessDb,
        @Nullable String source,
        @Nullable String userAgent,
        @Nullable Map<String, String> requestHeaders
    ) {
        String cleanId = (id != null && !id.trim().isEmpty()) ? id.trim() : url;
        long durationMs = (durationSec > 0.0 && Double.isFinite(durationSec))
            ? (long) Math.round(durationSec * 1000.0)
            : 0L;
        String safeSource = (source != null && !source.trim().isEmpty())
            ? source.trim().toLowerCase()
            : "youtube";

        // Store full metadata in thread-safe map for instant lockscreen & widget sync
        trackMetadataById.put(
            cleanId,
            new TrackMeta(cleanId, title, artist, artwork, durationMs, loudnessDb, safeSource)
        );

        Bundle extras = new Bundle();
        extras.putString("trackId", cleanId);
        extras.putString("source", safeSource);
        if (durationSec > 0.0 && Double.isFinite(durationSec)) {
            extras.putDouble("durationSec", durationSec);
        }
        if (loudnessDb != null && Double.isFinite(loudnessDb)) {
            extras.putDouble("loudnessDb", loudnessDb);
        }

        MediaMetadata.Builder metaBuilder = new MediaMetadata.Builder().setExtras(extras);
        if (title != null && !title.trim().isEmpty()) {
            String trimmedTitle = title.trim();
            metaBuilder.setTitle(trimmedTitle);
            metaBuilder.setDisplayTitle(trimmedTitle);
        }
        if (artist != null && !artist.trim().isEmpty()) {
            metaBuilder.setArtist(artist.trim());
        }
        if (artwork != null) {
            String trimmedArt = artwork.trim();
            if (
                trimmedArt.startsWith("http") ||
                trimmedArt.startsWith("content://") ||
                trimmedArt.startsWith("file://")
            ) {
                metaBuilder.setArtworkUri(Uri.parse(trimmedArt));
            }
        }
        if (durationMs > 0L) {
            metaBuilder.setDurationMs(durationMs);
        }

        MediaItem mediaItem = new MediaItem.Builder()
            .setUri(Uri.parse(url))
            .setMediaId(cleanId)
            .setMediaMetadata(metaBuilder.build())
            .build();

        DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(CONNECT_TIMEOUT_MS)
            .setReadTimeoutMs(READ_TIMEOUT_MS);

        if (userAgent != null && !userAgent.trim().isEmpty()) {
            httpFactory.setUserAgent(userAgent.trim());
        }
        if (requestHeaders != null && !requestHeaders.isEmpty()) {
            httpFactory.setDefaultRequestProperties(requestHeaders);
        }

        DefaultDataSource.Factory dataSourceFactory = new DefaultDataSource.Factory(getContext(), httpFactory);
        return new DefaultMediaSourceFactory(dataSourceFactory).createMediaSource(mediaItem);
    }

    private void emitTimeUpdate() {
        JSObject data = new JSObject();
        data.put("currentTime", getSafeCurrentTimeSec());
        data.put("duration", getSafeDurationSec());
        notifyListeners("timeUpdate", data);
    }

    private void emitStateChange() {
        if (player == null) return;
        int state = player.getPlaybackState();
        JSObject data = new JSObject();
        data.put("isPlaying", player.isPlaying());
        data.put("isBuffering", state == Player.STATE_BUFFERING);
        data.put("currentTime", getSafeCurrentTimeSec());
        data.put("duration", getSafeDurationSec());
        data.put("playbackState", state);
        if (lastPausedAtEndOfMediaItem) {
            data.put("pausedAtEndOfMediaItem", true);
        }
        notifyListeners("stateChange", data);
    }

    private void emitMediaItemTransition(@Nullable MediaItem mediaItem, int reason) {
        if (mediaItem == null || player == null) return;
        JSObject data = new JSObject();
        data.put("trackId", currentTrackId);
        data.put("title", currentTitle);
        data.put("artist", currentArtist);
        data.put("duration", extractDurationSec(mediaItem));
        data.put("position", getSafeCurrentTimeSec());
        data.put("isPlaying", player.isPlaying() || player.getPlayWhenReady());
        data.put("reason", reason);
        notifyListeners("mediaItemTransition", data);
    }

    private void updateVisualizerActiveState() {
        if (analyzerSink == null) return;
        boolean shouldRun =
            jsVisualizerRequested &&
            appInForeground &&
            player != null &&
            player.isPlaying() &&
            !audioOffloadActive;
        boolean wasRunning = analyzerSink.getVisualizerActive();
        analyzerSink.setVisualizerActive(shouldRun);
        if (!shouldRun && wasRunning) {
            analyzerSink.resetState();
        }
    }

    private AuralisAudioAnalyzerSink ensureAnalyzerSink() {
        if (analyzerSink == null) {
            analyzerSink = new AuralisAudioAnalyzerSink(payload -> notifyListeners("audioVisualizerFrame", payload));
            analyzerSink.setDispatchRunnable(() -> mainHandler.post(analyzerSink::dispatchPendingFrame));
        }
        return analyzerSink;
    }

    private ExoPlayer ensurePlayer() {
        if (player != null) {
            attachAudioEffectsIfNeeded(player.getAudioSessionId());
            return player;
        }

        AudioAttributes audioAttributes = new AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build();

        final TeeAudioProcessor teeAudioProcessor = new TeeAudioProcessor(ensureAnalyzerSink());
        DefaultRenderersFactory renderersFactory = new DefaultRenderersFactory(getContext()) {
            @Nullable
            @Override
            protected AudioSink buildAudioSink(
                @NonNull Context context,
                boolean enableFloatOutput,
                boolean enableAudioTrackPlaybackParams
            ) {
                return new DefaultAudioSink.Builder(context)
                    .setEnableFloatOutput(enableFloatOutput)
                    .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                    .setAudioProcessors(new AudioProcessor[] { teeAudioProcessor })
                    .build();
            }
        };

        player = new ExoPlayer.Builder(getContext(), renderersFactory)
            .setAudioAttributes(audioAttributes, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build();
        player.setRepeatMode(currentRepeatMode);
        player.setPauseAtEndOfMediaItems(pauseAtEndOfMediaItems);
        applyEffectiveVolume();

        attachAudioEffectsIfNeeded(player.getAudioSessionId());
        updateVisualizerActiveState();

        // Dynamic audioSessionId listener (speaker <-> wired <-> Bluetooth routing changes)
        player.addAnalyticsListener(
            new AnalyticsListener() {
                @Override
                public void onAudioSessionIdChanged(EventTime eventTime, int audioSessionId) {
                    attachAudioEffectsIfNeeded(audioSessionId);
                }
            }
        );

        player.addListener(
            new Player.Listener() {
                @Override
                public void onAudioSessionIdChanged(int audioSessionId) {
                    attachAudioEffectsIfNeeded(audioSessionId);
                }

                @Override
                public void onMediaItemTransition(@Nullable MediaItem mediaItem, int reason) {
                    if (mediaItem == null || player == null) return;
                    String previousTrackId = currentTrackId;
                    if (
                        reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO &&
                        previousTrackId != null &&
                        !previousTrackId.isEmpty() &&
                        !previousTrackId.equals(extractTrackId(mediaItem))
                    ) {
                        recordCompletedTrackId(previousTrackId);
                    }

                    syncActiveTrackMetadataFromMediaItem(mediaItem);

                    if (reason != Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT) {
                        consecutiveQueueErrors = 0;
                    }

                    // Always reset fade factor on any new track transition so prior Sleep Timer fade never sticks
                    fadeVolumeFactor = 1.0f;
                    lastPausedAtEndOfMediaItem = false;
                    applyLoudnessNormalizationForCurrentTrack();
                    applyAudioOffloadPreference(true);

                    // Immediately push fresh lockscreen/widget metadata BEFORE artwork downloads
                    pushNotificationImmediate();
                    fetchArtworkAsync(currentTrackId, currentArtworkUrl);

                    if (
                        reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO ||
                        reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK ||
                        reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT
                    ) {
                        emitMediaItemTransition(mediaItem, reason);
                        emitTimeUpdate();
                    }

                    updateVisualizerActiveState();
                    if (player.isPlaying() || player.getPlayWhenReady()) {
                        startTicker();
                    }
                }

                @Override
                public void onTimelineChanged(@NonNull Timeline timeline, int reason) {
                    if (player == null) return;
                    long durMs = player.getDuration();
                    if (durMs != C.TIME_UNSET && durMs > 0L && durMs != currentDurationMs) {
                        currentDurationMs = durMs;
                        pushNotificationImmediate();
                    }
                }

                @Override
                public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
                    if (
                        !playWhenReady &&
                        reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM
                    ) {
                        pauseAtEndOfMediaItems = false;
                        lastPausedAtEndOfMediaItem = true;
                        if (player != null) {
                            player.setPauseAtEndOfMediaItems(false);
                        }
                        stopTicker();
                        updateVisualizerActiveState();
                        pushNotificationImmediate();
                        emitStateChange();
                        emitTimeUpdate();
                    }
                }

                @Override
                public void onPlaybackStateChanged(int playbackState) {
                    if (player == null) return;
                    if (playbackState == Player.STATE_READY) {
                        long durMs = player.getDuration();
                        if (durMs != C.TIME_UNSET && durMs > 0L) {
                            currentDurationMs = durMs;
                        }
                        attachAudioEffectsIfNeeded(player.getAudioSessionId());
                        applyEffectiveVolume();
                        pushNotificationImmediate();
                        emitTimeUpdate();
                    }
                    emitStateChange();
                    if (playbackState == Player.STATE_ENDED) {
                        recordCompletedTrackId(currentTrackId);
                        if (pauseAtEndOfMediaItems) {
                            pauseAtEndOfMediaItems = false;
                            lastPausedAtEndOfMediaItem = true;
                            player.setPauseAtEndOfMediaItems(false);
                        }
                        stopTicker();
                        updateVisualizerActiveState();
                        pushNotificationImmediate();
                        emitTimeUpdate();
                        notifyListeners("ended", new JSObject());
                    }
                }

                @Override
                public void onIsPlayingChanged(boolean isPlaying) {
                    if (player == null) return;
                    if (isPlaying) {
                        lastPausedAtEndOfMediaItem = false;
                        attachAudioEffectsIfNeeded(player.getAudioSessionId());
                        applyEffectiveVolume();
                        startTicker();
                    } else {
                        stopTicker();
                        applyAudioOffloadPreference(true);
                        emitTimeUpdate();
                    }
                    pushNotificationImmediate();
                    emitStateChange();
                    updateVisualizerActiveState();
                }

                @Override
                public void onPlaybackParametersChanged(@NonNull androidx.media3.common.PlaybackParameters playbackParameters) {
                    playbackSpeed = playbackParameters.speed;
                    applyAudioOffloadPreference(false);
                }

                @Override
                public void onPlayerError(@NonNull PlaybackException error) {
                    stopTicker();
                    updateVisualizerActiveState();
                    String failingTrackId = currentTrackId;
                    Integer httpStatus = null;
                    Throwable cause = error.getCause();
                    while (cause != null) {
                        if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                            httpStatus = ((HttpDataSource.InvalidResponseCodeException) cause).responseCode;
                            break;
                        }
                        cause = cause.getCause();
                    }

                    String errMessage;
                    if (httpStatus != null) {
                        errMessage = "ExoPlayer HTTP " + httpStatus + " (" + error.getErrorCodeName() + ")";
                    } else {
                        String detail = error.getMessage();
                        if (detail == null || detail.trim().isEmpty()) {
                            detail = error.getCause() != null ? error.getCause().getMessage() : "";
                        }
                        errMessage = "ExoPlayer " + error.getErrorCodeName() +
                            (detail != null && !detail.isEmpty() ? ": " + detail : "");
                    }

                    boolean autoSkipped = false;
                    String nextTrackId = "";
                    if (player != null && player.hasNextMediaItem() && consecutiveQueueErrors < 5) {
                        consecutiveQueueErrors++;
                        autoSkipped = true;
                        player.seekToNextMediaItem();
                        player.prepare();
                        player.play();
                        MediaItem nextItem = player.getCurrentMediaItem();
                        nextTrackId = extractTrackId(nextItem);

                        JSObject skipPayload = new JSObject();
                        skipPayload.put("trackId", failingTrackId);
                        skipPayload.put("nextTrackId", nextTrackId);
                        skipPayload.put("message", errMessage);
                        if (httpStatus != null) skipPayload.put("httpStatus", httpStatus);
                        notifyListeners("trackErrorSkipped", skipPayload);
                    }

                    JSObject data = new JSObject();
                    data.put("code", error.errorCode);
                    data.put("errorCodeName", error.getErrorCodeName());
                    data.put("autoSkipped", autoSkipped);
                    data.put("trackId", failingTrackId);
                    if (httpStatus != null) data.put("httpStatus", httpStatus);
                    data.put("message", errMessage);
                    notifyListeners("error", data);
                }
            }
        );

        return player;
    }

    private void performPlay() {
        if (player == null) return;
        int state = player.getPlaybackState();
        if (state == Player.STATE_ENDED) {
            player.seekTo(0);
            player.prepare();
        } else if (state == Player.STATE_IDLE && !currentUrl.isEmpty()) {
            player.prepare();
        }
        fadeVolumeFactor = 1.0f;
        lastPausedAtEndOfMediaItem = false;
        if (appInForeground) {
            applyAudioOffloadPreference(false);
        }
        attachAudioEffectsIfNeeded(player.getAudioSessionId());
        applyEffectiveVolume();
        player.setPlayWhenReady(true);
        player.play();
        pushNotificationImmediate();
        updateVisualizerActiveState();
    }

    private void performPause() {
        if (player != null) {
            player.pause();
        }
        stopTicker();
        pushNotificationImmediate();
        updateVisualizerActiveState();
    }

    private void performStop() {
        stopTicker();
        if (player != null) {
            player.stop();
            player.clearMediaItems();
        }
        currentUrl = "";
        currentTrackId = "";
        currentTitle = "";
        currentArtist = "";
        currentArtworkUrl = "";
        currentDurationMs = 0L;
        currentLoudnessDb = null;
        currentArtworkBitmap = null;
        lastFetchedArtworkUrl = "";
        artworkRequestSeq.incrementAndGet();
        consecutiveQueueErrors = 0;
        lastPausedAtEndOfMediaItem = false;
        fadeVolumeFactor = 1.0f;
        AuralisPlaybackService.stopServiceAndClear(getContext());
        updateVisualizerActiveState();
    }

    private String performSkipNext() {
        if (player != null && player.hasNextMediaItem()) {
            consecutiveQueueErrors = 0;
            lastPausedAtEndOfMediaItem = false;
            fadeVolumeFactor = 1.0f;
            boolean shouldPlay = player.getPlayWhenReady();
            player.seekToNextMediaItem();
            player.prepare();
            if (shouldPlay) {
                player.play();
            }
            return extractTrackId(player.getCurrentMediaItem());
        }
        return "";
    }

    private String performSkipPrevious() {
        if (player != null && player.hasPreviousMediaItem()) {
            consecutiveQueueErrors = 0;
            lastPausedAtEndOfMediaItem = false;
            fadeVolumeFactor = 1.0f;
            boolean shouldPlay = player.getPlayWhenReady();
            player.seekToPreviousMediaItem();
            player.prepare();
            if (shouldPlay) {
                player.play();
            }
            return extractTrackId(player.getCurrentMediaItem());
        }
        return "";
    }

    @PluginMethod
    public void getEqualizerState(PluginCall call) {
        runOnUi(() -> {
            try {
                if (player != null) {
                    attachAudioEffectsIfNeeded(player.getAudioSessionId());
                }
                call.resolve(buildEqualizerStateObject());
            } catch (Exception ex) {
                call.reject("Failed to read equalizer state: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void setEqualizerEnabled(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        runOnUi(() -> {
            try {
                eqEnabled = enabled;
                if (player != null) {
                    attachAudioEffectsIfNeeded(player.getAudioSessionId());
                }
                if (equalizer != null) {
                    try {
                        equalizer.setEnabled(enabled);
                    } catch (Exception ignored) {
                    }
                }
                if (bassBoost != null) {
                    try {
                        bassBoost.setEnabled(enabled && bassBoostStrength > 0);
                    } catch (Exception ignored) {
                    }
                }
                persistEqPrefs();
                applyAudioOffloadPreference(false);
                call.resolve(buildEqualizerStateObject());
            } catch (Exception ex) {
                call.reject("Failed to toggle equalizer: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void setBandLevel(PluginCall call) {
        final int band = call.getInt("band", 0);
        final int levelMb = call.getInt("levelMb", 0);
        runOnUi(() -> {
            try {
                if (player != null) {
                    attachAudioEffectsIfNeeded(player.getAudioSessionId());
                }
                if (equalizer != null) {
                    short numBands = equalizer.getNumberOfBands();
                    if (band >= 0 && band < numBands) {
                        if (savedBandLevels.length != numBands) {
                            savedBandLevels = new short[numBands];
                        }
                        short clamped = clampBandLevel(equalizer, levelMb);
                        savedBandLevels[band] = clamped;
                        equalizer.setBandLevel((short) band, clamped);
                    }
                } else {
                    if (savedBandLevels.length < 5) {
                        savedBandLevels = new short[5];
                    }
                    if (band >= 0 && band < savedBandLevels.length) {
                        savedBandLevels[band] = (short) Math.max(-1500, Math.min(1500, levelMb));
                    }
                }
                eqPreset = "Custom";
                persistEqPrefs();
                call.resolve(buildEqualizerStateObject());
            } catch (Exception ex) {
                call.reject("Failed to set EQ band: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void setBassBoost(PluginCall call) {
        final int strength = Math.max(0, Math.min(1000, call.getInt("strength", 0)));
        runOnUi(() -> {
            try {
                bassBoostStrength = strength;
                if (player != null) {
                    attachAudioEffectsIfNeeded(player.getAudioSessionId());
                }
                if (bassBoost != null) {
                    try {
                        if (bassBoost.getStrengthSupported()) {
                            bassBoost.setStrength((short) strength);
                        }
                        bassBoost.setEnabled(eqEnabled && strength > 0);
                    } catch (Exception ignored) {
                    }
                }
                persistEqPrefs();
                applyAudioOffloadPreference(false);
                call.resolve(buildEqualizerStateObject());
            } catch (Exception ex) {
                call.reject("Failed to set bass boost: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void applyPreset(PluginCall call) {
        final String name = call.getString("name", "Flat");
        runOnUi(() -> {
            try {
                eqPreset = (name != null && !name.trim().isEmpty()) ? name.trim() : "Flat";
                if (player != null) {
                    attachAudioEffectsIfNeeded(player.getAudioSessionId());
                }
                if (equalizer != null) {
                    short[] levels = getPresetLevelsForBands(eqPreset, equalizer);
                    savedBandLevels = levels;
                    for (short b = 0; b < levels.length; b++) {
                        equalizer.setBandLevel(b, levels[b]);
                    }
                    if (!eqEnabled && !"Flat".equals(eqPreset)) {
                        eqEnabled = true;
                        equalizer.setEnabled(true);
                    }
                } else {
                    int[] curve;
                    switch (eqPreset) {
                        case "Bass Boost": curve = new int[] { 700, 500, 100, -100, 0 }; break;
                        case "Vocal": curve = new int[] { -200, 0, 450, 500, 150 }; break;
                        case "Rock": curve = new int[] { 550, 300, -150, 350, 550 }; break;
                        case "Pop": curve = new int[] { 200, 450, 300, 100, 350 }; break;
                        case "Electronic": curve = new int[] { 650, 350, -100, 400, 600 }; break;
                        case "Car Audio": curve = new int[] { 750, 450, -50, 300, 450 }; break;
                        default: curve = new int[] { 0, 0, 0, 0, 0 }; break;
                    }
                    savedBandLevels = new short[curve.length];
                    for (int i = 0; i < curve.length; i++) {
                        savedBandLevels[i] = (short) curve[i];
                    }
                    if (!eqEnabled && !"Flat".equals(eqPreset)) {
                        eqEnabled = true;
                    }
                }

                bassBoostStrength = getSuggestedBassBoostForPreset(eqPreset);
                if (bassBoost != null) {
                    try {
                        if (bassBoost.getStrengthSupported()) {
                            bassBoost.setStrength((short) bassBoostStrength);
                        }
                        bassBoost.setEnabled(eqEnabled && bassBoostStrength > 0);
                    } catch (Exception ignored) {
                    }
                }

                persistEqPrefs();
                applyAudioOffloadPreference(false);
                call.resolve(buildEqualizerStateObject());
            } catch (Exception ex) {
                call.reject("Failed to apply preset: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void setLoudnessNormalization(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        final String level = normalizeLevelName(call.getString("level", "normal"));
        runOnUi(() -> {
            loudnessNormEnabled = enabled;
            loudnessNormLevel = level;
            persistAudioPrefs();
            if (player != null) {
                attachAudioEffectsIfNeeded(player.getAudioSessionId());
            }
            applyLoudnessNormalizationForCurrentTrack();
            applyAudioOffloadPreference(false);

            JSObject res = new JSObject();
            res.put("enabled", loudnessNormEnabled);
            res.put("level", loudnessNormLevel);
            res.put("appliedLoudnessDb", appliedLoudnessDb);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void setAudioOffloadEnabled(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        runOnUi(() -> {
            audioOffloadEnabled = enabled;
            persistAudioPrefs();
            applyAudioOffloadPreference(false);
            updateVisualizerActiveState();

            JSObject res = new JSObject();
            res.put("enabled", audioOffloadEnabled);
            res.put("active", audioOffloadActive);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void setAppForeground(PluginCall call) {
        final boolean fg = Boolean.TRUE.equals(call.getBoolean("isForeground", true));
        runOnUi(() -> {
            appInForeground = fg;
            // Always disable hardware offload when entering foreground (not only when visualizer is open)
            applyAudioOffloadPreference(false);
            updateVisualizerActiveState();
            JSObject res = new JSObject();
            res.put("isForeground", appInForeground);
            res.put("audioOffloadActive", audioOffloadActive);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void setFadeVolume(PluginCall call) {
        final Double factorObj = call.getDouble("factor", 1.0);
        final float factor = (float) Math.max(0.0, Math.min(1.0, factorObj != null ? factorObj : 1.0));
        runOnUi(() -> {
            fadeVolumeFactor = factor;
            applyEffectiveVolume();
            call.resolve(new JSObject().put("factor", fadeVolumeFactor));
        });
    }

    @PluginMethod
    public void updateMetadata(PluginCall call) {
        final String trackId = call.getString("id", "");
        final String title = call.getString("title", "");
        final String artist = call.getString("artist", "");
        final String artwork = call.getString("artwork", "");
        final Double durObj = call.getDouble("duration", call.getDouble("durationSec", 0.0));
        final long durationMs = (durObj != null && durObj > 0.0 && Double.isFinite(durObj))
            ? (long) Math.round(durObj * 1000.0)
            : 0L;

        runOnUi(() -> {
            String cleanId = trackId != null ? trackId.trim() : "";
            if (!cleanId.isEmpty() && !currentTrackId.isEmpty() && !cleanId.equals(currentTrackId)) {
                call.resolve(new JSObject().put("updated", false));
                return;
            }
            if (title != null && !title.trim().isEmpty()) currentTitle = title.trim();
            if (artist != null && !artist.trim().isEmpty()) currentArtist = artist.trim();
            if (durationMs > 0L) currentDurationMs = durationMs;
            if (artwork != null && artwork.trim().startsWith("http") && !artwork.trim().equals(currentArtworkUrl)) {
                currentArtworkUrl = artwork.trim();
                fetchArtworkAsync(currentTrackId, currentArtworkUrl);
            } else {
                pushNotificationImmediate();
            }
            call.resolve(new JSObject().put("updated", true));
        });
    }

    @PluginMethod
    public void load(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || url.trim().isEmpty()) {
            call.reject("Missing stream URL");
            return;
        }

        final String trimmedUrl = url.trim();
        final String trackId = call.getString("id", "");
        final String title = call.getString("title", "");
        final String artist = call.getString("artist", "");
        final String artwork = call.getString("artwork", "");
        final Double durObj = call.getDouble("duration", call.getDouble("durationSec", 0.0));
        final double durationSec = durObj != null && durObj > 0 ? durObj : 0.0;
        final Double loudnessObj = call.hasOption("loudnessDb") ? call.getDouble("loudnessDb") : null;
        final String source = call.getString("source", "youtube");
        final String userAgent = call.getString("userAgent", null);
        final boolean autoPlay = Boolean.TRUE.equals(call.getBoolean("autoPlay", true));
        final Double startPosObj = call.getDouble("startPositionSec", 0.0);
        final double startPositionSec = startPosObj != null && startPosObj > 0 ? startPosObj : 0.0;
        final Map<String, String> requestHeaders = parseHeadersObject(call.getObject("headers"));

        runOnUi(() -> {
            try {
                ExoPlayer exo = ensurePlayer();
                stopTicker();

                MediaSource mediaSource = buildMediaSource(
                    trackId,
                    trimmedUrl,
                    title,
                    artist,
                    artwork,
                    durationSec,
                    loudnessObj,
                    source,
                    userAgent,
                    requestHeaders
                );

                currentUrl = trimmedUrl;
                currentTrackId = (trackId != null && !trackId.trim().isEmpty()) ? trackId.trim() : trimmedUrl;
                currentTitle = title != null ? title.trim() : "";
                currentArtist = artist != null ? artist.trim() : "";
                currentArtworkUrl = artwork != null ? artwork.trim() : "";
                currentDurationMs = durationSec > 0.0 ? (long) Math.round(durationSec * 1000.0) : 0L;
                currentLoudnessDb = (loudnessObj != null && Double.isFinite(loudnessObj)) ? loudnessObj : null;
                currentSource = (source != null && !source.trim().isEmpty()) ? source.trim().toLowerCase() : "youtube";

                consecutiveQueueErrors = 0;
                lastPausedAtEndOfMediaItem = false;
                fadeVolumeFactor = 1.0f;
                applyLoudnessNormalizationForCurrentTrack();
                applyAudioOffloadPreference(true);
                exo.setPauseAtEndOfMediaItems(pauseAtEndOfMediaItems);

                if (startPositionSec > 0.0) {
                    exo.setMediaSource(mediaSource, (long) (startPositionSec * 1000.0));
                } else {
                    exo.setMediaSource(mediaSource);
                }
                exo.prepare();
                exo.setPlayWhenReady(autoPlay);
                attachAudioEffectsIfNeeded(exo.getAudioSessionId());

                // Push fresh notification immediately + fetch artwork safely with race guard
                pushNotificationImmediate();
                fetchArtworkAsync(currentTrackId, currentArtworkUrl);

                JSObject res = new JSObject();
                res.put("loaded", true);
                call.resolve(res);
            } catch (Exception ex) {
                call.reject("Failed to load stream in ExoPlayer: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void setUpcomingQueue(PluginCall call) {
        final JSArray tracksArr = call.getArray("tracks");
        runOnUi(() -> {
            try {
                JSArray queuedIds = new JSArray();
                if (player == null || player.getMediaItemCount() == 0 || player.getCurrentMediaItem() == null) {
                    JSObject empty = new JSObject();
                    empty.put("queuedCount", 0);
                    empty.put("queuedTrackIds", queuedIds);
                    call.resolve(empty);
                    return;
                }

                int curIdx = player.getCurrentMediaItemIndex();
                int count = player.getMediaItemCount();
                if (curIdx < 0 || curIdx >= count) {
                    JSObject empty = new JSObject();
                    empty.put("queuedCount", 0);
                    empty.put("queuedTrackIds", queuedIds);
                    call.resolve(empty);
                    return;
                }

                String activeId = extractTrackId(player.getCurrentMediaItem());
                List<MediaSource> newSources = new ArrayList<>();
                if (tracksArr != null) {
                    for (int i = 0; i < tracksArr.length(); i++) {
                        org.json.JSONObject raw = tracksArr.optJSONObject(i);
                        if (raw == null) continue;
                        String rawUrl = raw.optString("url", "").trim();
                        if (rawUrl.isEmpty()) continue;

                        String rawId = raw.optString("id", "").trim();
                        if (!activeId.isEmpty() && activeId.equals(rawId)) {
                            continue;
                        }
                        String rawTitle = raw.optString("title", "");
                        String rawArtist = raw.optString("artist", "");
                        String rawArtwork = raw.optString("artwork", "");
                        double rawDuration = raw.optDouble("duration", raw.optDouble("durationSec", 0.0));
                        if (!Double.isFinite(rawDuration) || rawDuration < 0.0) {
                            rawDuration = 0.0;
                        }
                        Double rawLoudness = (raw.has("loudnessDb") && !raw.isNull("loudnessDb"))
                            ? raw.optDouble("loudnessDb", Double.NaN)
                            : null;
                        if (rawLoudness != null && !Double.isFinite(rawLoudness)) {
                            rawLoudness = null;
                        }
                        String rawSource = raw.optString("source", "youtube");
                        String rawUserAgent = raw.has("userAgent") && !raw.isNull("userAgent")
                            ? raw.optString("userAgent", null)
                            : null;
                        JSObject headersObj = null;
                        org.json.JSONObject rawHeaders = raw.optJSONObject("headers");
                        if (rawHeaders != null) {
                            headersObj = JSObject.fromJSONObject(rawHeaders);
                        }
                        Map<String, String> headersMap = parseHeadersObject(headersObj);

                        newSources.add(
                            buildMediaSource(
                                rawId,
                                rawUrl,
                                rawTitle,
                                rawArtist,
                                rawArtwork,
                                rawDuration,
                                rawLoudness,
                                rawSource,
                                rawUserAgent,
                                headersMap
                            )
                        );
                        queuedIds.put(!rawId.isEmpty() ? rawId : rawUrl);
                    }
                }

                // Keep the currently playing MediaItem at curIdx 100% uninterrupted
                if (count > curIdx + 1) {
                    player.removeMediaItems(curIdx + 1, count);
                }
                if (!newSources.isEmpty()) {
                    player.addMediaSources(curIdx + 1, newSources);
                }

                JSObject res = new JSObject();
                res.put("queuedCount", newSources.size());
                res.put("queuedTrackIds", queuedIds);
                call.resolve(res);
            } catch (Exception ex) {
                call.reject("Failed to set upcoming queue: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void setPauseAtEndOfMediaItems(PluginCall call) {
        boolean requested = Boolean.TRUE.equals(call.getBoolean("enabled", null));
        if (!call.hasOption("enabled")) {
            requested = Boolean.TRUE.equals(call.getBoolean("pause", false));
        }
        final boolean enabled = requested;
        pauseAtEndOfMediaItems = enabled;
        if (!enabled) {
            lastPausedAtEndOfMediaItem = false;
        }
        runOnUi(() -> {
            if (player != null) {
                player.setPauseAtEndOfMediaItems(enabled);
            }
            call.resolve(new JSObject().put("enabled", enabled));
        });
    }

    @PluginMethod
    public void getPlaybackState(PluginCall call) {
        final boolean clearCompleted = Boolean.TRUE.equals(call.getBoolean("clearCompleted", true));
        runOnUi(() -> {
            JSObject data = new JSObject();
            if (player == null) {
                data.put("trackId", "");
                data.put("title", "");
                data.put("artist", "");
                data.put("artwork", "");
                data.put("isPlaying", false);
                data.put("isBuffering", false);
                data.put("position", 0.0);
                data.put("duration", 0.0);
                data.put("currentIndex", -1);
                data.put("queuedTrackIds", new JSArray());
                data.put("completedTrackIds", drainCompletedTrackIds(clearCompleted));
                data.put("pausedAtEndOfMediaItem", false);
                data.put("audioOffloadActive", false);
                data.put("audioOffloadEnabled", audioOffloadEnabled);
                data.put("pcmEncoding", analyzerSink != null ? analyzerSink.getEncoding() : C.ENCODING_INVALID);
                data.put("sampleRateHz", analyzerSink != null ? analyzerSink.getSampleRateHz() : 0);
                data.put("appliedLoudnessDb", 0.0);
                data.put("loudnessNormEnabled", loudnessNormEnabled);
                data.put("loudnessNormLevel", loudnessNormLevel);
                data.put("audioSessionId", C.AUDIO_SESSION_ID_UNSET);
            } else {
                MediaItem cur = player.getCurrentMediaItem();
                String trackId = cur != null ? extractTrackId(cur) : currentTrackId;
                data.put("trackId", trackId);
                data.put("title", currentTitle);
                data.put("artist", currentArtist);
                data.put("artwork", currentArtworkUrl);
                data.put("isPlaying", player.isPlaying());
                data.put("isBuffering", player.getPlaybackState() == Player.STATE_BUFFERING);
                data.put("position", getSafeCurrentTimeSec());
                data.put("duration", extractDurationSec(cur));
                data.put("currentIndex", player.getCurrentMediaItemIndex());
                data.put("queuedTrackIds", collectQueuedTrackIds());
                data.put("completedTrackIds", drainCompletedTrackIds(clearCompleted));
                data.put("pausedAtEndOfMediaItem", lastPausedAtEndOfMediaItem);
                data.put("audioOffloadActive", audioOffloadActive);
                data.put("audioOffloadEnabled", audioOffloadEnabled);
                data.put("pcmEncoding", analyzerSink != null ? analyzerSink.getEncoding() : C.ENCODING_INVALID);
                data.put("sampleRateHz", analyzerSink != null ? analyzerSink.getSampleRateHz() : 0);
                data.put("appliedLoudnessDb", appliedLoudnessDb);
                data.put("loudnessNormEnabled", loudnessNormEnabled);
                data.put("loudnessNormLevel", loudnessNormLevel);
                data.put("audioSessionId", player.getAudioSessionId());
            }
            call.resolve(data);
        });
    }

    @PluginMethod
    public void skipNext(PluginCall call) {
        runOnUi(() -> {
            try {
                String nextId = performSkipNext();
                if (!nextId.isEmpty()) {
                    JSObject res = new JSObject();
                    res.put("skipped", true);
                    res.put("trackId", nextId);
                    call.resolve(res);
                    return;
                }
                call.resolve(new JSObject().put("skipped", false));
            } catch (Exception ex) {
                call.reject("Failed to skip next: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void skipPrevious(PluginCall call) {
        runOnUi(() -> {
            try {
                String prevId = performSkipPrevious();
                if (!prevId.isEmpty()) {
                    JSObject res = new JSObject();
                    res.put("skipped", true);
                    res.put("trackId", prevId);
                    call.resolve(res);
                    return;
                }
                call.resolve(new JSObject().put("skipped", false));
            } catch (Exception ex) {
                call.reject("Failed to skip previous: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void play(PluginCall call) {
        runOnUi(() -> {
            try {
                if (player == null) {
                    call.resolve(new JSObject().put("isPlaying", false));
                    return;
                }
                performPlay();
                JSObject res = new JSObject();
                res.put("isPlaying", true);
                call.resolve(res);
            } catch (Exception ex) {
                call.reject("Failed to play: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void pause(PluginCall call) {
        runOnUi(() -> {
            try {
                performPause();
                JSObject res = new JSObject();
                res.put("isPlaying", false);
                call.resolve(res);
            } catch (Exception ex) {
                call.reject("Failed to pause: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        runOnUi(() -> {
            try {
                performStop();
                call.resolve(new JSObject().put("stopped", true));
            } catch (Exception ex) {
                call.reject("Failed to stop: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void seek(PluginCall call) {
        final Double posObj = call.getDouble("positionSec", 0.0);
        final double posSec = posObj != null ? Math.max(0.0, posObj) : 0.0;

        runOnUi(() -> {
            try {
                if (player != null) {
                    long targetMs = (long) (posSec * 1000.0);
                    long durMs = player.getDuration();
                    if (durMs != C.TIME_UNSET && durMs > 0 && targetMs > durMs) {
                        targetMs = durMs;
                    }
                    player.seekTo(targetMs);
                    pushNotificationImmediate();
                    emitTimeUpdate();
                }
                call.resolve(new JSObject().put("currentTime", getSafeCurrentTimeSec()));
            } catch (Exception ex) {
                call.reject("Failed to seek: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void setVolume(PluginCall call) {
        final Double volObj = call.getDouble("volume", 1.0);
        final float vol = (float) Math.max(0.0, Math.min(1.0, volObj != null ? volObj : 1.0));
        userVolume = vol;

        runOnUi(() -> {
            try {
                applyEffectiveVolume();
                call.resolve(new JSObject().put("volume", userVolume));
            } catch (Exception ex) {
                call.reject("Failed to set volume: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void setRepeatMode(PluginCall call) {
        final String mode = call.getString("mode", "off");
        currentRepeatMode = "one".equals(mode) ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF;
        runOnUi(() -> {
            try {
                if (player != null) {
                    player.setRepeatMode(currentRepeatMode);
                }
                call.resolve(new JSObject().put("mode", mode != null ? mode : "off"));
            } catch (Exception ex) {
                call.reject("Failed to set repeat mode: " + ex.getMessage(), ex);
            }
        });
    }

    @PluginMethod
    public void setVisualizerActive(PluginCall call) {
        final boolean active = Boolean.TRUE.equals(call.getBoolean("active", false));
        jsVisualizerRequested = active;
        runOnUi(() -> {
            // Immediately disable hardware offload if user turns visualizer ON
            if (active && appInForeground) {
                applyAudioOffloadPreference(false);
            }
            updateVisualizerActiveState();
            boolean actual = analyzerSink != null && analyzerSink.getVisualizerActive();
            call.resolve(new JSObject().put("active", actual));
        });
    }

    @PluginMethod
    public void getState(PluginCall call) {
        runOnUi(() -> {
            JSObject data = new JSObject();
            if (player == null) {
                data.put("isPlaying", false);
                data.put("isBuffering", false);
                data.put("currentTime", 0.0);
                data.put("duration", 0.0);
                data.put("hasMedia", false);
                data.put("url", "");
                data.put("pausedAtEndOfMediaItem", false);
            } else {
                data.put("isPlaying", player.isPlaying());
                data.put("isBuffering", player.getPlaybackState() == Player.STATE_BUFFERING);
                data.put("currentTime", getSafeCurrentTimeSec());
                data.put("duration", getSafeDurationSec());
                data.put("hasMedia", !currentUrl.isEmpty());
                data.put("url", currentUrl);
                data.put("pausedAtEndOfMediaItem", lastPausedAtEndOfMediaItem);
            }
            call.resolve(data);
        });
    }

    @Override
    protected void handleOnPause() {
        appInForeground = false;
        applyAudioOffloadPreference(false);
        updateVisualizerActiveState();
        super.handleOnPause();
    }

    @Override
    protected void handleOnStop() {
        appInForeground = false;
        applyAudioOffloadPreference(false);
        updateVisualizerActiveState();
        super.handleOnStop();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        appInForeground = true;
        // Always disable hardware offload when returning to foreground (not only when visualizer is open)
        applyAudioOffloadPreference(false);
        updateVisualizerActiveState();
        if (player != null) {
            pushNotificationImmediate();
        }
    }

    @Override
    protected void handleOnDestroy() {
        jsVisualizerRequested = false;
        appInForeground = false;
        updateVisualizerActiveState();
        stopTicker();
        releaseAudioEffects();
        AuralisPlaybackService.setActionCallback(null);
        AuralisPlaybackService.stopServiceAndClear(getContext());
        if (player != null) {
            try {
                player.release();
            } catch (Exception ignored) {
            }
            player = null;
        }
        artworkExecutor.shutdownNow();
        artworkCache.evictAll();
        trackMetadataById.clear();
        currentUrl = "";
        currentTrackId = "";
        currentTitle = "";
        currentArtist = "";
        currentArtworkUrl = "";
        currentDurationMs = 0L;
        currentArtworkBitmap = null;
        consecutiveQueueErrors = 0;
        lastPausedAtEndOfMediaItem = false;
        super.handleOnDestroy();
    }
}
