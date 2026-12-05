package dev.readerrs.app

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/** An origin-isolated view of the installed assets. Requests may run on worker threads only. */
internal class InstalledDownloadBridge(private val server:String, private val generation:Long,
    private val scope:JSONObject, private val scripts:List<String>) {
    private val main = Handler(Looper.getMainLooper())
    private val ready = CompletableFuture<Unit>()
    private val next = AtomicLong()
    private val pending = ConcurrentHashMap<Long, CompletableFuture<JSONObject>>()
    private var profile: android.content.SharedPreferences? = null
    private var storage: WebView? = null
    private var port: WebMessagePort? = null

    fun open(context: Context) {
        profile=context.getSharedPreferences("server",Context.MODE_PRIVATE)
        val html = buildString {
            append("<!doctype html><meta charset=utf-8><meta http-equiv=Content-Security-Policy content=\"default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'\">")
            for (file in scripts) {
                val code = context.assets.open(file).bufferedReader().use { it.readText() }
                append("<script>").append(code.replace("</script", "<\\/script", ignoreCase=true)).append("</script>")
            }
        }
        val view = WebView(context)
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

    fun request(op: String, input: JSONObject): JSONObject {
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
    fun close() {
        val error = IOException("设备下载会话已结束")
        ready.completeExceptionally(error)
        pending.values.forEach { it.completeExceptionally(error) }
        port?.close(); port=null
        storage?.destroy(); storage=null
    }
}
