import { useEffect, useState } from 'react';
import type { AppTab } from './types/music';
import { markOtaBundleReady } from './services/otaUpdater';
import { ThemeProvider } from './context/ThemeContext';
import { LibraryProvider, useLibrary } from './context/LibraryContext';
import { PlayerProvider } from './context/PlayerContext';
import { AmbientMesh } from './components/AmbientMesh';
import { FloatingDock } from './components/FloatingDock';
import { ActionSheet } from './components/ActionSheet';
import { NowPlayingSheet } from './components/NowPlayingSheet';
import { HomeScreen } from './screens/HomeScreen';
import { SearchScreen } from './screens/SearchScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { SettingsScreen } from './screens/SettingsScreen';

function ToastBanner() {
  const { toast } = useLibrary();
  if (!toast) return null;
  return (
    <div className="fixed top-4 inset-x-0 z-[90] flex justify-center px-4 pointer-events-none">
      <div className="ios-glass-strong rounded-full px-4 py-2 text-[13px] font-semibold text-white shadow-2xl animate-fade-in">
        {toast}
      </div>
    </div>
  );
}

function AuralisShell() {
  const [activeTab, setActiveTab] = useState<AppTab>('home');

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void markOtaBundleReady();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className="relative min-h-screen w-full overflow-x-hidden">
      <AmbientMesh />

      <main className="relative z-10 mx-auto w-full max-w-[560px] min-h-screen">
        {activeTab === 'home' && <HomeScreen onGoToSearch={() => setActiveTab('search')} />}
        {activeTab === 'search' && <SearchScreen />}
        {activeTab === 'library' && <LibraryScreen onGoToSearch={() => setActiveTab('search')} />}
        {activeTab === 'settings' && <SettingsScreen />}
      </main>

      <FloatingDock activeTab={activeTab} onSelectTab={setActiveTab} />
      <ActionSheet />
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
