package com.auralis.music;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import androidx.activity.result.ActivityResult;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;

@CapacitorPlugin(
    name = "VoiceInput",
    permissions = {
        @Permission(alias = "audio", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public class VoiceInputPlugin extends Plugin {

    private static final String PREFS_NAME = "auralis_voice_prefs";
    private static final String KEY_ASKED_AUDIO_PERM = "asked_record_audio";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer speechRecognizer;
    private boolean isListening = false;
    private String lastPartialText = "";
    private boolean emittedFinalForSession = false;

    private boolean hasAudioPermission() {
        return ContextCompat.checkSelfPermission(
            getContext(),
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isRecognitionServiceAvailable() {
        try {
            return SpeechRecognizer.isRecognitionAvailable(getContext());
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean isPermanentlyDenied() {
        if (hasAudioPermission()) return false;
        Activity activity = getActivity();
        if (activity == null) return false;
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Activity.MODE_PRIVATE);
        boolean wasAsked = prefs.getBoolean(KEY_ASKED_AUDIO_PERM, false);
        if (!wasAsked) return false;
        return !ActivityCompat.shouldShowRequestPermissionRationale(
            activity,
            Manifest.permission.RECORD_AUDIO
        );
    }

    private void markAudioPermissionAsked() {
        try {
            getContext()
                .getSharedPreferences(PREFS_NAME, Activity.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_ASKED_AUDIO_PERM, true)
                .apply();
        } catch (Exception ignored) {
        }
    }

    private void emitPartial(String text) {
        JSObject payload = new JSObject();
        payload.put("text", text != null ? text : "");
        notifyListeners("voicePartial", payload);
    }

    private void emitResult(String text) {
        emittedFinalForSession = true;
        JSObject payload = new JSObject();
        payload.put("text", text != null ? text : "");
        notifyListeners("voiceResult", payload);
    }

    private void emitError(int code, String message, boolean permanentlyDenied) {
        JSObject payload = new JSObject();
        payload.put("code", code);
        payload.put("message", message != null ? message : "Voice input failed");
        payload.put("permanentlyDenied", permanentlyDenied);
        notifyListeners("voiceError", payload);
    }

    private void emitEnd() {
        isListening = false;
        notifyListeners("voiceEnd", new JSObject());
    }

    private String mapErrorMessage(int errorCode) {
        switch (errorCode) {
            case SpeechRecognizer.ERROR_AUDIO:
                return "Audio recording error. Check your microphone.";
            case SpeechRecognizer.ERROR_CLIENT:
                return "Voice recognition cancelled.";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "Microphone permission denied. Allow mic access in Android Settings.";
            case SpeechRecognizer.ERROR_NETWORK:
                return "Network error during voice recognition.";
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                return "Voice recognition timed out. Try again.";
            case SpeechRecognizer.ERROR_NO_MATCH:
                return "Didn't catch that. Please speak clearly and try again.";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                return "Voice recognizer is busy. Please try again.";
            case SpeechRecognizer.ERROR_SERVER:
                return "Speech service error. Please try again.";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "No speech detected. Tap the mic and try again.";
            case 10: // ERROR_TOO_MANY_REQUESTS
                return "Too many voice requests. Please wait a moment.";
            case 11: // ERROR_SERVER_DISCONNECTED
                return "Speech service disconnected. Please try again.";
            case 12: // ERROR_LANGUAGE_NOT_SUPPORTED
            case 13: // ERROR_LANGUAGE_UNAVAILABLE
                return "Selected speech language is unavailable on this device.";
            default:
                return "Voice input failed (code " + errorCode + ").";
        }
    }

    private void destroyRecognizer() {
        if (speechRecognizer != null) {
            try {
                speechRecognizer.cancel();
            } catch (Exception ignored) {
            }
            try {
                speechRecognizer.destroy();
            } catch (Exception ignored) {
            }
            speechRecognizer = null;
        }
    }

    private void ensureRecognizer() {
        if (speechRecognizer != null) return;
        speechRecognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
        speechRecognizer.setRecognitionListener(new RecognitionListener() {
            @Override
            public void onReadyForSpeech(Bundle params) {
                isListening = true;
            }

            @Override
            public void onBeginningOfSpeech() {
                isListening = true;
            }

            @Override
            public void onRmsChanged(float rmsdB) {
            }

            @Override
            public void onBufferReceived(byte[] buffer) {
            }

            @Override
            public void onEndOfSpeech() {
            }

            @Override
            public void onError(int error) {
                isListening = false;
                if (error == SpeechRecognizer.ERROR_CLIENT) {
                    emitEnd();
                    return;
                }
                // Some Android builds emit ERROR_NO_MATCH right after a useful partial transcript
                if (
                    error == SpeechRecognizer.ERROR_NO_MATCH &&
                    !emittedFinalForSession &&
                    lastPartialText != null &&
                    !lastPartialText.trim().isEmpty()
                ) {
                    String recovered = lastPartialText.trim();
                    lastPartialText = "";
                    emitResult(recovered);
                    emitEnd();
                    return;
                }
                boolean denied =
                    error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS && isPermanentlyDenied();
                lastPartialText = "";
                emitError(error, mapErrorMessage(error), denied);
                emitEnd();
            }

            @Override
            public void onResults(Bundle results) {
                isListening = false;
                String best = "";
                if (results != null) {
                    ArrayList<String> matches = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (matches != null && !matches.isEmpty() && matches.get(0) != null) {
                        best = matches.get(0).trim();
                    }
                }
                if (best.isEmpty() && lastPartialText != null && !lastPartialText.trim().isEmpty()) {
                    best = lastPartialText.trim();
                }
                lastPartialText = "";
                if (!best.isEmpty()) {
                    emitResult(best);
                } else {
                    emitError(SpeechRecognizer.ERROR_NO_MATCH, mapErrorMessage(SpeechRecognizer.ERROR_NO_MATCH), false);
                }
                emitEnd();
            }

            @Override
            public void onPartialResults(Bundle partialResults) {
                if (partialResults == null) return;
                ArrayList<String> matches = partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                if (matches != null && !matches.isEmpty() && matches.get(0) != null) {
                    String text = matches.get(0).trim();
                    if (!text.isEmpty()) {
                        lastPartialText = text;
                        emitPartial(text);
                    }
                }
            }

            @Override
            public void onEvent(int eventType, Bundle params) {
            }
        });
    }

    private Intent buildRecognizerIntent(String locale) {
        String safeLocale = (locale != null && !locale.trim().isEmpty()) ? locale.trim() : "en-IN";
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, safeLocale);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, safeLocale);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
        intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak a song, artist, or request…");
        return intent;
    }

    private void fallbackToSpeechIntent(PluginCall call, String locale) {
        try {
            Intent fallbackIntent = buildRecognizerIntent(locale);
            isListening = true;
            startActivityForResult(call, fallbackIntent, "speechActivityResult");
        } catch (Exception e) {
            isListening = false;
            String msg = "No speech recognition service available on this device.";
            emitError(-1, msg, false);
            emitEnd();
            call.reject(msg);
        }
    }

    private void startRecognitionInternal(PluginCall call, String locale) {
        mainHandler.post(() -> {
            lastPartialText = "";
            emittedFinalForSession = false;

            if (!isRecognitionServiceAvailable()) {
                fallbackToSpeechIntent(call, locale);
                return;
            }

            try {
                ensureRecognizer();
                // Cancel any lingering session before restarting so alternating taps never fail
                try {
                    speechRecognizer.cancel();
                } catch (Exception ignored) {
                }
                isListening = true;
                speechRecognizer.startListening(buildRecognizerIntent(locale));
                JSObject res = new JSObject();
                res.put("started", true);
                res.put("mode", "native");
                call.resolve(res);
            } catch (Exception e) {
                // Some OEM ROMs report isRecognitionAvailable()=true but throw on create/start
                destroyRecognizer();
                isListening = false;
                fallbackToSpeechIntent(call, locale);
            }
        });
    }

    @ActivityCallback
    private void speechActivityResult(PluginCall call, ActivityResult result) {
        isListening = false;
        if (result == null) {
            emitEnd();
            if (call != null) {
                call.resolve(new JSObject().put("started", false).put("cancelled", true));
            }
            return;
        }
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> matches = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            String best = (matches != null && !matches.isEmpty() && matches.get(0) != null)
                ? matches.get(0).trim()
                : "";
            if (!best.isEmpty()) {
                emitResult(best);
            } else {
                emitError(SpeechRecognizer.ERROR_NO_MATCH, mapErrorMessage(SpeechRecognizer.ERROR_NO_MATCH), false);
            }
        }
        emitEnd();
        if (call != null) {
            call.resolve(new JSObject().put("started", true).put("mode", "intent"));
        }
    }

    @PluginMethod
    public void checkPermission(PluginCall call) {
        boolean granted = hasAudioPermission();
        JSObject res = new JSObject();
        res.put("granted", granted);
        res.put("permanentlyDenied", !granted && isPermanentlyDenied());
        res.put("available", isRecognitionServiceAvailable());
        call.resolve(res);
    }

    @PluginMethod
    public void startListening(PluginCall call) {
        String locale = call.getString("locale", "en-IN");
        if (hasAudioPermission()) {
            startRecognitionInternal(call, locale);
            return;
        }
        markAudioPermissionAsked();
        requestPermissionForAlias("audio", call, "audioPermissionCallback");
    }

    @PermissionCallback
    private void audioPermissionCallback(PluginCall call) {
        if (getPermissionState("audio") == PermissionState.GRANTED || hasAudioPermission()) {
            String locale = call.getString("locale", "en-IN");
            startRecognitionInternal(call, locale);
            return;
        }
        boolean permanentlyDenied = isPermanentlyDenied();
        String msg = permanentlyDenied
            ? "Microphone permission permanently denied. Open Android Settings to enable it."
            : "Microphone permission denied. Tap the mic to allow access.";
        emitError(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS, msg, permanentlyDenied);
        emitEnd();
        JSObject err = new JSObject();
        err.put("started", false);
        err.put("permanentlyDenied", permanentlyDenied);
        err.put("message", msg);
        call.resolve(err);
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        boolean cancel = Boolean.TRUE.equals(call.getBoolean("cancel", false));
        mainHandler.post(() -> {
            if (speechRecognizer != null) {
                try {
                    if (cancel) {
                        lastPartialText = "";
                        speechRecognizer.cancel();
                        emitEnd();
                    } else {
                        speechRecognizer.stopListening();
                    }
                } catch (Exception ignored) {
                    emitEnd();
                }
            } else if (isListening) {
                emitEnd();
            }
            call.resolve(new JSObject().put("stopped", true));
        });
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

    @Override
    protected void handleOnDestroy() {
        mainHandler.post(() -> {
            destroyRecognizer();
            isListening = false;
        });
        super.handleOnDestroy();
    }
}
