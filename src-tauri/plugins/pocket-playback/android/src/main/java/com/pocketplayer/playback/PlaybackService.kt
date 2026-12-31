@file:androidx.annotation.OptIn(markerClass = [UnstableApi::class])

package com.pocketplayer.playback

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.core.content.ContextCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionError
import androidx.media3.session.SessionResult
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlin.math.abs

/**
 * The single Android playback output (ADR-011): one ExoPlayer, the media
 * notification, audio focus, the media session for lock screen and Bluetooth,
 * and the Android Auto browse tree. The webview stays the queue authority and
 * drives this service through [PlaybackPlugin]; while the phone app is closed,
 * [CarSession] stands in for it.
 */
class PlaybackService : MediaLibraryService() {
    private var session: MediaLibrarySession? = null
    private var widget: NowPlayingWidgetUpdater? = null
    private var buttons: NowPlayingButtons? = null
    private var car: CarSession? = null
    private lateinit var recovery: LibraryRecovery
    private val io = MoreExecutors.listeningDecorator(Executors.newFixedThreadPool(3))
    private val searchResults = ConcurrentHashMap<String, List<MediaItem>>()

    override fun onCreate() {
        super.onCreate()
        val renderers = object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(
                context: Context,
                enableFloatOutput: Boolean,
                enableAudioTrackPlaybackParams: Boolean,
            ): AudioSink = DefaultAudioSink.Builder(context)
                .setAudioProcessors(arrayOf(SpectrumTap))
                .build()
        }
        val player = ExoPlayer.Builder(this, renderers)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build(),
                /* handleAudioFocus = */ true,
            )
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()
        setMediaNotificationProvider(
            DefaultMediaNotificationProvider.Builder(this).build()
                .apply { setSmallIcon(R.drawable.pocket_notification) },
        )
        session = MediaLibrarySession.Builder(this, player, LibraryCallback())
            .apply { NowPlayingWidget.openApp(this@PlaybackService)?.let(::setSessionActivity) }
            .build()
            .also {
                widget = NowPlayingWidgetUpdater(this, it).apply { start() }
                buttons = NowPlayingButtons(this, it).apply { start() }
            }
        PlaybackRegistry.replaceAroundCurrent = { items, start, positionMs ->
            replaceAroundCurrent(player, items, start, positionMs)
        }
        car = CarSession(this, player) { items, start, positionMs ->
            replaceAroundCurrent(player, items, start, positionMs)
        }.apply { start() }
        PlaybackRegistry.carQueue = { account -> car?.handOver(account) }
        recovery = LibraryRecovery(this) { node ->
            mainExecutor().execute { session?.notifyChildrenChanged(node, Int.MAX_VALUE, null) }
        }.apply { start() }
        PlaybackRegistry.libraryReadyListener = {
            CarLog.add(this, "app signed in")
            recovery.retryNow()
            mainExecutor().execute {
                session?.notifyChildrenChanged(AutoLibrary.ROOT, Int.MAX_VALUE, null)
                session?.notifyChildrenChanged(AutoLibrary.HOME, Int.MAX_VALUE, null)
            }
        }
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? = session

    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = session?.player
        if (player == null || !player.playWhenReady || player.mediaItemCount == 0) stopSelf()
    }

    override fun onDestroy() {
        PlaybackRegistry.libraryReadyListener = null
        recovery.release()
        PlaybackRegistry.replaceAroundCurrent = null
        PlaybackRegistry.carQueue = null
        car?.release()
        car = null
        buttons?.release()
        buttons = null
        widget?.release()
        widget = null
        session?.run {
            player.release()
            release()
        }
        session = null
        io.shutdownNow()
        super.onDestroy()
    }

    /**
     * Shuffling, reordering, or starting a mix keeps the playing track, so swap
     * only the items around it: resetting the playlist would re-buffer audibly.
     *
     * This edits the player itself. A `MediaController` predicts the result of
     * each step, and with repeat-one it predicts a jump to another track.
     */
    private fun replaceAroundCurrent(
        player: Player,
        items: List<MediaItem>,
        start: Int,
        positionMs: Long,
    ): Boolean {
        val current = player.currentMediaItem ?: return false
        if (player.playbackState != Player.STATE_READY && player.playbackState != Player.STATE_BUFFERING) return false
        val next = items[start]
        if (current.mediaId != next.mediaId) {
            // A queue chosen in the car has different IDs for the same track. The
            // player can swap those in place only while the URI stays the same.
            val sameStream = current.localConfiguration?.uri == next.localConfiguration?.uri
            if (!sameStream || abs(player.currentPosition - positionMs) > SAME_POSITION_MS) return false
            player.replaceMediaItem(player.currentMediaItemIndex, next)
        }
        val index = player.currentMediaItemIndex
        player.removeMediaItems(index + 1, player.mediaItemCount)
        player.removeMediaItems(0, index)
        player.addMediaItems(0, items.subList(0, start))
        player.addMediaItems(items.subList(start + 1, items.size))
        return true
    }

    private fun mainExecutor() = ContextCompat.getMainExecutor(this)

    private inner class LibraryCallback : MediaLibrarySession.Callback {
        /** Only this app, system media surfaces, and Android Auto may connect. */
        override fun onConnect(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
        ): MediaSession.ConnectionResult {
            val allowed = controller.packageName == packageName ||
                session.isMediaNotificationController(controller) ||
                session.isAutoCompanionController(controller) ||
                session.isAutomotiveController(controller) ||
                controller.isTrusted
            return if (allowed) {
                MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                    .setAvailableSessionCommands(NowPlayingButtons.COMMANDS)
                    .build()
            } else {
                MediaSession.ConnectionResult.reject()
            }
        }

        override fun onCustomCommand(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            customCommand: SessionCommand,
            args: Bundle,
        ): ListenableFuture<SessionResult> = Futures.immediateFuture(
            SessionResult(
                if (NowPlayingButtons.press(customCommand, car)) {
                    SessionResult.RESULT_SUCCESS
                } else {
                    SessionError.ERROR_NOT_SUPPORTED
                },
            ),
        )

        override fun onGetLibraryRoot(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            params: LibraryParams?,
        ): ListenableFuture<LibraryResult<MediaItem>> {
            CarLog.add(this@PlaybackService, "library opened by ${browser.packageName}")
            return Futures.immediateFuture(
                LibraryResult.ofItem(
                    AutoLibrary.rootItem(),
                    LibraryParams.Builder().setExtras(AutoLibrary.rootHints()).build(),
                ),
            )
        }

        override fun onGetChildren(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            parentId: String,
            page: Int,
            pageSize: Int,
            params: LibraryParams?,
        ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> = io.submit<LibraryResult<ImmutableList<MediaItem>>> {
            LibraryResult.ofItemList(paged(recovery.children(parentId), page, pageSize), params)
        }

        override fun onGetItem(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            mediaId: String,
        ): ListenableFuture<LibraryResult<MediaItem>> =
            Futures.immediateFuture(LibraryResult.ofError(SessionError.ERROR_NOT_SUPPORTED))

        /** The default looks the parent up with [onGetItem] and refuses the subscription. */
        override fun onSubscribe(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            parentId: String,
            params: LibraryParams?,
        ): ListenableFuture<LibraryResult<Void>> {
            // Only these controllers hear about a list that recovered later.
            CarLog.add(this@PlaybackService, "${parentId.substringBefore(':')} followed by ${browser.packageName}")
            return Futures.immediateFuture(LibraryResult.ofVoid())
        }

        override fun onSearch(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            query: String,
            params: LibraryParams?,
        ): ListenableFuture<LibraryResult<Void>> = io.submit<LibraryResult<Void>> {
            val results = AutoLibrary.search(this@PlaybackService, query)
            searchResults[query] = results
            session.notifySearchResultChanged(browser, query, results.size, params)
            LibraryResult.ofVoid()
        }

        override fun onGetSearchResult(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            query: String,
            page: Int,
            pageSize: Int,
            params: LibraryParams?,
        ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> = io.submit<LibraryResult<ImmutableList<MediaItem>>> {
            val results = searchResults[query] ?: AutoLibrary.search(this@PlaybackService, query)
            LibraryResult.ofItemList(paged(results, page, pageSize), params)
        }

        override fun onSetMediaItems(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            mediaItems: MutableList<MediaItem>,
            startIndex: Int,
            startPositionMs: Long,
        ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
            val single = mediaItems.singleOrNull()
            if (single != null && single.localConfiguration == null && single.requestMetadata.mediaUri == null) {
                val spoken = single.requestMetadata.searchQuery
                if (spoken != null) {
                    return io.submit<MediaSession.MediaItemsWithStartPosition> {
                        val tracks = AutoLibrary.resolveVoice(this@PlaybackService, spoken)
                            ?: throw IllegalArgumentException("Nothing matched the request")
                        chosen(tracks, 0)
                    }
                }
                // A browse selection from Android Auto: queue its whole list.
                return io.submit<MediaSession.MediaItemsWithStartPosition> {
                    val (tracks, index) = AutoLibrary.resolvePlay(this@PlaybackService, single.mediaId)
                        ?: throw IllegalArgumentException("Unknown media item")
                    chosen(tracks, index)
                }
            }
            return Futures.immediateFuture(
                MediaSession.MediaItemsWithStartPosition(withUris(mediaItems), startIndex, startPositionMs),
            )
        }

        override fun onAddMediaItems(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            mediaItems: MutableList<MediaItem>,
        ): ListenableFuture<MutableList<MediaItem>> =
            Futures.immediateFuture(withUris(mediaItems).toMutableList())
    }

    /** Tells the webview, or [CarSession] while the phone app is closed, about a new queue. */
    private fun chosen(tracks: AutoLibrary.Tracks, index: Int): MediaSession.MediaItemsWithStartPosition {
        PlaybackRegistry.externalQueueListener?.let { webview ->
            webview(tracks.songsJson, index)
            return MediaSession.MediaItemsWithStartPosition(tracks.items, index, 0)
        }
        val (items, start) = car?.adopt(tracks, index) ?: (tracks.items to index)
        return MediaSession.MediaItemsWithStartPosition(items, start, 0)
    }

    /** Controllers send request metadata only; restore the playable loopback URI. */
    private fun withUris(items: List<MediaItem>): List<MediaItem> = items.mapNotNull { item ->
        when {
            item.localConfiguration != null -> item
            item.requestMetadata.mediaUri != null ->
                item.buildUpon().setUri(item.requestMetadata.mediaUri).build()
            else -> null
        }
    }

    private fun paged(items: List<MediaItem>, page: Int, pageSize: Int): ImmutableList<MediaItem> {
        if (pageSize <= 0 || pageSize == Int.MAX_VALUE) return ImmutableList.copyOf(items)
        val from = (page.toLong() * pageSize).coerceAtMost(items.size.toLong()).toInt()
        val to = (from + pageSize).coerceAtMost(items.size)
        return ImmutableList.copyOf(items.subList(from, to))
    }

    private companion object {
        /** How far the webview's clock may trail the player for the same moment. */
        const val SAME_POSITION_MS = 3_000L
    }
}
