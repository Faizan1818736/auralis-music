import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  FolderOpen,
  ListPlus,
  Loader2,
  Mic,
  MicOff,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { Track } from '../types/music';
import {
  isAiReady,
  routeAiDjPrompt,
  type AiDjActionType,
  type AiDjHistoryTrack,
} from '../services/geminiApi';
import { unifiedSearch } from '../services/musicProvider';
import { getFavoriteArtists, getTopTracks } from '../services/statsStore';
import { dedupeTracks } from '../utils/dedupe';
import { triggerHaptic } from '../utils/haptics';
import { useLibrary } from '../context/LibraryContext';
import { usePlayer } from '../context/PlayerContext';
import { useBackHandler } from '../utils/backNavigation';
import {
  isVoiceInputSupported,
  openVoiceAppSettings,
  startVoiceSession,
  type VoiceSessionController,
} from '../services/voiceInput';
import { TrackArtwork } from './TrackArtwork';
import { getCachedYouTubeLibrary, isYouTubeConnected } from '../services/youtubeAuth';

interface AiDjModalProps {
  isOpen: boolean;
  onClose: () => void;
  onGoToSettings?: () => void;
}

interface DjTurn {
  id: string;
  userText: string;
  action: AiDjActionType;
  reply: string;
  playlistId?: string;
  playlistName?: string;
  tracks: Track[];
  topUpQuery?: string;
  toppedUp?: boolean;
  usedFallbackModel?: boolean;
}

const VOICE_REPLY_KEY = 'auralis_ai_voice_reply';

const VIBE_CHIPS = [
  'Make a Haryanvi playlist of songs I played',
  "What's my top vibe?",
  'Late night rain drive',
  'Create a romantic playlist from my history',
  'Fresh Punjabi & Bollywood gym hits',
  'Chill study lo-fi',
];

function readVoiceReplyPref(): boolean {
  try {
    return localStorage.getItem(VOICE_REPLY_KEY) === 'true';
  } catch {
    return false;
  }
}

export function AiDjModal({ isOpen, onClose, onGoToSettings }: AiDjModalProps) {
  const {
    settings,
    likedSongs,
    pinnedTracks,
    recentlyPlayed,
    statsRevision,
    saveTracksAsPlaylist,
    addTrackToPlaylist,
    triggerOpenPlaylist,
    showToast,
  } = useLibrary();
  const { currentTrack, isPlaying, playTrack, togglePlayPause, addToQueue } = usePlayer();

  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [turns, setTurns] = useState<DjTurn[]>([]);
  const [activeQueueTracks, setActiveQueueTracks] = useState<Track[]>([]);
  const [toppingUpId, setToppingUpId] = useState<string | null>(null);

  // Voice mode state
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState<boolean>(readVoiceReplyPref);
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [micPermanentlyDenied, setMicPermanentlyDenied] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const voiceSessionRef = useRef<VoiceSessionController | null>(null);
  const transcriptRef = useRef('');
  const cancelVoiceRef = useRef(false);
  const editOnlyVoiceRef = useRef(false);
  const pausedForMicRef = useRef(false);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;

  // Build compact history context (up to 120 unique tracks: play history + Speed Dial + liked + recents + optional YT Music)
  const historyBundle = useMemo(() => {
    const trackMap = new Map<string, Track>();
    const playCounts = new Map<string, number>();

    const topStats = getTopTracks(120);
    for (const stat of topStats) {
      if (!stat.track?.id) continue;
      if (!trackMap.has(stat.track.id)) {
        trackMap.set(stat.track.id, stat.track);
        playCounts.set(stat.track.id, stat.playCount || 1);
      }
    }

    const ytCache = isYouTubeConnected() ? getCachedYouTubeLibrary() : null;
    const extraTracks = ytCache
      ? [
          ...pinnedTracks,
          ...ytCache.historyTracks,
          ...ytCache.likedTracks,
          ...ytCache.homeTracks,
          ...likedSongs,
          ...recentlyPlayed,
        ]
      : [...pinnedTracks, ...likedSongs, ...recentlyPlayed];

    for (const t of extraTracks) {
      if (!t?.id) continue;
      if (!trackMap.has(t.id)) {
        trackMap.set(t.id, t);
        playCounts.set(t.id, 0);
      }
      if (trackMap.size >= 120) break;
    }

    const compact: AiDjHistoryTrack[] = [];
    for (const [id, track] of trackMap.entries()) {
      compact.push({
        id,
        title: track.title,
        artist: track.artist,
        plays: playCounts.get(id) || 0,
      });
      if (compact.length >= 120) break;
    }

    const topArtistsSummary = getFavoriteArtists(5)
      .map((a) => `${a.artist} (${a.playCount} plays)`)
      .join(', ');

    return { trackMap, compact, topArtistsSummary };
  }, [statsRevision, pinnedTracks, likedSongs, recentlyPlayed, isOpen]);

  const stopSpeech = useCallback(() => {
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // ignore
    }
  }, []);

  const resumeIfPausedForMic = useCallback(() => {
    if (pausedForMicRef.current) {
      pausedForMicRef.current = false;
      if (!isPlayingRef.current) {
        togglePlayPause();
      }
    }
  }, [togglePlayPause]);

  const speakReply = useCallback(
    (text: string, onDone?: () => void) => {
      if (!voiceReplyEnabled || !text.trim()) {
        onDone?.();
        return;
      }
      try {
        if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
          onDone?.();
          return;
        }
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = 'en-IN';
        utter.rate = 1.03;
        const voices = window.speechSynthesis.getVoices();
        const preferred =
          voices.find((v) => v.lang.toLowerCase() === 'en-in') ||
          voices.find((v) => v.lang.toLowerCase().startsWith('en-')) ||
          null;
        if (preferred) utter.voice = preferred;
        utter.onend = () => onDone?.();
        utter.onerror = () => onDone?.();
        window.speechSynthesis.speak(utter);
      } catch {
        onDone?.();
      }
    },
    [voiceReplyEnabled],
  );

  const stopListening = useCallback((mode: 'send' | 'cancel' | 'edit') => {
    cancelVoiceRef.current = mode === 'cancel';
    editOnlyVoiceRef.current = mode === 'edit';
    const session = voiceSessionRef.current;
    if (mode === 'cancel') {
      voiceSessionRef.current = null;
      setIsListening(false);
      setInterimTranscript('');
    }
    try {
      session?.stop(mode === 'cancel');
    } catch {
      voiceSessionRef.current = null;
      setIsListening(false);
      setInterimTranscript('');
    }
  }, []);

  const handleClose = useCallback(() => {
    stopListening('cancel');
    stopSpeech();
    resumeIfPausedForMic();
    onClose();
  }, [onClose, resumeIfPausedForMic, stopListening, stopSpeech]);

  useBackHandler(isOpen, 100, () => {
    handleClose();
    return true;
  });

  useEffect(() => {
    if (!isOpen) {
      stopListening('cancel');
      stopSpeech();
      return;
    }
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
      stopListening('cancel');
      stopSpeech();
    };
  }, [isOpen, stopListening, stopSpeech]);

  useEffect(() => {
    if (turns.length > 0) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [turns.length, loading]);

  const toggleVoiceReply = () => {
    triggerHaptic('light');
    setVoiceReplyEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(VOICE_REPLY_KEY, String(next));
      } catch {
        // ignore
      }
      if (!next) stopSpeech();
      showToast(next ? 'AI DJ Voice Reply: On' : 'AI DJ Voice Reply: Off');
      return next;
    });
  };

  const resolveQueries = useCallback(
    async (queries: Array<{ title: string; artist: string }>, excludeIds?: Set<string>) => {
      const resolved: Track[] = [];
      const seenIds = new Set<string>(excludeIds ? Array.from(excludeIds) : []);
      const filter =
        settings.sourceMode === 'youtube'
          ? 'youtube'
          : settings.sourceMode === 'jiosaavn'
            ? 'saavn'
            : 'all';

      for (let i = 0; i < queries.length; i += 3) {
        const batch = queries.slice(i, i + 3);
        const batchResults = await Promise.allSettled(
          batch.map((p) => unifiedSearch(`${p.title} ${p.artist}`.trim(), filter, settings)),
        );
        batchResults.forEach((res) => {
          if (res.status === 'fulfilled' && res.value[0]) {
            const top = res.value[0];
            if (!seenIds.has(top.id)) {
              seenIds.add(top.id);
              resolved.push(top);
            }
          }
        });
      }
      return dedupeTracks(resolved);
    },
    [settings],
  );

  const runDj = useCallback(
    async (userRequest: string, useSeedTrack: boolean) => {
      const displayPrompt =
        userRequest.trim() ||
        (currentTrack ? `More like “${currentTrack.title}”` : 'Play something good');
      stopSpeech();
      setLoading(true);
      setErrorMsg(null);
      setActiveQueueTracks([]);
      setStatusMsg('Thinking with Gemini DJ…');

      try {
        const routed = await routeAiDjPrompt({
          prompt: userRequest.trim(),
          historyTracks: historyBundle.compact,
          seedTrack: useSeedTrack || currentTrack ? currentTrack : null,
          topArtistsSummary: historyBundle.topArtistsSummary,
          onFallback: () => showToast('Switched to fast model'),
        });

        let turn: DjTurn;

        if (routed.action === 'create_playlist_from_history') {
          const matched = dedupeTracks(
            (routed.trackIds || [])
              .map((id) => historyBundle.trackMap.get(id))
              .filter((t): t is Track => Boolean(t)),
          );
          const name = routed.playlistName || 'History Mix';

          let savedPlaylistId: string | undefined;
          if (matched.length > 0) {
            const created = saveTracksAsPlaylist(name, matched);
            savedPlaylistId = created.id;
          }

          turn = {
            id: `turn_${Date.now()}`,
            userText: displayPrompt,
            action: 'create_playlist_from_history',
            reply: routed.reply,
            playlistId: savedPlaylistId,
            playlistName: name,
            tracks: matched,
            topUpQuery: matched.length < 3 ? routed.topUpQuery || displayPrompt : undefined,
            usedFallbackModel: routed.usedFallbackModel,
          };
        } else if (routed.action === 'create_playlist_new') {
          const queries = routed.searchQueries || [];
          setStatusMsg(`Finding ${queries.length} songs for your playlist…`);
          const resolved = await resolveQueries(queries);
          const name = routed.playlistName || 'AI DJ Mix';

          let savedPlaylistId: string | undefined;
          if (resolved.length > 0) {
            const created = saveTracksAsPlaylist(name, resolved);
            savedPlaylistId = created.id;
          }

          turn = {
            id: `turn_${Date.now()}`,
            userText: displayPrompt,
            action: 'create_playlist_new',
            reply:
              resolved.length > 0
                ? routed.reply
                : "I couldn't match those songs right now—try rephrasing the vibe.",
            playlistId: savedPlaylistId,
            playlistName: name,
            tracks: resolved,
            usedFallbackModel: routed.usedFallbackModel,
          };
        } else if (routed.action === 'play_or_queue') {
          const queries = routed.searchQueries || [];
          setStatusMsg(`Resolving ${queries.length} tracks…`);
          const resolved = await resolveQueries(queries);
          if (resolved.length === 0) {
            throw new Error('Could not match AI picks in the active music sources.');
          }
          setActiveQueueTracks(resolved);
          turn = {
            id: `turn_${Date.now()}`,
            userText: displayPrompt,
            action: 'play_or_queue',
            reply: routed.reply,
            tracks: resolved,
            usedFallbackModel: routed.usedFallbackModel,
          };
        } else {
          // Pure conversational chat — zero searches & zero playback interruption
          turn = {
            id: `turn_${Date.now()}`,
            userText: displayPrompt,
            action: 'chat',
            reply: routed.reply,
            tracks: [],
            usedFallbackModel: routed.usedFallbackModel,
          };
        }

        setTurns((prev) => [...prev.slice(-7), turn]);
        setPrompt('');
        setStatusMsg('');

        // Optional spoken reply (resumes music paused for mic right after finishing)
        speakReply(turn.reply, () => {
          resumeIfPausedForMic();
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg);
        setStatusMsg('');
        resumeIfPausedForMic();
      } finally {
        setLoading(false);
      }
    },
    [
      currentTrack,
      historyBundle,
      resolveQueries,
      resumeIfPausedForMic,
      saveTracksAsPlaylist,
      showToast,
      speakReply,
      stopSpeech,
    ],
  );

  const handleStartVoice = () => {
    if (isListening) {
      stopListening('send');
      return;
    }

    if (!isVoiceInputSupported()) {
      showToast('Voice input is not supported in this browser/WebView');
      return;
    }

    stopSpeech();
    triggerHaptic('medium');
    cancelVoiceRef.current = false;
    editOnlyVoiceRef.current = false;
    transcriptRef.current = '';
    setInterimTranscript('');
    setErrorMsg(null);
    setMicPermanentlyDenied(false);

    // Automatically pause music while mic is listening
    if (isPlayingRef.current) {
      pausedForMicRef.current = true;
      togglePlayPause();
    } else {
      pausedForMicRef.current = false;
    }

    setIsListening(true);
    let handledResult = false;
    void startVoiceSession({
      locale: 'en-IN',
      onPartial: (text) => {
        transcriptRef.current = text.trim();
        setInterimTranscript(transcriptRef.current);
      },
      onResult: (text) => {
        const clean = text.trim();
        if (clean) {
          handledResult = true;
          transcriptRef.current = clean;
          setInterimTranscript(clean);
        }
      },
      onError: (message, permanentlyDenied) => {
        voiceSessionRef.current = null;
        setIsListening(false);
        setInterimTranscript('');
        setMicPermanentlyDenied(permanentlyDenied);
        setErrorMsg(message);
        resumeIfPausedForMic();
      },
      onEnd: () => {
        voiceSessionRef.current = null;
        setIsListening(false);
        const spoken = transcriptRef.current.trim();
        setInterimTranscript('');

        if (cancelVoiceRef.current) {
          cancelVoiceRef.current = false;
          resumeIfPausedForMic();
          return;
        }
        if (editOnlyVoiceRef.current) {
          editOnlyVoiceRef.current = false;
          if (spoken) setPrompt(spoken);
          resumeIfPausedForMic();
          window.setTimeout(() => inputRef.current?.focus(), 60);
          return;
        }
        if (spoken || handledResult) {
          if (spoken) {
            setPrompt(spoken);
            void runDj(spoken, false);
          } else {
            resumeIfPausedForMic();
          }
        } else {
          resumeIfPausedForMic();
        }
      },
    })
      .then((controller) => {
        voiceSessionRef.current = controller;
      })
      .catch((err) => {
        voiceSessionRef.current = null;
        setIsListening(false);
        setInterimTranscript('');
        resumeIfPausedForMic();
        setErrorMsg(err instanceof Error ? err.message : 'Microphone unavailable');
      });
  };

  const handleTopUpTurn = async (turn: DjTurn) => {
    const query = (turn.topUpQuery || turn.playlistName || turn.userText).trim();
    if (!query) return;
    setToppingUpId(turn.id);
    setErrorMsg(null);
    try {
      const filter =
        settings.sourceMode === 'youtube'
          ? 'youtube'
          : settings.sourceMode === 'jiosaavn'
            ? 'saavn'
            : 'all';
      const hits = await unifiedSearch(query, filter, settings);
      const existingIds = new Set(turn.tracks.map((t) => t.id));
      const additions = dedupeTracks(hits)
        .filter((t) => !existingIds.has(t.id))
        .slice(0, Math.max(8, 12 - turn.tracks.length));

      if (additions.length === 0) {
        showToast('No extra matching songs found');
        return;
      }

      const merged = dedupeTracks([...turn.tracks, ...additions]);
      let playlistId = turn.playlistId;
      const name = turn.playlistName || 'AI DJ Mix';

      if (playlistId) {
        additions.forEach((t) => addTrackToPlaylist(playlistId!, t));
      } else {
        const created = saveTracksAsPlaylist(name, merged);
        playlistId = created.id;
      }

      showToast(`Added ${additions.length} songs to "${name}"`);
      setTurns((prev) =>
        prev.map((item) =>
          item.id === turn.id
            ? {
                ...item,
                playlistId,
                tracks: merged,
                toppedUp: true,
                topUpQuery: undefined,
                reply: `Topped up "${name}" with ${additions.length} more songs (${merged.length} total)!`,
              }
            : item,
        ),
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setToppingUpId(null);
    }
  };

  const handleOpenPlaylist = (playlistId: string) => {
    triggerHaptic('light');
    pausedForMicRef.current = false;
    stopSpeech();
    triggerOpenPlaylist(playlistId);
    onClose();
  };

  const handlePlayNow = (tracks: Track[], startTrack?: Track) => {
    if (tracks.length === 0) return;
    triggerHaptic('light');
    pausedForMicRef.current = false;
    stopSpeech();
    playTrack(startTrack || tracks[0], tracks);
    onClose();
  };

  const handleQueueAll = () => {
    activeQueueTracks.forEach((t) => addToQueue(t));
    showToast(`Added ${activeQueueTracks.length} AI DJ tracks to queue`);
    onClose();
  };

  if (!isOpen || typeof document === 'undefined') return null;

  const keyReady = isAiReady();
  const micSupported = isVoiceInputSupported();

  return createPortal(
    <div
      className="fixed inset-0 z-[135] flex items-end sm:items-center justify-center bg-black/75 animate-fade-in sm:p-4"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-[480px] max-h-[88dvh] flex flex-col overflow-hidden ios-glass-strong rounded-t-3xl sm:rounded-3xl animate-slide-up"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Ask AI DJ"
      >
        {/* Pinned Header + Prompt Input + Mic */}
        <div className="shrink-0 px-5 pt-3 pb-3.5 border-b border-white/10 space-y-3">
          <div className="mx-auto h-1 w-10 rounded-full bg-white/25 sm:hidden" />

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[rgba(var(--accent-rgb),0.2)] text-[var(--accent-primary)] flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-[17px] font-extrabold text-white leading-tight">
                  Ask AI DJ
                </h2>
                <p className="text-[11.5px] text-white/65 truncate">
                  History-aware playlists, voice & chat
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={toggleVoiceReply}
                aria-label={voiceReplyEnabled ? 'Disable voice reply' : 'Enable voice reply'}
                title={voiceReplyEnabled ? 'Voice Reply: On' : 'Voice Reply: Off'}
                className={`min-h-[36px] inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold border transition-colors ${
                  voiceReplyEnabled
                    ? 'bg-[rgba(var(--accent-rgb),0.2)] border-[var(--accent-primary)]/45 text-[var(--accent-primary)]'
                    : 'bg-white/[0.06] border-white/12 text-white/65 hover:text-white'
                }`}
              >
                {voiceReplyEnabled ? (
                  <Volume2 className="w-3.5 h-3.5" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5" />
                )}
                <span className="hidden sm:inline">{voiceReplyEnabled ? 'Voice On' : 'Voice'}</span>
              </button>
              <button
                type="button"
                onClick={handleClose}
                aria-label="Close AI DJ"
                className="min-w-[38px] min-h-[38px] flex items-center justify-center rounded-full bg-white/10 text-white/75 hover:text-white shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {keyReady && (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (prompt.trim() && !loading) void runDj(prompt.trim(), false);
                }}
                className="flex items-center gap-2"
              >
                <input
                  ref={inputRef}
                  type="text"
                  value={isListening ? interimTranscript : prompt}
                  readOnly={isListening}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder={
                    isListening
                      ? 'Listening (en-IN)… speak now'
                      : 'Ask for a history playlist, vibe, or chat…'
                  }
                  className="w-full flex-1 min-h-[46px] rounded-2xl bg-white/[0.09] border border-white/15 px-3.5 py-2.5 text-[14.5px] text-white placeholder:text-white/45 focus:outline-none focus:border-[var(--accent-primary)]"
                />
                {micSupported && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleStartVoice}
                    aria-label={isListening ? 'Stop and send voice request' : 'Speak to AI DJ'}
                    className={`min-w-[46px] min-h-[46px] rounded-2xl flex items-center justify-center shrink-0 transition-transform active:scale-95 border ${
                      isListening
                        ? 'bg-rose-500 border-rose-300 text-white animate-pulse shadow-[0_0_18px_rgba(244,63,94,0.65)]'
                        : 'bg-white/[0.09] border-white/15 text-white/85 hover:bg-white/15'
                    }`}
                  >
                    {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                )}
                <button
                  type="submit"
                  disabled={loading || isListening || !prompt.trim()}
                  className="min-h-[46px] rounded-2xl px-4 py-2.5 text-[13.5px] font-bold bg-accent disabled:opacity-40 shrink-0 active:scale-[0.98] transition-transform"
                >
                  {loading ? '…' : 'Ask'}
                </button>
              </form>

              {isListening && !errorMsg && (
                <div className="flex items-center justify-between gap-2 rounded-xl bg-rose-500/12 border border-rose-400/25 px-3 py-1.5 text-[11.5px] text-rose-100">
                  <span className="truncate">
                    Listening in English / Hindi / Haryanvi…
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => stopListening('edit')}
                      className="inline-flex items-center gap-1 rounded-full bg-white/12 px-2.5 py-0.5 text-[11px] font-semibold text-white"
                    >
                      <Pencil className="w-3 h-3" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => stopListening('cancel')}
                      className="rounded-full bg-rose-500/25 px-2.5 py-0.5 text-[11px] font-semibold text-rose-100"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Dedicated Scrollable Body */}
        <div
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 space-y-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]"
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          {!keyReady ? (
            <div className="rounded-2xl bg-white/[0.05] border border-white/12 p-5 text-center space-y-3">
              <p className="text-sm font-semibold text-white">Gemini API key required</p>
              <p className="text-xs text-white/65">
                Add your free-tier Gemini API key on-device in Settings → AI Features to unlock Ask
                AI DJ.
              </p>
              {onGoToSettings && (
                <button
                  type="button"
                  onClick={() => {
                    handleClose();
                    onGoToSettings();
                  }}
                  className="rounded-full px-5 py-2.5 text-xs font-bold bg-accent"
                >
                  Open Settings
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5">
                {currentTrack && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void runDj('', true)}
                    className="rounded-full px-3 py-1.5 text-[11.5px] font-bold bg-[rgba(var(--accent-rgb),0.2)] border border-[var(--accent-primary)]/40 text-white disabled:opacity-50"
                  >
                    More like “{currentTrack.title.slice(0, 18)}”
                  </button>
                )}
                {VIBE_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      setPrompt(chip);
                      void runDj(chip, false);
                    }}
                    className="rounded-full px-3 py-1.5 text-[11.5px] font-semibold bg-white/[0.06] border border-white/10 text-white/85 hover:bg-white/12 disabled:opacity-50"
                  >
                    {chip}
                  </button>
                ))}
              </div>

              {turns.length === 0 && !loading && (
                <p className="text-[11.5px] text-white/65">
                  Loaded {historyBundle.compact.length} songs from your play history, Speed Dial &
                  liked library for instant history playlists.
                </p>
              )}

              {/* Conversational Turn History */}
              <div className="space-y-3.5">
                {turns.map((turn) => (
                  <div key={turn.id} className="space-y-2">
                    {/* User bubble */}
                    <div className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[rgba(var(--accent-rgb),0.22)] border border-[var(--accent-primary)]/30 px-3.5 py-2 text-[13px] text-white">
                        {turn.userText}
                      </div>
                    </div>

                    {/* AI DJ response bubble */}
                    <div className="rounded-2xl rounded-bl-md bg-white/[0.06] border border-white/10 p-3.5 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-[13px] text-white/95 leading-relaxed">{turn.reply}</p>
                        {turn.usedFallbackModel && (
                          <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold text-white/70">
                            Fast model
                          </span>
                        )}
                      </div>

                      {/* History or New Playlist Card Buttons */}
                      {(turn.action === 'create_playlist_from_history' ||
                        turn.action === 'create_playlist_new') && (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {turn.tracks.length > 0 && (
                              <button
                                type="button"
                                onClick={() => handlePlayNow(turn.tracks)}
                                className="min-h-[38px] inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-bold bg-accent active:scale-95 transition-transform"
                              >
                                <Play className="w-3.5 h-3.5" fill="currentColor" />
                                Play Now ({turn.tracks.length})
                              </button>
                            )}
                            {turn.playlistId && (
                              <button
                                type="button"
                                onClick={() => handleOpenPlaylist(turn.playlistId!)}
                                className="min-h-[38px] inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-semibold ios-glass-tile text-white active:scale-95 transition-transform"
                              >
                                <FolderOpen className="w-3.5 h-3.5" />
                                Open Playlist
                              </button>
                            )}
                            {turn.topUpQuery && !turn.toppedUp && (
                              <button
                                type="button"
                                disabled={toppingUpId === turn.id}
                                onClick={() => void handleTopUpTurn(turn)}
                                className="min-h-[38px] inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-bold border border-[var(--accent-primary)]/45 bg-[rgba(var(--accent-rgb),0.15)] text-white disabled:opacity-50"
                              >
                                {toppingUpId === turn.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Plus className="w-3.5 h-3.5" />
                                )}
                                Top Up with New Songs
                              </button>
                            )}
                          </div>

                          {turn.tracks.length > 0 && (
                            <div className="space-y-1 pt-1 max-h-56 overflow-y-auto no-scrollbar">
                              {turn.tracks.map((t) => (
                                <button
                                  key={t.id}
                                  type="button"
                                  onClick={() => handlePlayNow(turn.tracks, t)}
                                  className="w-full flex items-center gap-2.5 rounded-xl bg-white/[0.04] hover:bg-white/10 p-1.5 text-left transition-colors"
                                >
                                  <TrackArtwork
                                    src={t.localArtwork || t.artworkUrl}
                                    fallbackSrc={
                                      t.localArtwork ? t.artworkUrl : t.originalArtworkUrl
                                    }
                                    alt={t.title}
                                    className="w-10 h-10 rounded-lg shrink-0"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <p className="truncate text-[13px] font-semibold text-white">
                                      {t.title}
                                    </p>
                                    <p className="truncate text-[11px] text-white/65">{t.artist}</p>
                                  </div>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Play / Queue Track List */}
                      {turn.action === 'play_or_queue' && turn.tracks.length > 0 && (
                        <div className="space-y-1 pt-0.5">
                          {turn.tracks.map((t) => (
                            <button
                              key={t.id}
                              type="button"
                              onClick={() => handlePlayNow(turn.tracks, t)}
                              className="w-full flex items-center gap-2.5 rounded-xl bg-white/[0.04] hover:bg-white/10 p-1.5 text-left transition-colors"
                            >
                              <TrackArtwork
                                src={t.localArtwork || t.artworkUrl}
                                fallbackSrc={
                                  t.localArtwork ? t.artworkUrl : t.originalArtworkUrl
                                }
                                alt={t.title}
                                className="w-10 h-10 rounded-lg shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[13px] font-semibold text-white">
                                  {t.title}
                                </p>
                                <p className="truncate text-[11px] text-white/65">{t.artist}</p>
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {loading && (
                <div className="py-6 flex flex-col items-center gap-2.5 text-white/70">
                  <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-primary)]" />
                  <p className="text-xs font-medium">{statusMsg}</p>
                </div>
              )}

              {errorMsg && (
                <div className="text-xs text-rose-200 bg-rose-500/12 border border-rose-400/25 rounded-2xl p-3 space-y-2">
                  <p>{errorMsg}</p>
                  {micPermanentlyDenied && (
                    <button
                      type="button"
                      onClick={() => void openVoiceAppSettings()}
                      className="inline-flex items-center rounded-full bg-rose-500/25 hover:bg-rose-500/35 border border-rose-400/35 px-3 py-1.5 text-[11.5px] font-bold text-white active:scale-95 transition-transform"
                    >
                      Open Settings
                    </button>
                  )}
                </div>
              )}

              <div ref={scrollEndRef} />
            </>
          )}
        </div>

        {/* Pinned Bottom Action Bar when Play/Queue Results Exist */}
        {activeQueueTracks.length > 0 && (
          <div
            className="shrink-0 px-5 pt-3 border-t border-white/10 bg-[#0d0f15]/95 flex items-center gap-2.5"
            style={{ paddingBottom: 'calc(max(env(safe-area-inset-bottom, 0px), 56px) + 16px)' }}
          >
            <button
              type="button"
              onClick={() => handlePlayNow(activeQueueTracks)}
              className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-2xl py-2.5 text-[13px] font-bold bg-accent active:scale-[0.98] transition-transform"
            >
              <Play className="w-4 h-4" fill="currentColor" />
              Play All ({activeQueueTracks.length})
            </button>
            <button
              type="button"
              onClick={handleQueueAll}
              className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-2xl py-2.5 text-[13px] font-semibold ios-glass-tile text-white active:scale-[0.98] transition-transform"
            >
              <ListPlus className="w-4 h-4" />
              Add to Queue
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
