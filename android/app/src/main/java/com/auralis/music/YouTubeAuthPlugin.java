package com.auralis.music;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Dialog;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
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
import org.json.JSONObject;

@CapacitorPlugin(name = "YouTubeAuth")
public class YouTubeAuthPlugin extends Plugin {

    private static final String LOGIN_URL =
        "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmusic.youtube.com";
    private static final String YTM_ORIGIN = "https://music.youtube.com";
    private static final String CLEAN_MOBILE_CHROME_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private Dialog activeDialog;
    private WebView activeWebView;
    private boolean sessionCaptured = false;

    private String buildCleanUserAgent(WebSettings settings) {
        try {
            String raw = settings.getUserAgentString();
            if (raw != null && !raw.isEmpty()) {
                String cleaned = raw
                    .replace("; wv", "")
                    .replaceAll("\\s*Version/\\d+\\.\\d+", "");
                if (!cleaned.trim().isEmpty() && cleaned.contains("Chrome/")) {
                    return cleaned.trim();
                }
            }
        } catch (Exception ignored) {
        }
        return CLEAN_MOBILE_CHROME_UA;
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

    private void cleanupDialog() {
        mainHandler.post(() -> {
            if (activeWebView != null) {
                try {
                    activeWebView.stopLoading();
                    activeWebView.setWebViewClient(new WebViewClient());
                    activeWebView.setWebChromeClient(null);
                    ViewGroup parent = (ViewGroup) activeWebView.getParent();
                    if (parent != null) parent.removeView(activeWebView);
                    activeWebView.destroy();
                } catch (Exception ignored) {
                }
                activeWebView = null;
            }
            if (activeDialog != null) {
                try {
                    if (activeDialog.isShowing()) activeDialog.dismiss();
                } catch (Exception ignored) {
                }
                activeDialog = null;
            }
        });
    }

    @SuppressLint("SetJavaScriptEnabled")
    @PluginMethod
    public void login(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }

        mainHandler.post(() -> {
            cleanupDialog();
            sessionCaptured = false;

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

            // Header bar: "Connect YouTube Music" + Close × button
            LinearLayout header = new LinearLayout(activity);
            header.setOrientation(LinearLayout.HORIZONTAL);
            header.setGravity(Gravity.CENTER_VERTICAL);
            header.setBackgroundColor(Color.parseColor("#11131a"));
            header.setPadding(dp(activity, 16), dp(activity, 12), dp(activity, 12), dp(activity, 12));
            header.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ));

            TextView title = new TextView(activity);
            title.setText("Connect YouTube Music");
            title.setTextColor(Color.WHITE);
            title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
            title.setTypeface(Typeface.DEFAULT_BOLD);
            LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
                0,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                1f
            );
            header.addView(title, titleLp);

            TextView closeBtn = new TextView(activity);
            closeBtn.setText("\u00D7");
            closeBtn.setTextColor(Color.WHITE);
            closeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
            closeBtn.setGravity(Gravity.CENTER);
            closeBtn.setContentDescription("Close");
            LinearLayout.LayoutParams closeLp = new LinearLayout.LayoutParams(
                dp(activity, 40),
                dp(activity, 40)
            );
            closeBtn.setOnClickListener(v -> dialog.cancel());
            header.addView(closeBtn, closeLp);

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
            settings.setUserAgentString(buildCleanUserAgent(settings));
            settings.setSupportMultipleWindows(false);
            settings.setJavaScriptCanOpenWindowsAutomatically(false);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
            }

            CookieManager cookieManager = CookieManager.getInstance();
            cookieManager.setAcceptCookie(true);
            cookieManager.setAcceptThirdPartyCookies(webView, true);

            webView.setWebChromeClient(new WebChromeClient() {
                @Override
                public void onProgressChanged(WebView view, int newProgress) {
                    progressBar.setProgress(newProgress);
                    progressBar.setVisibility(newProgress < 100 ? View.VISIBLE : View.INVISIBLE);
                }
            });

            webView.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    return false;
                }

                @Override
                public void onPageFinished(WebView view, String url) {
                    super.onPageFinished(view, url);
                    if (sessionCaptured || url == null || !url.startsWith(YTM_ORIGIN)) {
                        return;
                    }
                    String cookie = cookieManager.getCookie(YTM_ORIGIN);
                    if (cookie == null || (!cookie.contains("SAPISID=") && !cookie.contains("__Secure-3PAPISID="))) {
                        return;
                    }
                    sessionCaptured = true;
                    try {
                        cookieManager.flush();
                    } catch (Exception ignored) {
                    }

                    final String capturedCookie = cookie;
                    final String js =
                        "(function(){try{if(window.ytcfg&&typeof window.ytcfg.get==='function'){" +
                        "return JSON.stringify({" +
                        "visitorData:window.ytcfg.get('VISITOR_DATA')||''," +
                        "dataSyncId:window.ytcfg.get('DATASYNC_ID')||''," +
                        "accountName:window.ytcfg.get('ACCOUNT_NAME')||''" +
                        "});}}catch(e){}return '{}';})()";

                    view.evaluateJavascript(js, rawJson -> {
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
                        } catch (Exception ignored) {
                        }

                        JSObject result = new JSObject();
                        result.put("cancelled", false);
                        result.put("cookie", capturedCookie);
                        result.put("visitorData", visitorData);
                        result.put("dataSyncId", dataSyncId);
                        result.put("accountName", accountName);

                        cleanupDialog();
                        call.resolve(result);
                    });
                }
            });

            dialog.setOnCancelListener(d -> {
                if (!sessionCaptured) {
                    JSObject cancelled = new JSObject();
                    cancelled.put("cancelled", true);
                    call.resolve(cancelled);
                }
                cleanupDialog();
            });

            webContainer.addView(webView);
            root.addView(header);
            root.addView(progressBar);
            root.addView(webContainer);
            dialog.setContentView(root);

            activeDialog = dialog;
            activeWebView = webView;

            dialog.show();
            ViewCompat.requestApplyInsets(root);
            webView.loadUrl(LOGIN_URL);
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
                    } catch (Exception ignored2) {
                    }
                    try {
                        WebStorage.getInstance().deleteAllData();
                    } catch (Exception ignored3) {
                    }
                    call.resolve(new JSObject().put("cleared", true));
                });
            } catch (Exception e) {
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
        int timeoutMs = call.getInt("timeoutMs", 12000);

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(timeoutMs);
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
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Network error");
            } finally {
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                    }
                }
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        cleanupDialog();
        try {
            executor.shutdownNow();
        } catch (Exception ignored) {
        }
        super.handleOnDestroy();
    }
}
