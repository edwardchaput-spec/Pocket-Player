package com.pocketplayer.playback

import android.content.Context
import androidx.annotation.Keep
import org.json.JSONObject

/**
 * Starts the Rust core without the app's interface, for a car that connects
 * while the phone app is closed (ADR-013). Only a remembered login is used.
 *
 * Everything here blocks; call it from a background thread. Nothing logs the
 * account, the password, or the proxy address.
 */
@Keep
internal object CarCore {
    /** The remembered account in use, when the car signed in before the app did. */
    @Volatile
    var account: String? = null
        private set

    private external fun rememberedAccount(context: Context, dataDir: String): String?

    private external fun signIn(dataDir: String, password: String): String?

    private external fun call(dataDir: String, request: String): String?

    /** True once the library can be read, whichever side signed in. */
    fun connect(context: Context): Boolean {
        if (PlaybackRegistry.proxyBaseUrl != null) return true
        return synchronized(this) {
            PlaybackRegistry.proxyBaseUrl != null || runCatching { restore(context.applicationContext) }
                .onFailure { CarLog.add(context, "sign-in failed: ${it.javaClass.name}") }
                .getOrDefault(false)
        }
    }

    private fun restore(context: Context): Boolean {
        // The app's own library; a no-op when its activity already loaded it.
        System.loadLibrary("navidrome_desktop_lib")
        val remembered = rememberedAccount(context, dataDir(context)) ?: return missing(context, "remembered login")
        val password = SecureCredentialStore(context).get(remembered) ?: return missing(context, "saved password")
        val baseUrl = signIn(dataDir(context), password) ?: return missing(context, "session")
        CarLog.add(context, "signed in without the app")
        account = remembered
        // The app may have signed in meanwhile; both use the same proxy.
        PlaybackRegistry.proxyBaseUrl = baseUrl.trimEnd('/')
        return true
    }

    private fun missing(context: Context, what: String): Boolean {
        CarLog.add(context, "sign-in stopped: no $what")
        return false
    }

    /** Runs a request in Rust and returns its JSON result, or null on failure. */
    fun request(context: Context, action: String, fields: Map<String, Any>): String? {
        val request = JSONObject(fields).put("action", action).toString()
        return runCatching { call(dataDir(context), request) }.getOrNull()
    }

    /** Where Tauri keeps this app's settings and database. */
    private fun dataDir(context: Context): String = context.applicationInfo.dataDir
}
