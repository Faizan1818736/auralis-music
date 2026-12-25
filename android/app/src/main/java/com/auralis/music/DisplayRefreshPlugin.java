package com.auralis.music;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.view.Display;
import android.view.Window;
import android.view.WindowManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

@CapacitorPlugin(name = "DisplayRefresh")
public class DisplayRefreshPlugin extends Plugin {

    public static final String PREFS_NAME = "auralis_display_prefs";
    public static final String KEY_REFRESH_HZ = "preferred_refresh_hz";

    private static Display getActiveDisplay(Activity activity) {
        if (activity == null) {
            return null;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Display d = activity.getDisplay();
                if (d != null) {
                    return d;
                }
            }
            WindowManager wm = (WindowManager) activity.getSystemService(Context.WINDOW_SERVICE);
            if (wm != null) {
                return wm.getDefaultDisplay();
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    public static void applySavedRefreshRate(Activity activity) {
        if (activity == null) {
            return;
        }
        try {
            SharedPreferences prefs = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            int savedHz = prefs.getInt(KEY_REFRESH_HZ, 0);
            applyRefreshRateOnUiThread(activity, savedHz);
        } catch (Exception ignored) {
        }
    }

    public static void applyRefreshRateOnUiThread(final Activity activity, final int targetHz) {
        if (activity == null) {
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                Window window = activity.getWindow();
                if (window == null) {
                    return;
                }
                WindowManager.LayoutParams params = window.getAttributes();
                if (targetHz <= 0) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        params.preferredDisplayModeId = 0;
                    }
                    params.preferredRefreshRate = 0f;
                    window.setAttributes(params);
                    return;
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    Display display = getActiveDisplay(activity);
                    if (display != null) {
                        Display.Mode currentMode = display.getMode();
                        Display.Mode[] modes = display.getSupportedModes();
                        Display.Mode bestMode = null;
                        float bestDiff = Float.MAX_VALUE;

                        for (Display.Mode mode : modes) {
                            if (
                                mode.getPhysicalWidth() == currentMode.getPhysicalWidth() &&
                                mode.getPhysicalHeight() == currentMode.getPhysicalHeight()
                            ) {
                                float diff = Math.abs(mode.getRefreshRate() - targetHz);
                                if (diff < bestDiff) {
                                    bestDiff = diff;
                                    bestMode = mode;
                                }
                            }
                        }

                        if (bestMode != null) {
                            params.preferredDisplayModeId = bestMode.getModeId();
                            params.preferredRefreshRate = bestMode.getRefreshRate();
                        } else {
                            params.preferredRefreshRate = (float) targetHz;
                        }
                    } else {
                        params.preferredRefreshRate = (float) targetHz;
                    }
                } else {
                    params.preferredRefreshRate = (float) targetHz;
                }

                window.setAttributes(params);
            } catch (Exception ignored) {
            }
        });
    }

    @PluginMethod
    public void getSupportedRefreshRates(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }

        try {
            Display display = getActiveDisplay(activity);
            int currentHz = 60;
            List<Integer> sortedRates = new ArrayList<>();

            if (display != null) {
                currentHz = Math.round(display.getRefreshRate());
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    Display.Mode currentMode = display.getMode();
                    Display.Mode[] modes = display.getSupportedModes();
                    Set<Integer> unique = new LinkedHashSet<>();

                    for (Display.Mode mode : modes) {
                        if (
                            mode.getPhysicalWidth() == currentMode.getPhysicalWidth() &&
                            mode.getPhysicalHeight() == currentMode.getPhysicalHeight()
                        ) {
                            int hz = Math.round(mode.getRefreshRate());
                            if (hz > 0) {
                                unique.add(hz);
                            }
                        }
                    }

                    sortedRates.addAll(unique);
                    Collections.sort(sortedRates, Collections.reverseOrder());
                }
            }

            if (sortedRates.isEmpty()) {
                sortedRates.add(currentHz > 0 ? currentHz : 60);
            }

            SharedPreferences prefs = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            int savedHz = prefs.getInt(KEY_REFRESH_HZ, 0);

            JSArray ratesArray = new JSArray();
            for (Integer hz : sortedRates) {
                ratesArray.put(hz);
            }

            JSObject result = new JSObject();
            result.put("currentHz", currentHz);
            result.put("preferredHz", savedHz);
            result.put("supportedRates", ratesArray);
            call.resolve(result);
        } catch (Exception ex) {
            call.reject("Failed to query display modes: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void setRefreshRate(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }

        int hz = call.getInt("hz", 0);
        if (hz < 0) {
            hz = 0;
        }

        try {
            SharedPreferences prefs = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putInt(KEY_REFRESH_HZ, hz).apply();
            applyRefreshRateOnUiThread(activity, hz);

            JSObject result = new JSObject();
            result.put("hz", hz);
            result.put("applied", true);
            call.resolve(result);
        } catch (Exception ex) {
            call.reject("Failed to set refresh rate: " + ex.getMessage(), ex);
        }
    }
}
