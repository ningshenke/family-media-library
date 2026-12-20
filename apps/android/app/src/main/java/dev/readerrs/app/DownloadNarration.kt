package dev.readerrs.app

import android.app.Service
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject

internal class DownloadNarration private constructor(
    override val server: String, override val book: String, override val title: String,
    override val voice: String, override val rate: Float, override val minutes: Int,
    override val first: JSONObject, private val scope: JSONObject, private val generation: Long
) : NarrationSource() {
    override val revision = 0L
    private val storage=InstalledDownloadBridge(server,generation,scope,listOf("offline/sha256.js","offline/device-session.js",
        "offline/store.js","offline/text-projection.js","offline/activity-meter.js","narration/download.js"))
    override fun open(service:Service)=storage.open(service)
    override fun passage(cursor: JSONObject, revision: Long) = storage.request("passage",cursor)
    override fun save(at: JSONObject, revision: Long): Long {
        storage.request("save",at)
        return revision+1
    }
    override fun time(spans: JSONArray) { storage.request("time",JSONObject().put("spans",spans)) }
    override fun close()=storage.close()
    fun anchor(origin:String,loginGeneration:Long,owner:String,tag:String):JSONObject? {
        if(server!=origin || generation!=loginGeneration || scope.optString("owner")!=owner ||
            scope.optString("tag")!=tag)return null
        return JSONObject().put("id",book).put("gen",scope.getString("gen"))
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
