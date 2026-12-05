package dev.readerrs.app

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.SharedPreferences
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject
import java.util.concurrent.Executors

class AddressRecoveryActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var rows: LinearLayout
    private lateinit var status: TextView
    private lateinit var current: String
    private var source = ""
    private var oldVault: InstalledDownloadBridge? = null
    private var newVault: InstalledDownloadBridge? = null
    private var positions: MovedBookPositions? = null
    private var busy = false

    companion object {
        fun oldAddresses(prefs: SharedPreferences, current: String) = prefs.all.entries
            .filter { it.key.startsWith("loginGeneration:") && (it.value as? Long ?: 0L) > 0 }
            .map { it.key.removePrefix("loginGeneration:") }.filter { it != current }.sorted()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = getSharedPreferences("server", MODE_PRIVATE)
        current = prefs.getString("baseUrl", null) ?: run { finish(); return }
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = (20 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad, pad, pad)
        }
        val scroll = ScrollView(this).apply { fitsSystemWindows = true; addView(layout) }
        setContentView(scroll)
        layout.addView(TextView(this).apply { text = "换址后找回旧下载"; textSize = 23f })
        layout.addView(TextView(this).apply { text = "新地址　$current" })
        layout.addView(Button(this).apply {
            text = "选择旧地址"
            setOnClickListener {
                if (busy) return@setOnClickListener
                val choices = oldAddresses(prefs, current).toTypedArray()
                AlertDialog.Builder(this@AddressRecoveryActivity).setTitle("下载原来保存在哪个地址？")
                    .setItems(choices) { _, index -> select(choices[index]) }.show()
            }
        })
        status = TextView(this).apply { text = "选择曾在这台手机上下载过内容的地址。" }
        layout.addView(status)
        rows = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        layout.addView(rows)
        oldAddresses(prefs, current).singleOrNull()?.let { select(it) }
    }

    private fun button(title: String, action: () -> Unit) {
        rows.addView(Button(this).apply { text = title; setOnClickListener { if (!busy) action() } })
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
        oldVault?.close()
        newVault?.close()
        source = address
        val prefs = getSharedPreferences("server", MODE_PRIVATE)
        fun vault(url: String, side: String): InstalledDownloadBridge {
            val scripts = listOf("offline/sha256.js", "offline/device-session.js", "offline/store.js", "relocation/positions.js")
            return InstalledDownloadBridge(url, prefs.getLong("loginGeneration:$url", 0),
                JSONObject().put("side", side), scripts).also { it.open(this) }
        }
        val old = vault(source, "source")
        val dest = vault(current, "destination")
        oldVault = old
        newVault = dest
        positions = MovedBookPositions(current, old, dest, getSharedPreferences("matchedOfflineAddresses", MODE_PRIVATE),
            org.json.JSONArray().put(source).put(current).toString())
        actions()
        status.text = "旧地址　$source"
    }

    private fun actions() {
        rows.removeAllViews()
        button("打开旧地址的离线书房") {
            val sync = positions ?: return@button
            work("正在确认旧下载的账号…", { sync.allowOldShelf() }) {
                status.text = "旧下载可在离线书房打开。"
                startActivity(Intent(this, ReadingActivity::class.java).putExtra("server", source)
                    .putExtra("loginGeneration", getSharedPreferences("server", MODE_PRIVATE).getLong("loginGeneration:$source", 0))
                    .putExtra("offline", true).putExtra("storedDownloadsOnly", true))
            }
        }
        button("核对待同步的阅读位置") { refresh() }
    }

    private fun refresh(prefix: String = "") {
        val sync = positions ?: return
        actions()
        work("正在核对书房和账号…", { sync.identify() to sync.pending() }) { (name, pending) ->
            status.text = prefix + "「$name」有 ${pending.length()} 本书的位置待同步。"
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

    override fun onDestroy() {
        oldVault?.close()
        newVault?.close()
        worker.shutdownNow()
        super.onDestroy()
    }
}
