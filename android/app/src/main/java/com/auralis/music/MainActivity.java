package com.auralis.music;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(DisplayRefreshPlugin.class);
        registerPlugin(LocalDownloadPlugin.class);
        registerPlugin(NativeAudioPlugin.class);
        registerPlugin(YouTubeCipherPlugin.class);
        registerPlugin(StemSplitterPlugin.class);
        super.onCreate(savedInstanceState);
        DisplayRefreshPlugin.applySavedRefreshRate(this);
    }

    @Override
    public void onResume() {
        super.onResume();
        DisplayRefreshPlugin.applySavedRefreshRate(this);
    }
}
