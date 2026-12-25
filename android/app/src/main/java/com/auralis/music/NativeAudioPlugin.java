package com.auralis.music;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.media.audiofx.BassBoost;
import android.media.audiofx.Equalizer;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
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
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

@OptIn(markerClass = UnstableApi.class)
@CapacitorPlugin(name = "NativeAudio")
public class NativeAudioPlugin extends Plugin {

    private static final long PROGRESS_INTERVAL_MS = 250L;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 20000;
    private static final String EQ_PREFS_NAME = "auralis_eq_prefs";

    private static final String[] PRESET_NAMES = new String[] {
        "Flat",
        "Bass Boost",
        "Vocal",
        "Rock",
        "Pop",
        "Electronic",
        "Car Audio",
    };

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ExoPlayer player;
    private String currentUrl = "";
    private float currentVolume = 1.0f;
    private int currentRepeatMode = Player.REPEAT_MODE_OFF;
    private boolean isTickerRunning = false;

    // Non-blocking read-only Media3 audio tap for reactive beat/mood lighting (default OFF)
    private AuralisAudioAnalyzerSink analyzerSink;
    private volatile boolean jsVisualizerRequested = false;
    private volatile boolean appInForeground = true;

    // Android built-in Equalizer & BassBoost attached to ExoPlayer's audioSessionId
    private Equalizer equalizer;
    private BassBoost bassBoost;
    private int attachedAudioSessionId = C.AUDIO_SESSION_ID_UNSET;
    private boolean eqEnabled = false;
    private int bassBoostStrength = 0;
    private String eqPreset = "Flat";
    private short[] savedBandLevels = new short[0];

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

    @Override
    public void load() {
        super.load();
        loadSavedEqPrefs();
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
        attachedAudioSessionId = C.AUDIO_SESSION_ID_UNSET;
    }

    private void attachAudioEffectsIfNeeded(int sessionId) {
        if (sessionId == C.AUDIO_SESSION_ID_UNSET || sessionId <= 0) {
            return;
        }
        if (sessionId == attachedAudioSessionId && equalizer != null) {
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
        // Normalized 5-band target curves (in millibels: 100 mB = 1 dB)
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

    private double getSafeCurrentTimeSec() {
        if (player == null) return 0.0;
        long posMs = player.getCurrentPosition();
        if (posMs < 0) return 0.0;
        return posMs / 1000.0;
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
        notifyListeners("stateChange", data);
    }

    private void updateVisualizerActiveState() {
        if (analyzerSink == null) return;
        boolean shouldRun =
            jsVisualizerRequested &&
            appInForeground &&
            player != null &&
            player.isPlaying();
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
            .build();
        player.setVolume(currentVolume);
        player.setRepeatMode(currentRepeatMode);

        attachAudioEffectsIfNeeded(player.getAudioSessionId());
        updateVisualizerActiveState();

        player.addListener(
            new Player.Listener() {
                @Override
                public void onAudioSessionIdChanged(int audioSessionId) {
                    attachAudioEffectsIfNeeded(audioSessionId);
                }

                @Override
                public void onPlaybackStateChanged(int playbackState) {
                    emitStateChange();
                    if (playbackState == Player.STATE_READY) {
                        attachAudioEffectsIfNeeded(player.getAudioSessionId());
                        emitTimeUpdate();
                    }
                    if (playbackState == Player.STATE_ENDED) {
                        stopTicker();
                        updateVisualizerActiveState();
                        emitTimeUpdate();
                        notifyListeners("ended", new JSObject());
                    }
                }

                @Override
                public void onIsPlayingChanged(boolean isPlaying) {
                    emitStateChange();
                    updateVisualizerActiveState();
                    if (isPlaying) {
                        attachAudioEffectsIfNeeded(player.getAudioSessionId());
                        startTicker();
                    } else {
                        stopTicker();
                        emitTimeUpdate();
                    }
                }

                @Override
                public void onPlayerError(@NonNull PlaybackException error) {
                    stopTicker();
                    updateVisualizerActiveState();
                    Integer httpStatus = null;
                    Throwable cause = error.getCause();
                    while (cause != null) {
                        if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                            httpStatus = ((HttpDataSource.InvalidResponseCodeException) cause).responseCode;
                            break;
                        }
                        cause = cause.getCause();
                    }

                    JSObject data = new JSObject();
                    data.put("code", error.errorCode);
                    data.put("errorCodeName", error.getErrorCodeName());
                    if (httpStatus != null) {
                        data.put("httpStatus", httpStatus);
                        data.put("message", "ExoPlayer HTTP " + httpStatus + " (" + error.getErrorCodeName() + ")");
                    } else {
                        String detail = error.getMessage();
                        if (detail == null || detail.trim().isEmpty()) {
                            detail = error.getCause() != null ? error.getCause().getMessage() : "";
                        }
                        data.put(
                            "message",
                            "ExoPlayer " + error.getErrorCodeName() + (detail != null && !detail.isEmpty() ? ": " + detail : "")
                        );
                    }
                    notifyListeners("error", data);
                }
            }
        );

        return player;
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
                call.resolve(buildEqualizerStateObject());
            } catch (Exception ex) {
                call.reject("Failed to apply preset: " + ex.getMessage(), ex);
            }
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
        final String userAgent = call.getString("userAgent", null);
        final boolean autoPlay = Boolean.TRUE.equals(call.getBoolean("autoPlay", true));
        final Double startPosObj = call.getDouble("startPositionSec", 0.0);
        final double startPositionSec = startPosObj != null && startPosObj > 0 ? startPosObj : 0.0;

        final Map<String, String> requestHeaders = new HashMap<>();
        JSObject headersObj = call.getObject("headers");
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

        runOnUi(() -> {
            try {
                ExoPlayer exo = ensurePlayer();
                stopTicker();

                DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
                    .setAllowCrossProtocolRedirects(true)
                    .setConnectTimeoutMs(CONNECT_TIMEOUT_MS)
                    .setReadTimeoutMs(READ_TIMEOUT_MS);

                if (userAgent != null && !userAgent.trim().isEmpty()) {
                    httpFactory.setUserAgent(userAgent.trim());
                }
                if (!requestHeaders.isEmpty()) {
                    httpFactory.setDefaultRequestProperties(requestHeaders);
                }

                DefaultDataSource.Factory dataSourceFactory = new DefaultDataSource.Factory(getContext(), httpFactory);
                MediaSource mediaSource = new DefaultMediaSourceFactory(dataSourceFactory)
                    .createMediaSource(MediaItem.fromUri(Uri.parse(trimmedUrl)));

                currentUrl = trimmedUrl;
                exo.setVolume(currentVolume);
                if (startPositionSec > 0.0) {
                    exo.setMediaSource(mediaSource, (long) (startPositionSec * 1000.0));
                } else {
                    exo.setMediaSource(mediaSource);
                }
                exo.prepare();
                exo.setPlayWhenReady(autoPlay);
                attachAudioEffectsIfNeeded(exo.getAudioSessionId());

                JSObject res = new JSObject();
                res.put("loaded", true);
                call.resolve(res);
            } catch (Exception ex) {
                call.reject("Failed to load stream in ExoPlayer: " + ex.getMessage(), ex);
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
                int state = player.getPlaybackState();
                if (state == Player.STATE_ENDED) {
                    player.seekTo(0);
                    player.prepare();
                } else if (state == Player.STATE_IDLE && !currentUrl.isEmpty()) {
                    player.prepare();
                }
                attachAudioEffectsIfNeeded(player.getAudioSessionId());
                player.setPlayWhenReady(true);
                player.play();
                updateVisualizerActiveState();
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
                if (player != null) {
                    player.pause();
                }
                stopTicker();
                updateVisualizerActiveState();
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
                stopTicker();
                if (player != null) {
                    player.stop();
                    player.clearMediaItems();
                }
                currentUrl = "";
                updateVisualizerActiveState();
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
        currentVolume = vol;

        runOnUi(() -> {
            try {
                if (player != null) {
                    player.setVolume(vol);
                }
                call.resolve(new JSObject().put("volume", vol));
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
            } else {
                data.put("isPlaying", player.isPlaying());
                data.put("isBuffering", player.getPlaybackState() == Player.STATE_BUFFERING);
                data.put("currentTime", getSafeCurrentTimeSec());
                data.put("duration", getSafeDurationSec());
                data.put("hasMedia", !currentUrl.isEmpty());
                data.put("url", currentUrl);
            }
            call.resolve(data);
        });
    }

    @Override
    protected void handleOnPause() {
        appInForeground = false;
        updateVisualizerActiveState();
        super.handleOnPause();
    }

    @Override
    protected void handleOnStop() {
        appInForeground = false;
        updateVisualizerActiveState();
        super.handleOnStop();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        appInForeground = true;
        updateVisualizerActiveState();
    }

    @Override
    protected void handleOnDestroy() {
        jsVisualizerRequested = false;
        appInForeground = false;
        updateVisualizerActiveState();
        stopTicker();
        releaseAudioEffects();
        if (player != null) {
            try {
                player.release();
            } catch (Exception ignored) {
            }
            player = null;
        }
        currentUrl = "";
        super.handleOnDestroy();
    }
}
