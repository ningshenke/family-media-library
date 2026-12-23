package dev.readerrs.app

import android.app.Activity
import android.content.Context
import android.net.Uri
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

internal class RecoveryStorage(private val context: Context, source: String, address: String) {
    private val prefs = context.getSharedPreferences("server", Context.MODE_PRIVATE)
    private fun open(url: String, side: String): InstalledDownloadBridge {
        val scripts = listOf("offline/sha256.js","offline/device-session.js","offline/store.js","offline/media-store.js",
            "relocation/media.js","relocation/transfers.js","relocation/books.js","relocation/notes.js",
            "relocation/bookmarks.js","offline/group-cache.js","relocation/groups.js","relocation/positions.js")
        return InstalledDownloadBridge(url,prefs.getLong("loginGeneration:$url",0),JSONObject().put("side",side),scripts)
            .also { it.open(context) }
    }
    private val old = open(source,"source")
    private val current = open(address,"destination")
    val room = MovedLibrary(address,old,current,context.getSharedPreferences("matchedOfflineAddresses",Context.MODE_PRIVATE),
        JSONArray().put(source).put(address).toString())
    fun close() { old.close(); current.close() }
}

// The installed offline document may read only the one old-origin download selected on the connection screen.
internal class BookTransferPort(private val host: Activity, view: WebView, origin: Uri, source: String,
                                private val book: String, private val gen: String, private val completed: Boolean) {
    private val worker = Executors.newSingleThreadExecutor()
    private val storage = RecoveryStorage(host,source,origin.toString())
    private val channels = view.createWebMessageChannel()
    private var closed = false
    private var identified = false

    init {
        channels[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                if (closed || view.url != "$origin/offline/?recoverBook=1") return
                val raw = message.data ?: return
                if (raw.length > 8192) return
                worker.execute {
                    var seq = -1L
                    val reply = JSONObject()
                    try {
                        val packet = JSONObject(raw)
                        seq = packet.getLong("seq")
                        val op = packet.getString("op")
                        check(op in setOf("bookTask","bookPages","bookAsset","bookSlice"))
                        if (!identified) { storage.room.identify(); identified = true }
                        check(storage.room.matchesLogin(packet.getString("owner"),packet.getString("tag"))) { "新书房账号已切换。" }
                        val input = packet.getJSONObject("input").put("id",book).put("gen",gen).put("completed",completed)
                        reply.put("result",storage.room.source(op,input))
                    } catch (e: Exception) { reply.put("error",e.message ?: "无法读取旧下载。") }
                    reply.put("seq",seq)
                    host.runOnUiThread { if (!closed) port.postMessage(WebMessage(reply.toString())) }
                }
            }
        })
        view.postWebMessage(WebMessage("family-book-transfer-v1",arrayOf(channels[1])),origin)
    }

    fun close() {
        closed = true
        channels[0].close()
        storage.close()
        worker.shutdownNow()
    }
}
