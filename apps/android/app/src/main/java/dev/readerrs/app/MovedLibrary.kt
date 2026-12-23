package dev.readerrs.app

import android.content.SharedPreferences
import android.net.Uri
import android.util.JsonReader
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

internal data class BookPoint(val page: Int, val offset: Int, val revision: Long) {
    fun json() = JSONObject().put("page", page).put("offset", offset).put("revision", revision)
    fun label() = "第 ${page + 1} 页 · 字符位置 $offset"
    fun matches(other: BookPoint) = page == other.page && offset == other.offset
    companion object {
        fun from(value: JSONObject) = BookPoint(value.getInt("page"), value.getInt("offset"), value.getLong("revision"))
    }
}

internal data class MovedPoint(val id: String, val stamp: String, val pageHash: String,
                              val local: BookPoint, val remote: BookPoint)

internal class MovedLibrary(private val address: String, private val old: InstalledDownloadBridge,
                                  private val current: InstalledDownloadBridge, private val matches: SharedPreferences,
                                  private val pair: String) {
    private var token = ""
    private var owner = ""
    private var destinationTag = ""
    private var sourceTag = ""
    private var transferRunning: (() -> Boolean)? = null
    @Volatile private var activeTransfer: HttpURLConnection? = null

    fun <T> duringTransfer(running: () -> Boolean, work: () -> T): T {
        transferRunning = running
        try { return work() }
        catch (e: Exception) {
            if (!running()) throw IOException("已暂停。已复制到新地址的分片可以继续使用。", e)
            throw e
        } finally { transferRunning = null }
    }

    fun cancelTransfer() {
        val connection = activeTransfer ?: return
        Thread { connection.disconnect() }.start()
    }

    private fun currentLogin() = current.request("session", JSONObject()).getString("token")

    private fun <T> connected(path: String, payload: JSONObject?, method: String, read: (HttpURLConnection) -> T): T {
        val connection = URL("$address/api/v1$path").openConnection() as HttpURLConnection
        try {
            transferRunning?.let { running ->
                activeTransfer = connection
                if (!running() || Thread.currentThread().isInterrupted) throw IOException("已暂停接续。")
            }
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 7000
            connection.readTimeout = when {
                method == "POST" && path.endsWith("/download") && path.startsWith("/nas/") -> 3 * 60 * 60 * 1000
                method == "HEAD" -> 120000
                else -> 15000
            }
            connection.requestMethod = method
            if (!path.startsWith("/play/video/")) connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setRequestProperty("Accept-Encoding", "identity")
            if (payload != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            }
            val status = connection.responseCode
            if (status !in 200..299) throw IOException(when (status) {
                401 -> "新地址登录已失效，请重新登录。"
                400 -> if (path == "/me/organizer/copies") "有文件或分组无法保存。旧设置仍在，请升级服务器或重新核对。" else "新书房返回 HTTP 400。"
                403 -> "此账号无法使用这项内容。"
                404 -> when {
                    path.endsWith("/restore/locate-bookmark") -> "请确认能访问原书，重找书签需要 0.255.19 或更新的服务端。"
                    path.startsWith("/me/notebook/restore/") -> "恢复书签或批注需要更新家庭库服务端。"
                    else -> "此账号无法使用这项内容。"
                }
                409 -> "记录已变化，请重新核对。"
                else -> "新书房返回 HTTP $status。"
            })
            return read(connection)
        } finally { activeTransfer = null; connection.disconnect() }
    }

    private fun <T> response(path: String, payload: JSONObject?, method: String, read: (InputStream) -> T): T =
        connected(path, payload, method) { it.inputStream.use(read) }

    fun mediaHeader(path: String): JSONObject {
        check(owner.isNotEmpty() && currentLogin() == token) { "新地址登录已变化，请重新核对。" }
        return connected(path, null, "HEAD") { c ->
            val etag = c.getHeaderField("ETag").orEmpty()
            val type = c.contentType.orEmpty()
            check(c.contentLengthLong > 0 && etag.startsWith('"') && etag.endsWith('"') &&
                (type.startsWith("video/") || type.startsWith("audio/"))) { "新书房未返回可核对的影音版本。" }
            JSONObject().put("size", c.contentLengthLong).put("etag", etag).put("type", type)
        }
    }

    private fun <T> request(path: String, payload: JSONObject?, method: String, read: (JsonReader) -> T): T =
        response(path, payload, method) { stream -> JsonReader(stream.bufferedReader(Charsets.UTF_8)).use(read) }

    fun jsonRequest(path: String, payload: JSONObject? = null, method: String = "POST"): JSONObject {
        check(owner.isNotEmpty() && currentLogin() == token) { "新地址的账号已切换，请重新核对。" }
        return response(path, payload, method) { stream ->
            val limit = if (path.startsWith("/me/organizer/copies?")) 2 * 1024 * 1024 else 256 * 1024
            val text = StringBuilder()
            val reader = stream.bufferedReader(Charsets.UTF_8)
            val block = CharArray(4096)
            while (true) {
                val count = reader.read(block)
                if (count < 0) break
                check(text.length + count <= limit) { "核对回复过大。" }
                text.append(block, 0, count)
            }
            if (method == "DELETE" && text.isEmpty()) JSONObject() else JSONObject(text.toString())
        }
    }

    // Read only the requested scalar fields. A full title may have a very large table of contents.
    private fun fields(input: JsonReader, vararg names: String): JSONObject {
        val result = JSONObject()
        input.beginObject()
        while (input.hasNext()) {
            val name = input.nextName()
            if (name in names) result.put(name, input.nextString()) else input.skipValue()
        }
        input.endObject()
        return result
    }

    private fun proof(profile: JSONObject, currentTag: String) = JSONArray().put(profile.getString("owner"))
        .put(profile.getString("tag")).put(currentTag).toString()

    fun allowOldShelf() {
        val profile = old.request("identity", JSONObject())
        val currentTag = current.request("tag", JSONObject()).getString("tag")
        if (matches.getString(pair, null) != proof(profile, currentTag)) identify()
    }

    fun identify(): String {
        owner = ""
        val profile = old.request("identity", JSONObject())
        val login = current.request("session", JSONObject())
        token = login.getString("token")
        val remote = request("/offline/identity", null, "GET") { fields(it, "instance", "account", "version") }
        val expected = remote.getString("instance") + "/" + remote.getLong("account")
        check(remote.getInt("version") == 1 && expected == profile.getString("owner")) {
            "新地址的书房或账号与旧下载不一致。请登录搬迁前的同一账号。"
        }
        val binding = proof(profile, login.getString("tag"))
        check(currentLogin() == token) { "新地址的账号已切换，请重新核对。" }
        check(matches.edit().putString(pair, binding).commit()) { "手机未能保存换址确认，请重试。" }
        sourceTag = profile.getString("tag")
        destinationTag = login.getString("tag")
        owner = expected
        return profile.getString("name")
    }

    fun source(op: String, input: JSONObject = JSONObject()): JSONObject {
        check(owner.isNotEmpty() && currentLogin() == token) { "新地址的账号已切换，请重新核对。" }
        if (op.startsWith("group")) input.put("sourceTag", sourceTag)
        return old.request(op, input.put("owner", owner))
    }

    fun destination(op: String, input: JSONObject): JSONObject {
        check(owner.isNotEmpty())
        return current.request(op, input.put("owner", owner).put("tag", destinationTag))
    }

    fun matchesLogin(account: String, tag: String) = owner.isNotEmpty() && owner == account && destinationTag == tag

    fun organizer(input: JSONObject, query: String? = null): JSONObject {
        val result = jsonRequest("/me/organizer/copies" + (query ?: ""), input.put("owner", owner),
            if (query == null) "PUT" else "POST")
        check(result.getString("owner") == owner && currentLogin() == token) { "新地址登录已变化，请重新核对。" }
        return result
    }

    fun pending(): JSONArray = source("list").getJSONArray("items")

    private fun book(id: String) = "/books/" + Uri.encode(id)

    fun preview(id: String): MovedPoint {
        val local = source("point", JSONObject().put("id", id))
        val point = BookPoint.from(local)
        val page = request(book(id) + "/offline/pages", JSONObject().put("pages", JSONArray().put(point.page))
            .put("comicImages", true).put("publicationImages", true), "POST") { input ->
            var checked: JSONObject? = null
            input.beginObject()
            while (input.hasNext()) {
                if (input.nextName() == "pages") {
                    input.beginArray()
                    checked = fields(input, "page", "sha256")
                    input.endArray()
                } else input.skipValue()
            }
            input.endObject()
            requireNotNull(checked)
        }
        val digest = local.getString("sha256")
        check(page.getInt("page") == point.page && page.getString("sha256") == digest) {
            "此页原文已变化，旧下载的位置保留在手机。"
        }
        val remote = request(book(id), null, "GET") { BookPoint.from(fields(it, "page", "offset", "revision")) }
        return MovedPoint(id, local.getString("stamp"), digest, point, remote)
    }

    fun finish(shown: MovedPoint, usePhone: Boolean) {
        // Re-read both ends after the choice. The normal progress endpoint also checks the revision at commit.
        val latest = preview(shown.id)
        check(latest == shown) { "手机或服务器上的位置已变化，请重新核对。" }
        val choice = if (usePhone && !shown.local.matches(shown.remote)) {
            check(currentLogin() == token) { "新地址的账号已切换。" }
            val body = shown.local.copy(revision = shown.remote.revision).json()
            val rev = request(book(shown.id) + "/progress", body, "PUT") { fields(it, "revision").getLong("revision") }
            shown.local.copy(revision = rev)
        } else shown.remote
        source("finish", JSONObject().put("id", shown.id).put("stamp", shown.stamp).put("remote", choice.json()))
    }
}
