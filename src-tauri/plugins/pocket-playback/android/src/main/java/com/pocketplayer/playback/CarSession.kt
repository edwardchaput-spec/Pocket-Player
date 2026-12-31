@file:androidx.annotation.OptIn(markerClass = [UnstableApi::class])

package com.pocketplayer.playback

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Stands in for the webview while the car plays without the phone app: the Now
 * Playing buttons, play reports, and the queue the app takes over when it opens
 * (ADR-013). It is idle whenever the webview is attached. Main thread only,
 * except [adopt].
 */
internal class CarSession(
    private val context: Context,
    private val player: Player,
    private val replaceAroundCurrent: (List<MediaItem>, Int, Long) -> Boolean,
) : Player.Listener {
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()

    /** Songs by media ID; empty when the queue is not ours. */
    private var songs: Map<String, JSONObject> = emptyMap()

    /** Media IDs before shuffling; null while shuffle is off. */
    private var ordered: List<String>? = null
    private var mixIds: Set<String> = emptySet()
    private var mixPending = false
    private var mixCount = 0
    private var play: Play? = null

    private class Play(val songId: String, val durationMs: Long) {
        val session: String = UUID.randomUUID().toString()
        var listenedMs = 0L

        /** Where the track was left; the player has moved on when a skip is reported. */
        var leftAtMs: Long? = null
        var since: Long? = null
        var announced = false
        var completed = false
        var completing = false
        var failures = 0
    }

    private val ticker = object : Runnable {
        override fun run() {
            sample()
            if (player.isPlaying) main.postDelayed(this, SAMPLE_MS)
        }
    }

    fun start() = player.addListener(this)

    fun release() {
        player.removeListener(this)
        main.removeCallbacks(ticker)
        finish()
        // Let the last report leave.
        io.shutdown()
    }

    /** Takes a list chosen in the car. Any thread; returns what to play. */
    fun adopt(tracks: AutoLibrary.Tracks, index: Int): Pair<List<MediaItem>, Int> {
        val array = JSONArray(tracks.songsJson)
        val chosen = tracks.items.mapIndexed { i, item -> item.mediaId to array.getJSONObject(i) }.toMap()
        val shuffle = PlaybackRegistry.buttons.shuffle
        main.post {
            val webview = PlaybackRegistry.externalQueueListener
            if (webview != null) {
                // The app opened while the list was loading.
                webview(tracks.songsJson, index)
                return@post
            }
            songs = chosen
            ordered = if (shuffle) tracks.items.map { it.mediaId } else null
            mixIds = emptySet()
            showButtons()
        }
        if (!shuffle) return tracks.items to index
        val picked = tracks.items[index]
        return (listOf(picked) + (tracks.items - picked).shuffled()) to 0
    }

    /** A Now Playing button; false when there is nothing to act on. */
    fun press(action: String): Boolean {
        val current = player.currentMediaItem ?: return false
        val song = songs[current.mediaId] ?: return false
        when (action) {
            "shuffle" -> toggleShuffle()
            "repeat" -> player.repeatMode = when (player.repeatMode) {
                Player.REPEAT_MODE_OFF -> Player.REPEAT_MODE_ALL
                Player.REPEAT_MODE_ALL -> Player.REPEAT_MODE_ONE
                else -> Player.REPEAT_MODE_OFF
            }
            "favourite" -> toggleFavourite(song)
            "mix" -> startMix(song.getString("id"))
            else -> return false
        }
        return true
    }

    /**
     * Gives the queue to the webview, which owns it from now on. Null when the
     * car was not playing, or was playing from another account.
     */
    fun handOver(account: String): JSONObject? {
        if (songs.isEmpty()) return null
        sample()
        val items = items()
        val queued = items.map { songs[it.mediaId] }
        val result = when {
            items.isEmpty() || queued.any { it == null } -> null
            CarCore.account != account -> {
                player.stop()
                player.clearMediaItems()
                null
            }
            else -> JSONObject().apply {
                val positions = items.withIndex().associate { (index, item) -> item.mediaId to index }
                put("songs", JSONArray(queued))
                put("index", player.currentMediaItemIndex)
                put("positionMs", player.currentPosition.coerceAtLeast(0))
                put("playing", player.playWhenReady)
                put(
                    "repeatMode",
                    when (player.repeatMode) {
                        Player.REPEAT_MODE_ALL -> "queue"
                        Player.REPEAT_MODE_ONE -> "one"
                        else -> "off"
                    },
                )
                put("unshuffled", ordered?.let { ids -> JSONArray(ids.mapNotNull(positions::get)) } ?: JSONObject.NULL)
                put("mix", PlaybackRegistry.buttons.mix)
                play?.let {
                    put("playbackSessionId", it.session)
                    put("listenedMs", it.listenedMs)
                    put("completed", it.completed || it.completing)
                }
            }
        }
        songs = emptyMap()
        ordered = null
        mixIds = emptySet()
        play = null
        return result
    }

    private fun items() = (0 until player.mediaItemCount).map(player::getMediaItemAt)

    private fun toggleShuffle() {
        val items = items()
        val boundary = player.currentMediaItemIndex + 1
        val played = items.take(boundary)
        val before = ordered
        val upcoming = if (before == null) {
            ordered = items.map { it.mediaId }
            items.drop(boundary).shuffled()
        } else {
            ordered = null
            val place = before.withIndex().associate { (index, id) -> id to index }
            items.drop(boundary).sortedBy { place[it.mediaId] ?: Int.MAX_VALUE }
        }
        replaceQueue(played + upcoming, played.lastIndex)
        showButtons()
    }

    private fun toggleFavourite(song: JSONObject) {
        val songId = song.getString("id")
        val favourite = PlaybackRegistry.favourites[songId] ?: !song.isNull("starred")
        markFavourite(songId, !favourite)
        request("favourite", mapOf("songId" to songId, "favourite" to !favourite)) { result ->
            if (result != null) return@request
            markFavourite(songId, favourite)
            showFailure("favourite")
        }
    }

    private fun markFavourite(songId: String, favourite: Boolean) {
        PlaybackRegistry.favourites[songId] = favourite
        val starred: Any = if (favourite) timestamp() else JSONObject.NULL
        songs.values.filter { it.getString("id") == songId }.forEach { it.put("starred", starred) }
        PlaybackRegistry.buttonsChangedListener?.invoke()
    }

    /** Replaces what comes next with songs like this one, without a gap. */
    private fun startMix(songId: String) {
        if (mixPending) return
        mixPending = true
        request("mix", mapOf("songId" to songId)) { result ->
            mixPending = false
            // The app opened, or the car moved to another list, meanwhile.
            if (songs.isEmpty()) return@request
            val array = result?.let(::JSONArray) ?: JSONArray()
            val mix = (0 until array.length()).map(array::getJSONObject).filter { it.getString("id") != songId }
            if (mix.isEmpty()) return@request showFailure("mix")
            mixCount += 1
            val added = mix.mapIndexed { index, song ->
                AutoLibrary.toMediaItem(context, song, "mix-$mixCount-$index")
            }
            val played = items().take(player.currentMediaItemIndex + 1)
            songs = songs + added.map { it.mediaId }.zip(mix)
            ordered = null
            mixIds = (added.map { it.mediaId } + listOfNotNull(played.lastOrNull()?.mediaId)).toSet()
            replaceQueue(played + added, played.lastIndex)
            // Repeating one song would never reach the mix.
            if (player.repeatMode == Player.REPEAT_MODE_ONE) player.repeatMode = Player.REPEAT_MODE_OFF
            showButtons()
        }
    }

    private fun replaceQueue(items: List<MediaItem>, index: Int) {
        val position = player.currentPosition
        if (replaceAroundCurrent(items, index, position)) return
        player.setMediaItems(items, index, position)
        player.prepare()
    }

    private fun showButtons() {
        PlaybackRegistry.buttons = NowPlayingButtons.State(
            shuffle = ordered != null,
            mix = player.currentMediaItem?.mediaId in mixIds,
        )
        PlaybackRegistry.buttonsChangedListener?.invoke()
    }

    private fun showFailure(action: String) {
        PlaybackRegistry.actionFailedListener?.invoke(NowPlayingButtons.fullName(action))
    }

    private fun request(action: String, fields: Map<String, Any>, done: (String?) -> Unit) {
        io.execute {
            val result = CarCore.request(context, action, fields)
            main.post { done(result) }
        }
    }

    // Play reports, with the same rules as the webview's ScrobbleController.

    override fun onPositionDiscontinuity(
        oldPosition: Player.PositionInfo,
        newPosition: Player.PositionInfo,
        reason: Int,
    ) {
        if (oldPosition.mediaItemIndex != newPosition.mediaItemIndex || reason == Player.DISCONTINUITY_REASON_REMOVE) {
            play?.leftAtMs = oldPosition.positionMs
        }
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        finish()
        val song = songs[mediaItem?.mediaId] ?: return
        play = Play(song.getString("id"), (song.optDouble("duration", 0.0) * 1000).toLong())
        showButtons()
        if (player.isPlaying) listen()
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        if (isPlaying) {
            listen()
        } else {
            sample()
            play?.since = null
        }
    }

    override fun onPlayerError(error: PlaybackException) {
        play?.let { report(it, "error") }
    }

    private fun listen() {
        val current = play ?: return
        if (current.since == null) current.since = SystemClock.elapsedRealtime()
        if (!current.announced) {
            current.announced = true
            report(current, "now_playing")
        }
        main.removeCallbacks(ticker)
        main.postDelayed(ticker, SAMPLE_MS)
    }

    private fun sample() {
        val current = play ?: return
        val since = current.since ?: return
        val now = SystemClock.elapsedRealtime()
        current.listenedMs += now - since
        current.since = now
        if (current.completed || current.completing || current.failures >= MAX_FAILURES) return
        if (current.durationMs < MIN_DURATION_MS) return
        if (current.listenedMs < minOf(current.durationMs / 2, MAX_THRESHOLD_MS)) return
        current.completing = true
        report(current, "completed") { accepted ->
            current.completing = false
            if (accepted) current.completed = true else current.failures += 1
        }
    }

    private fun finish() {
        sample()
        val current = play ?: return
        play = null
        if (current.listenedMs >= MIN_SKIP_MS && !current.completed && !current.completing) {
            report(current, "skipped")
        }
    }

    private fun report(play: Play, type: String, done: (Boolean) -> Unit = {}) {
        val fields = mapOf(
            "playbackSessionId" to play.session,
            "songId" to play.songId,
            "eventType" to type,
            "position" to (play.leftAtMs ?: player.currentPosition).coerceAtLeast(0) / 1000.0,
            "listenedMs" to play.listenedMs,
        )
        request("report", fields) { done(it != null) }
    }

    private fun timestamp(): String =
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            Instant.now().toString()
        } else {
            "1970-01-01T00:00:00Z"
        }

    private companion object {
        const val SAMPLE_MS = 5_000L
        const val MIN_DURATION_MS = 30_000L
        const val MAX_THRESHOLD_MS = 240_000L
        const val MIN_SKIP_MS = 5_000L
        const val MAX_FAILURES = 3
    }
}
