package com.pocketplayer.playback

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.ParcelFileDescriptor
import android.os.Process
import java.io.File
import java.io.FileNotFoundException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Read-only cover art for Android Auto and the system's media controls, which
 * load browse and queue artwork only from `content://` URIs.
 *
 * It must be exported for them to reach it, so it answers this app and a short
 * list of media surfaces only. Its URIs carry a size and an opaque cover ID;
 * the loopback proxy's address and token stay inside this process.
 */
class ArtworkProvider : ContentProvider() {
    override fun onCreate() = true

    override fun getType(uri: Uri) = "image/*"

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (Binder.getCallingUid() != Process.myUid() && callingPackage !in MEDIA_SURFACES) {
            throw SecurityException("Artwork is not available to this app.")
        }
        val context = context
        val size = uri.pathSegments.firstOrNull()?.toIntOrNull()
        val id = uri.pathSegments.getOrNull(1)
        if (mode != "r" || context == null || uri.pathSegments.size != 2 || size !in SIZES || id.isNullOrEmpty()) {
            throw FileNotFoundException("Unknown artwork")
        }
        val file = File(directory(context), fileName("$size:$id"))
        if (!file.exists()) download(context, id, size!!, file)
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    private fun download(context: Context, id: String, size: Int, target: File) {
        // The car may ask for a cover it remembers before it opens the library.
        CarCore.connect(context)
        val base = PlaybackRegistry.proxyBaseUrl ?: throw FileNotFoundException("Not signed in")
        val connection = URL("$base/cover/${Uri.encode(id)}?size=$size").openConnection() as HttpURLConnection
        // Readers of one cover can race; each writes its own file first.
        val partial = File.createTempFile("cover", null, directory(context))
        try {
            connection.connectTimeout = 5_000
            connection.readTimeout = 15_000
            if (connection.responseCode != 200) throw FileNotFoundException("No artwork")
            connection.inputStream.use { input -> partial.outputStream().use(input::copyTo) }
            if (!partial.renameTo(target)) throw FileNotFoundException("No artwork")
        } catch (error: FileNotFoundException) {
            throw error
        } catch (_: Exception) {
            // Exceptions from the connection can name the proxy URL.
            throw FileNotFoundException("No artwork")
        } finally {
            partial.delete()
            connection.disconnect()
        }
        trim(context)
    }

    private fun trim(context: Context) {
        val files = directory(context).listFiles() ?: return
        if (files.size <= MAX_FILES) return
        files.sortedBy(File::lastModified).take(files.size - MAX_FILES * 3 / 4).forEach(File::delete)
    }

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? = null

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null

    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0

    companion object {
        const val BROWSE_SIZE = 300
        const val PLAYER_SIZE = 512
        private const val MAX_FILES = 400
        private val SIZES = setOf(BROWSE_SIZE, PLAYER_SIZE)

        /** The system verifies a caller's package name against its UID. */
        private val MEDIA_SURFACES = setOf(
            "com.google.android.projection.gearhead",
            "com.google.android.googlequicksearchbox",
            "com.google.android.wearable.app",
            "com.google.android.bluetooth",
            "com.android.bluetooth",
            "com.android.systemui",
        )

        fun uri(context: Context, coverId: String, size: Int): Uri = Uri.Builder()
            .scheme("content")
            .authority("${context.packageName}.artwork")
            .appendPath(size.toString())
            .appendPath(coverId)
            .build()

        /** Cover IDs are only unique within one server, so drop them on sign-in. */
        fun clear(context: Context) {
            directory(context).listFiles()?.forEach(File::delete)
        }

        private fun directory(context: Context) = File(context.cacheDir, "media-artwork").apply { mkdirs() }

        private fun fileName(key: String) = MessageDigest.getInstance("SHA-256")
            .digest(key.toByteArray())
            .joinToString("") { "%02x".format(it) }
    }
}
