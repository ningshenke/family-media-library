package dev.readerrs.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import java.util.concurrent.Executors
import java.util.concurrent.Future

/** Never put a stream credential or a local file URL into system media metadata. */
internal class ListeningArtwork {
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var task: Future<*>? = null
    private var selected: String? = null
    private var published: String? = null
    private var revision = 0L
    private var image: Bitmap? = null
    private var preview: String? = null

    fun previewFor(id: String?): String? = preview.takeIf { id != null && selected == id }

    fun cover(id: String?): Bitmap? = image.takeIf { selected == id }

    fun reset() {
        revision++
        selected = null
        published = null
        image = null
        preview = null
        task?.cancel(true)
    }

    fun shutdown() {
        reset()
        worker.shutdownNow()
    }

    private fun decode(text: String?): Pair<ByteArray, Bitmap>? {
        if (text == null || text.length !in 4..131072 || !text.startsWith("/9j/")) return null
        val bytes = Base64.decode(text, Base64.DEFAULT)
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        if (options.outWidth !in 1..440 || options.outHeight !in 1..440 || options.outMimeType != "image/jpeg") return null
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
        return bytes to bitmap
    }

    // All player mutations and active-source checks run on the player thread.
    // Keep at most the current item's picture in the session, even on long queues.
    fun select(player: Player, source: ListeningSource) {
        val id = player.currentMediaItem?.mediaId ?: return
        if (id == selected) return
        val old = published
        reset()
        selected = id
        published = old
        val ticket = revision
        if (old != null) main.post {
            if (ticket == revision && player.currentMediaItem?.mediaId == id) {
                val at = (0 until player.mediaItemCount).firstOrNull { player.getMediaItemAt(it).mediaId == old }
                if (at != null) publish(player, at, null)
                published = null
            }
        }
        task = worker.submit {
            val result = runCatching { decode(source.artwork(id)) }.getOrNull() ?: return@submit
            val encoded = Base64.encodeToString(result.first, Base64.NO_WRAP)
            main.post {
                if (ticket != revision || ListeningService.sourceFor(id) !== source ||
                    player.currentMediaItem?.mediaId != id) return@post
                image = result.second
                preview = encoded
                publish(player, player.currentMediaItemIndex, result.first)
                published = id
            }
        }
    }

    private fun publish(player: Player, index: Int, bytes: ByteArray?) {
        val item = player.getMediaItemAt(index)
        if (bytes == null && item.mediaMetadata.artworkData == null) return
        val metadata = item.mediaMetadata.buildUpon()
            .setArtworkData(bytes, MediaMetadata.PICTURE_TYPE_FRONT_COVER).build()
        player.replaceMediaItem(index, item.buildUpon().setMediaMetadata(metadata).build())
    }
}
