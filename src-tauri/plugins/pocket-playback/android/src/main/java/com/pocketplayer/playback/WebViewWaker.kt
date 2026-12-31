package com.pocketplayer.playback

import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.WebView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner

/**
 * Lets the webview handle playback events while the app is in the background.
 *
 * Chromium freezes a hidden page about a minute after it stops being audible,
 * and with native output the page never is. The webview still owns the queue,
 * favourites, and scrobbling, so each event that needs it presents the page as
 * visible for a moment. Leaving it that way would keep drawing off screen.
 *
 * Main thread only.
 */
internal class WebViewWaker(private val owner: LifecycleOwner?, private val webView: WebView) {
    private val main = Handler(Looper.getMainLooper())
    private val sleep = Runnable {
        if (!isOnScreen()) {
            webView.onPause()
            webView.dispatchWindowVisibilityChanged(webView.windowVisibility)
        }
    }

    fun isOnScreen() = owner == null || owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

    fun wake() {
        if (isOnScreen()) return
        main.removeCallbacks(sleep)
        webView.onResume()
        webView.dispatchWindowVisibilityChanged(View.VISIBLE)
        main.postDelayed(sleep, AWAKE_MS)
    }

    fun release() = main.removeCallbacks(sleep)

    private companion object {
        /** Enough to build a mix or save a favourite over a slow connection. */
        const val AWAKE_MS = 20_000L
    }
}
