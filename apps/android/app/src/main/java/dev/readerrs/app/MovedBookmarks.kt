package dev.readerrs.app

import org.json.JSONArray
import org.json.JSONObject

internal class MovedBookmark(val token: String, draft: JSONObject, checked: JSONObject) {
    val record: JSONObject = draft.getJSONObject("record")
    val stamp: String = draft.getString("stamp")
    val expected: String = checked.getString("expected")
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

    private fun inspect(record: JSONObject): JSONObject {
        val row = room.jsonRequest("/me/notebook/restore/preview", archive(record))
            .getJSONArray("items").getJSONObject(0)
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

    fun preview(book: String, token: String): MovedBookmark {
        val draft = room.source("bookmarkDraft", JSONObject().put("id", book).put("token", token))
        return MovedBookmark(token, draft, inspect(draft.getJSONObject("record")))
    }

    fun finish(shown: MovedBookmark, remove: Boolean) {
        val live = preview(shown.book, shown.token)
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
        room.source("bookmarkFinish", live.key().put("current", current))
    }
}
