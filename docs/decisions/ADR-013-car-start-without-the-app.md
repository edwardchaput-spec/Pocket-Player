# ADR-013: Android Auto starts without the phone app

## Status

Accepted (December 2026). Extends ADR-011 (native playback) and ADR-012 (remembered passwords). Tested on an emulator with a media browser in a separate process. The first car trip showed an empty library until the app was opened, which led to the recovery described below; that part is not yet tested in a car.

## Context

Everything behind the car library (the login, the Navidrome client, the loopback proxy, and the queue owner) started with the app's activity. When Android had closed Pocket Player and the phone was then connected to a car, the car could only show "Open Pocket Player on your phone". Android does not let a service open an activity from the background, and Tauri cannot run without one.

## Decision

- **Shared core:** `SessionCore` (`src-tauri/src/session_core.rs`) holds the client, profile, database, library index, play reports, and proxy. It is created once per process by whichever side starts first, and the other side joins it. There is therefore only ever one proxy, and stream URLs stay valid when the app opens mid-song.
- **Sign-in:** the service signs in only when the car first asks for something, and only with a login the user chose to remember. Kotlin's `CarCore` asks Rust which account that is, reads the password from the Keystore store of ADR-012, and passes it to Rust over JNI. The password is never logged, put on the proxy, or given to the webview. A car sign-in never replaces an account that is already active.
- **Recovery:** a car asks for each list once, often while the phone moves from Wi-Fi to mobile data. `LibraryRecovery` answers within 8 seconds, with a "Connecting" row if need be. It then retries for about 20 minutes, and again whenever a network appears, and tells the car to reload. Only AndroidX media browsers receive that signal.
- **Car log:** `CarLog` keeps the last 200 events in `no_backup/car-log.txt`, private to the app. It holds times, list kinds, and app package names, never accounts, addresses, titles, or IDs.
- **Requests:** favourites, song mixes, and play reports go to Rust by in-process JNI calls (`car.rs`, `car_jni.rs`). The loopback proxy stays read-only.
- **Stand-in owner:** while no webview is attached, Kotlin's `CarSession` answers the Now Playing buttons, reports plays by the same rules as `ScrobbleController`, and remembers the queue. It is idle whenever the webview is attached, so there is still one queue owner at any moment.
- **Handover:** the webview's `subscribe` call returns the car's queue, position, shuffle order, repeat mode, and current play report. The store adopts them in place of the saved queue without touching the player, so the music does not stop and the play is not reported twice. If the app signed in to a different account, the car's queue is stopped and discarded instead.

## Alternatives considered

- **Opening the activity from the service:** blocked by Android 10 and later.
- **A write endpoint on the proxy:** rejected; the proxy has no need to change anything on the server.
- **A second Navidrome client in Kotlin:** rejected by ADR-002.

## Consequences

- The car library, covers, voice requests, playback, and buttons work with the phone app closed.
- Without a remembered login, the car still asks the user to open the app.
- A queue chosen in the car is saved for the next launch only if the app is opened while that process is still running.
- The rules for buttons and play reports now exist in both Kotlin and TypeScript. Change them together.
