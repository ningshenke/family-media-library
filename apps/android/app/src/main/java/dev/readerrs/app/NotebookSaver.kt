package dev.readerrs.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.util.Base64
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import java.io.OutputStream
import java.util.concurrent.Executors

// Only the system picker supplies a destination. Never give the page a URI,
// access to storage, or a way to choose an arbitrary file name or MIME type.
internal class NotebookSaver(private val activity: Activity) {
    private class Save(val id: String, var remaining: Int) {
        var requested = false
        var stream: OutputStream? = null // accessed only on the writer
    }

    private val writer = Executors.newSingleThreadExecutor()
    private var channel: WebMessagePort? = null
    private var pending: Save? = null
    private var picking = false

    fun attach(view: WebView, origin: Uri) {
        if (channel != null) return
        val ports = view.createWebMessageChannel()
        channel = ports[0]
        ports[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                if (port !== channel || activity.isDestroyed) return
                val url = Uri.parse(view.url ?: return)
                if (url.scheme != origin.scheme || url.encodedAuthority != origin.encodedAuthority ||
                    url.encodedPath !in setOf("/", "/offline/")) return
                val data = message.data ?: return
                if (data.length > 66000) return
                val parts = data.split(':', limit = 4)
                if (parts.size < 2 || !parts[1].matches(Regex("[0-9a-f]{32}"))) return
                val job = pending
                if (parts[0] == "begin" && parts.size == 4) {
                    begin(parts[1], parts[2], parts[3].toIntOrNull() ?: 0)
                } else if (job != null && parts[1] == job.id) {
                    if (parts[0] == "cancel") finish(job, "cancel")
                    if (parts[0] == "chunk" && parts.size == 3 && job.requested) {
                        job.requested = false
                        write(job, parts[2])
                    }
                }
            }
        })
        view.postWebMessage(WebMessage("family-notebook-save-v1", arrayOf(ports[1])), origin)
    }

    @Suppress("DEPRECATION")
    private fun begin(id: String, kind: String, size: Int) {
        if (pending != null || picking || size !in 1..64*1024*1024 || kind !in setOf("md", "json")) {
            send(id, "failed")
            return
        }
        val job = Save(id, size)
        pending = job
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = if (kind == "json") "application/json" else "text/markdown"
            putExtra(Intent.EXTRA_TITLE, "阅读笔记.$kind")
        }
        try {
            picking = true
            activity.startActivityForResult(intent, 29)
        } catch (_: Exception) {
            picking = false
            finish(job, "failed")
        }
    }

    fun result(code: Int, result: Int, intent: Intent?): Boolean {
        if (code != 29) return false
        if (!picking) return true
        picking = false
        val job = pending ?: return true
        val uri = intent?.data
        when {
            result != Activity.RESULT_OK -> finish(job, "cancel")
            uri == null || uri.scheme != "content" -> finish(job, "failed")
            else -> writer.execute {
                val opened = runCatching {
                    job.stream = checkNotNull(activity.contentResolver.openOutputStream(uri, "wt"))
                }.isSuccess
                progress(job, opened)
            }
        }
        return true
    }

    private fun write(job: Save, encoded: String) {
        writer.execute {
            val ok = runCatching {
                val bytes = Base64.decode(encoded, Base64.NO_WRAP)
                check(bytes.size == minOf(job.remaining, 49152))
                val stream = checkNotNull(job.stream)
                stream.write(bytes)
                job.remaining -= bytes.size
                if (job.remaining == 0) {
                    stream.close()
                    job.stream = null
                }
            }.isSuccess
            progress(job, ok)
        }
    }

    private fun progress(job: Save, ok: Boolean) {
        activity.runOnUiThread {
            if (pending !== job) return@runOnUiThread
            when {
                !ok -> finish(job, "failed")
                job.remaining == 0 -> finish(job, "saved")
                else -> {
                    job.requested = true
                    if (!send(job.id, "next")) finish(job, "failed")
                }
            }
        }
    }

    private fun send(id: String, state: String): Boolean = runCatching {
        checkNotNull(channel).postMessage(WebMessage("$id:$state"))
    }.isSuccess

    private fun finish(job: Save, state: String) {
        if (pending !== job) return
        pending = null
        writer.execute { runCatching { job.stream?.close() } }
        send(job.id, state)
    }

    fun detach() {
        pending?.let { finish(it, "cancel") }
        channel?.close()
        channel = null
    }

    fun destroy() {
        detach()
        writer.shutdown()
    }
}
