package dev.readerrs.app

import android.app.Service
import android.net.Uri
import android.util.Base64
import androidx.media3.common.C
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSpec
import org.json.JSONArray
import org.json.JSONObject
import java.io.EOFException
import java.io.IOException

internal class DownloadedAudio private constructor(override val server:String,scope:JSONObject,generation:Long):ListeningSource{
    private val loginGeneration=generation
    private val downloadOwner=scope.getString("owner")
    private val loginTag=scope.getString("tag")
    private val firstKey=(if(scope.optBoolean("nas")) "nas" else scope.getString("kind"))+"/"+scope.getString("id")
    private val firstGeneration=scope.getString("gen")

    val grouped = scope.has("sequence")
    val musicQueue = scope.optString("kind") == "music" && !scope.optBoolean("nas") && scope.optString("group") != "hidden"
    fun edit(edit: TrackEdit): JSONObject = bridge.request("queue", JSONObject()
        .put("op", edit.op).put("current", edit.current).put("track", edit.track).put("target", edit.target))
    private val resumes = mutableMapOf<String, Long>()
    fun takeResume(id: String): Long? = resumes.remove(id)
    @Volatile private var albums: List<Pair<String, String>>? = null

    // Hold one matching file per album while the session still needs its data.
    fun anchors(origin:String,generation:Long,owner:String,tag:String,into: JSONArray) {
        if(server!=origin || loginGeneration!=generation || downloadOwner!=owner || loginTag!=tag)return
        // A missing anchor asks storage management to wait while the plan loads.
        val held = albums ?: if (grouped) listOf("" to "") else listOf(firstKey to firstGeneration)
        for ((key,gen) in held) into.put(JSONObject().put("key",key).put("generation",gen))
    }

    private val bridge=InstalledDownloadBridge(server,generation,scope,listOf("offline/sha256.js","offline/device-session.js",
        "offline/store.js","offline/group-cache.js","offline/media-store.js","offline/playlist.js","offline/music-queue.js","offline/activity-meter.js","listening/download.js"))
    override var ratePercent=100
        private set
    var nas=false
        private set
    override val supportsActivity=true
    private var sizes:Map<String,Long> = emptyMap()
    fun open(service:Service)=bridge.open(service)
    fun close()=bridge.close()
    override fun load():JSONObject=bridge.request("plan",JSONObject()).also{ plan->
        nas=plan.optBoolean("nas")
        ratePercent=plan.optInt("ratePercent",100).takeIf{it in ListeningGrant.rates} ?: 100
        val chapters=plan.getJSONArray("chapters")
        if (grouped) {
            val held = mutableMapOf<String, Pair<String, String>>()
            val first = plan.getJSONObject("playFrom").getString("chapter")
            for (i in 0 until chapters.length()) {
                val row = chapters.getJSONObject(i)
                val id = row.getString("id")
                val offset = row.optLong("resumeMs")
                if (first != id && offset > 0) resumes[id] = offset
                held[row.getString("book")] = plan.getString("kind") + "/" + id to row.getString("gen")
            }
            albums = held.values.toList()
        }
        sizes=(0 until chapters.length()).associate{ n->
            val entry=chapters.getJSONObject(n)
            entry.getString("id") to entry.getLong("size")
        }
    }
    override fun guide(id:String):JSONObject = bridge.request("guide",JSONObject().put("chapter",id))
    override fun artwork(id:String):String? {
        if(nas || id !in sizes)return null
        val data=bridge.request("art",JSONObject().put("chapter",id))
        return data.optString("art").takeUnless { data.isNull("art") }
    }
    override fun chapterUri(id:String):Uri {
        require(id in sizes)
        return Uri.parse("family-download://audio/$id")
    }
    override fun save(point:ListeningPoint){
        bridge.request("save",JSONObject().put("chapter",point.chapter).put("positionMs",point.position).put("durationMs",point.duration).put("finished",point.finished))
    }
    fun check(chapter:String){bridge.request("check",JSONObject().put("chapter",chapter))}
    override fun saveRate(percent:Int){bridge.request("rate",JSONObject().put("percent",percent))}
    override fun reportActivity(spans:JSONArray,chapter:String?){
        if(chapter!=null)bridge.request("time",JSONObject().put("spans",spans).put("chapter",chapter))
    }

    // Byte offsets come from Media3's extractor and seeks. Keep one bounded IPC block per source.
    @androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
    inner class Source:BaseDataSource(false){
        private var location:Uri?=null
        private var chapter=""
        private var offset=0L
        private var remaining=0L
        private var buffer=ByteArray(0)
        private var cursor=0
        override fun getUri():Uri?=location
        override fun open(dataSpec:DataSpec):Long{
            transferInitializing(dataSpec)
            val id=dataSpec.uri.lastPathSegment ?: throw IOException("缺少章节编号")
            val size=sizes[id] ?: throw IOException("章节不在本机播放列表中")
            if(dataSpec.uri!=chapterUri(id) || dataSpec.position>size)throw EOFException("下载音频范围无效")
            offset=dataSpec.position
            remaining=size-offset
            if(dataSpec.length!=C.LENGTH_UNSET.toLong())remaining=minOf(remaining,dataSpec.length)
            chapter=id;location=dataSpec.uri
            transferStarted(dataSpec)
            return remaining
        }
        override fun read(target:ByteArray,start:Int,length:Int):Int{
            if(length==0)return 0
            if(remaining==0L)return C.RESULT_END_OF_INPUT
            if(cursor>=buffer.size){
                val count=minOf(remaining,128L*1024).toInt()
                val result=bridge.request("read",JSONObject().put("chapter",chapter).put("offset",offset).put("count",count))
                buffer=Base64.decode(result.getString("bytes"),Base64.NO_WRAP)
                if(buffer.isEmpty() || buffer.size>count)throw EOFException("设备上的音频分片不完整")
                cursor=0
            }
            val count=minOf(length,buffer.size-cursor)
            buffer.copyInto(target,start,cursor,cursor+count);cursor+=count;offset+=count;remaining-=count
            bytesTransferred(count)
            return count
        }
        override fun close(){
            if(location!=null){location=null;transferEnded()}
            buffer=ByteArray(0);cursor=0;remaining=0
        }
    }
    companion object{
        fun from(origin:Uri,msg:JSONObject,generation:Long):DownloadedAudio? {
            val scope=msg.optJSONObject("scope") ?: return null
            if (scope.has("sequence") && (scope.optBoolean("nas") ||
                !Regex("[a-f0-9]{64}").matches(scope.optString("sequence")) ||
                !Regex("-?[1-9][0-9]{0,15}").matches(scope.optString("group")))) return null
            if(generation<=0 || scope.optString("kind") !in setOf("music","audiobook") ||
                !ListeningGrant.token.matches(scope.optString("id")) || !ListeningGrant.token.matches(scope.optString("tag")) ||
                !Regex("[a-f0-9]{32}").matches(scope.optString("gen")) ||
                !Regex("[a-f0-9]{32}/[0-9]+").matches(scope.optString("owner")))return null
            return DownloadedAudio(origin.toString(),scope,generation)
        }
    }
}
