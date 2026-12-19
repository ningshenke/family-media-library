package dev.readerrs.app

import org.json.JSONArray
import org.json.JSONObject

internal class MovedBookmark(val token: String, draft: JSONObject, checked: JSONObject, val target: JSONObject?) {
    val original: JSONObject = draft.getJSONObject("record")
    val record: JSONObject = target ?: original
    val stamp: String = draft.getString("stamp")
    val changed: Boolean = checked.getString("status") == "changed"
    val expected: String = if (changed) "" else checked.getString("expected")
    val current: JSONObject? = checked.optJSONObject("current")
    val deleting: Boolean = draft.getBoolean("deleting")
    val canRemove: Boolean = deleting && current != null && current.getLong("id") == draft.getLong("serverId")
    val displayPage: Long = checked.optLong("displayPage",record.getLong("page")) + 1
    val book: String = record.getString("book")

    fun key() = JSONObject().put("id", book).put("token", token).put("stamp", stamp)
}

internal class MovedBookmarks(private val room: MovedLibrary) {
    fun list(after: JSONArray?): JSONObject = room.source("bookmarkList", JSONObject().put("after", after))

    private fun archive(record: JSONObject) = JSONObject().put("format", "reader-rs.annotations")
        .put("version", 1).put("offsetUnit", "unicode-scalar").put("endExclusive", true)
        .put("items", JSONArray()).put("bookmarks", JSONArray().put(record))

    private fun inspect(record: JSONObject, allowSearch: Boolean = false): JSONObject {
        val row = room.jsonRequest("/me/notebook/restore/preview", archive(record))
            .getJSONArray("items").getJSONObject(0)
        if (allowSearch && row.getString("status") == "changed") return row
        check(row.getString("status") in listOf("new", "same")) {
            row.optString("reason", "书签原文不一致。") + " 旧书签仍保存在手机。"
        }
        val current = row.optJSONObject("current")
        check(if (row.getString("status") == "same") current != null && current.getLong("id") > 0 &&
            current.getString("quote") == record.getString("quote") else current == null) {
            "新书房未能确认书签。请稍后重试。"
        }
        return row
    }

    fun preview(book: String, token: String, target: JSONObject? = null, stamp: String? = null): MovedBookmark {
        val draft = room.source("bookmarkDraft", JSONObject().put("id", book).put("token", token))
        val adding = !draft.getBoolean("deleting")
        check(stamp == null || draft.getString("stamp") == stamp) { "旧下载已变化，请重新核对。" }
        if (target != null) {
            check(stamp != null && adding && target.getString("book") == book &&
                target.optJSONObject("bookmarkMatch") != null) { "无法使用这个书签位置。" }
        }
        val checked = inspect(target ?: draft.getJSONObject("record"), adding && target == null)
        return MovedBookmark(token, draft, checked, target)
    }

    fun locate(at: MovedBookmark, query: String, cursor: JSONObject?): JSONObject {
        check(!at.deleting && (at.changed || at.target != null))
        check(query.isNotBlank() && query.codePointCount(0, query.length) <= 80) { "请输入 1 到 80 个字符的原文。" }
        check(room.source("bookmarkDraft", at.key()).getString("stamp") == at.stamp) {
            "旧下载已变化，请重新核对。"
        }
        val batch = room.jsonRequest("/me/notebook/restore/locate-bookmark",
            JSONObject().put("book", at.book).put("query", query).put("cursor", cursor))
        val hits = batch.getJSONArray("items")
        for (i in 0 until hits.length()) {
            val hit = hits.getJSONObject(i)
            val context = hit.getJSONObject("bookmarkMatch")
            check(hit.getString("book") == at.book && context.getString("query") == query &&
                context.getString("excerpt").contains(query) && hit.getLong("displayPage") >= 0 &&
                hit.getLong("offset") >= 0 && hit.getLong("page") >= 0 && hit.getString("quote").isNotEmpty()) {
                "新书房返回的位置无效。"
            }
        }
        return batch
    }

    fun finish(shown: MovedBookmark, remove: Boolean) {
        check(!shown.changed) { "请先核对书签的新位置。" }
        val live = preview(shown.book, shown.token, shown.target, shown.stamp)
        check(live.stamp == shown.stamp && live.expected == shown.expected) {
            "手机或新书房的书签已变化，请重新核对。"
        }
        val adding = !live.deleting && live.current == null
        check(!remove || live.canRemove) { "这里已有另一条书签，请保留新书签。" }
        var current = live.current
        if (adding || remove) {
            room.source("bookmarkReserve", live.key())
            if (adding) {
                val choice = JSONObject().put("index", 0).put("expected", live.expected)
                room.jsonRequest("/me/notebook/restore/apply", JSONObject()
                    .put("archive", archive(live.record)).put("choices", JSONArray().put(choice)))
            } else {
                // The ID returned by the exact anchor check is never replaced by
                // the ID from the old phone. Re-created bookmarks get a new ID.
                room.jsonRequest("/me/bookmarks/" + requireNotNull(current).getLong("id"), method = "DELETE")
            }
            current = inspect(live.record).optJSONObject("current")
            check((current != null) == adding) { "新书房的书签已变化，请重新核对。" }
        }
        room.source("bookmarkFinish", live.key().put("current", current).put("relocated", live.target != null))
    }
}
