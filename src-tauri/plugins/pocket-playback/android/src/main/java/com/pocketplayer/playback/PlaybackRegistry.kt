package com.pocketplayer.playback

import androidx.media3.common.MediaItem
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

/**
 * In-process hand-off between the Tauri plugin (webview side) and the Media3
 * service. Both live in the app process; nothing here is persisted.
 *
 * The proxy base URL contains the per-process loopback token, so it is held in
 * memory only and never logged.
 */
object PlaybackRegistry {
    @Volatile
    var proxyBaseUrl: String? = null

    /** Lets a car that connected before sign-in reload its empty library. */
    @Volatile
    var libraryReadyListener: (() -> Unit)? = null

    /** Runs a home screen widget button; null while the service is not running. */
    @Volatile
    var widgetTransport: ((action: String) -> Unit)? = null

    /** Set by the service; see `PlaybackService.replaceAroundCurrent`. Main thread only. */
    @Volatile
    var replaceAroundCurrent: ((items: List<MediaItem>, start: Int, positionMs: Long) -> Boolean)? = null

    /** Forwards a Now Playing button (see [NowPlayingButtons]) to the webview. */
    @Volatile
    var actionListener: ((action: String) -> Unit)? = null

    /** Set by the service; call both on the main thread. */
    @Volatile
    var buttonsChangedListener: (() -> Unit)? = null

    @Volatile
    var actionFailedListener: ((action: String) -> Unit)? = null

    @Volatile
    internal var buttons = NowPlayingButtons.State()

    /** Favourites changed since a queue was built, by song ID. */
    val favourites = ConcurrentHashMap<String, Boolean>()

    /** Set by the service; see [CarSession.handOver]. Main thread only. */
    @Volatile
    var carQueue: ((account: String) -> JSONObject?)? = null

    /**
     * Raised when Android Auto (or another external controller) replaces the
     * queue. Null until the webview listens; [CarSession] keeps the queue then.
     */
    @Volatile
    var externalQueueListener: ((songsJson: String, startIndex: Int) -> Unit)? = null
}
