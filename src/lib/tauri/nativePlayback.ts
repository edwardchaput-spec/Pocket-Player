import { Channel, invoke } from '@tauri-apps/api/core';
import { z } from 'zod';

import { normalizeAppError } from './invoke';
import { songSchema, type Song } from './types';

/**
 * Typed facade for the Android Media3 playback output (ADR-011). Commands are
 * implemented in Kotlin by the `pocket-playback` plugin and exist only on
 * Android; callers must gate on `session.platform === 'android'`.
 */

const PLUGIN = 'plugin:pocket-playback|';

export interface NativeQueueItem {
  /** Queue occurrence ID; lets duplicate tracks coexist in the native playlist. */
  mediaId: string;
  songId: string;
  url: string;
  title: string;
  artist?: string | null;
  album?: string | null;
  artworkUrl?: string | null;
  starred?: boolean;
}

const stateEventSchema = z.object({
  type: z.literal('state'),
  index: z.number().int(),
  itemCount: z.number().int().nonnegative(),
  mediaId: z.string().nullish(),
  songId: z.string().nullish(),
  isPlaying: z.boolean(),
  playWhenReady: z.boolean(),
  playbackState: z.enum(['idle', 'buffering', 'ready', 'ended']),
  positionMs: z.number().nonnegative(),
  durationMs: z.number(),
});

const transitionEventSchema = z.object({
  type: z.literal('transition'),
  index: z.number().int(),
  mediaId: z.string().nullish(),
  songId: z.string().nullish(),
  reason: z.enum(['auto', 'repeat', 'seek', 'playlistChanged']),
});

const errorEventSchema = z.object({ type: z.literal('error'), code: z.string().nullish() });

const spectrumEventSchema = z.object({
  type: z.literal('spectrum'),
  frequency: z.string(),
  waveform: z.string(),
});

const externalQueueEventSchema = z.object({
  type: z.literal('externalQueue'),
  songs: z.array(songSchema).max(10_000),
  index: z.number().int().nonnegative(),
});

/** A Now Playing button pressed in the car or the system's media controls. */
const actionEventSchema = z.object({
  type: z.literal('action'),
  action: z.enum(['favourite', 'shuffle', 'repeat', 'mix']),
});

export const nativePlaybackEventSchema = z.discriminatedUnion('type', [
  stateEventSchema,
  transitionEventSchema,
  errorEventSchema,
  spectrumEventSchema,
  externalQueueEventSchema,
  actionEventSchema,
]);
export type NativePlaybackEvent = z.infer<typeof nativePlaybackEventSchema>;
export type NativeStateEvent = z.infer<typeof stateEventSchema>;
export type NativeExternalQueue = { songs: Song[]; index: number };

/** What the car was playing on its own before the app opened (ADR-013). */
const carQueueSchema = z
  .object({
    songs: z.array(songSchema).min(1).max(10_000),
    index: z.number().int().nonnegative(),
    positionMs: z.number().nonnegative(),
    playing: z.boolean(),
    repeatMode: z.enum(['off', 'queue', 'one']),
    /** The order before shuffling, as indices into `songs`; null without shuffle. */
    unshuffled: z.array(z.number().int().nonnegative()).nullable(),
    mix: z.boolean(),
    playbackSessionId: z.string().min(1).max(100).optional(),
    listenedMs: z.number().nonnegative().default(0),
    completed: z.boolean().default(false),
  })
  .refine((queue) => queue.index < queue.songs.length);
export type NativeCarQueue = z.infer<typeof carQueueSchema>;
const subscriptionSchema = z.object({ carQueue: carQueueSchema.nullish() });

async function request(command: string, args?: Record<string, unknown>): Promise<unknown> {
  try {
    return await invoke(`${PLUGIN}${command}`, args);
  } catch (cause) {
    throw normalizeAppError(cause);
  }
}

async function call(command: string, args?: Record<string, unknown>): Promise<void> {
  await request(command, args);
}

/**
 * Subscribes to native playback events. Malformed payloads are dropped.
 * Resolves with the queue to take over when the car was already playing.
 */
export async function subscribeNativePlayback(
  profileId: string,
  onEvent: (event: NativePlaybackEvent) => void,
): Promise<NativeCarQueue | null> {
  const channel = new Channel<unknown>();
  channel.onmessage = (message) => {
    const parsed = nativePlaybackEventSchema.safeParse(message);
    if (parsed.success) onEvent(parsed.data);
  };
  const parsed = subscriptionSchema.safeParse(await request('subscribe', { channel, profileId }));
  return parsed.success ? (parsed.data.carQueue ?? null) : null;
}

export const configureNativePlayback = (proxyBaseUrl: string) =>
  call('configure', { proxyBaseUrl });

export const setNativeQueue = (input: {
  items: NativeQueueItem[];
  startIndex: number;
  positionMs: number;
  playWhenReady: boolean;
}) => call('set_queue', { ...input });

export const nativePlay = () => call('play');
export const nativePause = () => call('pause');
export const nativeStop = () => call('stop');
export const nativeSeekTo = (positionMs: number) =>
  call('seek_to', { positionMs: Math.max(0, Math.round(positionMs)) });
export const nativeSkipTo = (index: number, playWhenReady: boolean) =>
  call('skip_to', { index, playWhenReady });
export const nativeSetVolume = (volume: number) =>
  call('set_volume', { volume: Math.min(1, Math.max(0, volume)) });
export const nativeSetRepeatMode = (mode: 'off' | 'queue' | 'one') =>
  call('set_repeat_mode', { mode });
/** What the Now Playing buttons show; repeat follows the player itself. */
export interface NativeButtonState {
  songId: string | null;
  favourite: boolean;
  shuffle: boolean;
  /** The current track belongs to a mix started from a button. */
  mix: boolean;
}
export const nativeSetButtonState = (state: NativeButtonState) =>
  call('set_button_state', { ...state });
/** Shows a short failure message where the button was pressed. */
export const nativeActionFailed = (action: 'favourite' | 'mix') =>
  call('action_failed', { action });
/** Matches the status and navigation bar icons to the app's theme. */
export const nativeSetSystemBars = (light: boolean) => call('set_system_bars', { light });
export const nativeSetSpectrumEnabled = (enabled: boolean) =>
  call('set_spectrum_enabled', { enabled });
