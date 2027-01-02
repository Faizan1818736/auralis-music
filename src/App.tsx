import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { WifiOff, X } from 'lucide-react';
import type { AppTab } from './types/music';
import { initOtaOnBoot } from './services/otaUpdater';
import { ensureAuthenticatedYtmBridge } from './services/youtubeAuth';
import { dispatchBackNavigation, useBackHandler } from './utils/backNavigation';
import { ThemeProvider } from './context/ThemeContext';
import { LibraryProvider, useLibrary } from './context/LibraryContext';
import { PlayerProvider, usePlayer } from './context/PlayerContext';
import { LocalAudio } from './services/nativePlugins';
import { deviceAudioToTrack } from './utils/localAudioTrack';
import { scrollActiveViewToTop } from './utils/scrollToTop';
import { AmbientMesh } from './components/AmbientMesh';
import { FloatingDock } from './components/FloatingDock';
import { ActionSheet } from './components/ActionSheet';
import { EqualizerModal } from './components/EqualizerModal';
import { SleepTimerModal } from './components/SleepTimerModal';
import { AccountModal } from './components/AccountModal';
import { ArtistProfileModal } from './components/ArtistProfileModal';
import { NowPlayingSheet } from './components/NowPlayingSheet';
import { HomeScreen } from './screens/HomeScreen';
import { SearchScreen, focusSearchInput } from './screens/SearchScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { SettingsScreen } from './screens/SettingsScreen';

function ToastBanner() {
  const { toastPayload, clearToast, clearOfflineToast } = useLibrary();

  // Auto-dismiss offline banner immediately when connectivity returns
  useEffect(() => {
    if (toastPayload?.variant !== 'offline') return;
    const onOnline = () => clearOfflineToast();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [toastPayload?.variant, clearOfflineToast]);

  if (!toastPayload) return null;
  const hasAction = Boolean(toastPayload.actionLabel && toastPayload.onAction);
  const isError = toastPayload.variant === 'error';
  const isOffline = toastPayload.variant === 'offline';
  const isDismissable = Boolean(toastPayload.dismissable || isOffline);

  return (
    <div
      className="fixed inset-x-0 z-[150] flex justify-center px-4 pointer-events-none"
      style={{ top: 'calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 0.75rem)' }}
    >
      <div
        role={isError ? 'alert' : 'status'}
        className={`w-auto max-w-[calc(100vw-32px)] rounded-2xl px-3.5 py-2.5 text-xs font-semibold leading-snug text-white shadow-2xl animate-fade-in flex items-center gap-2.5 border ${
          isError
            ? 'bg-[#2a0f14]/95 border-red-500/40 backdrop-blur-xl'
            : isOffline
              ? 'bg-[#12151f]/95 border-white/15 backdrop-blur-xl'
              : 'ios-glass-strong border-white/15'
        } ${hasAction || isDismissable ? 'pointer-events-auto pr-2' : ''}`}
      >
        {isOffline && (
          <WifiOff className="w-4 h-4 shrink-0 text-[var(--accent-primary)]" />
        )}
        <span
          className={`min-w-0 flex-1 break-words ${
            isError ? 'text-red-100' : isOffline ? 'text-white/90' : 'text-white'
          }`}
        >
          {toastPayload.message}
        </span>
        {hasAction && (
          <button
            type="button"
            onClick={() => {
              const fn = toastPayload.onAction;
              clearToast();
              fn?.();
            }}
            className={`shrink-0 rounded-xl px-3 py-1.5 text-[11.5px] font-extrabold active:scale-95 transition-transform ${
              isError
                ? 'bg-red-500 text-white hover:bg-red-400'
                : 'bg-[var(--accent-primary)] text-[#06090f]'
            }`}
          >
            {toastPayload.actionLabel}
          </button>
        )}
        {isDismissable && (
          <button
            type="button"
            aria-label="Dismiss"
            onClick={clearToast}
            className="shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-white/55 hover:text-white hover:bg-white/10 active:scale-90 transition-transform"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

function AuralisShell() {
  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const lastSearchTapRef = useRef(0);
  const { playTrack } = usePlayer();
  const playTrackRef = useRef(playTrack);
  playTrackRef.current = playTrack;
  const {
    isEqOpen,
    closeEq,
    isSleepTimerOpen,
    closeSleepTimer,
    isAccountModalOpen,
    closeAccountModal,
    artistProfileTarget,
    closeArtistProfile,
    pendingPlaylistId,
    pendingLibraryTab,
    showToast,
  } = useLibrary();

  const handleTabReselect = useCallback((tab: AppTab) => {
    if (tab === 'search') {
      // Smooth-scroll FIRST, then focus with preventScroll so focus never fights the scroll animation
      scrollActiveViewToTop('smooth');
      focusSearchInput({ skipScroll: true });
      return;
    }

    if (tab === 'library' || tab === 'settings') {
      window.dispatchEvent(new CustomEvent('auralis:tab-reselect', { detail: { tab } }));
    }
    scrollActiveViewToTop('smooth');
  }, []);

  const handleSelectTab = useCallback(
    (tab: AppTab) => {
      closeArtistProfile();
      const isSameTab = activeTab === tab;

      if (tab === 'search') {
        const now = Date.now();
        const isDoubleTap = !isSameTab && now - lastSearchTapRef.current <= 400;
        lastSearchTapRef.current = now;

        if (isSameTab) {
          handleTabReselect('search');
          return;
        }

        flushSync(() => {
          setActiveTab('search');
        });
        if (isDoubleTap) {
          focusSearchInput({ skipScroll: false });
        }
        return;
      }

      lastSearchTapRef.current = 0;

      if (isSameTab) {
        handleTabReselect(tab);
        return;
      }

      setActiveTab(tab);
    },
    [activeTab, closeArtistProfile, handleTabReselect],
  );

  useEffect(() => {
    if (pendingPlaylistId || pendingLibraryTab) {
      setActiveTab('library');
    }
  }, [pendingPlaylistId, pendingLibraryTab]);

  // Immediate OTA boot handshake (marks bundle ready immediately + purges stale YT session on bundle switch)
  useEffect(() => {
    ensureAuthenticatedYtmBridge();
    void initOtaOnBoot();
  }, []);

  // Handle "Open with Auralis" (ACTION_VIEW audio/*) for both cold and warm starts
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let active = true;
    let listenerHandle: { remove: () => Promise<void> } | null = null;

    const playOpenedAudio = (raw: Parameters<typeof deviceAudioToTrack>[0]) => {
      if (!raw || !raw.uri) return;
      const track = deviceAudioToTrack(raw);
      void playTrackRef.current(track, [track]);
      showToast(`Opened “${track.title}”`);
    };

    LocalAudio.addListener('localAudioOpened', (item) => {
      if (active) playOpenedAudio(item);
    })
      .then((handle) => {
        if (active) listenerHandle = handle;
        else void handle.remove();
      })
      .catch(() => {});

    LocalAudio.consumePendingExternalAudio()
      .then((res) => {
        if (active && res?.track) {
          playOpenedAudio(res.track);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      if (listenerHandle) {
        void listenerHandle.remove();
      }
    };
  }, [showToast]);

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
    <div className="relative min-h-screen w-full overflow-x-clip">
      <AmbientMesh />

      {/* Top status bar fade scrim — exact device inset height, smooth internal fade, above scrolling content, behind Now Playing z-[70] */}
      <div
        aria-hidden="true"
        className="auralis-status-bar-strip fixed inset-x-0 top-0 z-[60] pointer-events-none"
      />

      <main
        className="relative z-10 mx-auto w-full max-w-[560px] min-h-screen"
        style={{ overscrollBehaviorY: 'contain' }}
      >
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

      <div
        aria-hidden="true"
        className="auralis-bottom-bar-scrim fixed inset-x-0 bottom-0 z-30 pointer-events-none"
      />
      <FloatingDock activeTab={activeTab} onSelectTab={handleSelectTab} />
      <ActionSheet />
      <EqualizerModal isOpen={isEqOpen} onClose={closeEq} />
      <SleepTimerModal isOpen={isSleepTimerOpen} onClose={closeSleepTimer} onToast={showToast} />
      <AccountModal isOpen={isAccountModalOpen} onClose={closeAccountModal} onSuccess={showToast} />
      <ArtistProfileModal target={artistProfileTarget} onClose={closeArtistProfile} />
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
