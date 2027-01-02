package com.auralis.music;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Dialog;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

@CapacitorPlugin(name = "YouTubeAuth")
public class YouTubeAuthPlugin extends Plugin {

    private static final String YTM_ORIGIN = "https://music.youtube.com";
    private static final String YTM_DESKTOP_URL =
        "https://music.youtube.com/?persist_app=1&app=desktop";
    private static final String LOGIN_URL =
        "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmusic.youtube.com%2F%3Fpersist_app%3D1%26app%3Ddesktop";
    private static final String CLEAN_TABLET_CHROME_UA =
        "Mozilla/5.0 (Linux; Android 13; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Safari/537.36";
    private static final long COOKIE_POLL_INTERVAL_MS = 1500L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private Dialog activeDialog;
    private WebView activeWebView;
    private WebView popupWebView;
    private Runnable activePollRunnable;

    private String buildCleanUserAgent(WebSettings settings) {
        try {
            String raw = settings.getUserAgentString();
            if (raw != null && !raw.isEmpty()) {
                // Strip WebView marker, Version/X.X, and "Mobile" so Google allows sign-in
                // and music.youtube.com serves the web app instead of redirecting to Play Store.
                String cleaned = raw
                    .replace("; wv", "")
                    .replaceAll("\\s*Version/\\d+(?:\\.\\d+)*", "")
                    .replaceAll("\\s+Mobile(?=\\s|$)", "")
                    .replaceAll("\\s{2,}", " ")
                    .trim();
                if (!cleaned.isEmpty() && cleaned.contains("Chrome/")) {
                    return cleaned;
                }
            }
        } catch (Throwable ignored) {
        }
        return CLEAN_TABLET_CHROME_UA;
    }

    private int dp(Activity activity, int value) {
        return Math.round(
            TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                activity.getResources().getDisplayMetrics()
            )
        );
    }

    private boolean isAllowedInnerTubeUrl(String rawUrl) {
        if (rawUrl == null) return false;
        return rawUrl.startsWith("https://music.youtube.com/youtubei/v1/")
            || rawUrl.startsWith("https://www.youtube.com/youtubei/v1/");
    }

    private boolean isAllowedStatsUrl(String rawUrl) {
        if (rawUrl == null) return false;
        return rawUrl.startsWith("https://music.youtube.com/api/stats/")
            || rawUrl.startsWith("https://www.youtube.com/api/stats/")
            || rawUrl.startsWith("https://s.youtube.com/api/stats/");
    }

    private boolean isPlayStoreOrAppRedirect(String url) {
        if (url == null || url.isEmpty()) return false;
        String lower = url.toLowerCase();
        return lower.startsWith("intent://")
            || lower.startsWith("market://")
            || lower.startsWith("vnd.youtube")
            || lower.contains("play.google.com/store")
            || lower.contains("play.google.com/intl");
    }

    private boolean hasValidAuthCookies(String cookie) {
        return cookie != null
            && (cookie.contains("SAPISID=") || cookie.contains("__Secure-3PAPISID="));
    }

    private void safeResolve(PluginCall call, AtomicBoolean settled, JSObject result) {
        if (call != null && settled.compareAndSet(false, true)) {
            call.resolve(result);
        }
    }

    private void safeReject(PluginCall call, AtomicBoolean settled, String message) {
        if (call != null && settled.compareAndSet(false, true)) {
            call.reject(message != null && !message.isEmpty() ? message : "YouTube sign-in failed");
        }
    }

    private void stopPolling() {
        if (activePollRunnable != null) {
            mainHandler.removeCallbacks(activePollRunnable);
            activePollRunnable = null;
        }
    }

    private void destroyWebView(WebView view) {
        if (view == null) return;
        try {
            view.stopLoading();
            view.setWebViewClient(new WebViewClient());
            view.setWebChromeClient(null);
            ViewGroup parent = (ViewGroup) view.getParent();
            if (parent != null) parent.removeView(view);
            view.destroy();
        } catch (Throwable ignored) {
        }
    }

    private void cleanupDialogNow() {
        stopPolling();
        if (popupWebView != null) {
            destroyWebView(popupWebView);
            popupWebView = null;
        }
        if (activeWebView != null) {
            destroyWebView(activeWebView);
            activeWebView = null;
        }
        if (activeDialog != null) {
            Dialog d = activeDialog;
            activeDialog = null;
            try {
                if (d.isShowing()) d.dismiss();
            } catch (Throwable ignored) {
            }
        }
    }

    private void attemptCaptureSession(
        Activity activity,
        WebView view,
        CookieManager cookieManager,
        PluginCall call,
        AtomicBoolean settled,
        boolean manualTap
    ) {
        if (settled.get() || view == null) return;
        String cookie = null;
        try {
            cookie = cookieManager.getCookie(YTM_ORIGIN);
            if (!hasValidAuthCookies(cookie)) {
                cookie = cookieManager.getCookie("https://www.youtube.com");
            }
        } catch (Throwable ignored) {
        }

        if (!hasValidAuthCookies(cookie)) {
            if (manualTap && activity != null && !activity.isFinishing()) {
                Toast.makeText(
                    activity,
                    "Sign in to YouTube Music first, then tap Complete sign-in",
                    Toast.LENGTH_SHORT
                ).show();
            }
            return;
        }

        try {
            cookieManager.flush();
        } catch (Throwable ignored) {
        }

        final String capturedCookie = cookie;
        final String js =
            "(function(){try{if(window.ytcfg&&typeof window.ytcfg.get==='function'){" +
            "return JSON.stringify({" +
            "visitorData:window.ytcfg.get('VISITOR_DATA')||''," +
            "dataSyncId:window.ytcfg.get('DATASYNC_ID')||''," +
            "accountName:window.ytcfg.get('ACCOUNT_NAME')||''" +
            "});}}catch(e){}return '{}';})()";

        stopPolling();

        try {
            view.evaluateJavascript(js, rawJson -> {
                if (settled.get()) return;
                String visitorData = "";
                String dataSyncId = "";
                String accountName = "";
                try {
                    String decoded = rawJson;
                    if (decoded != null && decoded.startsWith("\"") && decoded.endsWith("\"")) {
                        JSONObject wrapper = new JSONObject("{\"v\":" + decoded + "}");
                        decoded = wrapper.optString("v", "{}");
                    }
                    if (decoded != null && decoded.trim().startsWith("{")) {
                        JSONObject meta = new JSONObject(decoded);
                        visitorData = meta.optString("visitorData", "");
                        dataSyncId = meta.optString("dataSyncId", "");
                        accountName = meta.optString("accountName", "");
                    }
                } catch (Throwable ignored) {
                }

                JSObject result = new JSObject();
                result.put("cancelled", false);
                result.put("cookie", capturedCookie);
                result.put("visitorData", visitorData);
                result.put("dataSyncId", dataSyncId);
                result.put("accountName", accountName);

                safeResolve(call, settled, result);
                mainHandler.post(this::cleanupDialogNow);
            });
        } catch (Throwable t) {
            JSObject result = new JSObject();
            result.put("cancelled", false);
            result.put("cookie", capturedCookie);
            result.put("visitorData", "");
            result.put("dataSyncId", "");
            result.put("accountName", "");
            safeResolve(call, settled, result);
            mainHandler.post(this::cleanupDialogNow);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @PluginMethod
    public void login(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            call.reject("Activity unavailable");
            return;
        }

        final AtomicBoolean settled = new AtomicBoolean(false);

        activity.runOnUiThread(() -> {
            try {
                cleanupDialogNow();

                Dialog dialog = new Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen);
                dialog.setCancelable(true);

                LinearLayout root = new LinearLayout(activity);
                root.setOrientation(LinearLayout.VERTICAL);
                root.setBackgroundColor(Color.parseColor("#0c0e14"));
                root.setLayoutParams(new ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                ));

                // Keep header clear of status bar / cutout insets and bottom clear of 3-button nav
                ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
                    Insets bars = insets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                    );
                    v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                    return insets;
                });

                // Header bar: title + "Complete sign-in" pill + Close × button
                LinearLayout header = new LinearLayout(activity);
                header.setOrientation(LinearLayout.HORIZONTAL);
                header.setGravity(Gravity.CENTER_VERTICAL);
                header.setBackgroundColor(Color.parseColor("#11131a"));
                header.setPadding(dp(activity, 14), dp(activity, 10), dp(activity, 8), dp(activity, 10));
                header.setLayoutParams(new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ));

                TextView title = new TextView(activity);
                title.setText("YouTube Music");
                title.setTextColor(Color.WHITE);
                title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                title.setTypeface(Typeface.DEFAULT_BOLD);
                header.addView(title, new LinearLayout.LayoutParams(
                    0,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    1f
                ));

                TextView completeBtn = new TextView(activity);
                completeBtn.setText("Complete sign-in");
                completeBtn.setTextColor(Color.parseColor("#06090f"));
                completeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                completeBtn.setTypeface(Typeface.DEFAULT_BOLD);
                completeBtn.setPadding(dp(activity, 12), dp(activity, 7), dp(activity, 12), dp(activity, 7));
                GradientDrawable pillBg = new GradientDrawable();
                pillBg.setColor(Color.parseColor("#5eb5ff"));
                pillBg.setCornerRadius(dp(activity, 18));
                completeBtn.setBackground(pillBg);
                LinearLayout.LayoutParams completeLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                );
                completeLp.rightMargin = dp(activity, 6);
                header.addView(completeBtn, completeLp);

                TextView closeBtn = new TextView(activity);
                closeBtn.setText("\u00D7");
                closeBtn.setTextColor(Color.WHITE);
                closeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
                closeBtn.setGravity(Gravity.CENTER);
                closeBtn.setContentDescription("Close");
                closeBtn.setOnClickListener(v -> dialog.cancel());
                header.addView(closeBtn, new LinearLayout.LayoutParams(
                    dp(activity, 38),
                    dp(activity, 38)
                ));

                ProgressBar progressBar = new ProgressBar(
                    activity,
                    null,
                    android.R.attr.progressBarStyleHorizontal
                );
                progressBar.setIndeterminate(false);
                progressBar.setMax(100);
                progressBar.setLayoutParams(new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    dp(activity, 3)
                ));

                FrameLayout webContainer = new FrameLayout(activity);
                webContainer.setLayoutParams(new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    0,
                    1f
                ));

                WebView webView = new WebView(activity);
                webView.setLayoutParams(new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                ));

                WebSettings settings = webView.getSettings();
                settings.setJavaScriptEnabled(true);
                settings.setDomStorageEnabled(true);
                settings.setDatabaseEnabled(true);
                settings.setLoadWithOverviewMode(true);
                settings.setUseWideViewPort(true);
                settings.setUserAgentString(buildCleanUserAgent(settings));
                settings.setSupportMultipleWindows(true);
                settings.setJavaScriptCanOpenWindowsAutomatically(true);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
                }

                CookieManager cookieManager = CookieManager.getInstance();
                cookieManager.setAcceptCookie(true);
                cookieManager.setAcceptThirdPartyCookies(webView, true);

                completeBtn.setOnClickListener(v ->
                    attemptCaptureSession(activity, webView, cookieManager, call, settled, true)
                );

                // Periodic 1.5s cookie poll while URL is on music.youtube.com (Metrolist #5221)
                Runnable pollTask = new Runnable() {
                    @Override
                    public void run() {
                        if (settled.get() || activeWebView == null || activeDialog == null) return;
                        try {
                            String curUrl = activeWebView.getUrl();
                            if (curUrl != null && curUrl.startsWith(YTM_ORIGIN)) {
                                attemptCaptureSession(
                                    activity,
                                    activeWebView,
                                    cookieManager,
                                    call,
                                    settled,
                                    false
                                );
                            }
                        } catch (Throwable ignored) {
                        }
                        if (!settled.get() && activePollRunnable == this) {
                            mainHandler.postDelayed(this, COOKIE_POLL_INTERVAL_MS);
                        }
                    }
                };

                webView.setWebChromeClient(new WebChromeClient() {
                    @Override
                    public void onProgressChanged(WebView view, int newProgress) {
                        progressBar.setProgress(newProgress);
                        progressBar.setVisibility(newProgress < 100 ? View.VISIBLE : View.INVISIBLE);
                    }

                    @Override
                    public boolean onCreateWindow(
                        WebView view,
                        boolean isDialog,
                        boolean isUserGesture,
                        Message resultMsg
                    ) {
                        try {
                            if (popupWebView != null) {
                                destroyWebView(popupWebView);
                                popupWebView = null;
                            }
                            WebView child = new WebView(activity);
                            child.setLayoutParams(new FrameLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT
                            ));
                            WebSettings cs = child.getSettings();
                            cs.setJavaScriptEnabled(true);
                            cs.setDomStorageEnabled(true);
                            cs.setUserAgentString(buildCleanUserAgent(cs));
                            cookieManager.setAcceptThirdPartyCookies(child, true);

                            child.setWebChromeClient(new WebChromeClient() {
                                @Override
                                public void onCloseWindow(WebView window) {
                                    if (popupWebView == window) {
                                        destroyWebView(popupWebView);
                                        popupWebView = null;
                                    }
                                }
                            });
                            child.setWebViewClient(new WebViewClient() {
                                @Override
                                public boolean shouldOverrideUrlLoading(
                                    WebView pv,
                                    WebResourceRequest req
                                ) {
                                    String target = req != null && req.getUrl() != null
                                        ? req.getUrl().toString()
                                        : "";
                                    if (isPlayStoreOrAppRedirect(target)) {
                                        view.loadUrl(YTM_DESKTOP_URL);
                                        destroyWebView(child);
                                        if (popupWebView == child) popupWebView = null;
                                        return true;
                                    }
                                    return false;
                                }

                                @Override
                                public void onPageFinished(WebView pv, String url) {
                                    super.onPageFinished(pv, url);
                                    if (url != null && url.startsWith(YTM_ORIGIN)) {
                                        attemptCaptureSession(
                                            activity,
                                            view,
                                            cookieManager,
                                            call,
                                            settled,
                                            false
                                        );
                                    }
                                }
                            });

                            popupWebView = child;
                            webContainer.addView(child);

                            WebView.WebViewTransport transport =
                                (WebView.WebViewTransport) resultMsg.obj;
                            transport.setWebView(child);
                            resultMsg.sendToTarget();
                            return true;
                        } catch (Throwable ignored) {
                            return false;
                        }
                    }
                });

                webView.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        Uri uri = request != null ? request.getUrl() : null;
                        String target = uri != null ? uri.toString() : "";
                        // Block Play Store / intent:// / market:// hijack (Metrolist #5351)
                        if (isPlayStoreOrAppRedirect(target)) {
                            view.loadUrl(YTM_DESKTOP_URL);
                            return true;
                        }
                        return false;
                    }

                    @Override
                    @SuppressWarnings("deprecation")
                    public boolean shouldOverrideUrlLoading(WebView view, String url) {
                        if (isPlayStoreOrAppRedirect(url)) {
                            view.loadUrl(YTM_DESKTOP_URL);
                            return true;
                        }
                        return false;
                    }

                    @Override
                    public void onPageCommitVisible(WebView view, String url) {
                        super.onPageCommitVisible(view, url);
                        if (url != null && url.startsWith(YTM_ORIGIN)) {
                            attemptCaptureSession(
                                activity,
                                view,
                                cookieManager,
                                call,
                                settled,
                                false
                            );
                        }
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        super.onPageFinished(view, url);
                        if (url != null && url.startsWith(YTM_ORIGIN)) {
                            attemptCaptureSession(
                                activity,
                                view,
                                cookieManager,
                                call,
                                settled,
                                false
                            );
                        }
                    }
                });

                dialog.setOnCancelListener(d -> {
                    stopPolling();
                    safeReject(call, settled, "CANCELLED");
                    cleanupDialogNow();
                });

                dialog.setOnDismissListener(d -> {
                    stopPolling();
                    safeReject(call, settled, "CANCELLED");
                    if (popupWebView != null) {
                        destroyWebView(popupWebView);
                        popupWebView = null;
                    }
                    if (activeWebView != null) {
                        destroyWebView(activeWebView);
                        activeWebView = null;
                    }
                    activeDialog = null;
                });

                webContainer.addView(webView);
                root.addView(header);
                root.addView(progressBar);
                root.addView(webContainer);
                dialog.setContentView(root);

                activeDialog = dialog;
                activeWebView = webView;
                activePollRunnable = pollTask;

                Window win = dialog.getWindow();
                if (win != null) {
                    win.setLayout(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    );
                    win.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
                }

                dialog.show();

                if (win != null) {
                    win.setLayout(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    );
                }

                ViewCompat.requestApplyInsets(root);
                webView.loadUrl(LOGIN_URL);
                mainHandler.postDelayed(pollTask, COOKIE_POLL_INTERVAL_MS);
            } catch (Throwable t) {
                cleanupDialogNow();
                safeReject(call, settled, t.getClass().getSimpleName() + ": " + t.getMessage());
            }
        });
    }

    @PluginMethod
    public void logout(PluginCall call) {
        mainHandler.post(() -> {
            try {
                CookieManager cm = CookieManager.getInstance();
                cm.removeAllCookies(ignored -> {
                    try {
                        cm.flush();
                    } catch (Throwable ignored2) {
                    }
                    try {
                        WebStorage.getInstance().deleteAllData();
                    } catch (Throwable ignored3) {
                    }
                    call.resolve(new JSObject().put("cleared", true));
                });
            } catch (Throwable e) {
                call.resolve(new JSObject().put("cleared", false));
            }
        });
    }

    @PluginMethod
    public void innerTubePost(PluginCall call) {
        String urlStr = call.getString("url", "");
        if (!isAllowedInnerTubeUrl(urlStr)) {
            call.reject("Disallowed endpoint URL");
            return;
        }
        JSObject bodyObj = call.getObject("body");
        JSObject headersObj = call.getObject("headers");
        String bodyStr = bodyObj != null ? bodyObj.toString() : "{}";
        int timeoutMs = Math.max(5000, call.getInt("timeoutMs", 15000));

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(timeoutMs);
                conn.setDoOutput(true);
                conn.setUseCaches(false);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");

                if (headersObj != null) {
                    Iterator<String> keys = headersObj.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        String val = headersObj.optString(key, null);
                        if (key != null && val != null && !val.isEmpty()) {
                            conn.setRequestProperty(key, val);
                        }
                    }
                }

                byte[] payloadBytes = bodyStr.getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payloadBytes);
                    os.flush();
                }

                int status = conn.getResponseCode();
                InputStream stream = status >= 200 && status < 400
                    ? conn.getInputStream()
                    : conn.getErrorStream();
                StringBuilder sb = new StringBuilder();
                if (stream != null) {
                    try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(stream, StandardCharsets.UTF_8)
                    )) {
                        String line;
                        while ((line = reader.readLine()) != null) {
                            sb.append(line);
                        }
                    }
                }

                JSObject res = new JSObject();
                res.put("status", status);
                res.put("data", sb.toString());
                call.resolve(res);
            } catch (Throwable e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Network error");
            } finally {
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Throwable ignored) {
                    }
                }
            }
        });
    }

    @PluginMethod
    public void innerTubeGet(PluginCall call) {
        String urlStr = call.getString("url", "");
        if (!isAllowedStatsUrl(urlStr)) {
            call.reject("Disallowed stats endpoint URL");
            return;
        }
        JSObject headersObj = call.getObject("headers");
        int timeoutMs = Math.max(5000, call.getInt("timeoutMs", 10000));

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(timeoutMs);
                conn.setDoOutput(false);
                conn.setUseCaches(false);
                conn.setInstanceFollowRedirects(true);

                if (headersObj != null) {
                    Iterator<String> keys = headersObj.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        if (key == null) continue;
                        String lower = key.toLowerCase();
                        if ("content-type".equals(lower) || "content-length".equals(lower)) {
                            continue;
                        }
                        String val = headersObj.optString(key, null);
                        if (val != null && !val.isEmpty()) {
                            conn.setRequestProperty(key, val);
                        }
                    }
                }

                int status = conn.getResponseCode();
                StringBuilder sb = new StringBuilder();
                if (status != HttpURLConnection.HTTP_NO_CONTENT) {
                    InputStream stream = status >= 200 && status < 400
                        ? conn.getInputStream()
                        : conn.getErrorStream();
                    if (stream != null) {
                        try (BufferedReader reader = new BufferedReader(
                            new InputStreamReader(stream, StandardCharsets.UTF_8)
                        )) {
                            String line;
                            while ((line = reader.readLine()) != null) {
                                sb.append(line);
                            }
                        }
                    }
                }

                JSObject res = new JSObject();
                res.put("status", status);
                res.put("data", sb.toString());
                call.resolve(res);
            } catch (Throwable e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Network error");
            } finally {
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Throwable ignored) {
                    }
                }
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        mainHandler.post(this::cleanupDialogNow);
        try {
            executor.shutdownNow();
        } catch (Throwable ignored) {
        }
        super.handleOnDestroy();
    }
}
