package dev.readerrs.app

import org.json.JSONObject

// Old downloads stay in the original storage partition. Only the selected
// account's stable IDs and explicit choices are sent to the verified new host.
internal class MovedGroups(private val room: MovedLibrary) {
    private val changed = "整理设置已变化，请重新核对。"

    fun review(): JSONObject {
        room.identify()
        room.destination("groupCheck", JSONObject())
        return read(null)
    }

    private fun read(expected: String?): JSONObject {
        var result = room.source("groupBegin", JSONObject().put("stamp", expected))
        var revision: String? = null
        while (result.has("items")) {
            val request = JSONObject().put("items", result.getJSONArray("items")).put("revision", revision)
            val query = "?visibility=1&availability=1&comics=1&issueGuides=1&issueKeys=1&sequence=1&rosters=1&conversion=1&transfers=1&covers=1&coverEdits=1" + if (revision == null) "&directory=1&manage=1" else ""
            val reply = room.organizer(request, query)
            revision = reply.getString("revision")
            result = room.source("groupPage", JSONObject().put("reply", reply))
        }
        check(expected == null || result.optString("stamp") == expected) { changed }
        return result
    }

    fun finish(shown: JSONObject, keep: Boolean, names: JSONObject) {
        room.destination("groupCheck", JSONObject())
        val stamp = shown.getString("stamp")
        val rev = shown.getString("revision")
        val confirm = JSONObject().put("stamp", stamp).put("revision", rev)
        if (keep) {
            val staged = room.source("groupStage", confirm.put("names", names))
            val changes = staged.getJSONArray("changes")
            val response = room.organizer(JSONObject().put("revision", rev).put("changes", changes))
            val next = response.getString("revision")
            check(next != rev) { changed }
            val verified = read(staged.getString("stamp"))
            check(verified.getString("revision") == next) { changed }
            confirm.put("stamp", verified.getString("stamp")).put("revision", next).put("changes", changes)
        } else {
            // Adoption changes only the old cache. Re-read first so a remote
            // edit made while the dialog was open cannot be silently adopted.
            val verified = read(stamp)
            check(verified.getString("revision") == rev) { changed }
        }
        room.source("groupFinish", confirm)
    }
}
