@file:androidx.annotation.OptIn(markerClass = [UnstableApi::class])

package com.pocketplayer.playback

import android.content.Context
import android.os.Bundle
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionCommands
import androidx.media3.session.SessionError

/**
 * Favourite, shuffle, repeat, and start-a-mix on Android Auto's Now Playing
 * screen and in the system's media controls.
 *
 * The webview owns the queue and the library, so a press is forwarded to it and
 * the buttons change when it reports back. While the phone app is closed,
 * [CarSession] takes its place. Main thread only.
 */
internal class NowPlayingButtons(
    private val context: Context,
    private val session: MediaSession,
) : Player.Listener {
    /** What the webview, or [CarSession], last reported. */
    data class State(val shuffle: Boolean = false, val mix: Boolean = false)

    private val player = session.player

    fun start() {
        player.addListener(this)
        PlaybackRegistry.buttonsChangedListener = ::refresh
        PlaybackRegistry.actionFailedListener = ::showFailure
        refresh()
    }

    fun release() {
        player.removeListener(this)
        PlaybackRegistry.buttonsChangedListener = null
        PlaybackRegistry.actionFailedListener = null
    }

    override fun onEvents(player: Player, events: Player.Events) {
        if (
            events.containsAny(
                Player.EVENT_TIMELINE_CHANGED,
                Player.EVENT_MEDIA_ITEM_TRANSITION,
                Player.EVENT_REPEAT_MODE_CHANGED,
            )
        ) {
            refresh()
        }
    }

    private fun refresh() {
        val next = build()
        if (next != session.mediaButtonPreferences) session.setMediaButtonPreferences(next)
    }

    private fun build(): List<CommandButton> {
        val extras = player.currentMediaItem?.mediaMetadata?.extras ?: return emptyList()
        val state = PlaybackRegistry.buttons
        val favourite = PlaybackRegistry.favourites[extras.getString(AutoLibrary.SONG_ID_EXTRA)]
            ?: extras.getBoolean(AutoLibrary.STARRED_EXTRA)
        return listOf(
            if (favourite) {
                button(FAVOURITE, CommandButton.ICON_STAR_FILLED, R.string.pocket_car_unfavourite)
            } else {
                button(FAVOURITE, CommandButton.ICON_STAR_UNFILLED, R.string.pocket_car_favourite)
            },
            if (state.shuffle) {
                button(SHUFFLE, CommandButton.ICON_SHUFFLE_ON, R.string.pocket_car_shuffle_off)
            } else {
                button(SHUFFLE, CommandButton.ICON_SHUFFLE_OFF, R.string.pocket_car_shuffle_on)
            },
            when (player.repeatMode) {
                Player.REPEAT_MODE_ALL -> button(REPEAT, CommandButton.ICON_REPEAT_ALL, R.string.pocket_car_repeat_one)
                Player.REPEAT_MODE_ONE -> button(REPEAT, CommandButton.ICON_REPEAT_ONE, R.string.pocket_car_repeat_off)
                else -> button(REPEAT, CommandButton.ICON_REPEAT_OFF, R.string.pocket_car_repeat_all)
            },
            button(
                MIX,
                CommandButton.ICON_UNDEFINED,
                R.string.pocket_car_mix,
                if (state.mix) R.drawable.pocket_car_mix_active else R.drawable.pocket_car_mix,
            ),
        )
    }

    private fun button(action: String, icon: Int, label: Int, drawable: Int? = null) =
        CommandButton.Builder(icon)
            .setSessionCommand(SessionCommand(action, Bundle.EMPTY))
            .setDisplayName(context.getString(label))
            // Previous and next keep their places beside play.
            .setSlots(CommandButton.SLOT_OVERFLOW)
            .apply { drawable?.let(::setCustomIconResId) }
            .build()

    private fun showFailure(action: String) {
        val message = when (action) {
            FAVOURITE -> R.string.pocket_car_favourite_failed
            MIX -> R.string.pocket_car_mix_failed
            else -> return
        }
        session.sendError(SessionError(SessionError.ERROR_UNKNOWN, context.getString(message)))
    }

    companion object {
        private const val PREFIX = "com.pocketplayer.playback.action."
        private const val FAVOURITE = "${PREFIX}favourite"
        private const val SHUFFLE = "${PREFIX}shuffle"
        private const val REPEAT = "${PREFIX}repeat"
        private const val MIX = "${PREFIX}mix"

        val COMMANDS: SessionCommands = MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS
            .buildUpon()
            .apply { listOf(FAVOURITE, SHUFFLE, REPEAT, MIX).forEach { add(SessionCommand(it, Bundle.EMPTY)) } }
            .build()

        /** Passes a press to the webview, or [car] without one; false when it cannot be handled. */
        fun press(command: SessionCommand, car: CarSession?): Boolean {
            if (!command.customAction.startsWith(PREFIX)) return false
            val action = command.customAction.removePrefix(PREFIX)
            val listener = PlaybackRegistry.actionListener ?: return car?.press(action) == true
            listener(action)
            return true
        }

        fun fullName(action: String) = PREFIX + action
    }
}
