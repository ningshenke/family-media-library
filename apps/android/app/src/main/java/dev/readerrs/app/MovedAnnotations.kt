package dev.readerrs.app

import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject

internal class MovedAnnotation(val book: String, val key: String, val draft: JSONObject, val record: JSONObject, val checked: JSONObject) {
    val relocated: Boolean get() = record.getInt("offset") != draft.getJSONObject("record").getInt("offset") ||
        record.getInt("page") != draft.getJSONObject("record").getInt("page")
    val current: JSONObject? get() = checked.optJSONObject("current")
    val deleting: Boolean get() = draft.getBoolean("deleting")
    val status: String get() = checked.getString("status")
    val stamp: String get() = draft.getString("stamp")
    val expected: String get() = checked.getString("expected")
    val canDelete: Boolean get() = current != null && current!!.getLong("id") == draft.optLong("serverId", -1)
    val alreadyApplied: Boolean get() = if (deleting) current == null else status == "same"
}

internal class MovedAnnotations(private val room: MovedLibrary) {
    fun list(after: JSONArray?): JSONObject = room.source("noteList", JSONObject().put("after", after))

    private fun archive(record: JSONObject) = JSONObject().put("format", "reader-rs.annotations")
        .put("version", 1).put("offsetUnit", "unicode-scalar").put("endExclusive", true)
        .put("items", JSONArray().put(record))

    private fun inspect(record: JSONObject): JSONObject {
        val check = room.jsonRequest("/me/notebook/restore/preview", archive(record)).getJSONArray("items").getJSONObject(0)
        check(check.getString("status") in listOf("new", "same", "conflict", "changed")) {
            check.optString("reason", "此摘录无法在新书房定位。") + " 旧草稿仍保存在手机。"
        }
        return check
    }

    fun preview(book: String, key: String, target: JSONObject? = null, stamp: String? = null): MovedAnnotation {
        val draft = room.source("noteDraft", JSONObject().put("id", book).put("key", key).put("stamp", stamp))
        val record = draft.getJSONObject("record").let { JSONObject(it.toString()) }
        if (target != null) {
            val length = record.getInt("endOffset") - record.getInt("offset")
            val offset = target.getInt("offset")
            record.put("page", target.getInt("page")).put("offset", offset).put("endOffset", Math.addExact(offset, length))
        }
        return MovedAnnotation(book, key, draft, record, inspect(record))
    }

    fun search(shown: MovedAnnotation, cursor: JSONObject?): JSONObject {
        check(!shown.deleting && shown.status == "changed")
        room.source("noteDraft", JSONObject().put("id", shown.book).put("key", shown.key).put("stamp", shown.stamp))
        val quote = shown.record.getString("quote")
        val start = StringBuilder()
        var leading = 0
        var letters = 0
        var pos = 0
        while (pos < quote.length && letters < 200) {
            val cp = quote.codePointAt(pos)
            val space = Character.isWhitespace(cp) || Character.isSpaceChar(cp) || cp == 0x85
            if (!space) letters++ else if (letters == 0) leading++
            start.appendCodePoint(cp)
            pos += Character.charCount(cp)
        }
        check(letters > 0) { "摘录只有空白字符，无法按文字查找。" }
        val batch = room.jsonRequest("/books/" + Uri.encode(shown.book) + "/search",
            JSONObject().put("query", start.toString()).put("cursor", cursor))
        val choices = JSONArray()
        val hits = batch.getJSONArray("items")
        for (i in 0 until hits.length()) {
            val hit = hits.getJSONObject(i)
            val at = hit.getJSONObject("start")
            val offset = at.getInt("offset") - leading
            if (offset >= 0 && at.getInt("page") == hit.getJSONObject("end").getInt("page"))
                choices.put(JSONObject().put("page", at.getInt("page")).put("offset", offset)
                    .put("excerpt", hit.getString("excerpt")))
        }
        return JSONObject().put("items", choices).put("next", batch.optJSONObject("next"))
    }

    fun finish(shown: MovedAnnotation, usePhone: Boolean): Boolean {
        check(shown.status != "changed") { "请先核对新的原文位置。" }
        val live = preview(shown.book, shown.key, shown.record, shown.stamp)
        check(live.stamp == shown.stamp && live.expected == shown.expected) { "手机或新书房的批注已变化，请重新核对。" }
        var remote = live.current
        if (usePhone && !live.alreadyApplied) {
            if (live.deleting) {
                check(live.canDelete) { "该摘录已关联另一条批注，请保留新书房记录。" }
                val row = requireNotNull(remote)
                room.jsonRequest("/me/annotations/" + row.getLong("id") + "?revision=" + row.getLong("revision"), method = "DELETE")
            } else {
                val choice = JSONObject().put("index", 0).put("replace", live.status == "conflict").put("expected", live.expected)
                room.jsonRequest("/me/notebook/restore/apply", JSONObject().put("archive", archive(live.record))
                    .put("choices", JSONArray().put(choice)))
            }
            // A lost reply is safe to retry. The exact anchor, content and current revision are read back.
            val saved = inspect(live.record)
            check(saved.getString("status") == if (live.deleting) "new" else "same") {
                "新书房的批注再次变化，手机草稿已保留。"
            }
            remote = saved.optJSONObject("current")
        }
        return room.source("noteFinish", JSONObject().put("id", live.book).put("key", live.key)
            .put("stamp", live.stamp).put("current", remote)
            .put("relocated", live.relocated)
            .put("keepCopy", live.relocated || (!usePhone && !live.deleting && live.status != "same"))).getBoolean("separateCopy")
    }
}
