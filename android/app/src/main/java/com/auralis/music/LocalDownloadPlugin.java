package com.auralis.music;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "LocalDownload")
public class LocalDownloadPlugin extends Plugin {

    private static final String ANDROID_CHROME_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36";
    private static final int BUFFER_SIZE = 16 * 1024;
    private static final int MAX_REDIRECTS = 5;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private static String sanitizeFileName(String raw) {
        String name = raw == null ? "Auralis Track.m4a" : raw.trim();
        // Strip path separators & illegal filesystem characters
        name = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", " ").replaceAll("\\s+", " ").trim();
        if (name.startsWith(".")) {
            name = "Auralis " + name;
        }
        if (name.isEmpty()) {
            name = "Auralis Track.m4a";
        }
        if (name.length() > 140) {
            int dot = name.lastIndexOf('.');
            if (dot > 0 && name.length() - dot <= 8) {
                String ext = name.substring(dot);
                name = name.substring(0, 140 - ext.length()).trim() + ext;
            } else {
                name = name.substring(0, 140).trim();
            }
        }
        return name;
    }

    private HttpURLConnection openWithRedirects(String urlString) throws Exception {
        String current = urlString;
        for (int i = 0; i <= MAX_REDIRECTS; i++) {
            URL url = new URL(current);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(45000);
            conn.setRequestProperty("User-Agent", ANDROID_CHROME_UA);
            conn.setRequestProperty("Accept", "*/*");
            if (current.contains("saavncdn.com") || current.contains("jiosaavn.com")) {
                conn.setRequestProperty("Referer", "https://www.jiosaavn.com/");
            }

            int code = conn.getResponseCode();
            if (
                code == HttpURLConnection.HTTP_MOVED_PERM ||
                code == HttpURLConnection.HTTP_MOVED_TEMP ||
                code == HttpURLConnection.HTTP_SEE_OTHER ||
                code == 307 ||
                code == 308
            ) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new Exception("Redirect missing Location header (HTTP " + code + ")");
                }
                URL next = new URL(url, location);
                current = next.toString();
                continue;
            }

            if (code < 200 || code >= 300) {
                conn.disconnect();
                throw new Exception("Audio download returned HTTP " + code);
            }
            return conn;
        }
        throw new Exception("Too many redirects while downloading audio");
    }

    private long writeBytesViaMediaStore(
        Context context,
        String safeFileName,
        String title,
        String artist,
        String mimeType,
        InputStream in,
        byte[] directBytes
    ) throws Exception {
        long written = 0;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = context.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Audio.Media.DISPLAY_NAME, safeFileName);
            values.put(MediaStore.Audio.Media.MIME_TYPE, mimeType);
            values.put(MediaStore.Audio.Media.TITLE, title);
            values.put(MediaStore.Audio.Media.ARTIST, artist);
            values.put(MediaStore.Audio.Media.RELATIVE_PATH, Environment.DIRECTORY_MUSIC + "/Auralis");
            values.put(MediaStore.Audio.Media.IS_MUSIC, 1);
            values.put(MediaStore.Audio.Media.IS_PENDING, 1);

            Uri collection = MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            Uri itemUri = resolver.insert(collection, values);
            if (itemUri == null) {
                throw new Exception("MediaStore failed to allocate file in Music/Auralis");
            }

            try (OutputStream out = resolver.openOutputStream(itemUri)) {
                if (out == null) {
                    throw new Exception("Unable to open MediaStore output stream");
                }
                if (directBytes != null) {
                    out.write(directBytes);
                    written = directBytes.length;
                } else {
                    byte[] buffer = new byte[BUFFER_SIZE];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        written += read;
                    }
                }
                out.flush();
            } catch (Exception ex) {
                try {
                    resolver.delete(itemUri, null, null);
                } catch (Exception ignored) {
                }
                throw ex;
            }

            if (written <= 0) {
                try {
                    resolver.delete(itemUri, null, null);
                } catch (Exception ignored) {
                }
                throw new Exception("Downloaded audio was empty (0 bytes)");
            }

            ContentValues ready = new ContentValues();
            ready.put(MediaStore.Audio.Media.IS_PENDING, 0);
            resolver.update(itemUri, ready, null, null);
            return written;
        }

        // Legacy Android 9 (API 28) and below
        File musicDir = new File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC),
            "Auralis"
        );
        if (!musicDir.exists() && !musicDir.mkdirs()) {
            throw new Exception("Could not create Music/Auralis directory");
        }
        File target = new File(musicDir, safeFileName);
        try (FileOutputStream fos = new FileOutputStream(target)) {
            if (directBytes != null) {
                fos.write(directBytes);
                written = directBytes.length;
            } else {
                byte[] buffer = new byte[BUFFER_SIZE];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    fos.write(buffer, 0, read);
                    written += read;
                }
            }
            fos.flush();
        } catch (Exception ex) {
            if (target.exists()) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
            }
            throw ex;
        }

        if (written <= 0) {
            if (target.exists()) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
            }
            throw new Exception("Downloaded audio was empty (0 bytes)");
        }

        MediaScannerConnection.scanFile(
            context,
            new String[] { target.getAbsolutePath() },
            new String[] { mimeType },
            null
        );
        return written;
    }

    @PluginMethod
    public void saveUrlToMusic(PluginCall call) {
        String url = call.getString("url", "");
        String rawFileName = call.getString("fileName", "Auralis Track.m4a");
        String title = call.getString("title", "Unknown Title");
        String artist = call.getString("artist", "Unknown Artist");
        String mimeType = call.getString("mimeType", "audio/mp4");

        if (url == null || url.trim().isEmpty()) {
            call.reject("Missing audio download URL");
            return;
        }

        String safeFileName = sanitizeFileName(rawFileName);
        Context context = getContext();

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = openWithRedirects(url.trim());
                try (InputStream in = new BufferedInputStream(conn.getInputStream(), BUFFER_SIZE)) {
                    long bytes = writeBytesViaMediaStore(
                        context,
                        safeFileName,
                        title,
                        artist,
                        mimeType,
                        in,
                        null
                    );

                    JSObject result = new JSObject();
                    result.put("saved", true);
                    result.put("fileName", safeFileName);
                    result.put("path", "Music/Auralis/" + safeFileName);
                    result.put("bytesWritten", bytes);
                    call.resolve(result);
                }
            } catch (Exception ex) {
                call.reject("Failed to save to Music/Auralis: " + ex.getMessage(), ex);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void saveBase64ToMusic(PluginCall call) {
        String base64Data = call.getString("base64Data", "");
        String rawFileName = call.getString("fileName", "Auralis Track.m4a");
        String title = call.getString("title", "Unknown Title");
        String artist = call.getString("artist", "Unknown Artist");
        String mimeType = call.getString("mimeType", "audio/mp4");

        if (base64Data == null || base64Data.trim().isEmpty()) {
            call.reject("Missing base64 audio payload");
            return;
        }

        String safeFileName = sanitizeFileName(rawFileName);
        Context context = getContext();

        executor.execute(() -> {
            try {
                String cleaned = base64Data.contains(",")
                    ? base64Data.substring(base64Data.indexOf(',') + 1)
                    : base64Data;
                byte[] decoded = Base64.decode(cleaned, Base64.DEFAULT);
                long bytes = writeBytesViaMediaStore(
                    context,
                    safeFileName,
                    title,
                    artist,
                    mimeType,
                    null,
                    decoded
                );

                JSObject result = new JSObject();
                result.put("saved", true);
                result.put("fileName", safeFileName);
                result.put("path", "Music/Auralis/" + safeFileName);
                result.put("bytesWritten", bytes);
                call.resolve(result);
            } catch (Exception ex) {
                call.reject("Failed to write audio to Music/Auralis: " + ex.getMessage(), ex);
            }
        });
    }
}
