@file:androidx.annotation.OptIn(markerClass = [UnstableApi::class])

package com.pocketplayer.playback

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.os.Bundle
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaConstants
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Android Auto browse tree backed by the Rust loopback proxy's read-only
 * `auto/children` and `auto/tracks` endpoints. Navidrome IDs are opaque; they only travel inside node
 * strings (`kind:id`) and are percent-encoded on the wire.
 *
 * Media IDs:
 * - browsable nodes use the node string itself, e.g. `album:<id>`;
 * - playable rows use `play:<encoded node>:<index>` so selecting a track queues
 *   the whole album, playlist, or result list from that position, or
 *   `play:<encoded node>:shuffle` to queue it in random order.
 */
object AutoLibrary {
    const val ROOT = "root"
    private const val PLAY_PREFIX = "play:"
    private const val SHUFFLE = "shuffle"
    private const val CONNECT = "connect"
    private const val WAITING = "waiting"
    const val HOME = "home"
    const val TIMEOUT_MS = 20_000
    const val SONG_ID_EXTRA = "pocketplayer.songId"
    const val STARRED_EXTRA = "pocketplayer.starred"

    class Tracks(val items: List<MediaItem>, val songsJson: String)

    fun rootItem(): MediaItem = browsable(ROOT, "Pocket Player", null, null, Bundle())

    /** Screen-wide layout defaults; each row also carries its own. */
    fun rootHints() = Bundle().apply {
        putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_BROWSABLE, MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM)
        putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_PLAYABLE, MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM)
    }

    /** Blocking; call from a background executor. Null when the server failed. */
    fun children(context: Context, node: String, timeoutMs: Int = TIMEOUT_MS): List<MediaItem>? {
        if (node == CONNECT || node == WAITING) return emptyList()
        if (!CarCore.connect(context)) return listOf(connectItem())
        val body = get("/auto/children?node=${Uri.encode(node)}", timeoutMs) ?: return null
        val items = JSONObject(body).getJSONArray("items")
        return (0 until items.length()).map { row(context, items.getJSONObject(it)) }
    }

    private fun row(context: Context, item: JSONObject): MediaItem {
        val title = item.getString("title")
        val subtitle = item.optStringOrNull("subtitle")
        val artwork = item.optStringOrNull("coverArt")
            ?.let { ArtworkProvider.uri(context, it, ArtworkProvider.BROWSE_SIZE) }
            ?: item.optStringOrNull("icon")?.let { iconUri(context, it) }
        val extras = Bundle().apply {
            putInt(
                MediaConstants.EXTRAS_KEY_CONTENT_STYLE_SINGLE_ITEM,
                when (item.optString("style")) {
                    "grid" -> MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM
                    "category" -> MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_CATEGORY_LIST_ITEM
                    else -> MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM
                },
            )
            item.optStringOrNull("group")?.let {
                putString(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_GROUP_TITLE, it)
            }
        }
        val play = item.optJSONObject("play") ?: return browsable(item.getString("id"), title, subtitle, artwork, extras)
        val start = if (play.isNull("index")) SHUFFLE else play.getInt("index").toString()
        return MediaItem.Builder()
            .setMediaId("$PLAY_PREFIX${Uri.encode(play.getString("node"))}:$start")
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(title)
                    .setArtist(subtitle)
                    .setArtworkUri(artwork)
                    .setIsBrowsable(false)
                    .setIsPlayable(true)
                    .setExtras(extras)
                    .build(),
            )
            .build()
    }

    /** Resolves a `play:` media ID into a playable queue and its start index. */
    fun resolvePlay(context: Context, mediaId: String): Pair<Tracks, Int>? {
        if (!mediaId.startsWith(PLAY_PREFIX)) return null
        val rest = mediaId.removePrefix(PLAY_PREFIX)
        val separator = rest.lastIndexOf(':')
        if (separator <= 0) return null
        val node = Uri.decode(rest.substring(0, separator))
        val start = rest.substring(separator + 1)
        val index = if (start == SHUFFLE) 0 else start.toIntOrNull() ?: return null
        val tracks = tracks(context, node, shuffle = start == SHUFFLE) ?: return null
        if (index !in tracks.items.indices) return null
        return tracks to index
    }

    /** Blocking; returns the playable items of an album, playlist, mix, or search. */
    private fun tracks(context: Context, node: String, shuffle: Boolean = false): Tracks? {
        if (!CarCore.connect(context)) return null
        val body = JSONObject(get("/auto/tracks?node=${Uri.encode(node)}") ?: return null)
        val array = body.getJSONArray("songs")
        var songs = (0 until array.length()).map(array::getJSONObject)
        if (shuffle || body.optBoolean("shuffle")) songs = songs.shuffled()
        val items = songs.mapIndexed { index, song -> toMediaItem(context, song, "auto-$index") }
        return Tracks(items, JSONArray(songs).toString())
    }

    internal fun toMediaItem(context: Context, song: JSONObject, mediaId: String): MediaItem {
        val base = PlaybackRegistry.proxyBaseUrl.orEmpty()
        val songId = song.getString("id")
        val uri = Uri.parse("$base/stream/${Uri.encode(songId)}")
        val extras = Bundle().apply {
            putString(SONG_ID_EXTRA, songId)
            putBoolean(STARRED_EXTRA, song.optStringOrNull("starred") != null)
        }
        return MediaItem.Builder()
            .setMediaId(mediaId)
            .setUri(uri)
            .setRequestMetadata(MediaItem.RequestMetadata.Builder().setMediaUri(uri).build())
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(song.optString("title"))
                    .setArtist(song.optStringOrNull("displayArtist") ?: song.optStringOrNull("artist"))
                    .setAlbumTitle(song.optStringOrNull("album"))
                    .setArtworkUri(
                        song.optStringOrNull("coverArt")
                            ?.let { ArtworkProvider.uri(context, it, ArtworkProvider.PLAYER_SIZE) },
                    )
                    .setIsBrowsable(false)
                    .setIsPlayable(true)
                    .setExtras(extras)
                    .build(),
            )
            .build()
    }

    fun search(context: Context, query: String): List<MediaItem> =
        if (query.isBlank()) emptyList() else children(context, "search:${query.trim()}").orEmpty()

    /** Blocking; resolves a spoken request. "Play music" has no query and starts a mix. */
    fun resolveVoice(context: Context, query: String): Tracks? {
        val node = if (query.isBlank()) "mix:trackMix" else "voice:${query.trim()}"
        return tracks(context, node)?.takeIf { it.items.isNotEmpty() }
    }

    /** Shown instead of a blank screen when there is no remembered login. */
    private fun connectItem(): MediaItem = browsable(
        CONNECT,
        "Open Pocket Player on your phone",
        "Your library appears here once the app has connected",
        null,
        Bundle(),
    )

    fun isConnect(items: List<MediaItem>) = items.singleOrNull()?.mediaId == CONNECT

    /** Shown while [LibraryRecovery] keeps trying the server. */
    fun waitingItem(context: Context): MediaItem = browsable(
        WAITING,
        context.getString(R.string.pocket_car_waiting),
        context.getString(R.string.pocket_car_waiting_detail),
        null,
        Bundle(),
    )

    private fun browsable(
        id: String,
        title: String,
        subtitle: String?,
        artwork: Uri?,
        extras: Bundle,
    ): MediaItem =
        MediaItem.Builder()
            .setMediaId(id)
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setArtworkUri(artwork)
                    .setIsBrowsable(true)
                    .setIsPlayable(false)
                    .setExtras(extras)
                    .build(),
            )
            .build()

    private fun iconUri(context: Context, name: String): Uri? {
        val icon = when (name) {
            "home" -> R.drawable.pocket_car_home
            "playlists" -> R.drawable.pocket_car_playlists
            "artists" -> R.drawable.pocket_car_artists
            "library" -> R.drawable.pocket_car_library
            "star" -> R.drawable.pocket_car_star
            "new" -> R.drawable.pocket_car_new
            "recent" -> R.drawable.pocket_car_recent
            "frequent" -> R.drawable.pocket_car_frequent
            "genres" -> R.drawable.pocket_car_genres
            "shuffle" -> R.drawable.pocket_car_shuffle
            "mix" -> R.drawable.pocket_car_mix
            else -> return null
        }
        val resources = context.resources
        return Uri.Builder()
            .scheme(ContentResolver.SCHEME_ANDROID_RESOURCE)
            .authority(context.packageName)
            .appendPath(resources.getResourceTypeName(icon))
            .appendPath(resources.getResourceEntryName(icon))
            .build()
    }

    private fun get(path: String, timeoutMs: Int = TIMEOUT_MS): String? {
        val base = PlaybackRegistry.proxyBaseUrl ?: return null
        val connection = URL(base + path).openConnection() as HttpURLConnection
        return try {
            connection.connectTimeout = 5_000
            connection.readTimeout = timeoutMs
            if (connection.responseCode != 200) null
            else connection.inputStream.bufferedReader().use { it.readText() }
        } catch (_: Exception) {
            null
        } finally {
            connection.disconnect()
        }
    }

    private fun JSONObject.optStringOrNull(key: String): String? =
        if (!has(key) || isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }
}
