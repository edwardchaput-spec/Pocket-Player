# ADR-011: Native Android playback output for background audio and Android Auto

## Status

Accepted (November 2026). Implemented in source. On 4 November 2026 login, native playback, and the Android Auto browse, search, track selection, and transport controls passed on a Pixel 10 Pro (Android 17, Android Auto 17.9) using the Desktop Head Unit. A wider device matrix and long-running background sessions are still outstanding.

## Context

The Android build originally played audio through the webview's HTML audio element, routed through a Web Audio analyser for the visualisers. That works only while the app is in the foreground:

1. **Background playback was not guaranteed.** Android only keeps media playing reliably when a foreground `MediaSessionService` with a media notification owns it.
2. **Android Auto cannot show a webview.** A media app appears in Android Auto only through a `MediaBrowserService` / Media3 `MediaLibraryService`. The head unit draws its own touch-operable templates (browse tree, search, Now Playing). The app supplies data, not layout.
3. **Visualisers cannot run on the car screen.** Driver-distraction rules forbid animated content from music apps on the head unit. Visualisers remain a phone and tablet feature.

## Decision

On Android, the single audio output moves from the HTML audio element into a native Media3 service. The webview remains the queue authority.

- The `pocket-playback` Tauri plugin (`src-tauri/plugins/pocket-playback`) ships a Kotlin `PlaybackService : MediaLibraryService`. The service owns one ExoPlayer, the media notification, audio focus, becoming-noisy handling, and the `MediaSession` used by the lock screen, Bluetooth, and Android Auto.
- The webview pushes the queue in play order (`set_queue`). Native items are keyed by queue occurrence ID, so duplicate tracks coexist. Because native holds the whole queue, it advances on its own while the screen is off, and next/previous work from any media surface.
- `NativePlaybackSync` (`src/features/player/nativePlaybackSync.ts`) mirrors native track transitions back into the playback store. Every mirrored change is a no-op on the way back, so the two sides never ping-pong. Scrobbling and local history keep using the shared reporter, driven by native position events.
- Audio streams only from the Rust loopback proxy. The plugin refuses any proxy URL that is not `http://127.0.0.1` and any queue URL outside `<proxy>/stream/`. Credentials and authenticated Navidrome URLs never reach Kotlin.
- **Android Auto browse tree:** the service reads read-only `/auto/children` and `/auto/tracks` endpoints on the token-protected loopback proxy. Those endpoints refuse any request carrying a browser `Origin`, and they validate node strings and opaque IDs in Rust (`src-tauri/src/auto_catalog.rs`). Choosing a track queues its whole album, playlist, or result list, and the webview adopts that queue without pushing it back.
- **Before sign-in:** a car that connects while the phone app is closed signs in with the remembered login ([ADR-013](ADR-013-car-start-without-the-app.md)). Without one, the browse tree shows an instruction to open the app, and it reloads as soon as the proxy is configured.
- **Voice requests:** the plugin manifest adds `MEDIA_PLAY_FROM_SEARCH` to the launcher activity, and the service resolves spoken queries through the same search node. An exact playlist, artist, album, or song name wins over a general search, and an empty request starts a Track Mix.
- **Controller allow-list:** only this app, the system media notification, Android Auto / Automotive, and trusted system controllers may connect to the session. Other apps cannot browse the library.
- **Car library layout (December 2026):** the catalogue suggests a layout per row (grid, list, or icon row), a section heading, and an icon; the car decides how to draw them. There are four root tabs because Android Auto shows no more. Home offers one-tap mixes, which Rust builds with the same mix engine and local history as the phone.
- **Now Playing buttons (December 2026):** favourite, shuffle, repeat, and start-a-mix are custom session commands (`NowPlayingButtons`). A press goes to the webview, which acts through the playback store and the usual Tauri commands, then reports the state to show (`set_button_state`). The proxy therefore gains no write endpoint. The same buttons appear in the phone's media controls.
- **Background webview:** Chromium freezes a hidden page about a minute after it stops being audible, and with native output the page never is. `WebViewWaker` presents the page as visible for 20 seconds when an event needs it: a button press, a track change, a queue chosen in the car, a pause, or an error.
- **Artwork:** `ArtworkProvider` serves covers from `content://` URIs, the only kind Android Auto loads for browse rows and queues. It is exported but answers only this app and a short list of system media surfaces. Its URIs hold a size and an opaque cover ID, so the proxy's address and token no longer leave the app in media metadata. Covers are cached in the app's private cache and cleared whenever playback is configured, because IDs are unique only within one server.
- **Queue edits:** when the playing track is unchanged, `set_queue` replaces only the items around it, so shuffling, reordering, and starting a mix do not re-buffer.
- **Home screen widget (December 2026):** `NowPlayingWidget` is a 4x1 `RemoteViews` widget inside the same plugin. The service's player listener redraws it, and its buttons are explicit broadcasts to a non-exported receiver that acts on that same player, so it adds no second playback owner. The launcher receives text and a scaled bitmap, never a proxy URL, and nothing is persisted. If the process has died, a button press opens the app instead of starting playback.
- **Visualisers:** a pass-through Media3 `AudioProcessor` (`SpectrumTap`) computes 1024-point spectra with Web Audio byte semantics. Frames stream to the webview only while a visualiser is actually reading them (`NativeSpectrumAnalyser`), so a hidden visualiser costs nothing.
- **Network security:** release builds allow cleartext only to `127.0.0.1` for the loopback proxy. Debug builds also allow the LAN Vite dev server.
- **TLS:** `rustls-platform-verifier` is initialised over JNI at startup (`src-tauri/src/android_tls.rs`), and its Kotlin component is bundled from the crate's Maven directory, so Navidrome HTTPS uses Android's own certificate verifier.

Windows is unchanged: one HTML audio element remains the output there.

## Consequences

- Reliable background, lock-screen, Bluetooth, and Android Auto playback while the app process is alive.
- Android Auto needs a remembered login to work while the phone app is closed; see [ADR-013](ADR-013-car-start-without-the-app.md).
- Android Auto lists only apps installed from Google Play unless **Unknown sources** is on in its developer settings. No manifest entry changes that; Settings shows the steps on Android.
- A mix started from the car can begin up to the length of one server round trip after the press; the current song keeps playing meanwhile.
- Android Auto controls layout, colours, and button placement on its screens. A car may ignore the accent colour, headings, or grids, and may move buttons into its overflow menu.
- Spectrum frames are taken before the audio sink buffer, so visuals lead the audio by up to the sink buffer length (roughly a quarter of a second).
- Two output implementations behind one store contract: frontend unit tests cover the sync logic, while the Kotlin service needs device and DHU testing.
