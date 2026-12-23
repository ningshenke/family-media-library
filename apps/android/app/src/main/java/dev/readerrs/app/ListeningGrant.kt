package dev.readerrs.app

import android.net.Uri
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

internal class ListeningError(val status: Int, message: String) : IOException(message)
internal data class TrackEdit(val revision:Long,val current:String,val track:String,val op:String,val target:String?=null)
internal data class ListeningPoint(val chapter: String, val position: Long, val duration: Long, val finished: Boolean = false)

internal class ListeningGrant private constructor(override val server: String, val control: String, private val stream: String,
    val recovery: String?, val expectedRevision: Long?, val queue:Boolean, val nas:Boolean,
    private val editor:String?,private val picker:String?):ListeningSource {
    val canSaveToList get() = queue && picker!=null
    val editable get() = queue && editor!=null
    // Accessed only on the serial network executor, including the last unacknowledged write.
    private var revision = 0L
    private var acknowledged: ListeningPoint? = null
    private var retry: ListeningPoint? = null

    override var ratePercent = 100
        private set
    override var supportsActivity = false
        private set
    var spoken = false
        private set
    private val resumes = mutableMapOf<String, Long>()
    fun takeResume(id: String): Long? = resumes.remove(id)

    var supportsRate = false
        private set

    private val endpoint get() = when { nas -> "/nas/listen"; queue -> "/music/player"; else -> "/listen" }
    var autoNext = true
        private set

    private fun request(body: JSONObject? = null, path: String = endpoint, picture: Boolean = false, credential:String=control): JSONObject {
        val connection = URL("$server/api/v1$path").openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = if(picture) 2500 else 5000
            connection.readTimeout = if(picture) 3500 else 8000
            connection.useCaches = false
            connection.setRequestProperty("Authorization", "Bearer $credential")
            if (body != null) {
                connection.requestMethod = "PUT"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val code = connection.responseCode
            if (code != 200) throw ListeningError(code, when (code) {
                401 -> "收听授权已结束，请重新打开"
                409 -> "其他设备已更新进度，请重新打开"
                404 -> "音频暂缺，请刷新目录"
                else -> "收听服务暂不可用（$code）"
            })
            val text = connection.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
                val result = StringBuilder()
                val buffer = CharArray(8192)
                while (true) {
                    val count = reader.read(buffer)
                    if (count < 0) break
                    if (result.length + count > (if(picture) 144 * 1024 else 4 * 1024 * 1024)) throw IOException("资料超过大小限制")
                    result.append(buffer, 0, count)
                }
                result.toString()
            }
            return JSONObject(text)
        } finally { connection.disconnect() }
    }

    override fun load(): JSONObject = request().also { plan ->
        spoken = plan.optBoolean("spoken")
        supportsActivity = plan.optInt(when {
            spoken -> "spokenActivityVersion"
            nas -> "nasActivityVersion"
            else -> "activityVersion"
        }) >= 1
        if (spoken) {
            val first = plan.getJSONObject("playFrom").getString("chapter")
            val chapters = plan.getJSONArray("chapters")
            for (i in 0 until chapters.length()) {
                val item = chapters.getJSONObject(i)
                val id = item.getString("id")
                val offset = item.optLong("resumeMs")
                if (id != first && offset > 0) resumes[id] = offset
            }
        }
        autoNext = plan.optBoolean("autoNext", true)
        supportsRate = plan.has("ratePercent")
        ratePercent = plan.optInt("ratePercent",100).takeIf { it in rates } ?: 100
        val progress = plan.getJSONObject("progress")
        revision = progress.getLong("revision")
        if (expectedRevision != null && expectedRevision != revision) throw ListeningError(409, "其他设备已更新进度，请从音频库继续")
        if (!progress.isNull("chapter")) acknowledged = ListeningPoint(progress.getString("chapter"),
            progress.getLong("positionMs"), progress.getLong("durationMs"))
    }

    fun playlists(body:JSONObject):JSONObject =
        request(body,"/music/player/playlists",credential=requireNotNull(picker))

    fun editTrack(edit:TrackEdit):Boolean {
        check(editable)
        val body=JSONObject().put("revision",edit.revision).put("track",edit.track)
            .put("current",edit.current).put("op",edit.op)
        val result=request(body,"/music/player/queue",credential=requireNotNull(editor))
        result.optJSONObject("replacement")?.let {
            revision=it.getLong("revision")
            acknowledged=null
            retry=null
        }
        return result.getBoolean("favorite")
    }
    fun updates(revision:Long):JSONObject=request(path="/music/player?since=$revision")
    fun changeMode(mode:String,revision:Long){request(JSONObject().put("mode",mode).put("revision",revision),"/music/player/mode")}
    override fun reportActivity(spans: org.json.JSONArray, chapter:String?) {
        val body=JSONObject().put("spans",spans)
        if(queue)body.put("chapter",chapter)
        if(spoken)body.put("part",chapter)
        request(body,"$endpoint/activity")
    }

    override fun saveRate(percent: Int) {
        if (supportsRate) request(JSONObject().put("percent", percent), endpoint + "/rate")
    }

    override fun save(point: ListeningPoint) {
        fun send(value: ListeningPoint) {
            if (value == acknowledged) return
            retry = value
            val result = request(JSONObject().put("chapter", value.chapter).put("positionMs", value.position)
                .put("durationMs", value.duration).put("revision", revision)
                .apply { if (nas) put("finished", value.finished) })
            revision = result.getLong("revision")
            acknowledged = value
            retry = null
        }
        retry?.let(::send)
        send(point)
    }

    override fun artwork(id:String):String? {
        if(nas || !token.matches(id))return null
        val data=request(path="/play/audio/$stream/$id/art",picture=true)
        return data.optString("art").takeUnless { data.isNull("art") }
    }

    override fun guide(id:String):JSONObject {
        require(token.matches(id))
        return request(path=if (nas) "$endpoint/guide/$id" else "/play/audio/$stream/$id/guide")
    }
    override fun chapterUri(id: String): Uri {
        require(token.matches(id))
        val path = if (nas) "nas/audio" else "play/audio"
        return Uri.parse("$server/api/v1/$path/$stream/$id")
    }

    companion object {
        val rates = listOf(50,75,100,125,150,175,200,250,300)
        val token = Regex("[a-f0-9]{64}")
        fun from(base: String, command: JSONObject, restored: Boolean): ListeningGrant? {
            val uri = Uri.parse(base)
            if (uri.scheme !in listOf("http", "https") || uri.host.isNullOrEmpty() || uri.userInfo != null ||
                !uri.path.isNullOrEmpty() || uri.query != null || uri.fragment != null) return null
            val control = command.optString("control")
            val stream = command.optString("stream")
            if (!token.matches(control) || !token.matches(stream)) return null
            val recovery = command.optString("recovery").takeIf(token::matches)
            val revision = if (restored) command.optLong("revision", -1) else null
            if (restored && (revision == null || revision < 1 || recovery == null)) return null
            val nas = command.optBoolean("nas")
            val queue = command.optBoolean("queue")
            if (nas && queue) return null
            val editor=command.optString("queueEditor").takeIf(token::matches)
            val picker=command.optString("playlistPicker").takeIf(token::matches)
            return ListeningGrant(base, control, stream, recovery, revision, queue, nas, editor, picker)
        }
    }
}
