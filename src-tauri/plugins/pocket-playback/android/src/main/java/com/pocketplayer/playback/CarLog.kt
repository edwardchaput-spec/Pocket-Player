package com.pocketplayer.playback

import android.content.Context
import android.util.Log
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * A short private history of car connections. The system log only goes back
 * minutes, and a car cannot be debugged while driving. Callers pass fixed
 * event names: never accounts, addresses, titles, or IDs.
 */
internal object CarLog {
    private const val FILE = "car-log.txt"
    private const val MAX_LINES = 200

    @Synchronized
    fun add(context: Context, event: String) {
        Log.i("PocketCar", event)
        runCatching {
            val file = File(context.noBackupFilesDir, FILE)
            val time = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
            val lines = (if (file.exists()) file.readLines() else emptyList()) + "$time $event"
            file.writeText(lines.takeLast(MAX_LINES).joinToString("\n", postfix = "\n"))
        }
    }
}
