package dev.readerrs.app

import android.net.Uri
import org.json.JSONObject
import java.util.Locale

private fun JSONObject.optional(name: String): String? = if (isNull(name)) null else getString(name)

internal data class PlaybackPoint(val chapter: String?, val position: Long, val duration: Long, val revision: Long,
                                  val finished: Boolean, val workRevision: Long?, val collection: String?) {
    fun label(title: String): String {
        if (chapter == null || revision == 0L && position == 0L && duration == 0L) return "尚无播放记录"
        val seconds = position / 1000
        val time = String.format(Locale.ROOT, "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
        return listOf(title, time, if (finished) "已播完" else "").filter(String::isNotEmpty).joinToString(" · ")
    }
    fun json() = JSONObject().put("chapter", chapter ?: JSONObject.NULL).put("positionMs", position)
        .put("durationMs", duration).put("finished", finished).put("revision", revision)
        .put("collectionId", collection).put("workRevision", workRevision)

    companion object {
        fun read(row: JSONObject, fallbackChapter: String? = null) = PlaybackPoint(row.optional("chapter") ?: fallbackChapter,
            row.getLong("positionMs"), row.getLong("durationMs"), row.getLong("revision"), row.optBoolean("finished"),
            if (row.isNull("workRevision")) null else row.getLong("workRevision"), row.optional("collectionId"))
    }
}

internal data class MovedPlayback(val key: String, val kind: String, val library: String?, val stamp: String,
    val title: String, val collection: String, val remoteTitle: String, val resumeTitle: String?,
    val resumeId: String?, val replay: Boolean, val local: PlaybackPoint, val remote: PlaybackPoint) {
    val matches: Boolean get() {
        if (local.chapter != remote.chapter || local.position != remote.position) return false
        if (library == null) return local.duration == remote.duration
        return local.finished == remote.finished && (local.workRevision == remote.workRevision ||
            (!local.finished && !replay && resumeId == local.chapter))
    }
}

internal class MovedMedia(private val room: MovedLibrary) {
    fun list(after: String?) = room.source("mediaList", JSONObject().put("after", after))

    private fun catalog(kind: String, id: String): JSONObject? {
        val rows = room.jsonRequest("/offline/media?kind=" + Uri.encode(kind) + "&id=" + Uri.encode(id), method = "GET")
            .getJSONArray("items")
        return rows.optJSONObject(0)?.takeIf { rows.length() == 1 && it.getString("id") == id }
    }

    fun preview(key: String): MovedPlayback {
        val input = JSONObject().put("key", key)
        val draft = room.source("mediaPoint", input)
        val local = PlaybackPoint.read(draft)
        val id = requireNotNull(local.chapter)
        val kind = draft.getString("kind")
        val library = draft.optional("library")
        val work = draft.getString("work")
        val file = catalog(if (library == null) kind else "nas", id)
        if (library != null) room.source("mediaAccess", JSONObject().put("key", key)
            .put("unavailable", file == null || file.optional("library") != library))
        check(file != null && file.getString("kind") == kind && file.getString("work") == work &&
            file.optional("library") == library && file.optional("collectionId") == local.collection) {
            "当前账号找不到原来的文件或所属作品。手机进度仍可稍后核对。"
        }
        val remote = PlaybackPoint.read(file.getJSONObject("progress"))
        val title = file.getString("title")
        val remoteTitle = when (remote.chapter) {
            null -> ""
            id -> title
            else -> catalog(kind, remote.chapter)?.takeIf { it.getString("work") == work }?.getString("title") ?: "原曲目或章节已下架"
        }
        val album = library?.let { room.jsonRequest("/nas/" + Uri.encode(it) + "/works/" +
            Uri.encode(requireNotNull(local.collection)), method = "GET") }
        val resume = album?.getJSONObject("resume")
        return MovedPlayback(key, kind, library, draft.getString("stamp"), title, file.getString("collection"),
            remoteTitle, resume?.getString("name"), resume?.getString("id"), album?.optBoolean("replay") == true, local, remote)
    }

    fun finish(shown: MovedPlayback, usePhone: Boolean) {
        val at = preview(shown.key)
        check(at == shown) { "手机或新书房的影音进度已变化，请重新核对。" }
        val local = at.local
        val remote = at.remote
        val writing = usePhone && !at.matches
        val chosen = if (writing) {
            val path = when {
                at.library != null -> "/nas/" + Uri.encode(at.library) + "/files/" + Uri.encode(local.chapter) + "/download-progress"
                at.kind == "video" -> "/videos/" + Uri.encode(local.chapter) + "/progress"
                else -> "/offline/media/audio-progress"
            }
            val body = local.copy(revision = remote.revision, workRevision = remote.workRevision).json()
            PlaybackPoint.read(room.jsonRequest(path, body, "PUT"), local.chapter)
        } else remote
        room.source("mediaFinish", JSONObject().put("key", at.key).put("stamp", at.stamp).put("revision", local.revision)
            .put("workRevision", local.workRevision).put("remote", chosen.json())
            .put("written", writing && at.library != null && local.workRevision == remote.workRevision))
    }
}
