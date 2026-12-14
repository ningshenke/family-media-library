package dev.readerrs.app

import android.app.Activity
import android.app.AlertDialog
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.*
import org.json.JSONObject
import java.util.concurrent.Executors

/** A sheet keeps the chosen ID even when playback advances behind it. */
internal class ListeningPlaylist(
    private val host: Activity,
    private val grant: ListeningGrant,
    private val revision: Long,
    private val track: String,
    private val title: String
) {
    private val worker = Executors.newSingleThreadExecutor()
    private val dialog = AlertDialog.Builder(host).setTitle("加入歌单")
        .setNegativeButton("取消", null).create()
    private val status = TextView(host).apply { text = "正在读取个人歌单…" }
    private val existing = object : ListView(host) {
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val cap = minOf(dp(286), resources.displayMetrics.heightPixels / 3)
            val room = if (MeasureSpec.getMode(heightMeasureSpec) == MeasureSpec.UNSPECIFIED) cap
                else minOf(cap, MeasureSpec.getSize(heightMeasureSpec))
            super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(room, MeasureSpec.AT_MOST))
        }
    }.apply { visibility = View.GONE }
    private val input = EditText(host).apply {
        hint = "新歌单名"
        contentDescription = hint
        setSingleLine()
    }
    private val create = Button(host, null, android.R.attr.borderlessButtonStyle).apply {
        text = "新建并加入"
        textSize = 14f
        val night = host.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES
        setTextColor(if (night) 0xffa0dfcc.toInt() else 0xff14594d.toInt())
    }

    private fun dp(value: Int) = (value * host.resources.displayMetrics.density + .5f).toInt()

    private fun send(body: JSONObject, success: (JSONObject) -> Unit) {
        if (ListeningService.queueVersion(grant) != revision) {
            status.text = "播放队列已更改，请重新打开"
            return
        }
        val saving = body.getString("op") != "choices"
        if (saving) status.text = "正在加入歌单…"
        create.isEnabled = false
        existing.isEnabled = false
        input.isEnabled = false
        worker.execute {
            val result = runCatching { grant.playlists(body.put("revision", revision).put("track", track)) }
            host.runOnUiThread {
                if (!dialog.isShowing || host.isDestroyed || host.isFinishing) return@runOnUiThread
                result.fold(
                    onSuccess = success,
                    onFailure = { error ->
                        status.text = when ((error as? ListeningError)?.status) {
                            400 -> "请检查歌单名或歌单容量，每份歌单最多 2,000 首"
                            401, 403 -> "播放授权已结束，请返回音乐库重新播放"
                            404, 409 -> "队列或歌单已更改，请重新打开"
                            else -> if (saving) "请重新打开并核对歌单是否已保存" else "无法读取歌单，请稍后重试"
                        }
                    }
                )
            }
        }
    }

    private fun save(body: JSONObject) {
        send(body) {
            Toast.makeText(host, "已加入歌单 · $title", Toast.LENGTH_SHORT).show()
            dismiss()
        }
    }

    private fun choices(data: JSONObject) {
        val lists = data.getJSONArray("lists")
        val labels = List(lists.length()) { index ->
            val list = lists.getJSONObject(index)
            val state = if (list.getBoolean("included")) "已加入" else "${list.getInt("count")} 首"
            "${list.getString("name")} · $state"
        }
        existing.visibility = if (labels.isEmpty()) View.GONE else View.VISIBLE
        status.text = if (labels.isEmpty()) "还没有歌单，输入名称即可创建。" else "选择已有歌单"
        existing.adapter = object : ArrayAdapter<String>(host, android.R.layout.simple_list_item_1, labels) {
            override fun areAllItemsEnabled() = false
            override fun isEnabled(position: Int) = !lists.getJSONObject(position).getBoolean("included")
            override fun getView(position: Int, convertView: View?, parent: android.view.ViewGroup): View =
                super.getView(position, convertView, parent).apply {
                    alpha = if (isEnabled(position)) 1f else .55f
                }
        }
        existing.setOnItemClickListener { _, _, i, _ ->
            val list = lists.getJSONObject(i)
            if (!list.getBoolean("included")) save(JSONObject().put("op","add")
                .put("list",list.getString("id")).put("version",list.getLong("version")))
        }
        input.isEnabled = true
        create.isEnabled = true
        existing.isEnabled = true
    }

    fun show() {
        val column = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20),dp(12),dp(20),0)
            addView(TextView(host).apply { text=title; textSize=18f; maxLines=2 },-1,-2)
            addView(LinearLayout(host).apply {
                gravity = Gravity.CENTER_VERTICAL
                addView(input,LinearLayout.LayoutParams(0,-2,1f))
                addView(create,-2,-2)
            },-1,-2)
            status.setPadding(0,dp(12),0,dp(4))
            addView(status,-1,-2)
            addView(existing,-1,-2)
        }
        dialog.setView(column)
        dialog.setOnDismissListener { worker.shutdownNow() }
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
        dialog.show()
        create.setOnClickListener {
            val name = input.text.toString().trim()
            if (name.isEmpty() || name.codePointCount(0,name.length) > 80 || name.any { it.isISOControl() }) {
                input.error = "请输入 1 到 80 个可见字符"
            } else save(JSONObject().put("op","create").put("name",name))
        }
        send(JSONObject().put("op","choices"),::choices)
    }

    fun dismiss() = dialog.dismiss()
}
