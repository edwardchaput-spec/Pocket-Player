import { PropsWithChildren, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';

import { savePlayerSettings, saveQueueSnapshot, syncPlayQueue } from '../../lib/tauri/playback';
import {
  configureNativePlayback,
  nativeActionFailed,
  nativePause,
  nativePlay,
  nativeSeekTo,
  nativeSetButtonState,
  nativeSetRepeatMode,
  nativeSetSpectrumEnabled,
  nativeSetSystemBars,
  nativeSetVolume,
  nativeSkipTo,
  nativeStop,
  setNativeQueue,
  subscribeNativePlayback,
} from '../../lib/tauri/nativePlayback';
import { generateMix, setStarred } from '../../lib/tauri/library';
import { Session } from '../../lib/tauri/types';
import { Artwork } from '../../components/Artwork';
import { Icon } from '../../components/Icon';
import { AlbumLink, ArtistLink } from '../../components/LibraryLinks';
import {
  currentDesktopWindow,
  emitPlaybackState,
  listenDesktopControl,
  openMiniPlayer,
  showTrackNotification,
} from '../../lib/tauri/desktop';
import { currentQueueItem, type PlaybackStatus, usePlaybackStore } from './playbackStore';
import { ScrobbleController } from './ScrobbleController';
import { AudioAnalysisProvider } from './AudioAnalysisContext';
import { PlaybackTransport, PlaybackTransportContext } from './transportContext';
import { type AudioAnalyserSource, NativeSpectrumAnalyser } from './nativeAnalyser';
import { NativePlaybackSync } from './nativePlaybackSync';
import { createTrackReporter, finishTrackReporter, recordTrackError } from './trackReporter';
import { applyCustomThemeColors } from '../settings/themeColors';
import { QueuePopover } from '../queue/QueuePopover';

export function PlayerProvider({ children, session }: PropsWithChildren<{ session: Session }>) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const audioRef = useRef<HTMLAudioElement>(null);
  const reporterRef = useRef<ScrobbleController | null>(null);
  const pendingSeekRef = useRef(0);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const notifiedPlaybackSessionRef = useRef<string | null>(null);
  const [webAnalyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const state = usePlaybackStore();
  const current = currentQueueItem(state);
  // ADR-011: on Android the native Media3 service is the only audio output.
  const nativeOutput = session.platform === 'android';
  const [nativeAnalyser] = useState(() => (nativeOutput ? new NativeSpectrumAnalyser() : null));
  const analyser: AudioAnalyserSource | null = nativeAnalyser ?? webAnalyser;
  const nativeSyncRef = useRef<NativePlaybackSync | null>(null);

  useEffect(() => {
    if (!nativeOutput || !nativeAnalyser) return;
    let disposed = false;
    const sync = new NativePlaybackSync({
      api: {
        setQueue: setNativeQueue,
        skipTo: nativeSkipTo,
        play: nativePlay,
        pause: nativePause,
        stop: nativeStop,
        seekTo: nativeSeekTo,
        setVolume: nativeSetVolume,
        setRepeatMode: nativeSetRepeatMode,
        setSpectrumEnabled: nativeSetSpectrumEnabled,
        setButtonState: nativeSetButtonState,
        actionFailed: nativeActionFailed,
      },
      library: {
        setFavourite: async (songId, favourite) => {
          await setStarred(songId, 'song', favourite);
          void queryClient.invalidateQueries({ queryKey: ['profile'] });
        },
        songMix: async (songId) => {
          const mix = await generateMix({
            recipe: 'songRadio',
            seedTrackId: songId,
            length: 50,
            adventure: 0.5,
          });
          return mix.items.map((item) => item.track);
        },
      },
      store: usePlaybackStore,
      proxyBaseUrl: session.proxyBaseUrl,
      profileId: session.profile.profileId,
      analyser: nativeAnalyser,
    });
    nativeSyncRef.current = sync;
    void configureNativePlayback(session.proxyBaseUrl)
      .then(() =>
        subscribeNativePlayback(session.profile.profileId, (event) =>
          sync.handleNativeEvent(event),
        ),
      )
      .then((carQueue) => {
        if (!disposed) sync.start(carQueue);
      })
      .catch(() =>
        usePlaybackStore.getState().setError('Native playback could not start on this device.'),
      );
    const demand = window.setInterval(() => sync.updateSpectrumDemand(), 1000);
    return () => {
      disposed = true;
      window.clearInterval(demand);
      sync.dispose();
      nativeSyncRef.current = null;
    };
  }, [nativeAnalyser, nativeOutput, queryClient, session.proxyBaseUrl, session.profile.profileId]);

  const transport = useMemo<PlaybackTransport>(
    () => ({
      play: () => {
        if (nativeSyncRef.current) return nativeSyncRef.current.transport.play();
        if (audioRef.current) playAudio(audioRef.current, usePlaybackStore.getState());
      },
      pause: () => {
        if (nativeSyncRef.current) return nativeSyncRef.current.transport.pause();
        pauseAudio(audioRef.current, usePlaybackStore.getState());
      },
      seek: (seconds) => {
        if (nativeSyncRef.current) return nativeSyncRef.current.transport.seek(seconds);
        const audio = audioRef.current;
        if (!audio) return;
        audio.currentTime = seconds;
        usePlaybackStore.getState().setTiming(seconds, audio.duration || 0);
      },
    }),
    [],
  );

  useEffect(() => {
    state.initializeSettings(session.playerSettings);
    if (state.queue.length === 0 && session.queueSnapshot) {
      state.hydrateQueue(session.queueSnapshot);
    }
    // The persisted values are initialization input for the process session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.profile.profileId]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.crossOrigin = 'anonymous';
    const reporter = current
      ? createTrackReporter(
          current,
          session.profile.profileId,
          () => audioRef.current?.currentTime ?? 0,
        )
      : null;
    reporterRef.current = reporter;
    if (!current) {
      audio.removeAttribute('src');
      audio.load();
      return;
    }
    const shouldStartPlaying = state.status === 'loading';
    pendingSeekRef.current = state.position;
    audio.src = `${session.proxyBaseUrl}/stream/${encodeURIComponent(current.track.id)}`;
    audio.load();
    if (shouldStartPlaying) {
      void audio.play().catch(() => {
        state.setStatus('paused');
      });
    } else {
      // A restored queue is useful startup state, not a request to resume playback.
      audio.pause();
      state.setStatus('paused');
    }
    return () => {
      if (reporter) {
        finishTrackReporter(
          reporter,
          current,
          session.profile.profileId,
          audio.currentTime || 0,
          performance.now(),
        );
      }
    };
    // Store actions are stable and the current occurrence is the source boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.playbackSessionId, session.proxyBaseUrl]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.volume = state.volume;
      audio.muted = state.muted;
    }
    const timer = window.setTimeout(() => {
      void savePlayerSettings({
        volume: state.volume,
        muted: state.muted,
        visualizer: state.visualizer,
        visualizerQuality: state.visualizerQuality,
        visualizerSensitivity: state.visualizerSensitivity,
        visualizerAutoRotate: state.visualizerAutoRotate,
        visualizerRotationSeconds: state.visualizerRotationSeconds,
        visualizerRandomMode: state.visualizerRandomMode,
        visualizerFavorites: state.visualizerFavorites,
        theme: state.theme,
        customColors: state.customColors,
        density: state.density,
        notifications: state.notifications,
        closeToTray: state.closeToTray,
        homeSections: state.homeSections,
        pinnedPlaylistIds: state.pinnedPlaylistIds,
        trackTableColumns: state.trackTableColumns,
      }).catch(() => undefined);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    state.volume,
    state.muted,
    state.visualizer,
    state.visualizerQuality,
    state.visualizerSensitivity,
    state.visualizerAutoRotate,
    state.visualizerRotationSeconds,
    state.visualizerRandomMode,
    state.visualizerFavorites,
    state.theme,
    state.customColors,
    state.density,
    state.notifications,
    state.closeToTray,
    state.homeSections,
    state.pinnedPlaylistIds,
    state.trackTableColumns,
  ]);

  useEffect(() => {
    document.documentElement.dataset.theme = state.theme;
    document.documentElement.dataset.density = state.density;
    applyCustomThemeColors(document.documentElement.style, state.customColors);
    if (!nativeOutput) return;
    const syncBars = () => {
      const scheme = getComputedStyle(document.documentElement).colorScheme;
      nativeSetSystemBars(scheme === 'light').catch(() => undefined);
    };
    syncBars();
    // The "system" theme changes without any state change here.
    const system = window.matchMedia?.('(prefers-color-scheme: light)');
    system?.addEventListener('change', syncBars);
    return () => system?.removeEventListener('change', syncBars);
  }, [nativeOutput, state.theme, state.customColors, state.density]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenDesktopControl((control) => {
      const audio = audioRef.current;
      const playback = usePlaybackStore.getState();
      if (control.action === 'open-mini') {
        void openMiniPlayer();
      } else if (control.action === 'show-main') {
        void currentDesktopWindow().show();
        void currentDesktopWindow().setFocus();
      } else if (
        control.action === 'navigate-main' &&
        control.route &&
        /^\/(artists|albums)\/[^/]+$/.test(control.route)
      ) {
        void navigate(control.route);
        void currentDesktopWindow().show();
        void currentDesktopWindow().setFocus();
      } else if (control.action === 'previous') {
        playback.previous();
      } else if (control.action === 'next') {
        playback.next('manual');
      } else if (control.action === 'play-pause') {
        if (isPlaybackActive(playback.status)) transport.pause();
        else transport.play();
      } else if (control.action === 'play' && !isPlaybackActive(playback.status)) {
        transport.play();
      } else if (control.action === 'pause') {
        transport.pause();
      } else if (control.action === 'seek' && control.value != null) {
        const knownDuration =
          audio && Number.isFinite(audio.duration) ? audio.duration : playback.duration;
        transport.seek(Math.max(0, Math.min(control.value, knownDuration || control.value)));
      } else if (control.action === 'volume' && control.value != null) {
        playback.setVolume(control.value);
      } else if (control.action === 'mute' && control.muted != null) {
        playback.setMuted(control.muted);
      } else if (control.action === 'toggle-shuffle') {
        playback.toggleShuffle();
      }
      if (control.action === 'mini-ready') void publishPlaybackState(session.proxyBaseUrl);
    })
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [navigate, session.proxyBaseUrl, transport]);

  useEffect(() => {
    void publishPlaybackState(session.proxyBaseUrl);
  }, [
    current?.occurrenceId,
    session.proxyBaseUrl,
    state.status,
    state.position,
    state.duration,
    state.volume,
    state.muted,
    state.shuffleMode,
    state.queue.length,
    state.currentIndex,
  ]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void currentDesktopWindow()
      .onCloseRequested((event) => {
        if (usePlaybackStore.getState().closeToTray) {
          event.preventDefault();
          void currentDesktopWindow().hide();
        }
      })
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    // Android shows the native media notification instead.
    if (!current || nativeOutput) {
      notifiedPlaybackSessionRef.current = null;
      return;
    }
    if (
      state.notifications &&
      isPlaybackActive(state.status) &&
      notifiedPlaybackSessionRef.current !== current.playbackSessionId
    ) {
      notifiedPlaybackSessionRef.current = current.playbackSessionId;
      void showTrackNotification(
        current.track.title,
        [current.track.artist, current.track.album].filter(Boolean).join(' · '),
      ).catch(() => undefined);
    }
  }, [current, nativeOutput, state.notifications, state.status]);

  useEffect(() => {
    // The native Media3 session owns lock-screen metadata on Android.
    if (!current || nativeOutput) return;
    if ('mediaSession' in navigator && typeof MediaMetadata !== 'undefined') {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: current.track.title,
        artist: current.track.artist ?? '',
        album: current.track.album ?? '',
        artwork: current.track.coverArt
          ? [
              {
                src: `${session.proxyBaseUrl}/cover/${encodeURIComponent(current.track.coverArt)}?size=512`,
                sizes: '512x512',
              },
            ]
          : [],
      });
    }
  }, [current, nativeOutput, session.proxyBaseUrl]);

  useEffect(() => {
    if (nativeOutput || !('mediaSession' in navigator)) return;
    const audio = () => audioRef.current;
    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ['play', () => void audio()?.play()],
      ['pause', () => audio()?.pause()],
      ['previoustrack', () => usePlaybackStore.getState().previous()],
      ['nexttrack', () => usePlaybackStore.getState().next('manual')],
      [
        'seekto',
        (details) => {
          if (audio() && details.seekTime != null) audio()!.currentTime = details.seekTime;
        },
      ],
    ];
    for (const [action, handler] of handlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        /* Unsupported action. */
      }
    }
    return () => {
      for (const [action] of handlers) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch {
          /* Unsupported action. */
        }
      }
    };
  }, [nativeOutput]);

  useEffect(
    () => () => {
      void audioContextRef.current?.close();
    },
    [],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void persistQueue(), 350);
    return () => window.clearTimeout(timer);
  }, [state.queue, state.currentIndex, state.repeatMode, state.shuffleMode]);

  useEffect(() => {
    const timer = window.setInterval(() => void persistQueue(), 5000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => void persistQueue(true), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      if (
        audio &&
        !audio.paused &&
        !audio.seeking &&
        audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
      ) {
        reporterRef.current?.sample(performance.now(), audio.duration);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <AudioAnalysisProvider analyser={analyser}>
      <PlaybackTransportContext.Provider value={transport}>
        {children}
      </PlaybackTransportContext.Provider>
      {!nativeOutput && (
        <audio
          ref={audioRef}
          crossOrigin="anonymous"
          onLoadStart={() => {
            const playback = usePlaybackStore.getState();
            if (playback.status !== 'paused') playback.setStatus('loading');
          }}
          onPlaying={() => {
            const audio = audioRef.current;
            if (audio && !audioContextRef.current && typeof window.AudioContext !== 'undefined') {
              try {
                const context = new AudioContext();
                const source = context.createMediaElementSource(audio);
                const nextAnalyser = context.createAnalyser();
                nextAnalyser.fftSize = 2048;
                nextAnalyser.smoothingTimeConstant = 0.78;
                source.connect(nextAnalyser);
                nextAnalyser.connect(context.destination);
                audioContextRef.current = context;
                audioSourceRef.current = source;
                setAnalyser(nextAnalyser);
              } catch {
                // Playback remains functional if Web Audio is unavailable.
              }
            }
            void audioContextRef.current?.resume();
            reporterRef.current?.playing(performance.now());
            state.setStatus('playing');
          }}
          onPause={() => {
            reporterRef.current?.stopped(performance.now());
            if (!audioRef.current?.ended) state.setStatus('paused');
          }}
          onWaiting={() => {
            reporterRef.current?.stopped(performance.now());
            state.setStatus('stalled');
          }}
          onSeeking={() => reporterRef.current?.stopped(performance.now())}
          onSeeked={() => {
            if (!audioRef.current?.paused) reporterRef.current?.playing(performance.now());
          }}
          onTimeUpdate={(event) =>
            state.setTiming(event.currentTarget.currentTime, event.currentTarget.duration || 0)
          }
          onDurationChange={(event) =>
            state.setTiming(event.currentTarget.currentTime, event.currentTarget.duration || 0)
          }
          onLoadedMetadata={(event) => {
            const position = pendingSeekRef.current;
            if (position > 0 && position < event.currentTarget.duration - 1) {
              event.currentTarget.currentTime = position;
            }
            pendingSeekRef.current = 0;
          }}
          onEnded={() => {
            const audio = audioRef.current;
            reporterRef.current?.stopped(performance.now());
            reporterRef.current?.sample(performance.now(), audio?.duration ?? 0);
            state.next('ended');
          }}
          onError={() => {
            reporterRef.current?.stopped(performance.now());
            if (current) {
              recordTrackError(
                reporterRef.current,
                current,
                session.profile.profileId,
                audioRef.current?.currentTime ?? 0,
              );
            }
            state.setError(
              'This track could not be streamed. Try another track or test the connection.',
            );
          }}
        />
      )}
      <PlayerBar transport={transport} proxyBaseUrl={session.proxyBaseUrl} />
    </AudioAnalysisProvider>
  );
}

interface PlayerBarProps {
  transport: PlaybackTransport;
  proxyBaseUrl: string;
}

function PlayerBar(props: PlayerBarProps) {
  const hasCurrent = usePlaybackStore(
    (state) => state.currentIndex != null && state.queue[state.currentIndex] != null,
  );
  return hasCurrent ? <ActivePlayerBar {...props} /> : null;
}

function ActivePlayerBar({ transport, proxyBaseUrl }: PlayerBarProps) {
  const state = usePlaybackStore();
  const [queueOpen, setQueueOpen] = useState(false);
  const queueTriggerRef = useRef<HTMLButtonElement>(null);
  const closeQueue = useCallback(() => setQueueOpen(false), []);
  const current = currentQueueItem(state);
  if (!current) return null;
  const track = current.track;
  const playbackActive = isPlaybackActive(state.status);

  return (
    <footer className="player-bar" data-testid="persistent-player">
      <div className="player-track">
        {track.coverArt ? (
          <Artwork proxyBaseUrl={proxyBaseUrl} coverId={track.coverArt} size={96} alt="" />
        ) : (
          <div className="player-art-fallback" aria-hidden="true">
            ♪
          </div>
        )}
        <div>
          <Link to="/now-playing">
            <strong>{track.title}</strong>
          </Link>
          <span className="player-metadata-links">
            <ArtistLink artistId={track.artistId} name={track.displayArtist ?? track.artist} />
            {' · '}
            <AlbumLink albumId={track.albumId} name={track.album} />
          </span>
        </div>
      </div>
      <div className="player-center">
        <div className="player-controls">
          <button
            type="button"
            className={state.shuffleMode ? 'is-active' : ''}
            aria-label={state.shuffleMode ? 'Disable shuffle' : 'Enable shuffle'}
            aria-pressed={state.shuffleMode}
            title={state.shuffleMode ? 'Disable shuffle' : 'Enable shuffle'}
            onClick={() => state.toggleShuffle()}
          >
            <PlayerUtilityIcon name="shuffle" />
          </button>
          <button type="button" aria-label="Previous track" onClick={() => state.previous()}>
            <Icon name="previous" />
          </button>
          <button
            type="button"
            className="play-toggle"
            aria-label={playbackActive ? 'Pause' : 'Play'}
            onClick={() => (playbackActive ? transport.pause() : transport.play())}
          >
            <Icon name={playbackActive ? 'pause' : 'play'} />
          </button>
          <button type="button" aria-label="Next track" onClick={() => state.next('manual')}>
            <Icon name="next" />
          </button>
          <button
            type="button"
            className={state.repeatMode !== 'off' ? 'is-active' : ''}
            aria-label={`Repeat ${state.repeatMode}`}
            onClick={() => state.cycleRepeat()}
          >
            {state.repeatMode === 'one' ? '↻1' : '↻'}
          </button>
        </div>
        <div className="progress-row">
          <span>{formatClock(state.position)}</span>
          <input
            type="range"
            aria-label="Seek"
            min={0}
            max={Math.max(state.duration, 0)}
            step={0.1}
            value={Math.min(state.position, state.duration || 0)}
            onChange={(event) => transport.seek(Number(event.target.value))}
          />
          <span>{formatClock(state.duration)}</span>
        </div>
        {state.error && (
          <span className="player-error" role="alert">
            {state.error}
          </span>
        )}
      </div>
      <div className="volume-control">
        <button
          className="player-utility-button"
          type="button"
          aria-label="Open mini player"
          title="Open mini player"
          onClick={() => void openMiniPlayer()}
        >
          <PlayerUtilityIcon name="mini" />
        </button>
        <Link
          className="player-utility-button visualizer-link"
          to="/visualizer"
          aria-label="Open visualiser"
          title="Open visualiser"
        >
          <PlayerUtilityIcon name="visualizer" />
        </Link>
        <div className="queue-popover-anchor">
          <button
            ref={queueTriggerRef}
            className="queue-link player-utility-button"
            type="button"
            aria-label={`${queueOpen ? 'Close' : 'Open'} queue with ${state.queue.length} ${state.queue.length === 1 ? 'item' : 'items'}. Now playing ${track.title} at ${formatClock(state.position)}`}
            aria-expanded={queueOpen}
            aria-controls="player-queue-popover"
            title={queueOpen ? 'Close queue' : 'Open queue'}
            onClick={() => setQueueOpen((open) => !open)}
          >
            <PlayerUtilityIcon name="queue" />
          </button>
          {queueOpen && <QueuePopover open onClose={closeQueue} triggerRef={queueTriggerRef} />}
        </div>
        <button
          type="button"
          aria-label={state.muted ? 'Unmute' : 'Mute'}
          onClick={() => state.setMuted(!state.muted)}
        >
          {state.muted ? '🔇' : '🔊'}
        </button>
        <input
          type="range"
          aria-label="Volume"
          min={0}
          max={1}
          step={0.01}
          value={state.volume}
          onChange={(event) => state.setVolume(Number(event.target.value))}
        />
      </div>
    </footer>
  );
}

async function persistQueue(syncRemote = false): Promise<void> {
  const state = usePlaybackStore.getState();
  const snapshot = {
    items: state.queue,
    unshuffledOccurrenceIds: state.shuffleMode
      ? (state.unshuffledQueue?.map((item) => item.occurrenceId) ?? null)
      : null,
    currentIndex: state.currentIndex,
    position: state.position,
    repeatMode: state.repeatMode,
    shuffleMode: state.shuffleMode,
  };
  await saveQueueSnapshot(snapshot).catch(() => undefined);
  if (syncRemote && snapshot.items.length) {
    await syncPlayQueue(snapshot).catch(() => undefined);
  }
}

async function publishPlaybackState(proxyBaseUrl: string): Promise<void> {
  const state = usePlaybackStore.getState();
  const current = currentQueueItem(state);
  await emitPlaybackState({
    track: current?.track ?? null,
    artworkUrl: current?.track.coverArt
      ? `${proxyBaseUrl}/cover/${encodeURIComponent(current.track.coverArt)}?size=192`
      : null,
    status: state.status,
    position: state.position,
    duration: state.duration,
    volume: state.volume,
    muted: state.muted,
    shuffleMode: state.shuffleMode,
    queueLength: state.queue.length,
    currentIndex: state.currentIndex,
  }).catch(() => undefined);
}

function playAudio(
  audio: HTMLAudioElement,
  playback: ReturnType<typeof usePlaybackStore.getState>,
) {
  playback.setError(null);
  void audio.play().catch(() => playback.setStatus('paused'));
}

function pauseAudio(
  audio: HTMLAudioElement | null,
  playback: ReturnType<typeof usePlaybackStore.getState>,
) {
  audio?.pause();
  playback.setStatus('paused');
}

function isPlaybackActive(status: PlaybackStatus): boolean {
  return status === 'loading' || status === 'playing' || status === 'stalled';
}

function PlayerUtilityIcon({ name }: { name: 'mini' | 'visualizer' | 'queue' | 'shuffle' }) {
  if (name === 'shuffle') {
    return (
      <svg className="player-utility-icon" aria-hidden="true" viewBox="0 0 24 24">
        <path d="M4 7h3c4 0 5 10 9 10h4M17 14l3 3-3 3M4 17h3c1.5 0 2.6-1.4 3.7-3.2M14 7h6M17 4l3 3-3 3" />
      </svg>
    );
  }
  if (name === 'mini') {
    return (
      <svg className="player-utility-icon" aria-hidden="true" viewBox="0 0 24 24">
        <rect x="3.5" y="5" width="17" height="14" rx="2" />
        <path d="M7 15h6M16 14v2M8 9h8" />
      </svg>
    );
  }
  if (name === 'visualizer') {
    return (
      <svg className="player-utility-icon" aria-hidden="true" viewBox="0 0 24 24">
        <path d="M4 15V9M8 18V6M12 16V8M16 20V4M20 14v-4" />
      </svg>
    );
  }
  return (
    <svg className="player-utility-icon" aria-hidden="true" viewBox="0 0 24 24">
      <path d="M5 7h11M5 12h11M5 17h8" />
      <path d="m17 15 3 2-3 2Z" />
    </svg>
  );
}

function formatClock(value: number): string {
  if (!Number.isFinite(value)) return '0:00';
  const seconds = Math.max(0, Math.floor(value));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
