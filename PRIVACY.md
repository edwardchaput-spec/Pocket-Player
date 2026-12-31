# Pocket Player privacy policy

**Draft. Last updated 29 December 2026.**

Pocket Player is an unofficial music player for a Navidrome server that you run or have been given access to. Its developer, Edward Chaput de Saintonge, runs no servers for it and receives no data from it. The app has no advertising, analytics, tracking, or crash reporting.

## What the app sends, and where

The app connects only to the Navidrome server address you enter. It sends that server:

- your username and a login token derived from your password, to sign you in;
- requests for your library, artwork, lyrics, and music, including your searches;
- what you play, your play queue, and changes you make to favourites, ratings, and playlists.

Whoever runs that server controls what it stores. Navidrome can forward plays to services such as Last.fm if it has been set up to do so.

Use an `https://` address to encrypt this traffic. The app warns you before it uses an unencrypted `http://` address on a private network.

## What stays on your device

- Your server address, username, preferences, and play queue.
- A copy of your library's track details and artwork, to make the app faster.
- Your playback history, used for statistics and mixes.
- Your password, only if you choose to remember it. It is encrypted with a key held in the Android Keystore, or stored in Windows Credential Manager.

Android may include app data in your Google account backup if you have backups turned on. A remembered password cannot be read from that backup, because its key never leaves your phone.

## Android Auto, media controls, and Google Assistant

To show what is playing, the app gives track titles, artists, and artwork to Android's media controls and, when connected, to Android Auto. If you ask Google Assistant to play something, Google processes your voice and passes the app the words of the request. Google's own privacy policy covers those services.

## Deleting your data

- **Settings → Clear local data** removes the stored library details and playback history.
- **Logging out** removes the remembered password and the queue.
- **Uninstalling** the Android app removes everything it stored on the phone.

Data on your Navidrome server is managed there.

## Children

The app is not directed at children.

## Changes and contact

Changes to this policy are published on this page with a new date. For questions, open an issue at <https://github.com/edwardchaput-spec/Pocket-Player/issues>. Issues are public, so do not include personal details.
