package dev.readerrs.app

import android.app.Service
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/** Reads the same origin's downloaded edition and position from IndexedDB.
 * The service owns this view, which loads only scripts compiled into the installed APK. */
internal class DownloadNarration private constructor(
    override val server: String, override val book: String, override val title: String,
    override val voice: String, override val rate: Float, override val minutes: Int,
    override val first: JSONObject, private val scope: JSONObject, private val generation: Long
) : NarrationSource() {
    override val revision = 0L
    private val main = Handler(Looper.getMainLooper())
    private val ready = CompletableFuture<Unit>()
    private val next = AtomicLong()
    private val pending = ConcurrentHashMap<Long, CompletableFuture<JSONObject>>()
    private var profile: android.content.SharedPreferences? = null
    private var storage: WebView? = null
    private var port: WebMessagePort? = null

    override fun open(service: Service) {
        profile=service.getSharedPreferences("server",Service.MODE_PRIVATE)
        val scripts = listOf("offline/sha256.js", "offline/device-session.js", "offline/store.js",
            "offline/text-projection.js", "offline/activity-meter.js", "narration/download.js")
        val html = buildString {
            append("<!doctype html><meta charset=utf-8><meta http-equiv=Content-Security-Policy content=\"default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'\">")
            for (file in scripts) {
                val code = service.assets.open(file).bufferedReader().use { it.readText() }
                append("<script>").append(code.replace("</script", "<\\/script", ignoreCase=true)).append("</script>")
            }
        }
        val view = WebView(service)
        storage = view
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            blockNetworkLoads = true
            userAgentString += " ReaderRSDeviceSession/$generation"
        }
        view.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String?) {
                if (port != null || storage !== view || url != "$server/") return
                val channels = view.createWebMessageChannel()
                port = channels[0]
                channels[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                    override fun onMessage(sender: WebMessagePort, message: WebMessage) {
                        if (sender !== port) return
                        val reply = runCatching { JSONObject(message.data ?: return) }.getOrNull() ?: return
                        if (reply.optBoolean("ready")) { ready.complete(Unit); return }
                        val result = pending.remove(reply.optLong("id")) ?: return
                        val error = reply.optString("error")
                        if (error.isEmpty()) result.complete(reply.getJSONObject("result"))
                        else result.completeExceptionally(IOException(error))
                    }
                })
                view.postWebMessage(WebMessage("storage", arrayOf(channels[1])), Uri.parse(server))
            }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                close()
                return true
            }
        }
        view.loadDataWithBaseURL("$server/", html, "text/html", "utf-8", null)
    }

    private fun request(op: String, input: JSONObject): JSONObject {
        val id = next.incrementAndGet()
        val result = CompletableFuture<JSONObject>()
        try {
            if(profile?.getLong("loginGeneration:$server",0)!=generation)
                throw IOException("书房登录方式已更改，请重新登录")
            ready.get(15, TimeUnit.SECONDS)
            pending[id] = result
            val packet = JSONObject().put("id", id).put("op", op).put("scope",scope).put("input", input)
            main.post {
                val channel = port
                if (channel == null) result.completeExceptionally(IOException("离线书房已关闭"))
                else runCatching { channel.postMessage(WebMessage(packet.toString())) }
                    .onFailure { result.completeExceptionally(it) }
            }
            return result.get(15, TimeUnit.SECONDS)
        } catch (error: Exception) {
            if (error is IOException) throw error
            throw IOException(error.cause?.message ?: "无法读取设备下载，请返回离线书房", error)
        } finally { pending.remove(id) }
    }
    override fun passage(cursor: JSONObject, revision: Long) = request("passage",cursor)
    override fun save(at: JSONObject, revision: Long): Long {
        request("save",at)
        return revision+1
    }
    override fun time(spans: JSONArray) { request("time",JSONObject().put("spans",spans)) }
    override fun close() {
        val error = IOException("离线朗读已结束")
        ready.completeExceptionally(error)
        pending.values.forEach { it.completeExceptionally(error) }
        port?.close(); port=null
        storage?.destroy(); storage=null
    }
    companion object {
        fun from(origin: Uri, msg: JSONObject, generation: Long): DownloadNarration? {
            val book=msg.optString("book")
            val voice=msg.optString("voice")
            val rate=msg.optDouble("rate",1.0)
            val minutes=msg.optInt("minutes",0)
            val scope=msg.optJSONObject("scope") ?: return null
            val cursor=msg.optJSONObject("cursor") ?: return null
            if(book.length !in 1..120 || voice.length !in 1..256 || rate !in 0.5..2.0 ||
                minutes !in setOf(0,5,15,30) || scope.optString("id")!=book ||
                !scope.optString("owner").matches(Regex("[0-9a-f]{32}/[0-9]+")) ||
                !scope.optString("tag").matches(Regex("[0-9a-f]{64}")) ||
                scope.optString("gen").length !in 1..128 || cursor.optInt("page",-1)<0 ||
                cursor.optInt("viewOffset",-1)<0) return null
            return DownloadNarration(origin.toString(),book,msg.optString("title").take(160),
                voice,rate.toFloat(),minutes,cursor,scope,generation)
        }
    }
}
