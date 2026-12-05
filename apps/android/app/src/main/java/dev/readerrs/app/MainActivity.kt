package dev.readerrs.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.util.concurrent.Executors

open class MainActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()

    private lateinit var recovery: Button

    override fun onResume() {
        super.onResume()
        val prefs = getSharedPreferences("server", MODE_PRIVATE)
        val current = prefs.getString("baseUrl", null)
        recovery.visibility = if (current != null && AddressRecoveryActivity.oldAddresses(prefs, current).isNotEmpty())
            android.view.View.VISIBLE else android.view.View.GONE
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val preferences = getSharedPreferences("server", MODE_PRIVATE)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val space = (24 * resources.displayMetrics.density).toInt()
            setPadding(space, space, space, space)
            fitsSystemWindows = true
        }
        layout.addView(TextView(this).apply { text = "家庭影视音乐小说库"; textSize = 28f })
        layout.addView(TextView(this).apply { text = "连接你的书房"; textSize = 20f })
        val address = EditText(this).apply {
            hint = "http://电脑局域网IP:5890"
            contentDescription = "服务器地址"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
            setText(preferences.getString("baseUrl", ""))
        }
        layout.addView(address)
        val status = TextView(this)
        val button = Button(this).apply { text = "进入书房" }
        layout.addView(button)
        layout.addView(Button(this).apply {
            text = "离线书房"
            setOnClickListener {
                val saved = preferences.getString("baseUrl", null)
                if (saved == null || address.text.toString().trim().trimEnd('/') != saved) {
                    status.text = "请使用上次成功连接并下载书籍的服务器地址。"
                } else {
                    startActivity(Intent(this@MainActivity, ReadingActivity::class.java)
                        .putExtra("server", saved).putExtra("offline", true)
                        .putExtra("loginGeneration", preferences.getLong("loginGeneration:$saved",0L)))
                }
            }
        })
        recovery = Button(this).apply {
            text = "换址后找回旧下载"
            setOnClickListener {
                val current = preferences.getString("baseUrl", null)
                if (address.text.toString().trim().trimEnd('/') != current) {
                    status.text = "请先进入新地址的书房并登录，再返回这里。"
                } else startActivity(Intent(this@MainActivity, AddressRecoveryActivity::class.java))
            }
        }
        layout.addView(recovery)
        layout.addView(status)
        button.setOnClickListener {
            val base = address.text.toString().trim().trimEnd('/')
            val uri = runCatching { URI(base) }.getOrNull()
            if (uri == null || uri.scheme !in listOf("http", "https") || uri.host.isNullOrBlank() ||
                uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null || uri.rawPath.isNotEmpty()) {
                status.text = "请输入完整的 HTTP 或 HTTPS 服务器地址，只包含主机和端口。"
                return@setOnClickListener
            }
            button.isEnabled = false
            status.text = "正在检查服务版本…"
            worker.execute {
                val result = runCatching {
                    val connection = uri.resolve("/api/v1/instance").toURL().openConnection() as HttpURLConnection
                    try {
                        connection.connectTimeout = 5000
                        connection.readTimeout = 5000
                        connection.instanceFollowRedirects = false
                        require(connection.responseCode == 200) { "HTTP ${connection.responseCode}" }
                        val input = connection.inputStream.bufferedReader()
                        val buffer = CharArray(8193)
                        var count = 0
                        input.use {
                            while (count < buffer.size) {
                                val n = it.read(buffer, count, buffer.size - count)
                                if (n < 0) break
                                count += n
                            }
                        }
                        require(count < buffer.size) { "服务信息过大" }
                        val info = JSONObject(String(buffer, 0, count))
                        require(info.optString("name") == "Reader RS" && info.optInt("apiVersion") == 1 &&
                            info.optJSONObject("features")?.optBoolean("reading") == true) { "需要支持本地阅读的 Reader RS v1 接口" }
                        val features = info.optJSONObject("features")
                        val previous = preferences.getLong("loginGeneration:$base",0L)
                        val supportsSession = (features?.optInt("deviceSessionVersion") ?: 0) >= 1
                        val generation = if (supportsSession && previous <= 0L) 1L - previous
                            else if (!supportsSession && previous > 0L) -previous else previous
                        check(preferences.edit().putLong("loginGeneration:$base", generation)
                            .putString("baseUrl", base).commit()) { "无法保存设备连接设置" }
                        generation
                    } finally { connection.disconnect() }
                }
                runOnUiThread {
                    if (!isFinishing && !isDestroyed) {
                        button.isEnabled = true
                        status.text = result.exceptionOrNull()?.let { "连接失败：${it.message}" } ?: ""
                        result.onSuccess { generation ->
                            startActivity(Intent(this, ReadingActivity::class.java).putExtra("server", base)
                                .putExtra("loginGeneration", generation))
                        }
                    }
                }
            }
        }
        setContentView(layout)
    }

    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }
}
