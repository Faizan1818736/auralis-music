package com.auralis.music;

import android.app.Activity;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.source.MediaSource;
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

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ExoPlayer player;
    private String currentUrl = "";
    private float currentVolume = 1.0f;
    private boolean isTickerRunning = false;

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

    private ExoPlayer ensurePlayer() {
        if (player != null) {
            return player;
        }

        AudioAttributes audioAttributes = new AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build();

        player = new ExoPlayer.Builder(getContext())
            .setAudioAttributes(audioAttributes, true)
            .setHandleAudioBecomingNoisy(true)
            .build();
        player.setVolume(currentVolume);

        player.addListener(
            new Player.Listener() {
                @Override
                public void onPlaybackStateChanged(int playbackState) {
                    emitStateChange();
                    if (playbackState == Player.STATE_READY) {
                        emitTimeUpdate();
                    }
                    if (playbackState == Player.STATE_ENDED) {
                        stopTicker();
                        emitTimeUpdate();
                        notifyListeners("ended", new JSObject());
                    }
                }

                @Override
                public void onIsPlayingChanged(boolean isPlaying) {
                    emitStateChange();
                    if (isPlaying) {
                        startTicker();
                    } else {
                        stopTicker();
                        emitTimeUpdate();
                    }
                }

                @Override
                public void onPlayerError(@NonNull PlaybackException error) {
                    stopTicker();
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
                if (player.getPlaybackState() == Player.STATE_ENDED) {
                    player.seekTo(0);
                }
                player.setPlayWhenReady(true);
                player.play();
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
    protected void handleOnDestroy() {
        stopTicker();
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
