package com.pocketplayer.playback

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.SystemClock
import androidx.media3.common.MediaItem
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Loads the car's lists, and keeps trying the ones that failed.
 *
 * A car asks for the library once, often just as the phone leaves the home
 * Wi-Fi. A car that is told about an error does not ask again, so it gets a
 * placeholder at once, and [changed] tells it to reload when the list is here.
 */
internal class LibraryRecovery(private val context: Context, private val changed: (node: String) -> Unit) {
    private class Loaded(val items: List<MediaItem>, val atMs: Long)

    private val loads = Executors.newCachedThreadPool()
    private val timer = Executors.newSingleThreadScheduledExecutor()

    /** Lists a car is showing a placeholder for. */
    private val waiting = ConcurrentHashMap.newKeySet<String>()

    /** Lists fetched by a retry, for the reload that follows. */
    private val ready = ConcurrentHashMap<String, Loaded>()
    private var next: ScheduledFuture<*>? = null
    private var tries = 0

    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            CarLog.add(context, "network available")
            retryNow()
        }
    }

    fun start() {
        runCatching { connectivity()?.registerDefaultNetworkCallback(network) }
    }

    fun release() {
        runCatching { connectivity()?.unregisterNetworkCallback(network) }
        timer.shutdownNow()
        loads.shutdownNow()
    }

    /** Blocks for a few seconds at most; call from a background thread. */
    fun children(node: String): List<MediaItem> {
        ready.remove(node)?.takeIf { SystemClock.elapsedRealtime() - it.atMs < READY_MS }?.let { return it.items }
        val load = loads.submit<List<MediaItem>?> {
            // Still useful if it comes after the placeholder.
            AutoLibrary.children(context, node).also { if (node in waiting) deliver(node, it) }
        }
        val items = try {
            load.get(ANSWER_MS, TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            null
        }
        if (items != null && !AutoLibrary.isConnect(items)) {
            waiting.remove(node)
            return items
        }
        CarLog.add(context, "${kind(node)} ${if (items != null) "needs sign-in" else "failed"}")
        waiting.add(node)
        schedule(restart = true)
        return items ?: listOf(AutoLibrary.waitingItem(context))
    }

    /** The network came back, or the app signed in. */
    fun retryNow() {
        if (waiting.isNotEmpty()) schedule(restart = true, delayMs = 300)
    }

    @Synchronized
    private fun schedule(restart: Boolean, delayMs: Long? = null) {
        if (timer.isShutdown) return
        if (restart) tries = 0
        val delay = delayMs ?: (RETRY_SECONDS.getOrNull(tries++) ?: return) * 1_000
        next?.cancel(false)
        next = timer.schedule(::retry, delay, TimeUnit.MILLISECONDS)
    }

    private fun retry() {
        for (node in waiting.toList()) {
            // A request sent over the old network may never be answered, so the
            // first tries are short. Later ones allow for a slow connection.
            val timeoutMs = if (tries <= QUICK_TRIES) QUICK_MS else AutoLibrary.TIMEOUT_MS
            val items = runCatching { AutoLibrary.children(context, node, timeoutMs) }.getOrNull()
            // The server is still out of reach; the other lists would fail too.
            if (!deliver(node, items)) return schedule(restart = false)
        }
    }

    private fun deliver(node: String, items: List<MediaItem>?): Boolean {
        if (items == null || AutoLibrary.isConnect(items)) return false
        ready[node] = Loaded(items, SystemClock.elapsedRealtime())
        if (waiting.remove(node)) {
            CarLog.add(context, "${kind(node)} recovered")
            changed(node)
        }
        return true
    }

    private fun connectivity() = context.getSystemService(ConnectivityManager::class.java)

    /** IDs and searches stay out of the log. */
    private fun kind(node: String) = node.substringBefore(':')

    private companion object {
        const val ANSWER_MS = 8_000L
        const val READY_MS = 15_000L
        const val QUICK_TRIES = 4
        const val QUICK_MS = 5_000

        /** About 20 minutes in all; a new network or request starts over. */
        val RETRY_SECONDS = listOf(2L, 3L, 5L, 10L, 15L) + List(38) { 30L }
    }
}
