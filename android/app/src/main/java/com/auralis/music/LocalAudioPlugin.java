package com.auralis.music;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.Arrays;
import java.util.Comparator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(
    name = "LocalAudio",
    permissions = {
        @Permission(alias = "readAudio", strings = { Manifest.permission.READ_MEDIA_AUDIO }),
        @Permission(alias = "readStorageLegacy", strings = { Manifest.permission.READ_EXTERNAL_STORAGE })
    }
)
public class LocalAudioPlugin extends Plugin {

    private static final Uri ALBUM_ART_BASE_URI = Uri.parse("content://media/external/audio/albumart");
    private static final String EXTERNAL_CACHE_DIR = "external_audio";
    private static final int MAX_EXTERNAL_CACHE_FILES = 15;
    private static final long MAX_EXTERNAL_CACHE_AGE_MS = 24L * 60L * 60L * 1000L;

    private static final Object PENDING_LOCK = new Object();
    private static volatile JSObject pendingExternalAudio = null;
    private static volatile LocalAudioPlugin liveInstance = null;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @Override
    public void load() {
        super.load();
        liveInstance = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (liveInstance == this) {
            liveInstance = null;
        }
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private String requiredPermissionAlias() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? "readAudio"
            : "readStorageLegacy";
    }

    private String requiredPermissionString() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? Manifest.permission.READ_MEDIA_AUDIO
            : Manifest.permission.READ_EXTERNAL_STORAGE;
    }

    private boolean hasAudioReadPermission() {
        return ContextCompat.checkSelfPermission(
            getContext(),
            requiredPermissionString()
        ) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void checkPermission(PluginCall call) {
        JSObject res = new JSObject();
        res.put("granted", hasAudioReadPermission());
        call.resolve(res);
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve(new JSObject().put("opened", true));
        } catch (Exception e) {
            call.reject("Could not open app settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void scanLocalAudio(PluginCall call) {
        if (hasAudioReadPermission()) {
            performScan(call);
            return;
        }
        requestPermissionForAlias(requiredPermissionAlias(), call, "readAudioPermissionCallback");
    }

    @PermissionCallback
    private void readAudioPermissionCallback(PluginCall call) {
        if (
            getPermissionState(requiredPermissionAlias()) == PermissionState.GRANTED ||
            hasAudioReadPermission()
        ) {
            performScan(call);
            return;
        }
        JSObject res = new JSObject();
        res.put("permissionGranted", false);
        res.put("tracks", new JSArray());
        res.put("count", 0);
        call.resolve(res);
    }

    private void performScan(PluginCall call) {
        final double minDurationSec = call.getDouble("minDurationSec", 15.0);
        final long minDurationMs = Math.max(0L, Math.round(minDurationSec * 1000.0));
        final Context ctx = getContext().getApplicationContext();

        executor.execute(() -> {
            JSArray tracks = new JSArray();
            Cursor cursor = null;
            try {
                ContentResolver resolver = ctx.getContentResolver();
                String[] projection;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    projection = new String[] {
                        MediaStore.Audio.Media._ID,
                        MediaStore.Audio.Media.TITLE,
                        MediaStore.Audio.Media.DISPLAY_NAME,
                        MediaStore.Audio.Media.ARTIST,
                        MediaStore.Audio.Media.ALBUM,
                        MediaStore.Audio.Media.ALBUM_ID,
                        MediaStore.Audio.Media.DURATION,
                        MediaStore.Audio.Media.SIZE,
                        MediaStore.Audio.Media.DATE_ADDED,
                        MediaStore.Audio.Media.RELATIVE_PATH,
                        MediaStore.Audio.Media.IS_RINGTONE,
                        MediaStore.Audio.Media.IS_ALARM,
                        MediaStore.Audio.Media.IS_NOTIFICATION,
                    };
                } else {
                    projection = new String[] {
                        MediaStore.Audio.Media._ID,
                        MediaStore.Audio.Media.TITLE,
                        MediaStore.Audio.Media.DISPLAY_NAME,
                        MediaStore.Audio.Media.ARTIST,
                        MediaStore.Audio.Media.ALBUM,
                        MediaStore.Audio.Media.ALBUM_ID,
                        MediaStore.Audio.Media.DURATION,
                        MediaStore.Audio.Media.SIZE,
                        MediaStore.Audio.Media.DATE_ADDED,
                        MediaStore.Audio.Media.DATA,
                        MediaStore.Audio.Media.IS_RINGTONE,
                        MediaStore.Audio.Media.IS_ALARM,
                        MediaStore.Audio.Media.IS_NOTIFICATION,
                    };
                }

                String selection = MediaStore.Audio.Media.DURATION + " >= ?";
                String[] selectionArgs = new String[] { String.valueOf(minDurationMs) };
                if (minDurationMs > 0L) {
                    selection += " AND " + MediaStore.Audio.Media.IS_RINGTONE + " = 0"
                        + " AND " + MediaStore.Audio.Media.IS_ALARM + " = 0"
                        + " AND " + MediaStore.Audio.Media.IS_NOTIFICATION + " = 0";
                }

                cursor = resolver.query(
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                    projection,
                    selection,
                    selectionArgs,
                    MediaStore.Audio.Media.DATE_ADDED + " DESC"
                );

                if (cursor != null) {
                    int idCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID);
                    int titleCol = cursor.getColumnIndex(MediaStore.Audio.Media.TITLE);
                    int displayNameCol = cursor.getColumnIndex(MediaStore.Audio.Media.DISPLAY_NAME);
                    int artistCol = cursor.getColumnIndex(MediaStore.Audio.Media.ARTIST);
                    int albumCol = cursor.getColumnIndex(MediaStore.Audio.Media.ALBUM);
                    int albumIdCol = cursor.getColumnIndex(MediaStore.Audio.Media.ALBUM_ID);
                    int durCol = cursor.getColumnIndex(MediaStore.Audio.Media.DURATION);
                    int sizeCol = cursor.getColumnIndex(MediaStore.Audio.Media.SIZE);
                    int dateCol = cursor.getColumnIndex(MediaStore.Audio.Media.DATE_ADDED);
                    int relPathCol = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                        ? cursor.getColumnIndex(MediaStore.Audio.Media.RELATIVE_PATH)
                        : -1;
                    int dataCol = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                        ? cursor.getColumnIndex(MediaStore.Audio.Media.DATA)
                        : -1;

                    while (cursor.moveToNext()) {
                        long id = cursor.getLong(idCol);
                        long durMs = durCol >= 0 ? cursor.getLong(durCol) : 0L;
                        String rawTitle = titleCol >= 0 ? cursor.getString(titleCol) : null;
                        String displayName = displayNameCol >= 0 ? cursor.getString(displayNameCol) : null;
                        String title = cleanTitle(rawTitle, displayName);

                        String artist = artistCol >= 0 ? cursor.getString(artistCol) : null;
                        if (artist == null || artist.trim().isEmpty() || "<unknown>".equalsIgnoreCase(artist.trim())) {
                            artist = "Local Audio";
                        } else {
                            artist = artist.trim();
                        }

                        String album = albumCol >= 0 ? cursor.getString(albumCol) : null;
                        if (album == null || "<unknown>".equalsIgnoreCase(album.trim())) {
                            album = "";
                        } else {
                            album = album.trim();
                        }

                        long albumId = albumIdCol >= 0 ? cursor.getLong(albumIdCol) : 0L;
                        String albumArtUri = albumId > 0L
                            ? ContentUris.withAppendedId(ALBUM_ART_BASE_URI, albumId).toString()
                            : "";

                        Uri contentUri = ContentUris.withAppendedId(
                            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                            id
                        );

                        String folder = "";
                        if (relPathCol >= 0) {
                            String rel = cursor.getString(relPathCol);
                            folder = extractFolderName(rel);
                        } else if (dataCol >= 0) {
                            String abs = cursor.getString(dataCol);
                            folder = extractFolderFromPath(abs);
                        }

                        long sizeBytes = sizeCol >= 0 ? cursor.getLong(sizeCol) : 0L;
                        long dateAdded = dateCol >= 0 ? cursor.getLong(dateCol) : 0L;

                        JSObject obj = new JSObject();
                        obj.put("id", "device_" + id);
                        obj.put("title", title);
                        obj.put("artist", artist);
                        obj.put("album", album);
                        obj.put("duration", Math.max(0, Math.round(durMs / 1000.0)));
                        obj.put("uri", contentUri.toString());
                        obj.put("albumArtUri", albumArtUri);
                        obj.put("folder", folder);
                        obj.put("sizeBytes", sizeBytes);
                        obj.put("dateAdded", dateAdded);
                        tracks.put(obj);
                    }
                }

                JSObject res = new JSObject();
                res.put("permissionGranted", true);
                res.put("tracks", tracks);
                res.put("count", tracks.length());
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Failed to scan local audio: " + e.getMessage());
            } finally {
                if (cursor != null) {
                    try {
                        cursor.close();
                    } catch (Exception ignored) {
                    }
                }
            }
        });
    }

    @PluginMethod
    public void consumePendingExternalAudio(PluginCall call) {
        JSObject pending;
        synchronized (PENDING_LOCK) {
            pending = pendingExternalAudio;
            pendingExternalAudio = null;
        }
        JSObject res = new JSObject();
        if (pending != null) {
            res.put("track", pending);
        } else {
            res.put("track", JSObject.NULL);
        }
        call.resolve(res);
    }

    public static void handleIncomingIntent(@NonNull Context context, @Nullable Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_VIEW.equals(action)) return;
        final Uri uri = intent.getData();
        if (uri == null) return;

        final String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
        if (!"content".equals(scheme) && !"file".equals(scheme)) return;

        final String type = intent.getType() != null ? intent.getType().toLowerCase() : "";
        final String pathLower = uri.toString().toLowerCase();
        boolean looksAudio =
            type.startsWith("audio/") ||
            "application/ogg".equals(type) ||
            "application/x-ogg".equals(type) ||
            pathLower.matches(".*\\.(mp3|m4a|aac|flac|wav|ogg|opus|wma|webm)(\\?.*)?$");

        if (!looksAudio) {
            try {
                String resolvedType = context.getContentResolver().getType(uri);
                if (resolvedType != null) {
                    String rl = resolvedType.toLowerCase();
                    looksAudio = rl.startsWith("audio/") || "application/ogg".equals(rl) || "application/x-ogg".equals(rl);
                }
            } catch (Exception ignored) {
            }
        }
        if (!looksAudio) return;

        // Try taking persistable read permission for document-provider URIs
        if ("content".equals(scheme) && (intent.getFlags() & Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) != 0) {
            try {
                context.getContentResolver().takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
                );
            } catch (Exception ignored) {
            }
        }

        final Context appCtx = context.getApplicationContext();
        final int flags = intent.getFlags();
        Executors.newSingleThreadExecutor().execute(() -> {
            JSObject trackObj = resolveExternalAudioTrack(appCtx, uri, type, flags);
            if (trackObj == null) return;

            LocalAudioPlugin inst = liveInstance;
            if (inst != null) {
                // Warm start: deliver immediately and clear pending
                synchronized (PENDING_LOCK) {
                    pendingExternalAudio = null;
                }
                inst.notifyListeners("localAudioOpened", trackObj, true);
            } else {
                // Cold start: hold until React calls consumePendingExternalAudio()
                synchronized (PENDING_LOCK) {
                    pendingExternalAudio = trackObj;
                }
            }
        });
    }

    @Nullable
    private static JSObject resolveExternalAudioTrack(
        @NonNull Context context,
        @NonNull Uri uri,
        @Nullable String mimeType,
        int intentFlags
    ) {
        String displayName = queryDisplayName(context, uri);
        long sizeBytes = querySize(context, uri);

        // Copy transient third-party content:// streams into app cacheDir/external_audio
        // so Media3 keeps playing seamlessly when switching away from Files/WhatsApp.
        String playableUri = uri.toString();
        boolean isTransient =
            "content".equalsIgnoreCase(uri.getScheme()) &&
            (intentFlags & Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) == 0;

        if (isTransient) {
            File copied = copyToExternalCache(context, uri, displayName, mimeType);
            if (copied != null && copied.exists() && copied.length() > 0L) {
                playableUri = Uri.fromFile(copied).toString();
                if (sizeBytes <= 0L) {
                    sizeBytes = copied.length();
                }
            }
        }

        String title = "";
        String artist = "";
        String album = "";
        long durationMs = 0L;

        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            if (playableUri.startsWith("file://")) {
                String p = Uri.parse(playableUri).getPath();
                if (p != null) retriever.setDataSource(p);
            } else {
                retriever.setDataSource(context, Uri.parse(playableUri));
            }
            title = safeTrim(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE));
            artist = safeTrim(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST));
            album = safeTrim(retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM));
            String durStr = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (durStr != null && !durStr.trim().isEmpty()) {
                durationMs = Long.parseLong(durStr.trim());
            }
        } catch (Exception ignored) {
        } finally {
            try {
                retriever.release();
            } catch (Exception ignored) {
            }
        }

        String finalTitle = cleanTitle(title, displayName);
        if (artist.isEmpty() || "<unknown>".equalsIgnoreCase(artist)) {
            artist = "Local Audio";
        }
        if ("<unknown>".equalsIgnoreCase(album)) {
            album = "";
        }

        String id = "ext_" + Math.abs((playableUri + "::" + finalTitle).hashCode());
        JSObject obj = new JSObject();
        obj.put("id", id);
        obj.put("title", finalTitle);
        obj.put("artist", artist);
        obj.put("album", album);
        obj.put("duration", Math.max(0, Math.round(durationMs / 1000.0)));
        obj.put("uri", playableUri);
        obj.put("albumArtUri", "");
        obj.put("folder", "Opened externally");
        obj.put("sizeBytes", sizeBytes);
        obj.put("dateAdded", System.currentTimeMillis() / 1000L);
        return obj;
    }

    @Nullable
    private static File copyToExternalCache(
        @NonNull Context context,
        @NonNull Uri uri,
        @Nullable String displayName,
        @Nullable String mimeType
    ) {
        File dir = new File(context.getCacheDir(), EXTERNAL_CACHE_DIR);
        if (!dir.exists() && !dir.mkdirs()) {
            return null;
        }
        cleanupExternalCache(dir);

        String ext = guessExtension(displayName, mimeType);
        String safeBase = String.valueOf(Math.abs(uri.toString().hashCode()));
        File dest = new File(dir, "audio_" + safeBase + ext);

        InputStream in = null;
        FileOutputStream out = null;
        try {
            in = context.getContentResolver().openInputStream(uri);
            if (in == null) return null;
            out = new FileOutputStream(dest);
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            out.flush();
            return dest;
        } catch (Exception ignored) {
            if (dest.exists()) {
                //noinspection ResultOfMethodCallIgnored
                dest.delete();
            }
            return null;
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (Exception ignored) {
                }
            }
            if (out != null) {
                try {
                    out.close();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private static void cleanupExternalCache(@NonNull File dir) {
        try {
            File[] files = dir.listFiles();
            if (files == null || files.length == 0) return;
            long now = System.currentTimeMillis();
            for (File f : files) {
                if (now - f.lastModified() > MAX_EXTERNAL_CACHE_AGE_MS) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
            files = dir.listFiles();
            if (files != null && files.length > MAX_EXTERNAL_CACHE_FILES) {
                Arrays.sort(files, Comparator.comparingLong(File::lastModified));
                int toRemove = files.length - MAX_EXTERNAL_CACHE_FILES;
                for (int i = 0; i < toRemove; i++) {
                    //noinspection ResultOfMethodCallIgnored
                    files[i].delete();
                }
            }
        } catch (Exception ignored) {
        }
    }

    private static String queryDisplayName(@NonNull Context context, @NonNull Uri uri) {
        if ("file".equalsIgnoreCase(uri.getScheme())) {
            String last = uri.getLastPathSegment();
            return last != null ? last : "Audio File";
        }
        Cursor c = null;
        try {
            c = context.getContentResolver().query(
                uri,
                new String[] { OpenableColumns.DISPLAY_NAME },
                null,
                null,
                null
            );
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = c.getString(idx);
                    if (name != null && !name.trim().isEmpty()) {
                        return name.trim();
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) {
                try {
                    c.close();
                } catch (Exception ignored) {
                }
            }
        }
        String last = uri.getLastPathSegment();
        return last != null ? last : "Audio File";
    }

    private static long querySize(@NonNull Context context, @NonNull Uri uri) {
        if ("file".equalsIgnoreCase(uri.getScheme()) && uri.getPath() != null) {
            return new File(uri.getPath()).length();
        }
        Cursor c = null;
        try {
            c = context.getContentResolver().query(
                uri,
                new String[] { OpenableColumns.SIZE },
                null,
                null,
                null
            );
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.SIZE);
                if (idx >= 0 && !c.isNull(idx)) {
                    return c.getLong(idx);
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) {
                try {
                    c.close();
                } catch (Exception ignored) {
                }
            }
        }
        return 0L;
    }

    private static String guessExtension(@Nullable String displayName, @Nullable String mimeType) {
        if (displayName != null) {
            int dot = displayName.lastIndexOf('.');
            if (dot > 0 && dot < displayName.length() - 1) {
                String ext = displayName.substring(dot).toLowerCase();
                if (ext.length() <= 6) return ext;
            }
        }
        if (mimeType != null) {
            String m = mimeType.toLowerCase();
            if (m.contains("mp4") || m.contains("m4a") || m.contains("aac")) return ".m4a";
            if (m.contains("flac")) return ".flac";
            if (m.contains("ogg") || m.contains("opus")) return ".ogg";
            if (m.contains("wav")) return ".wav";
            if (m.contains("webm")) return ".webm";
        }
        return ".mp3";
    }

    private static String cleanTitle(@Nullable String rawTitle, @Nullable String displayName) {
        String candidate = safeTrim(rawTitle);
        if (!candidate.isEmpty() && !"<unknown>".equalsIgnoreCase(candidate)) {
            return candidate;
        }
        String file = safeTrim(displayName);
        if (!file.isEmpty()) {
            int dot = file.lastIndexOf('.');
            if (dot > 0) {
                file = file.substring(0, dot);
            }
            return file.replace('_', ' ').trim();
        }
        return "Untitled Audio";
    }

    private static String extractFolderName(@Nullable String relPath) {
        if (relPath == null || relPath.trim().isEmpty()) return "Phone";
        String trimmed = relPath.trim();
        while (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        int slash = trimmed.lastIndexOf('/');
        return slash >= 0 && slash < trimmed.length() - 1 ? trimmed.substring(slash + 1) : trimmed;
    }

    private static String extractFolderFromPath(@Nullable String absPath) {
        if (absPath == null || absPath.trim().isEmpty()) return "Phone";
        File parent = new File(absPath).getParentFile();
        return parent != null && parent.getName() != null && !parent.getName().isEmpty()
            ? parent.getName()
            : "Phone";
    }

    private static String safeTrim(@Nullable String value) {
        return value == null ? "" : value.trim();
    }
}
