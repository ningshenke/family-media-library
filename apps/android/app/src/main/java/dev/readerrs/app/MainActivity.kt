package dev.readerrs.app

import android.app.Activity
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.util.concurrent.Executors

open class MainActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()

    private lateinit var recovery: Button
    private val pine = Color.rgb(23, 99, 84)
    private val ink = Color.rgb(29, 48, 46)
    private val outline = Color.rgb(210, 221, 214)

    private fun dp(size: Int) = (size * resources.displayMetrics.density + .5f).toInt()

    private fun surface(fill: Int, border: Int) = GradientDrawable().apply {
        setColor(fill)
        setStroke(dp(1), border)
        cornerRadius = dp(12).toFloat()
    }

    private fun actionButton(label: String, primary: Boolean = false) = Button(this).apply {
        text = label
        textSize = 16f
        setAllCaps(false)
        setTextColor(if (primary) Color.WHITE else pine)
        background = if (primary) surface(pine, pine) else surface(Color.WHITE, outline)
        minHeight = dp(50)
        layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(14) }
    }

    override fun onResume() {
        super.onResume()
        val prefs = getSharedPreferences("server", MODE_PRIVATE)
        val current = prefs.getString("baseUrl", null)
        recovery.visibility = if (current != null && AddressRecoveryActivity.oldAddresses(prefs, current).isNotEmpty())
            android.view.View.VISIBLE else android.view.View.GONE
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // The first open can come from an installer or an explicit intent.
        // A later launcher tap may then add a second entry above ReadingActivity.
        if (!isTaskRoot && intent.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_LAUNCHER)) {
            finish()
            return
        }
        val preferences = getSharedPreferences("server", MODE_PRIVATE)
        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.rgb(253, 251, 245))
            fitsSystemWindows = true
        }
        val page = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        scroll.addView(page)
        val landscape = ImageView(this).apply {
            scaleType = ImageView.ScaleType.CENTER_CROP
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            assets.open("offline/reading-room.webp").use { setImageBitmap(BitmapFactory.decodeStream(it)) }
        }
        page.addView(landscape, -1, dp((resources.configuration.screenHeightDp / 3).coerceIn(128, 320)))
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(26), dp(28), dp(26), dp(34))
        }
        page.addView(layout)
        layout.addView(TextView(this).apply {
            text = "家庭影视音乐小说库"
            setTextColor(pine)
            textSize = 16f
            setTypeface(typeface, Typeface.BOLD)
        })
        layout.addView(TextView(this).apply {
            text = "连接家庭书房"
            setTextColor(ink)
            textSize = 26f
            setTypeface(Typeface.SERIF, Typeface.BOLD)
            setPadding(0, dp(20), 0, dp(8))
        })
        layout.addView(TextView(this).apply {
            text = "连接家庭 Wi-Fi，输入电脑「本机家庭库」显示的手机地址。"
            textSize = 14f
            setTextColor(Color.rgb(82, 99, 95))
            setPadding(0, 0, 0, dp(16))
        })
        val address = EditText(this).apply {
            hint = "http://电脑局域网IP:5890"
            background = surface(Color.WHITE, outline)
            setTextColor(ink)
            setHintTextColor(Color.rgb(102, 117, 113))
            setPadding(dp(14), dp(14), dp(14), dp(14))
            textSize = 16f
            contentDescription = "服务器地址"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine(true)
            imeOptions = EditorInfo.IME_ACTION_GO
            setText(preferences.getString("baseUrl", ""))
        }
        layout.addView(address)
        val status = TextView(this).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            setTextColor(ink)
            setPadding(0, dp(12), 0, 0)
        }
        val button = actionButton("进入书房", primary = true)
        address.setOnEditorActionListener { _, id, _ ->
            id == EditorInfo.IME_ACTION_GO && button.isEnabled && button.performClick()
        }
        layout.addView(button)
        layout.addView(actionButton("离线书房").apply {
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
        recovery = actionButton("换址后找回旧下载").apply {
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
        setContentView(scroll)
    }

    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }
}
