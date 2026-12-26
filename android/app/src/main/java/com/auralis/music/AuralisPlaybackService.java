package com.auralis.music;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.IBinder;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.media.app.NotificationCompat.MediaStyle;

/**
 * Dedicated foreground media playback service owning the single authoritative
 * MediaSessionCompat + lockscreen/widget notification for Auralis Music.
 *
 * All controls route directly to NativeAudioPlugin's ExoPlayer instance so
 * lockscreen, Bluetooth, wired headset, and car steering-wheel actions work
 * seamlessly even when WebView JS is completely frozen.
 */
public class AuralisPlaybackService extends Service {

    public static final String CHANNEL_ID = "auralis_playback_channel";
    public static final int NOTIFICATION_ID = 4201;

    public static final String ACTION_PLAY_PAUSE = "com.auralis.music.ACTION_PLAY_PAUSE";
    public static final String ACTION_PLAY = "com.auralis.music.ACTION_PLAY";
    public static final String ACTION_PAUSE = "com.auralis.music.ACTION_PAUSE";
    public static final String ACTION_NEXT = "com.auralis.music.ACTION_NEXT";
    public static final String ACTION_PREV = "com.auralis.music.ACTION_PREV";
    public static final String ACTION_STOP = "com.auralis.music.ACTION_STOP";
    public static final String ACTION_START = "com.auralis.music.ACTION_START";

    public interface PlaybackActionCallback {
        void onPlay();
        void onPause();
        void onNext();
        void onPrevious();
        void onSeekTo(long positionMs);
        void onStop();
        boolean isActivelyPlaying();
    }

    private static volatile AuralisPlaybackService instance;
    private static volatile PlaybackActionCallback actionCallback;

    // Pending state queued before Service.onCreate completes
    private static volatile String pendingTitle = "";
    private static volatile String pendingArtist = "";
    private static volatile Bitmap pendingArtwork = null;
    private static volatile long pendingDurationMs = 0L;
    private static volatile long pendingPositionMs = 0L;
    private static volatile boolean pendingIsPlaying = false;
    private static volatile boolean pendingIsBuffering = false;
    private static volatile boolean pendingHasNext = false;
    private static volatile boolean pendingHasPrev = false;
    private static volatile boolean hasPendingUpdate = false;

    private MediaSessionCompat mediaSession;
    private boolean isForeground = false;

    public static void setActionCallback(@Nullable PlaybackActionCallback callback) {
        actionCallback = callback;
    }

    public static void pushNowPlaying(
        Context context,
        String title,
        String artist,
        @Nullable Bitmap artwork,
        long durationMs,
        long positionMs,
        boolean isPlaying,
        boolean isBuffering,
        boolean hasNext,
        boolean hasPrevious
    ) {
        pendingTitle = title != null ? title : "";
        pendingArtist = artist != null ? artist : "";
        pendingArtwork = artwork;
        pendingDurationMs = Math.max(0L, durationMs);
        pendingPositionMs = Math.max(0L, positionMs);
        pendingIsPlaying = isPlaying;
        pendingIsBuffering = isBuffering;
        pendingHasNext = hasNext;
        pendingHasPrev = hasPrevious;
        hasPendingUpdate = true;

        AuralisPlaybackService svc = instance;
        if (svc != null) {
            svc.applyStateAndNotify(
                pendingTitle,
                pendingArtist,
                pendingArtwork,
                pendingDurationMs,
                pendingPositionMs,
                pendingIsPlaying,
                pendingIsBuffering,
                pendingHasNext,
                pendingHasPrev
            );
            return;
        }

        // Start foreground service only when there is actual media to show
        if (!pendingTitle.isEmpty() || isPlaying || isBuffering) {
            try {
                Intent startIntent = new Intent(context.getApplicationContext(), AuralisPlaybackService.class);
                startIntent.setAction(ACTION_START);
                ContextCompat.startForegroundService(context.getApplicationContext(), startIntent);
            } catch (Exception ignored) {
                // Android 12+ background start restrictions: service will attach on next foreground action
            }
        }
    }

    public static void stopServiceAndClear(Context context) {
        hasPendingUpdate = false;
        pendingTitle = "";
        pendingArtist = "";
        pendingArtwork = null;
        pendingDurationMs = 0L;
        pendingPositionMs = 0L;
        pendingIsPlaying = false;
        pendingIsBuffering = false;

        AuralisPlaybackService svc = instance;
        if (svc != null) {
            svc.clearForegroundAndStop();
            return;
        }
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(NOTIFICATION_ID);
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        createNotificationChannel();
        initMediaSession();
        if (hasPendingUpdate) {
            applyStateAndNotify(
                pendingTitle,
                pendingArtist,
                pendingArtwork,
                pendingDurationMs,
                pendingPositionMs,
                pendingIsPlaying,
                pendingIsBuffering,
                pendingHasNext,
                pendingHasPrev
            );
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Auralis Playback",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Media playback controls for Auralis Music");
            channel.setShowBadge(false);
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(channel);
        }
    }

    private void initMediaSession() {
        mediaSession = new MediaSessionCompat(this, "AuralisMediaSession");
        mediaSession.setSessionActivity(createContentIntent());
        mediaSession.setCallback(new MediaSessionCompat.Callback() {
            @Override
            public void onPlay() {
                PlaybackActionCallback cb = actionCallback;
                if (cb != null) cb.onPlay();
            }

            @Override
            public void onPause() {
                PlaybackActionCallback cb = actionCallback;
                if (cb != null) cb.onPause();
            }

            @Override
            public void onSkipToNext() {
                PlaybackActionCallback cb = actionCallback;
                if (cb != null) cb.onNext();
            }

            @Override
            public void onSkipToPrevious() {
                PlaybackActionCallback cb = actionCallback;
                if (cb != null) cb.onPrevious();
            }

            @Override
            public void onSeekTo(long pos) {
                PlaybackActionCallback cb = actionCallback;
                if (cb != null) cb.onSeekTo(Math.max(0L, pos));
            }

            @Override
            public void onStop() {
                PlaybackActionCallback cb = actionCallback;
                if (cb != null) cb.onStop();
            }
        });
        mediaSession.setActive(true);
    }

    private PendingIntent createContentIntent() {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(this, 0, launch, flags);
    }

    private PendingIntent createActionIntent(String action, int requestCode) {
        Intent intent = new Intent(this, AuralisPlaybackService.class);
        intent.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getService(this, requestCode, intent, flags);
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        PlaybackActionCallback cb = actionCallback;

        if (ACTION_PLAY_PAUSE.equals(action) && cb != null) {
            if (cb.isActivelyPlaying()) {
                cb.onPause();
            } else {
                cb.onPlay();
            }
        } else if (ACTION_PLAY.equals(action) && cb != null) {
            cb.onPlay();
        } else if (ACTION_PAUSE.equals(action) && cb != null) {
            cb.onPause();
        } else if (ACTION_NEXT.equals(action) && cb != null) {
            cb.onNext();
        } else if (ACTION_PREV.equals(action) && cb != null) {
            cb.onPrevious();
        } else if (ACTION_STOP.equals(action)) {
            if (cb != null) cb.onStop();
            clearForegroundAndStop();
            return START_NOT_STICKY;
        } else if (hasPendingUpdate) {
            applyStateAndNotify(
                pendingTitle,
                pendingArtist,
                pendingArtwork,
                pendingDurationMs,
                pendingPositionMs,
                pendingIsPlaying,
                pendingIsBuffering,
                pendingHasNext,
                pendingHasPrev
            );
        } else {
            // Satisfy Android 8+ startForegroundService() contract immediately if started cold
            promoteToForeground(buildNotification("Auralis Music", "", null, false, false, false));
        }

        return START_NOT_STICKY;
    }

    private void applyStateAndNotify(
        String title,
        String artist,
        @Nullable Bitmap artwork,
        long durationMs,
        long positionMs,
        boolean isPlaying,
        boolean isBuffering,
        boolean hasNext,
        boolean hasPrevious
    ) {
        if (mediaSession == null) return;

        String safeTitle = (title != null && !title.trim().isEmpty()) ? title.trim() : "Auralis Music";
        String safeArtist = artist != null ? artist.trim() : "";

        MediaMetadataCompat.Builder meta = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, safeTitle)
            .putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_TITLE, safeTitle)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, safeArtist)
            .putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_SUBTITLE, safeArtist)
            .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, durationMs > 0L ? durationMs : -1L);

        if (artwork != null && !artwork.isRecycled()) {
            meta.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, artwork);
            meta.putBitmap(MediaMetadataCompat.METADATA_KEY_ART, artwork);
        }
        mediaSession.setMetadata(meta.build());

        long actions =
            PlaybackStateCompat.ACTION_PLAY |
            PlaybackStateCompat.ACTION_PAUSE |
            PlaybackStateCompat.ACTION_PLAY_PAUSE |
            PlaybackStateCompat.ACTION_SEEK_TO |
            PlaybackStateCompat.ACTION_STOP;
        if (hasNext) actions |= PlaybackStateCompat.ACTION_SKIP_TO_NEXT;
        if (hasPrevious) actions |= PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS;
        // Always expose skip buttons so Bluetooth / car head units stay responsive to JS queue wrap
        actions |= PlaybackStateCompat.ACTION_SKIP_TO_NEXT | PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS;

        int state = isPlaying
            ? PlaybackStateCompat.STATE_PLAYING
            : isBuffering
                ? PlaybackStateCompat.STATE_BUFFERING
                : PlaybackStateCompat.STATE_PAUSED;
        float speed = isPlaying ? 1.0f : 0.0f;

        PlaybackStateCompat playbackState = new PlaybackStateCompat.Builder()
            .setActions(actions)
            .setState(state, Math.max(0L, positionMs), speed)
            .build();
        mediaSession.setPlaybackState(playbackState);
        mediaSession.setActive(true);

        Notification notification = buildNotification(
            safeTitle,
            safeArtist,
            artwork,
            isPlaying,
            hasNext,
            hasPrevious
        );

        if (isPlaying || isBuffering || !isForeground) {
            promoteToForeground(notification);
        } else {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.notify(NOTIFICATION_ID, notification);
                }
            } catch (Exception ignored) {
            }
        }
    }

    private void promoteToForeground(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                );
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            isForeground = true;
        } catch (Exception ignored) {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.notify(NOTIFICATION_ID, notification);
                }
            } catch (Exception ignored2) {
            }
        }
    }

    private Notification buildNotification(
        String title,
        String artist,
        @Nullable Bitmap artwork,
        boolean isPlaying,
        boolean hasNext,
        boolean hasPrevious
    ) {
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(title)
            .setContentText(artist)
            .setSubText("Auralis")
            .setContentIntent(createContentIntent())
            .setDeleteIntent(createActionIntent(ACTION_STOP, 14))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(isPlaying)
            .setOnlyAlertOnce(true)
            .setShowWhen(false);

        if (artwork != null && !artwork.isRecycled()) {
            builder.setLargeIcon(artwork);
        }

        builder.addAction(
            android.R.drawable.ic_media_previous,
            "Previous",
            createActionIntent(ACTION_PREV, 11)
        );
        builder.addAction(
            isPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
            isPlaying ? "Pause" : "Play",
            createActionIntent(ACTION_PLAY_PAUSE, 12)
        );
        builder.addAction(
            android.R.drawable.ic_media_next,
            "Next",
            createActionIntent(ACTION_NEXT, 13)
        );

        MediaStyle style = new MediaStyle()
            .setMediaSession(mediaSession != null ? mediaSession.getSessionToken() : null)
            .setShowActionsInCompactView(0, 1, 2);
        builder.setStyle(style);

        return builder.build();
    }

    private void clearForegroundAndStop() {
        isForeground = false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {
        }
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(NOTIFICATION_ID);
            }
        } catch (Exception ignored) {
        }
        stopSelf();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        PlaybackActionCallback cb = actionCallback;
        boolean playing = cb != null && cb.isActivelyPlaying();
        if (!playing) {
            clearForegroundAndStop();
        }
        super.onTaskRemoved(rootIntent);
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        instance = null;
        isForeground = false;
        if (mediaSession != null) {
            try {
                mediaSession.setActive(false);
                mediaSession.release();
            } catch (Exception ignored) {
            }
            mediaSession = null;
        }
        super.onDestroy();
    }
}
