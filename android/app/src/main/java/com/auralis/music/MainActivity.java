package com.auralis.music;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(DisplayRefreshPlugin.class);
        registerPlugin(LocalDownloadPlugin.class);
        registerPlugin(NativeAudioPlugin.class);
        registerPlugin(YouTubeCipherPlugin.class);
        registerPlugin(VoiceInputPlugin.class);
        registerPlugin(LocalAudioPlugin.class);
        super.onCreate(savedInstanceState);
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
        DisplayRefreshPlugin.applySavedRefreshRate(this);
    }
}
