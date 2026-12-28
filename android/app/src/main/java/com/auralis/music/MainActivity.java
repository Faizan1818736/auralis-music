package com.auralis.music;

import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private int lastInsetTopDp = -1;
    private int lastInsetBottomDp = -1;
    private boolean insetsListenerAttached = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(DisplayRefreshPlugin.class);
        registerPlugin(LocalDownloadPlugin.class);
        registerPlugin(NativeAudioPlugin.class);
        registerPlugin(YouTubeCipherPlugin.class);
        registerPlugin(VoiceInputPlugin.class);
        registerPlugin(LocalAudioPlugin.class);
        registerPlugin(YouTubeAuthPlugin.class);
        super.onCreate(savedInstanceState);
        applyEdgeToEdgeBars();
        setupSafeAreaInsetsBridge();
        DisplayRefreshPlugin.applySavedRefreshRate(this);
        LocalAudioPlugin.handleIncomingIntent(this, getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        LocalAudioPlugin.handleIncomingIntent(this, intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        applyEdgeToEdgeBars();
        pushCachedInsetsToWebView();
        DisplayRefreshPlugin.applySavedRefreshRate(this);
    }

    /**
     * Metrolist-style edge-to-edge transparent system bars with light icons for dark themes
     * and zero contrast scrim behind the 3-button / gesture navigation bar.
     */
    private void applyEdgeToEdgeBars() {
        Window window = getWindow();
        if (window == null) return;
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.clearFlags(
            WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS |
            WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION
        );
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setNavigationBarContrastEnforced(false);
            window.setStatusBarContrastEnforced(false);
        }
        View decor = window.getDecorView();
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decor);
        if (controller != null) {
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(false);
        }
    }

    /**
     * Forwards true system bar + cutout inset heights (dp) into CSS custom properties without
     * consuming insets, so WebViews that report 0px for env(safe-area-inset-*) still lay out
     * the tinted top status bar strip and seamless bottom nav bar accurately.
     */
    private void setupSafeAreaInsetsBridge() {
        Window window = getWindow();
        if (window == null || insetsListenerAttached) return;
        insetsListenerAttached = true;
        View decor = window.getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decor, (v, windowInsets) -> {
            Insets bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            float density = getResources().getDisplayMetrics().density;
            if (density <= 0f) density = 1f;
            int topDp = Math.max(0, Math.round(bars.top / density));
            int bottomDp = Math.max(0, Math.round(bars.bottom / density));
            if (topDp != lastInsetTopDp || bottomDp != lastInsetBottomDp) {
                lastInsetTopDp = topDp;
                lastInsetBottomDp = bottomDp;
                pushCachedInsetsToWebView();
            }
            return ViewCompat.onApplyWindowInsets(v, windowInsets);
        });
        ViewCompat.requestApplyInsets(decor);
        // Re-apply shortly after boot so late-loading WebView document root receives the exact dp values
        decor.postDelayed(this::pushCachedInsetsToWebView, 600);
        decor.postDelayed(this::pushCachedInsetsToWebView, 1800);
    }

    private void pushCachedInsetsToWebView() {
        if (lastInsetTopDp < 0 && lastInsetBottomDp < 0) return;
        if (getBridge() == null) return;
        WebView webView = getBridge().getWebView();
        if (webView == null) return;
        final int top = Math.max(0, lastInsetTopDp);
        final int bottom = Math.max(0, lastInsetBottomDp);
        final String js =
            "try{var r=document.documentElement.style;" +
            (top > 0 ? "r.setProperty('--safe-area-inset-top','" + top + "px');" : "") +
            (bottom > 0 ? "r.setProperty('--safe-area-inset-bottom','" + bottom + "px');" : "") +
            "}catch(e){}";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }
}
