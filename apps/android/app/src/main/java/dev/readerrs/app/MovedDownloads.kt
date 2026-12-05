package dev.readerrs.app

import android.net.Uri
import org.json.JSONObject

internal class MovedDownloads(private val room: MovedLibrary) {
    fun list(after: String?) = room.source("partialList", JSONObject().put("after", after))

    fun transfer(key: String, generation: String, running: () -> Boolean, report: (Long, Long) -> Unit): String = room.duringTransfer(running) {
        fun source() = JSONObject().put("key", key).put("generation", generation)
        fun active() = check(running() && !Thread.currentThread().isInterrupted) { "已暂停。已复制到新地址的分片可继续使用。" }
        active()
        val job = room.source("partialJob", source())
        val nas = !job.isNull("library")
        val id = Uri.encode(job.getString("id"))
        val kind = job.getString("kind")
        val catalog = room.jsonRequest("/offline/media?kind=" + (if (nas) "nas" else Uri.encode(kind)) + "&id=" + id, method = "GET")
        val items = catalog.getJSONArray("items")
        val file = items.optJSONObject(0)?.takeIf { items.length() == 1 && it.getString("id") == job.getString("id") &&
            it.optString("library") == job.optString("library") }
        if (nas) room.source("partialAccess", source().put("unavailable", file == null))
        check(file != null && file.getString("kind") == kind && file.getString("work") == job.getString("work") &&
            file.optString("collectionId") == job.optString("collectionId")) { "新书房找不到原来的作品或文件，请核对原件及账号权限。" }
        val compatible = job.optBoolean("compatible")
        var picture: String? = null
        val path = when {
            nas -> {
                val base = "/nas/" + Uri.encode(job.getString("library")) + "/files/$id"
                if (job.isNull("subtitle")) "$base/download" else {
                    val subtitle = job.getString("subtitle")
                    check(kind == "video" && Regex("[a-f0-9]{64}").matches(subtitle)) { "旧地址的字幕标识无效。" }
                    val track = "$base/sidecars/$subtitle"
                    val ready = room.jsonRequest("$track/download")
                    picture = ready.getString("name") + " · 原排版"
                    file.put("subtitle", subtitle).put("pictureLabel", picture)
                    "$track/download"
                }
            }
            kind != "video" -> "/offline/media/audio/$id"
            else -> {
                val query = if (compatible) "?compatible=true&picture=selected&styled=true" else "?picture=selected&styled=true"
                val grant = room.jsonRequest("/videos/$id/play$query")
                val src = grant.getString("src")
                check(Regex("/api/v1/play/video/[a-f0-9]{64}").matches(src)) { "新书房返回的影片地址无效。" }
                if (!grant.isNull("pictureLabel")) picture = grant.getString("pictureLabel")
                src.removePrefix("/api/v1")
            }
        }
        val head = room.mediaHeader(path).put("pictureLabel", picture)
        val prefix = job.getLong("bytes")
        check(prefix >= 0 && prefix < head.getLong("size") && (job.isNull("size") && prefix == 0L ||
            job.optLong("size") == head.getLong("size") && job.optString("etag") == head.getString("etag") &&
            job.optString("type") == head.getString("type"))) { "影音文件或播放版本已变化，旧分片保留在手机。请在新地址重新下载这个版本。" }
        active()
        val target = room.destination("transferBegin", JSONObject().put("key",key).put("file",file)
            .put("head",head).put("compatible",compatible))
        var offset = target.getLong("bytes")
        fun position() = JSONObject().put("key",key).put("generation",target.getString("generation")).put("offset",offset)
        report(minOf(offset,prefix),prefix)
        while (offset < prefix) {
            active()
            val count = minOf(256L * 1024, prefix - offset)
            val part = room.source("partialRead", source().put("offset",offset).put("count",count))
            active()
            val length = part.getInt("count")
            check(length in 1..count) { "旧地址的缓存分片不完整。" }
            val saved = room.destination("transferAppend", position().put("data",part.getString("data")).put("count",length))
            check(saved.getLong("bytes") == offset + length) { "新地址的下载位置已变化。" }
            offset += length
            report(offset,prefix)
        }
        active()
        room.destination("transferReady",position()).getString("nonce")
    }
}
