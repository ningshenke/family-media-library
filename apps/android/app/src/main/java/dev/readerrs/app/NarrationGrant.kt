package dev.readerrs.app

import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

internal class NarrationGrant private constructor(
    val server: String, val book: String, val title: String,
    val voice: String, val rate: Float, val minutes: Int,
    private val control: String, val first: JSONObject, val revision: Long
) {
    private fun request(path: String, method: String, payload: JSONObject): JSONObject {
        val connection = URL("$server/api/v1/narration/$path").openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 6000
            connection.readTimeout = 8000
            connection.instanceFollowRedirects = false
            connection.requestMethod = method
            connection.setRequestProperty("Authorization", "Bearer $control")
            connection.setRequestProperty("Content-Type", "application/json")
            connection.doOutput = true
            connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            if (status != 200) throw IOException(when (status) {
                401,403 -> "朗读授权已结束，请返回书房"
                404 -> "原书或此页暂不可用"
                409 -> "正文或进度已更改，请返回原文接续"
                else -> "朗读服务暂不可用（$status）"
            })
            return connection.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
                val chars = CharArray(4096)
                val body = StringBuilder()
                while (true) {
                    val count = reader.read(chars)
                    if (count < 0) break
                    if (body.length + count > 12000) throw IOException("朗读响应过长")
                    body.append(chars, 0, count)
                }
                JSONObject(body.toString())
            }
        } finally { connection.disconnect() }
    }

    fun passage(cursor: JSONObject, revision: Long): JSONObject = request("passage","POST",
        JSONObject().put("cursor",cursor).put("revision",revision))
    fun save(at: JSONObject, revision: Long): Long = request("position","PUT",
        JSONObject().put("at",at).put("revision",revision)).getLong("revision")
    fun time(spans: JSONArray) { request("activity","PUT",JSONObject().put("spans",spans)) }

    companion object {
        fun from(origin: Uri, command: JSONObject): NarrationGrant? {
            val control=command.optString("control")
            val book=command.optString("book")
            val cursor=command.optJSONObject("cursor") ?: return null
            val revision=command.optLong("revision",-1)
            val voice=command.optString("voice")
            val rate=command.optDouble("rate",1.0)
            val minutes=command.optInt("minutes",0)
            if (origin.scheme !in setOf("https","http") || origin.host.isNullOrEmpty() || origin.userInfo!=null ||
                !origin.path.isNullOrEmpty() || origin.query!=null || origin.fragment!=null ||
                !ListeningGrant.token.matches(control) || book.length !in 1..120 || voice.length !in 1..256 ||
                cursor.optInt("page",-1)<0 || cursor.optInt("viewOffset",-1)<0 ||
                revision<0 || rate !in 0.5..2.0 || minutes !in setOf(0,5,15,30)) return null
            return NarrationGrant(origin.toString(),book,command.optString("title").take(160),voice,rate.toFloat(),
                minutes,control,cursor,revision)
        }
    }
}
