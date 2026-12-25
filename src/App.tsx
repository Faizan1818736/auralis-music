import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import type { AppTab } from './types/music';
import { markOtaBundleReady } from './services/otaUpdater';
import { dispatchBackNavigation, useBackHandler } from './utils/backNavigation';
import { ThemeProvider } from './context/ThemeContext';
import { LibraryProvider, useLibrary } from './context/LibraryContext';
import { PlayerProvider } from './context/PlayerContext';
import { AmbientMesh } from './components/AmbientMesh';
import { FloatingDock } from './components/FloatingDock';
import { ActionSheet } from './components/ActionSheet';
import { EqualizerModal } from './components/EqualizerModal';
import { NowPlayingSheet } from './components/NowPlayingSheet';
import { HomeScreen } from './screens/HomeScreen';
import { SearchScreen } from './screens/SearchScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { SettingsScreen } from './screens/SettingsScreen';

function ToastBanner() {
  const { toast } = useLibrary();
  if (!toast) return null;
  return (
    <div
      className="fixed inset-x-0 z-[150] flex justify-center px-4 pointer-events-none"
      style={{ top: 'calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 0.75rem)' }}
    >
      <div className="ios-glass-strong rounded-full px-4 py-2 text-[13px] font-semibold text-white shadow-2xl animate-fade-in">
        {toast}
      </div>
    </div>
  );
}

function AuralisShell() {
  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const { isEqOpen, closeEq } = useLibrary();

  // Deferred OTA ready notification
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void markOtaBundleReady();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  // Priority 20 — Non-Home tabs return to Home
  useBackHandler(activeTab !== 'home', 20, () => {
    setActiveTab('home');
    return true;
  });

  // Single top-level Android hardware Back listener (native only, removes own handle cleanly)
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let active = true;
    let listenerHandle: { remove: () => Promise<void> } | null = null;

    CapacitorApp.addListener('backButton', () => {
      const handled = dispatchBackNavigation();
      if (!handled) {
        // Minimize app instead of exiting so audio continues playing in background
        void CapacitorApp.minimizeApp();
      }
    })
      .then((handle) => {
        if (active) {
          listenerHandle = handle;
        } else {
          void handle.remove();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      if (listenerHandle) {
        void listenerHandle.remove();
      }
    };
  }, []);

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden">
      <AmbientMesh />

      <main className="relative z-10 mx-auto w-full max-w-[560px] min-h-screen">
        {activeTab === 'home' && (
          <HomeScreen
            onGoToSearch={() => setActiveTab('search')}
            onGoToSettings={() => setActiveTab('settings')}
          />
        )}
        {activeTab === 'search' && (
          <SearchScreen onGoToSettings={() => setActiveTab('settings')} />
        )}
        {activeTab === 'library' && (
          <LibraryScreen
            onGoToSearch={() => setActiveTab('search')}
            onGoToSettings={() => setActiveTab('settings')}
          />
        )}
        {activeTab === 'settings' && <SettingsScreen />}
      </main>

      <FloatingDock activeTab={activeTab} onSelectTab={setActiveTab} />
      <ActionSheet />
      <EqualizerModal isOpen={isEqOpen} onClose={closeEq} />
      <NowPlayingSheet />
      <ToastBanner />
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <LibraryProvider>
        <PlayerProvider>
          <AuralisShell />
        </PlayerProvider>
      </LibraryProvider>
    </ThemeProvider>
  );
}
