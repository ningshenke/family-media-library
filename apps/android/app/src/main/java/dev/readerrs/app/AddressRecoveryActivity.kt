package dev.readerrs.app

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.SharedPreferences
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Bundle
import android.text.InputFilter
import android.view.View
import android.widget.EditText
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

class AddressRecoveryActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var rows: LinearLayout
    private lateinit var status: TextView
    private lateinit var current: String
    private var source = ""
    private var storage: RecoveryStorage? = null
    private var positions: MovedLibrary? = null
    private var busy = false

    companion object {
        fun oldAddresses(prefs: SharedPreferences, current: String) = prefs.all.entries
            .filter { it.key.startsWith("loginGeneration:") && (it.value as? Long ?: 0L) > 0 }
            .map { it.key.removePrefix("loginGeneration:") }.filter { it != current }.sorted()
    }

    private val pine = Color.rgb(23, 99, 84)
    private val ink = Color.rgb(29, 48, 46)
    private val secondary = Color.rgb(73, 94, 88)
    private lateinit var addressLabel: TextView
    private fun dp(value: Int) = (value * resources.displayMetrics.density + .5f).toInt()

    private fun surface(fill: Int, border: Int) = GradientDrawable().apply {
        setColor(fill)
        setStroke(dp(1), border)
        cornerRadius = dp(12).toFloat()
    }

    private fun actionButton(label: String, primary: Boolean = false) = Button(this).apply {
        text = label
        textSize = 16f
        isAllCaps = false
        setTextColor(if (primary) Color.WHITE else pine)
        val fill = if (primary) surface(pine, pine) else surface(Color.WHITE, Color.rgb(210, 221, 214))
        background = RippleDrawable(ColorStateList.valueOf(0x25237965), fill, null)
        minHeight = dp(48)
        setPadding(dp(12), dp(8), dp(12), dp(8))
        layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(4) }
    }

    private fun section(title: String) {
        rows.addView(TextView(this).apply {
            text = title
            setTextColor(ink)
            textSize = 16f
            setTypeface(typeface, Typeface.BOLD)
            setPadding(0, dp(11), 0, dp(2))
        })
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = getSharedPreferences("server", MODE_PRIVATE)
        current = prefs.getString("baseUrl", null) ?: run { finish(); return }
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(18)
            setPadding(pad, pad, pad, pad)
        }
        val scroll = ScrollView(this).apply { fitsSystemWindows = true; addView(layout) }
        setContentView(scroll)
        layout.addView(TextView(this).apply {
            text = "换址后找回旧下载"
            textSize = 23f
            setTextColor(ink)
            setTypeface(typeface, Typeface.BOLD)
            setPadding(0, 0, 0, dp(9))
        })
        val addresses = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = surface(Color.rgb(232, 242, 235), Color.rgb(221, 235, 226))
            setPadding(dp(14), dp(8), dp(14), dp(8))
        }
        layout.addView(addresses)
        addresses.addView(TextView(this).apply {
            text = "新地址　$current"
            setTextColor(ink)
            textSize = 15f
        })
        addressLabel = TextView(this).apply {
            setTextColor(secondary)
            textSize = 15f
            setPadding(0, dp(4), 0, dp(4))
            text = "选择曾在这台手机上下载过内容的地址。"
        }
        addresses.addView(addressLabel)
        addresses.addView(actionButton("选择旧地址").apply {
            setOnClickListener {
                if (busy) return@setOnClickListener
                val choices = oldAddresses(prefs, current).toTypedArray()
                AlertDialog.Builder(this@AddressRecoveryActivity).setTitle("下载原来保存在哪个地址？")
                    .setItems(choices) { _, index -> select(choices[index]) }.show()
            }
        })
        status = TextView(this).apply {
            setTextColor(pine)
            textSize = 15f
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            minHeight = 0
            includeFontPadding = false
        }
        layout.addView(status)
        rows = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        layout.addView(rows)
        oldAddresses(prefs, current).singleOrNull()?.let { select(it) }
    }

    private fun button(title: String, primary: Boolean = false, action: () -> Unit) {
        rows.addView(actionButton(title, primary).apply {
            setOnClickListener { if (!busy) action() }
        })
    }

    private fun <T> work(message: String, task: () -> T, success: (T) -> Unit) {
        if (busy) return
        busy = true
        status.text = message
        worker.execute {
            val result = runCatching(task)
            runOnUiThread {
                if (!isFinishing && !isDestroyed) {
                    busy = false
                    result.onSuccess(success).onFailure { status.text = it.message ?: "请检查连接后重试。" }
                }
            }
        }
    }

    private fun select(address: String) {
        storage?.close()
        source = address
        storage = RecoveryStorage(this,source,current)
        positions = storage!!.room
        actions()
    }

    private fun actions() {
        addressLabel.text = "旧地址　$source"
        status.text = ""
        rows.removeAllViews()
        button("打开旧地址的离线书房", primary = true) {
            val sync = positions ?: return@button
            work("正在确认旧下载的账号…", { sync.allowOldShelf() }) {
                status.text = "旧下载可在离线书房打开。"
                startActivity(Intent(this, ReadingActivity::class.java).putExtra("server", source)
                    .putExtra("loginGeneration", getSharedPreferences("server", MODE_PRIVATE).getLong("loginGeneration:$source", 0))
                    .putExtra("offline", true).putExtra("storedDownloadsOnly", true))
            }
        }
        section("个人整理和进度")
        button("核对分组与隐藏") { showGroups() }
        button("核对待同步的阅读位置") { refresh() }
        button("核对待同步的书签") { showBookmarks() }
        button("核对待同步的批注") { showNotes() }
        button("核对待同步的影音进度") { showMedia() }
        section("接续和复制下载")
        button("接续未完成的影音下载") { showDownloads() }
        button("接续未完成的电子书下载") { showBookDownloads(completed = false) }
        button("复制已下载的电子书") { showBookDownloads(completed = true) }
    }

    private fun resultList() {
        rows.removeAllViews()
        button("返回换址选项") { actions() }
        status.post { status.requestRectangleOnScreen(android.graphics.Rect(0, 0, status.width, status.height)) }
    }

    private fun showGroups() {
        val groups = MovedGroups(positions ?: return)
        actions()
        work("正在核对旧下载和新书房的分组…", { groups.review() }) { data ->
            if (data.optBoolean("empty")) {
                status.text = "旧地址没有可核对的下载分组。"
                return@work
            }
            val edits = data.getJSONArray("rows")
            val matched = data.getInt("matched")
            val skipped = (0 until edits.length()).count { edits.getJSONObject(it).getBoolean("skip") }
            val valid = edits.length() - skipped
            val pad = dp(18)
            val panel = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(pad, pad / 2, pad, pad)
            }
            fun line(body: String, heading: Boolean = false) {
                panel.addView(TextView(this).apply {
                    text = body
                    textSize = if (heading) 17f else 15f
                    setTextColor(if (heading) ink else secondary)
                    setPadding(0, if (heading) pad else pad / 4, 0, 0)
                    if (heading) setTypeface(typeface, Typeface.BOLD)
                })
            }
            val fields = mutableMapOf<String, EditText>()
            if (edits.length() == 0) {
                line(if (matched > 0) "新书房已有这 $matched 项设置。确认后清除旧地址的待同步标记。"
                    else "旧地址没有待同步的整理设置。可以用新书房的设置刷新旧下载。")
            } else {
                line("待核对 ${edits.length()} 项 · 一致 $matched 项")
                if (data.getBoolean("changed")) line("新书房也改过整理设置，请逐项核对。")
                if (data.getBoolean("tags")) line("隐藏或恢复标签会影响自己账号下所有带该标签的文件。")
                for (i in 0 until edits.length()) {
                    val row = edits.getJSONObject(i)
                    line(row.getString("name"), true)
                    line(row.getString("detail"))
                    if (row.getBoolean("skip")) line("此项无法提交，将跳过。")
                    val id = row.getString("rename")
                    if (id.isNotEmpty()) {
                        val field = EditText(this).apply {
                            hint = "新分组名称"
                            setSingleLine(true)
                            filters = arrayOf(InputFilter.LengthFilter(60))
                        }
                        panel.addView(field)
                        fields[id] = field
                    }
                }
            }
            val title = "核对分组与隐藏"
            status.text = title
            fun apply(keep: Boolean) {
                val names = JSONObject()
                if (keep) fields.forEach { (key, field) -> names.put(key, field.text.toString().trim()) }
                work("正在确认分组与隐藏设置…", { groups.finish(data, keep, names) }) {
                    actions()
                    status.text = if (keep) "已同步 $valid 项整理设置。新地址的离线书房联网后可刷新。"
                        else "旧下载已采用新书房的整理设置。"
                }
            }
            fun confirm(keep: Boolean) {
                if (edits.length() == 0) { apply(false); return }
                val text = if (keep) "将 $valid 项旧地址的选择写入新书房。" +
                    (if (skipped > 0) "同时放弃无法提交的 $skipped 项修改。" else "")
                    else "放弃旧地址的 ${edits.length()} 项本机更改，采用新书房设置。"
                AlertDialog.Builder(this).setTitle("确认整理选择").setMessage(text + "下载文件会保留。")
                    .setPositiveButton("确认") { _, _ -> apply(keep) }
                    .setNegativeButton("取消", null).show()
            }
            val dialog = AlertDialog.Builder(this).setTitle(title)
                .setView(ScrollView(this).apply { addView(panel) })
                .setNegativeButton("稍后", null)
            if (valid > 0) dialog.setPositiveButton("保留手机", null)
            dialog.setNeutralButton(if (edits.length() > 0) "采用新书房" else "确认刷新") { _, _ -> confirm(false) }
            val shown = dialog.show()
            if (valid > 0) shown.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val blank = fields.values.firstOrNull { it.text.isBlank() }
                if (blank != null) {
                    blank.error = "请为同名分组输入新名称"
                    blank.requestFocus()
                } else {
                    shown.dismiss()
                    confirm(true)
                }
            }
        }
    }

    private fun refresh(prefix: String = "") {
        val sync = positions ?: return
        actions()
        work("正在核对书房和账号…", { sync.identify() to sync.pending() }) { (name, pending) ->
            status.text = prefix + "「$name」有 ${pending.length()} 本书的位置待同步。"
            if (pending.length() > 0) resultList()
            for (i in 0 until pending.length()) {
                val item = pending.getJSONObject(i)
                val title = item.getString("title")
                button(title) {
                    work("正在核对原文和两处位置…", { sync.preview(item.getString("id")) }) { at ->
                        val message = "手机：${at.local.label()}\n新书房：${at.remote.label()}" +
                            if (at.local.revision != at.remote.revision && !at.local.matches(at.remote))
                                "\n服务器记录也有变化，请选择要继续的位置。" else ""
                        val dialog = AlertDialog.Builder(this).setTitle(title).setMessage(message)
                            .setNegativeButton("稍后", null)
                        fun save(local: Boolean) {
                            work("正在保存位置…", { sync.finish(at, local) }) { refresh("位置已确认。") }
                        }
                        if (at.local.matches(at.remote)) dialog.setPositiveButton("确认已同步") { _, _ -> save(false) }
                        else {
                            dialog.setPositiveButton("采用手机位置") { _, _ -> save(true) }
                            dialog.setNeutralButton("保留新书房位置") { _, _ -> save(false) }
                        }
                        status.text = "已核对原文。"
                        dialog.show()
                    }
                }
            }
        }
    }

    private fun showBookDownloads(completed: Boolean, after: String? = null, previous: List<String?> = emptyList()) {
        val room = positions ?: return
        actions()
        work("正在核对电子书下载…", { room.identify(); room.source("bookTasks",JSONObject().put("after",after).put("completed",completed)) }) { page ->
            val items = page.getJSONArray("items")
            if (items.length() > 0 || previous.isNotEmpty()) resultList()
            status.text = when {
                items.length() == 0 -> if (completed) "此组没有已下载的电子书。" else "此组没有未完成的电子书。"
                completed -> "选择要复制到新地址的电子书 · 第 ${previous.size + 1} 组"
                else -> "选择要接到新地址的电子书 · 第 ${previous.size + 1} 组"
            }
            for (i in 0 until items.length()) {
                val item = items.getJSONObject(i)
                val size = if (completed) "已下载 ${item.getInt("count")} 页"
                    else "已存正文 ${item.getInt("cursor")} / ${item.getInt("count")}"
                button(item.getString("title") + " · " + size) {
                    AlertDialog.Builder(this).setTitle(item.getString("title"))
                        .setMessage(if (completed)
                            "复制原下载范围并核对新书房，只补下缺少或变化的内容。两份下载都占用手机空间。进度、书签和批注以新书房为准，旧地址待同步的记录请返回单独核对。"
                            else "在新书房继续原下载范围。手机会核对已存正文和资源，下载缺少或变化的部分。旧副本继续占用原存储空间。")
                        .setNegativeButton("稍后",null).setPositiveButton(if (completed) "复制到新地址" else "接到新地址") { _, _ ->
                            startActivity(Intent(this,ReadingActivity::class.java).putExtra("server",current).putExtra("offline",true)
                                .putExtra("loginGeneration",getSharedPreferences("server",MODE_PRIVATE).getLong("loginGeneration:$current",0))
                                .putExtra("bookSource",source).putExtra("transferCompleted",completed)
                                .putExtra("transferBook",item.getString("id")).putExtra("transferGen",item.getString("gen")))
                        }.show()
                }
            }
            if (previous.isNotEmpty()) button("上一组电子书") { showBookDownloads(completed,previous.last(),previous.dropLast(1)) }
            if (!page.isNull("after")) button("下一组电子书") { showBookDownloads(completed,page.getString("after"),previous+listOf(after)) }
        }
    }

    private fun showDownloads(after: String? = null, previous: List<String?> = emptyList()) {
        val room = positions ?: return
        val downloads = MovedDownloads(room)
        actions()
        work("正在核对书房和下载任务…", { room.identify() to downloads.list(after) }) { (name, page) ->
            val items = page.getJSONArray("items")
            if (items.length() > 0 || previous.isNotEmpty()) resultList()
            status.text = if (items.length() == 0 && after == null) "「$name」在旧地址没有未完成的影音下载。"
                else "「$name」旧地址的未完成下载 · 第 ${previous.size + 1} 组"
            for (i in 0 until items.length()) {
                val item = items.getJSONObject(i)
                val title = item.getString("title")
                val prefix = android.text.format.Formatter.formatShortFileSize(this,item.getLong("bytes"))
                button("$title · 已下载 $prefix") {
                    AlertDialog.Builder(this).setTitle(title)
                        .setMessage("核对新书房的版本后，把手机已有的 $prefix 复制到新地址，再下载剩余部分。旧副本继续保留。")
                        .setPositiveButton("接到新地址") { _, _ -> transfer(downloads, item) }
                        .setNegativeButton("稍后", null).show()
                }
            }
            if (previous.isNotEmpty()) button("上一组下载") { showDownloads(previous.last(), previous.dropLast(1)) }
            if (!page.isNull("after")) button("下一组下载") { showDownloads(page.getString("after"), previous + listOf(after)) }
        }
    }

    private fun transfer(downloads: MovedDownloads, item: JSONObject) {
        val running = java.util.concurrent.atomic.AtomicBoolean(true)
        rows.removeAllViews()
        rows.addView(Button(this).apply {
            text = "暂停接续"
            setOnClickListener { running.set(false); positions?.cancelTransfer(); isEnabled = false; status.text = "正在暂停…" }
        })
        work("正在核对原件和播放版本…", {
            try {
                var lastPercent = -1
                downloads.transfer(item.getString("key"),item.getString("generation"),running::get) { copied, total ->
                    val percent = if (total == 0L) 100 else (100.0 * copied / total).toInt()
                    if (percent != lastPercent) {
                        lastPercent = percent
                        runOnUiThread { if (!isDestroyed && running.get()) status.text = "正在复制手机已有分片 · $percent%" }
                    }
                }
            } finally { runOnUiThread { if (!isDestroyed) actions() } }
        }) { nonce ->
            status.text = "已将下载任务接到新地址。"
            startActivity(Intent(this, ReadingActivity::class.java).putExtra("server", current)
                .putExtra("loginGeneration",getSharedPreferences("server", MODE_PRIVATE).getLong("loginGeneration:$current",0))
                .putExtra("offline",true).putExtra("movedDownload",nonce))
        }
    }

    private fun showMedia(after: String? = null, previous: List<String?> = emptyList(), notice: String = "") {
        val room = positions ?: return
        val media = MovedMedia(room)
        actions()
        work("正在核对书房和账号…", { room.identify() to media.list(after) }) { (name, page) ->
            val items = page.getJSONArray("items")
            if (items.length() > 0 || previous.isNotEmpty()) resultList()
            status.text = notice + if (items.length() == 0 && after == null) "「$name」没有待同步的影音进度。"
                else "「$name」待同步影音 · 第 ${previous.size + 1} 组"
            for (i in 0 until items.length()) {
                val item = items.getJSONObject(i)
                val type = when (item.getString("kind")) { "video" -> "影片"; "music" -> "音乐"; else -> "有声书" }
                button(type + " · " + item.getString("title")) {
                    work("正在核对文件和播放位置…", { media.preview(item.getString("key")) }) { at ->
                        val message = buildString {
                            append("手机：").append(at.local.label(at.title))
                            append("\n新书房：").append(at.remote.label(at.remoteTitle))
                            at.resumeTitle?.let { append(if (at.replay) "\n作品已播完，再次播放：" else "\n作品续播：").append(it) }
                            if (!at.matches && (at.local.revision != at.remote.revision || at.local.workRevision != at.remote.workRevision))
                                append("\n新书房也有播放记录，请选择要继续的位置。")
                        }
                        fun save(phone: Boolean) {
                            work("正在确认播放位置…", { media.finish(at, phone) }) { showMedia(after, previous, "已确认。") }
                        }
                        val dialog = AlertDialog.Builder(this).setTitle(at.collection.ifBlank { at.title })
                            .setMessage(message).setNegativeButton("稍后", null)
                        if (at.matches) dialog.setPositiveButton("确认已同步") { _, _ -> save(false) }
                        else {
                            dialog.setPositiveButton("采用手机位置") { _, _ -> save(true) }
                            dialog.setNeutralButton("保留新书房位置") { _, _ -> save(false) }
                        }
                        status.text = "已核对影音文件。"
                        dialog.show()
                    }
                }
            }
            if (previous.isNotEmpty()) button("上一组影音") { showMedia(previous.last(), previous.dropLast(1)) }
            if (!page.isNull("after")) button("下一组影音") { showMedia(page.getString("after"), previous + listOf(after)) }
        }
    }

    private fun showBookmarks(after: JSONArray? = null, previous: List<JSONArray?> = emptyList(), notice: String = "") {
        val room = positions ?: return
        val marks = MovedBookmarks(room)
        resultList()
        button("重新核对书签") { showBookmarks() }
        work("正在核对书房和账号…", { room.identify() to marks.list(after) }) { (name, page) ->
            val items = page.getJSONArray("items")
            val summary = when {
                items.length() > 0 -> "「$name」待同步书签 · 第 " + (previous.size + 1) + " 组"
                after == null -> "「$name」没有待同步的书签。"
                else -> "本组书签已处理。"
            }
            status.text = if (notice.isEmpty()) summary else "$notice\n$summary"
            for (i in 0 until items.length()) {
                val item = items.getJSONObject(i)
                val title = item.getString("title")
                val verb = if (item.getBoolean("deleting")) "移除" else "新增"
                button(verb + " · " + title + " · " + item.getString("excerpt").ifBlank {
                    "第 " + (item.getLong("page") + 1) + " 页"
                }) {
                    work("正在核对书签原文…", { marks.preview(item.getString("id"), item.getString("token")) }) { at ->
                        status.text = "已核对书签原文。"
                        reviewBookmark(marks, at, title) { showBookmarks(after, previous, "已处理。") }
                    }
                }
            }
            if (previous.isNotEmpty()) button("上一组书签") { showBookmarks(previous.last(), previous.dropLast(1)) }
            page.optJSONArray("after")?.let { next -> button("下一组书签") { showBookmarks(next, previous + listOf(after)) } }
        }
    }

    private fun bookmarkQuery(marks: MovedBookmarks, at: MovedBookmark, title: String,
                              query: String, done: () -> Unit) {
        val input = EditText(this).apply {
            hint = "输入一段原文"
            setText(query)
            maxLines = 4
            setSelectAllOnFocus(true)
        }
        val gap = (20 * resources.displayMetrics.density).toInt()
        val box = LinearLayout(this).apply { setPadding(gap, 0, gap, 0); addView(input) }
        AlertDialog.Builder(this).setTitle("在原书中重找书签")
            .setMessage("原文位置已变化，旧书签仍保存在手机。可修改查找文字，书签将落在所选文字开头。")
            .setView(box).setNegativeButton("稍后", null)
            .setPositiveButton("查找原文") { _, _ ->
                findBookmark(marks, at, title, input.text.toString(), null, emptyList(), done)
            }.show()
    }

    private fun findBookmark(marks: MovedBookmarks, at: MovedBookmark, title: String, query: String,
                             cursor: JSONObject?, previous: List<JSONObject?>, done: () -> Unit) {
        work("正在原书中查找…", { marks.locate(at, query, cursor) }) { batch ->
            val items = batch.getJSONArray("items")
            val next = batch.optJSONObject("next")
            val dialog = AlertDialog.Builder(this).setTitle("选择书签的新位置")
                .setNegativeButton("修改查找文字") { _, _ -> bookmarkQuery(marks, at, title, query, done) }
            if (previous.isNotEmpty()) dialog.setNeutralButton("上一组") { _, _ ->
                findBookmark(marks, at, title, query, previous.last(), previous.dropLast(1), done)
            }
            if (next != null) dialog.setPositiveButton("下一组") { _, _ ->
                findBookmark(marks, at, title, query, next, previous + listOf(cursor), done)
            }
            val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
            if (items.length() == 0) dialog.setMessage("本组没有匹配，旧书签仍保存在手机。请核对空格、标点及大小写。")
            else dialog.setView(ScrollView(this).apply { addView(list) })
            val window = dialog.create()
            for (i in 0 until items.length()) {
                val hit = items.getJSONObject(i)
                val context = hit.getJSONObject("bookmarkMatch")
                val excerpt = context.getString("excerpt")
                val index = context.optInt("excerptStart").coerceIn(0, excerpt.codePointCount(0, excerpt.length))
                val start = excerpt.offsetByCodePoints(0, index)
                val heading = "第 " + (hit.getLong("displayPage") + 1) + " 页 · 字符 " + hit.getLong("offset") + "\n"
                val label = android.text.SpannableString(heading + excerpt)
                if (excerpt.startsWith(query, start)) label.setSpan(android.text.style.StyleSpan(Typeface.BOLD),
                    heading.length + start, heading.length + start + query.length, android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                list.addView(Button(this).apply {
                    isAllCaps = false
                    gravity = android.view.Gravity.START or android.view.Gravity.CENTER_VERTICAL
                    text = label
                    setOnClickListener {
                        window.dismiss()
                        work("正在核对所选原文…", { marks.preview(at.book, at.token, hit, at.stamp) }) { selected ->
                            status.text = "已核对新位置，请确认。"
                            reviewBookmark(marks, selected, title, done)
                        }
                    }
                })
            }
            status.text = "请按上下文选择位置。"
            window.show()
        }
    }

    private fun reviewBookmark(marks: MovedBookmarks, at: MovedBookmark, title: String, done: () -> Unit) {
        if (at.changed) {
            bookmarkQuery(marks, at, title, at.original.getString("quote"), done)
            return
        }
        val (message, action) = when {
            at.canRemove -> "手机已移除这条书签。要从新书房一并移除吗？" to "移除书签"
            at.deleting && at.current != null -> "新书房已在此处重新添加书签。旧的移除操作不会删除新书签。" to "保留新书签"
            at.deleting -> "新书房已没有这条书签。" to "确认已移除"
            at.target != null && at.current != null -> "新位置已有书签。旧位置会保留本机副本。" to "确认已有书签"
            at.target != null -> "要在新书房添加书签吗？旧位置会保留本机副本。" to "添加到新位置"
            at.current != null -> "新书房已有同一条书签。" to "确认已同步"
            else -> "要将手机上的书签加入新书房吗？" to "添加书签"
        }
        val place = "第 " + at.displayPage + " 页 · 字符位置 " + at.record.getLong("offset")
        val detail = if (at.target == null) at.record.getString("quote") else
            "原摘录　" + at.original.getString("quote") + "\n\n选定原文　" + at.target.getJSONObject("bookmarkMatch").getString("excerpt")
        val dialog = AlertDialog.Builder(this).setTitle(title)
            .setMessage(place + "\n" + detail + "\n\n" + message)
            .setNegativeButton("稍后", null)
        fun save(remove: Boolean) {
            work("正在确认书签…", { marks.finish(at, remove) }) { done() }
        }
        if (at.canRemove) dialog.setNeutralButton("保留书签") { _, _ -> save(false) }
        if (at.target != null) dialog.setNeutralButton("重选位置") { _, _ ->
            bookmarkQuery(marks, at, title, at.target.getJSONObject("bookmarkMatch").getString("query"), done)
        }
        dialog.setPositiveButton(action) { _, _ -> save(at.canRemove) }.show()
    }

    private fun showNotes(after: JSONArray? = null, previous: List<JSONArray?> = emptyList(), notice: String = "") {
        val room = positions ?: return
        val notes = MovedAnnotations(room)
        actions()
        work("正在核对书房和账号…", { room.identify() to notes.list(after) }) { (name, page) ->
            val items = page.getJSONArray("items")
            if (items.length() > 0 || previous.isNotEmpty()) resultList()
            status.text = notice + if (items.length() == 0 && after == null) "「$name」没有待同步的批注。"
                else "「$name」待同步批注 · 第 ${previous.size + 1} 组"
            for (i in 0 until items.length()) {
                val item = items.getJSONObject(i)
                val label = item.getString("title") + " · 第 " + (item.getInt("page") + 1) + " 页 · " + item.getString("excerpt")
                button(label) {
                    work("正在核对原文与新书房批注…", { notes.preview(item.getString("id"), item.getString("key")) }) { at ->
                        status.text = "已核对摘录。"
                        reviewNote(notes, at, item.getString("title")) { showNotes(after, previous, "已处理。") }
                    }
                }
            }
            if (previous.isNotEmpty()) button("上一组批注") { showNotes(previous.last(), previous.dropLast(1)) }
            page.optJSONArray("after")?.let { next -> button("下一组批注") { showNotes(next, previous + listOf(after)) } }
        }
    }

    private fun reviewNote(notes: MovedAnnotations, at: MovedAnnotation, title: String, done: () -> Unit) {
        if (at.status == "changed") {
            val dialog = AlertDialog.Builder(this).setTitle(title)
                .setMessage("原位置与摘录不符。旧草稿仍保存在手机。\n\n" + at.record.getString("quote"))
                .setNegativeButton("返回", null)
            if (!at.deleting) dialog.setPositiveButton("在原书中重找摘录") { _, _ -> findNote(notes, at, title, null, done) }
            dialog.show()
            return
        }
        fun apply(usePhone: Boolean) {
            work("正在确认批注…", { notes.finish(at, usePhone) }) { separateCopy ->
                if (separateCopy) Toast.makeText(this, "两端的编号重复，手机已分别保留两条记录。", Toast.LENGTH_LONG).show()
                done()
            }
        }
        val dialog = AlertDialog.Builder(this).setTitle(title)
            .setMessage(noteComparison(at)).setNegativeButton("稍后", null)
        when {
            at.alreadyApplied -> dialog.setPositiveButton("确认已同步") { _, _ -> apply(false) }
            at.deleting && !at.canDelete -> dialog.setPositiveButton("保留新书房批注") { _, _ -> apply(false) }
            else -> {
                dialog.setPositiveButton(if (at.deleting) "删除新书房批注" else "采用手机批注") { _, _ -> apply(true) }
                if (!at.relocated) dialog.setNeutralButton(if (at.current == null) "仅保留本机草稿" else "保留新书房批注") { _, _ -> apply(false) }
            }
        }
        dialog.show()
    }

    private fun findNote(notes: MovedAnnotations, at: MovedAnnotation, title: String, cursor: JSONObject?, done: () -> Unit) {
        work("正在查找摘录…", { notes.search(at, cursor) }) { batch ->
            val items = batch.getJSONArray("items")
            val next = batch.optJSONObject("next")
            val labels = (0 until items.length()).map {
                val hit = items.getJSONObject(it)
                "第 ${hit.getInt("page") + 1} 页 · 字符 ${hit.getInt("offset")}\n${hit.getString("excerpt")}"
            }
            val dialog = AlertDialog.Builder(this).setTitle("选择摘录的新位置").setNegativeButton("返回", null)
            if (labels.isEmpty()) dialog.setMessage("此组没有可选位置。旧草稿仍保存在手机。")
            else dialog.setItems(labels.toTypedArray()) { _, index ->
                work("正在核对完整摘录…", { notes.preview(at.book, at.key, items.getJSONObject(index), at.stamp) }) { found ->
                    if (found.status == "changed") {
                        Toast.makeText(this, "这个位置与完整摘录不符，请选择其他命中。", Toast.LENGTH_LONG).show()
                        findNote(notes, at, title, cursor, done)
                    } else reviewNote(notes, found, title, done)
                }
            }
            if (next != null) dialog.setPositiveButton("更多位置") { _, _ -> findNote(notes, at, title, next, done) }
            status.text = "请选择与原意相符的上下文。"
            dialog.show()
        }
    }

    private fun noteComparison(at: MovedAnnotation): String {
        fun style(row: JSONObject): String {
            val color = when (row.getString("color")) {
                "amber" -> "琥珀"; "green" -> "绿色"; "blue" -> "蓝色"; "pink" -> "粉色"; else -> "高亮"
            }
            val tags = row.getJSONArray("tags")
            return listOf(color, (0 until tags.length()).joinToString(" ") { "#" + tags.getString(it) },
                row.getString("note")).filter(String::isNotEmpty).joinToString(" · ")
        }
        return buildString {
            if (at.relocated) append("新位置：第 ").append(at.record.getInt("page") + 1).append(" 页 · 字符 ").append(at.record.getInt("offset")).append("\n手机保留旧摘录的本机草稿。\n\n")
            append("摘录：").append(at.record.getString("quote"))
            append("\n\n手机：").append(if (at.deleting) "待删除" else style(at.record))
            append("\n\n新书房：").append(at.current?.let(::style) ?: "此处没有批注")
            if (at.deleting && at.current != null && !at.canDelete)
                append("\n同一摘录已另建批注，原删除操作只适用于旧记录。")
            else if (at.current != null && at.current!!.getLong("revision") != at.draft.getLong("revision"))
                append("\n新书房已有其他修改。")
        }
    }

    override fun onDestroy() {
        storage?.close()
        worker.shutdownNow()
        positions?.cancelTransfer()
        super.onDestroy()
    }
}
