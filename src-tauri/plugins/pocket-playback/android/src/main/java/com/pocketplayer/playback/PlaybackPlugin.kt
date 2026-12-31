package com.pocketplayer.playback

import android.app.Activity
import android.app.SearchManager
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONArray

@InvokeArg
class SubscribeArgs {
    lateinit var channel: Channel
    lateinit var profileId: String
}

@InvokeArg
class ConfigureArgs {
    lateinit var proxyBaseUrl: String
}

@InvokeArg
class QueueItemArg {
    lateinit var mediaId: String
    lateinit var songId: String
    lateinit var url: String
    var title: String = ""
    var artist: String? = null
    var album: String? = null
    var artworkUrl: String? = null
    var starred: Boolean = false
}

@InvokeArg
class SetQueueArgs {
    var items: Array<QueueItemArg> = arrayOf()
    var startIndex: Int = 0
    var positionMs: Long = 0
    var playWhenReady: Boolean = false
}

@InvokeArg
class SeekArgs {
    var positionMs: Long = 0
}

@InvokeArg
class SkipArgs {
    var index: Int = 0
    var playWhenReady: Boolean = true
}

@InvokeArg
class VolumeArgs {
    var volume: Float = 1f
}

@InvokeArg
class RepeatArgs {
    var mode: String = "off"
}

@InvokeArg
class SystemBarsArgs {
    var light: Boolean = false
}

@InvokeArg
class ButtonStateArgs {
    var songId: String? = null
    var favourite: Boolean = false
    var shuffle: Boolean = false
    var mix: Boolean = false
}

@InvokeArg
class ActionFailedArgs {
    lateinit var action: String
}

@InvokeArg
class SpectrumArgs {
    var enabled: Boolean = false
}

/**
 * Webview bridge to [PlaybackService]. All controller access happens on the
 * main looper; commands that arrive before the controller connects are queued.
 */
@TauriPlugin
class PlaybackPlugin(private val activity: Activity) : Plugin(activity) {
    private val main = Handler(Looper.getMainLooper())
    private var controllerFuture: ListenableFuture<MediaController>? = null
    private var controller: MediaController? = null
    private val pending = ArrayDeque<(MediaController) -> Unit>()
    private var channel: Channel? = null
    private var waker: WebViewWaker? = null
    private var pendingVoiceQuery: String? = null
    private var spectrumEnabled = false
    private val frequency = ByteArray(SpectrumTap.FFT_SIZE / 2)
    private val waveform = ByteArray(SpectrumTap.FFT_SIZE)

    private val listener = object : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) = emitState()

        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            val event = JSObject()
            event.put("type", "transition")
            event.put("index", controller?.currentMediaItemIndex ?: -1)
            event.put("mediaId", mediaItem?.mediaId)
            event.put("songId", mediaItem?.mediaMetadata?.extras?.getString(AutoLibrary.SONG_ID_EXTRA))
            event.put(
                "reason",
                when (reason) {
                    Player.MEDIA_ITEM_TRANSITION_REASON_AUTO -> "auto"
                    Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT -> "repeat"
                    Player.MEDIA_ITEM_TRANSITION_REASON_SEEK -> "seek"
                    else -> "playlistChanged"
                },
            )
            sendAwake(event)
        }

        /** Saves the position and reports the play when listening stops. */
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            if (!isPlaying) waker?.wake()
        }

        override fun onPlayerError(error: PlaybackException) {
            val event = JSObject()
            event.put("type", "error")
            event.put("code", error.errorCodeName)
            sendAwake(event)
        }
    }

    private val ticker = object : Runnable {
        override fun run() {
            val active = controller?.isPlaying == true
            // Frames for a hidden page would only pile up.
            val drawing = active && spectrumEnabled && waker?.isOnScreen() == true
            if (active) emitState()
            if (drawing) emitSpectrum()
            main.postDelayed(this, if (drawing) 33L else 500L)
        }
    }

    /** For events the webview must act on, even when the app is off screen. */
    private fun sendAwake(event: JSObject) {
        waker?.wake()
        channel?.send(event)
    }

    override fun load(webView: WebView) {
        waker = WebViewWaker(activity as? LifecycleOwner, webView)
        val token = SessionToken(activity, ComponentName(activity, PlaybackService::class.java))
        val future = MediaController.Builder(activity, token).buildAsync()
        controllerFuture = future
        future.addListener(
            {
                val connected = runCatching { future.get() }.getOrNull() ?: return@addListener
                connected.addListener(listener)
                controller = connected
                while (pending.isNotEmpty()) pending.removeFirst()(connected)
                emitState()
            },
            ContextCompat.getMainExecutor(activity),
        )
        main.post(ticker)
        main.post { styleSystemBars(light = false) }
        main.post { resetWidgetOnExit() }
        takeVoiceRequest(activity.intent)
    }

    /**
     * Tauri exits the process as the activity closes, before the service or
     * [onDestroy] can run. This observer fires first, so the widget is not left
     * showing a track that has stopped.
     */
    private fun resetWidgetOnExit() {
        (activity as? AppCompatActivity)?.lifecycle?.addObserver(
            object : DefaultLifecycleObserver {
                override fun onDestroy(owner: LifecycleOwner) = NowPlayingWidget.show(activity, null)
            },
        )
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeVoiceRequest(intent)
    }

    /** "Play … on Pocket Player" from Google Assistant or the car. */
    private fun takeVoiceRequest(intent: Intent?) {
        if (intent?.action != MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH) return
        val query = intent.getStringExtra(SearchManager.QUERY).orEmpty()
        // Consume it, so recreating the activity does not replay the request.
        intent.action = null
        main.post {
            pendingVoiceQuery = query
            playPendingVoiceRequest()
        }
    }

    /** Waits for a signed-in session and a webview that can adopt the queue. */
    private fun playPendingVoiceRequest() {
        val query = pendingVoiceQuery ?: return
        if (channel == null || PlaybackRegistry.proxyBaseUrl == null) return
        pendingVoiceQuery = null
        withController { player ->
            val request = MediaItem.RequestMetadata.Builder().setSearchQuery(query).build()
            player.setMediaItem(MediaItem.Builder().setRequestMetadata(request).build())
            player.prepare()
            player.play()
        }
    }

    override fun onDestroy(activity: AppCompatActivity) {
        main.removeCallbacks(ticker)
        waker?.release()
        PlaybackRegistry.externalQueueListener = null
        PlaybackRegistry.actionListener = null
        controller?.removeListener(listener)
        controllerFuture?.let(MediaController::releaseFuture)
        controller = null
        super.onDestroy(activity)
    }

    @Command
    fun subscribe(invoke: Invoke) {
        val args = invoke.parseArgs(SubscribeArgs::class.java)
        main.post {
            // Before listening, so a queue is only ever handed over once.
            val queue = PlaybackRegistry.carQueue?.invoke(args.profileId)
            channel = args.channel
            listenToCar()
            invoke.resolve(JSObject().apply { queue?.let { put("carQueue", it) } })
            emitState()
            playPendingVoiceRequest()
        }
    }

    /** From here on the webview, not [CarSession], answers the car. */
    private fun listenToCar() {
        PlaybackRegistry.externalQueueListener = { songsJson, startIndex ->
            main.post {
                val event = JSObject()
                event.put("type", "externalQueue")
                event.put("songs", JSONArray(songsJson))
                event.put("index", startIndex)
                sendAwake(event)
            }
        }
        PlaybackRegistry.actionListener = { action ->
            main.post {
                val event = JSObject()
                event.put("type", "action")
                event.put("action", action)
                sendAwake(event)
            }
        }
    }

    @Command
    fun configure(invoke: Invoke) {
        val args = invoke.parseArgs(ConfigureArgs::class.java)
        val parsed = Uri.parse(args.proxyBaseUrl)
        if (parsed.scheme != "http" || parsed.host != "127.0.0.1") {
            invoke.reject("The playback proxy must be the local loopback proxy.")
            return
        }
        PlaybackRegistry.proxyBaseUrl = args.proxyBaseUrl.trimEnd('/')
        PlaybackRegistry.favourites.clear()
        ArtworkProvider.clear(activity)
        PlaybackRegistry.libraryReadyListener?.invoke()
        invoke.resolve()
    }

    @Command
    fun setQueue(invoke: Invoke) {
        val args = invoke.parseArgs(SetQueueArgs::class.java)
        val base = PlaybackRegistry.proxyBaseUrl
        if (base == null || args.items.any { !it.url.startsWith("$base/stream/") }) {
            invoke.reject("Queue items must stream through the local proxy.")
            return
        }
        val items = args.items.map { it.toMediaItem() }
        withController { player ->
            if (items.isEmpty()) {
                player.clearMediaItems()
                player.stop()
                return@withController
            }
            val start = args.startIndex.coerceIn(0, items.lastIndex)
            if (PlaybackRegistry.replaceAroundCurrent?.invoke(items, start, args.positionMs) != true) {
                player.setMediaItems(items, start, args.positionMs.coerceAtLeast(0))
                player.prepare()
            }
            player.playWhenReady = args.playWhenReady
        }
        invoke.resolve()
    }

    /** Reports what the Now Playing buttons should show. */
    @Command
    fun setButtonState(invoke: Invoke) {
        val args = invoke.parseArgs(ButtonStateArgs::class.java)
        main.post {
            args.songId?.let { PlaybackRegistry.favourites[it] = args.favourite }
            PlaybackRegistry.buttons = NowPlayingButtons.State(args.shuffle, args.mix)
            PlaybackRegistry.buttonsChangedListener?.invoke()
        }
        invoke.resolve()
    }

    /** Tells the car that a button press could not be completed. */
    @Command
    fun actionFailed(invoke: Invoke) {
        val args = invoke.parseArgs(ActionFailedArgs::class.java)
        main.post { PlaybackRegistry.actionFailedListener?.invoke(NowPlayingButtons.fullName(args.action)) }
        invoke.resolve()
    }

    @Command
    fun play(invoke: Invoke) {
        withController { player ->
            if (player.playbackState == Player.STATE_IDLE) player.prepare()
            if (player.playbackState == Player.STATE_ENDED) player.seekTo(0)
            player.play()
        }
        invoke.resolve()
    }

    @Command
    fun pause(invoke: Invoke) {
        withController { it.pause() }
        invoke.resolve()
    }

    @Command
    fun seekTo(invoke: Invoke) {
        val args = invoke.parseArgs(SeekArgs::class.java)
        withController { it.seekTo(args.positionMs.coerceAtLeast(0)) }
        invoke.resolve()
    }

    @Command
    fun skipTo(invoke: Invoke) {
        val args = invoke.parseArgs(SkipArgs::class.java)
        withController { player ->
            if (args.index in 0 until player.mediaItemCount) {
                player.seekTo(args.index, 0)
                player.playWhenReady = args.playWhenReady
            }
        }
        invoke.resolve()
    }

    @Command
    fun setVolume(invoke: Invoke) {
        val args = invoke.parseArgs(VolumeArgs::class.java)
        withController { it.volume = args.volume.coerceIn(0f, 1f) }
        invoke.resolve()
    }

    /**
     * The bars follow the app's own theme, which can differ from the system's:
     * the generated activity would otherwise draw black icons on a dark app.
     */
    @Command
    fun setSystemBars(invoke: Invoke) {
        val args = invoke.parseArgs(SystemBarsArgs::class.java)
        main.post { styleSystemBars(args.light) }
        invoke.resolve()
    }

    @Suppress("DEPRECATION")
    private fun styleSystemBars(light: Boolean) {
        // Older versions cannot draw dark navigation icons; keep their scrim.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val window = activity.window
        window.navigationBarColor = android.graphics.Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = light
            isAppearanceLightNavigationBars = light
        }
    }

    @Command
    fun setRepeatMode(invoke: Invoke) {
        val args = invoke.parseArgs(RepeatArgs::class.java)
        val mode = when (args.mode) {
            "queue" -> Player.REPEAT_MODE_ALL
            "one" -> Player.REPEAT_MODE_ONE
            else -> Player.REPEAT_MODE_OFF
        }
        withController { it.repeatMode = mode }
        invoke.resolve()
    }

    @Command
    fun setSpectrumEnabled(invoke: Invoke) {
        val args = invoke.parseArgs(SpectrumArgs::class.java)
        main.post { spectrumEnabled = args.enabled }
        invoke.resolve()
    }

    @Command
    fun stop(invoke: Invoke) {
        withController { player ->
            player.stop()
            player.clearMediaItems()
        }
        invoke.resolve()
    }

    private fun withController(action: (MediaController) -> Unit) {
        main.post {
            val connected = controller
            if (connected == null) pending.addLast(action) else action(connected)
        }
    }

    private fun emitState() {
        val player = controller ?: return
        val target = channel ?: return
        val event = JSObject()
        event.put("type", "state")
        event.put("index", if (player.mediaItemCount == 0) -1 else player.currentMediaItemIndex)
        event.put("itemCount", player.mediaItemCount)
        event.put("mediaId", player.currentMediaItem?.mediaId)
        event.put("songId", player.currentMediaItem?.mediaMetadata?.extras?.getString(AutoLibrary.SONG_ID_EXTRA))
        event.put("isPlaying", player.isPlaying)
        event.put("playWhenReady", player.playWhenReady)
        event.put(
            "playbackState",
            when (player.playbackState) {
                Player.STATE_BUFFERING -> "buffering"
                Player.STATE_READY -> "ready"
                Player.STATE_ENDED -> "ended"
                else -> "idle"
            },
        )
        event.put("positionMs", player.currentPosition.coerceAtLeast(0))
        event.put("durationMs", if (player.duration == C.TIME_UNSET) -1 else player.duration)
        target.send(event)
    }

    private fun emitSpectrum() {
        val target = channel ?: return
        SpectrumTap.snapshot(frequency, waveform)
        val event = JSObject()
        event.put("type", "spectrum")
        event.put("frequency", Base64.encodeToString(frequency, Base64.NO_WRAP))
        event.put("waveform", Base64.encodeToString(waveform, Base64.NO_WRAP))
        target.send(event)
    }

    /** Media surfaces get a `content://` URI, not the proxy's address and token. */
    private fun artworkUri(url: String): Uri? {
        val base = PlaybackRegistry.proxyBaseUrl ?: return null
        if (!url.startsWith("$base/cover/")) return null
        val coverId = Uri.parse(url).lastPathSegment ?: return null
        return ArtworkProvider.uri(activity, coverId, ArtworkProvider.PLAYER_SIZE)
    }

    private fun QueueItemArg.toMediaItem(): MediaItem {
        val uri = Uri.parse(url)
        val extras = Bundle().apply {
            putString(AutoLibrary.SONG_ID_EXTRA, songId)
            putBoolean(AutoLibrary.STARRED_EXTRA, starred)
        }
        return MediaItem.Builder()
            .setMediaId(mediaId)
            .setUri(uri)
            .setRequestMetadata(MediaItem.RequestMetadata.Builder().setMediaUri(uri).build())
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(title)
                    .setArtist(artist)
                    .setAlbumTitle(album)
                    .setArtworkUri(artworkUrl?.let(::artworkUri))
                    .setIsBrowsable(false)
                    .setIsPlayable(true)
                    .setExtras(extras)
                    .build(),
            )
            .build()
    }
}
