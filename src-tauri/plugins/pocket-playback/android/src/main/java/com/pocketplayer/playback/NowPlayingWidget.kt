@file:androidx.annotation.OptIn(markerClass = [UnstableApi::class])

package com.pocketplayer.playback

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import androidx.core.content.ContextCompat
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.session.MediaSession

/**
 * The 4x1 home screen widget. It draws what [NowPlayingWidgetUpdater] last
 * reported and sends its buttons to the running [PlaybackService], so there is
 * still only one player (ADR-011).
 *
 * The launcher receives text and a scaled bitmap only, never a proxy URL.
 */
class NowPlayingWidget : AppWidgetProvider() {
    /** What the widget shows while a queue is loaded. */
    data class Track(
        val title: String,
        val subtitle: String,
        val artwork: Bitmap?,
        val showPlay: Boolean,
    )

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { render(context, manager, it) }
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        manager: AppWidgetManager,
        id: Int,
        options: Bundle,
    ) = render(context, manager, id)

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (action != ACTION_PREVIOUS && action != ACTION_TOGGLE && action != ACTION_NEXT) {
            super.onReceive(context, intent)
            return
        }
        val transport = PlaybackRegistry.widgetTransport
        if (transport != null) {
            transport(action)
            return
        }
        // Android ended the process since the widget was drawn, so there is no
        // queue to control. Opening the app signs in and restores it.
        show(context, null)
        launchIntent(context)?.let { runCatching { context.startActivity(it) } }
    }

    companion object {
        const val ACTION_PREVIOUS = "com.pocketplayer.playback.widget.PREVIOUS"
        const val ACTION_TOGGLE = "com.pocketplayer.playback.widget.TOGGLE"
        const val ACTION_NEXT = "com.pocketplayer.playback.widget.NEXT"

        /** Below this width the title needs the previous button's space. */
        private const val PREVIOUS_MIN_WIDTH_DP = 310
        private const val NEXT_MIN_WIDTH_DP = 240

        /** Main thread only. Null when nothing is queued. */
        private var track: Track? = null

        /** Redraws every placed widget. Call on the main thread. */
        fun show(context: Context, next: Track?) {
            track = next
            val manager = AppWidgetManager.getInstance(context) ?: return
            manager.getAppWidgetIds(ComponentName(context, NowPlayingWidget::class.java))
                .forEach { render(context, manager, it) }
        }

        fun launchIntent(context: Context): Intent? =
            context.packageManager.getLaunchIntentForPackage(context.packageName)

        fun openApp(context: Context): PendingIntent? = launchIntent(context)?.let {
            PendingIntent.getActivity(
                context,
                0,
                it,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        }

        private fun render(context: Context, manager: AppWidgetManager, id: Int) {
            val views = RemoteViews(context.packageName, R.layout.pocket_widget)
            val open = openApp(context)
            views.setOnClickPendingIntent(android.R.id.background, open)
            val current = track
            if (current == null) {
                views.setTextViewText(R.id.pocket_widget_title, context.getString(R.string.pocket_widget_idle_title))
                views.setTextViewText(R.id.pocket_widget_subtitle, context.getString(R.string.pocket_widget_idle_subtitle))
                views.setImageViewResource(R.id.pocket_widget_artwork, R.drawable.pocket_widget_artwork_empty)
                views.setViewVisibility(R.id.pocket_widget_previous, View.GONE)
                views.setViewVisibility(R.id.pocket_widget_next, View.GONE)
                setToggle(context, views, showPlay = true)
                views.setOnClickPendingIntent(R.id.pocket_widget_toggle, open)
            } else {
                val width = manager.getAppWidgetOptions(id)
                    .getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0)
                    .takeIf { it > 0 } ?: Int.MAX_VALUE
                views.setTextViewText(R.id.pocket_widget_title, current.title)
                views.setTextViewText(R.id.pocket_widget_subtitle, current.subtitle)
                if (current.artwork != null) {
                    views.setImageViewBitmap(R.id.pocket_widget_artwork, current.artwork)
                } else {
                    views.setImageViewResource(R.id.pocket_widget_artwork, R.drawable.pocket_widget_artwork_empty)
                }
                views.setViewVisibility(R.id.pocket_widget_previous, visibleFrom(width, PREVIOUS_MIN_WIDTH_DP))
                views.setViewVisibility(R.id.pocket_widget_next, visibleFrom(width, NEXT_MIN_WIDTH_DP))
                setToggle(context, views, current.showPlay)
                views.setOnClickPendingIntent(R.id.pocket_widget_previous, transport(context, ACTION_PREVIOUS))
                views.setOnClickPendingIntent(R.id.pocket_widget_toggle, transport(context, ACTION_TOGGLE))
                views.setOnClickPendingIntent(R.id.pocket_widget_next, transport(context, ACTION_NEXT))
            }
            views.setViewVisibility(
                R.id.pocket_widget_subtitle,
                if (current?.subtitle?.isEmpty() == true) View.GONE else View.VISIBLE,
            )
            manager.updateAppWidget(id, views)
        }

        private fun setToggle(context: Context, views: RemoteViews, showPlay: Boolean) {
            views.setImageViewResource(
                R.id.pocket_widget_toggle,
                if (showPlay) R.drawable.pocket_widget_play else R.drawable.pocket_widget_pause,
            )
            views.setContentDescription(
                R.id.pocket_widget_toggle,
                context.getString(if (showPlay) R.string.pocket_widget_play else R.string.pocket_widget_pause),
            )
        }

        private fun visibleFrom(width: Int, minimum: Int) = if (width >= minimum) View.VISIBLE else View.GONE

        private fun transport(context: Context, action: String): PendingIntent = PendingIntent.getBroadcast(
            context,
            0,
            Intent(context, NowPlayingWidget::class.java)
                .setAction(action)
                .addFlags(Intent.FLAG_RECEIVER_FOREGROUND),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }
}

/** Keeps the widget in step with the service's player. Main thread only. */
internal class NowPlayingWidgetUpdater(
    private val context: Context,
    private val session: MediaSession,
) : Player.Listener {
    private val player = session.player
    private var shown: NowPlayingWidget.Track? = null
    private var artworkUri: Uri? = null
    private var artwork: Bitmap? = null
    private var released = false

    fun start() {
        player.addListener(this)
        PlaybackRegistry.widgetTransport = ::onTransport
        // Clears whatever a killed process left on the home screen.
        refresh(force = true)
    }

    fun release() {
        released = true
        player.removeListener(this)
        PlaybackRegistry.widgetTransport = null
        NowPlayingWidget.show(context, null)
    }

    override fun onEvents(player: Player, events: Player.Events) {
        if (
            events.containsAny(
                Player.EVENT_TIMELINE_CHANGED,
                Player.EVENT_MEDIA_ITEM_TRANSITION,
                Player.EVENT_MEDIA_METADATA_CHANGED,
                Player.EVENT_PLAY_WHEN_READY_CHANGED,
                Player.EVENT_PLAYBACK_STATE_CHANGED,
                Player.EVENT_PLAYBACK_SUPPRESSION_REASON_CHANGED,
            )
        ) {
            refresh()
        }
    }

    private fun onTransport(action: String) {
        if (player.mediaItemCount == 0) {
            refresh(force = true)
            return
        }
        when (action) {
            NowPlayingWidget.ACTION_PREVIOUS -> player.seekToPrevious()
            NowPlayingWidget.ACTION_NEXT -> player.seekToNext()
            NowPlayingWidget.ACTION_TOGGLE -> Util.handlePlayPauseButtonAction(player)
        }
    }

    private fun refresh(force: Boolean = false) {
        // The queue's own tags, not the stream's, match what the app shows.
        val metadata = player.currentMediaItem?.mediaMetadata
        if (metadata?.artworkUri != artworkUri) {
            artworkUri = metadata?.artworkUri
            artwork = null
            loadArtwork()
        }
        val next = metadata?.let {
            NowPlayingWidget.Track(
                title = it.title?.toString().orEmpty(),
                subtitle = (it.artist ?: it.albumTitle)?.toString().orEmpty(),
                artwork = artwork,
                showPlay = Util.shouldShowPlayButton(player),
            )
        }
        if (next == shown && !force) return
        shown = next
        NowPlayingWidget.show(context, next)
    }

    /** Shares the session's bitmap loader, so the notification's fetch is reused. */
    private fun loadArtwork() {
        val uri = artworkUri ?: return
        val metadata = player.currentMediaItem?.mediaMetadata ?: return
        val future = session.bitmapLoader.loadBitmapFromMetadata(metadata) ?: return
        future.addListener(
            {
                val bitmap = runCatching { future.get() }.getOrNull()
                if (bitmap != null && !released && uri == artworkUri) {
                    artwork = rounded(bitmap)
                    refresh()
                }
            },
            ContextCompat.getMainExecutor(context),
        )
    }

    /** Centre-crops to the widget's artwork size with rounded corners. */
    private fun rounded(source: Bitmap): Bitmap {
        val resources = context.resources
        val size = resources.getDimensionPixelSize(R.dimen.pocket_widget_artwork)
        val radius = resources.getDimension(R.dimen.pocket_widget_artwork_radius)
        val scale = size / minOf(source.width, source.height).toFloat()
        val shader = BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
        shader.setLocalMatrix(
            Matrix().apply {
                setScale(scale, scale)
                postTranslate((size - source.width * scale) / 2, (size - source.height * scale) / 2)
            },
        )
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply { this.shader = shader }
        val output = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        Canvas(output).drawRoundRect(0f, 0f, size.toFloat(), size.toFloat(), radius, radius, paint)
        return output
    }
}
