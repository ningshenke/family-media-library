package dev.readerrs.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.KeyEvent
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebResourceResponse
import android.widget.FrameLayout
import android.widget.Toast

class ReadingActivity : Activity() {
    private lateinit var web: WebView
    private var fullView: android.view.View? = null
    private var fullCallback: WebChromeClient.CustomViewCallback? = null
    private var previousFlags = 0

    @Suppress("DEPRECATION")
    private fun fullscreenBars(hide: Boolean) {
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.let { controller ->
                val bars = android.view.WindowInsets.Type.systemBars()
                if (hide) {
                    previousFlags = controller.systemBarsBehavior
                    controller.systemBarsBehavior = android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    controller.hide(bars)
                } else {
                    controller.show(bars)
                    controller.systemBarsBehavior = previousFlags
                }
            }
        } else {
            val decor = window.decorView
            if (hide) {
                previousFlags = decor.systemUiVisibility
                decor.systemUiVisibility = previousFlags or android.view.View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                    android.view.View.SYSTEM_UI_FLAG_FULLSCREEN or android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            } else decor.systemUiVisibility = previousFlags
        }
    }

    private fun closeFullscreen() {
        val view = fullView ?: return
        fullView = null
        val callback = fullCallback
        fullCallback = null
        (view.parent as? android.view.ViewGroup)?.removeView(view)
        fullscreenBars(false)
        callback?.onCustomViewHidden()
    }
    private var bookTransfer: BookTransferPort? = null
    private lateinit var speech: ReaderSpeech
    private var paperPort: android.webkit.WebMessagePort? = null
    private var nightPaper = false
    private var buttonInset = 0

    @Suppress("DEPRECATION")
    private fun applyPaper(name: String) {
        val paper = when (name) {
            "night" -> 0xff1b201f.toInt()
            "warm" -> 0xfff3e5c9.toInt()
            "green" -> 0xffe1ebde.toInt()
            "paper" -> 0xfffffdf8.toInt()
            "default" -> 0xfffdfbf5.toInt()
            else -> return
        }
        // Edge-to-edge windows expose the frame behind the system insets.
        nightPaper = name == "night"
        (web.parent as? FrameLayout)?.setBackgroundColor(paper)
        if (android.os.Build.VERSION.SDK_INT < 35) window.statusBarColor = paper
        // Explicit color also removes the forced light navigation bar appearance
        // in Android 15 PhoneWindow, even when the bar itself is transparent.
        window.navigationBarColor = paper
        if (android.os.Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
        updateBarIcons()
    }

    @Suppress("DEPRECATION")
    private fun updateBarIcons() {
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            val nav = android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            val both = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or nav
            val flags = if (!nightPaper) both else if (buttonInset > 0) nav else 0
            window.insetsController?.setSystemBarsAppearance(flags, both)
            return
        }
        val decor = window.decorView
        val light = android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or
            android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        decor.systemUiVisibility = if (nightPaper) decor.systemUiVisibility and light.inv()
            else decor.systemUiVisibility or light
    }

    // Only clear a flag owned by this reader. Comics and timed text share
    // the window, but their start/stop messages arrive independently.
    private var holdingReadingScreen = false
    private var stripMoving = false
    private var textRequest: Long? = null
    private var readerResumed = false
    private val textTimeout = Runnable { endTextLight(true) }

    private fun updateReadingScreen(): Boolean {
        val active = readerResumed && (stripMoving || textRequest != null)
        if (holdingReadingScreen == active) return active
        val flag = android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        if (active) {
            if (!hasWindowFocus() || window.attributes.flags and flag != 0) return false
            window.addFlags(flag)
        } else {
            window.clearFlags(flag)
        }
        holdingReadingScreen = active
        return active
    }

    private fun endTextLight(notify: Boolean) {
        val id = textRequest ?: return
        web.removeCallbacks(textTimeout)
        textRequest = null
        updateReadingScreen()
        if (notify) paperPort?.postMessage(android.webkit.WebMessage("light:ended:$id"))
    }

    private fun requestTextLight(command: String) {
        val parts = command.split(':', limit = 4)
        if (parts.size != 3) return
        val id = parts[1].toLongOrNull()?.takeIf { it > 0 } ?: return
        val duration = parts[2].toLongOrNull()?.takeIf { it in 1L..5_400_000L } ?: return
        web.removeCallbacks(textTimeout)
        textRequest = id
        if (!updateReadingScreen()) {
            endTextLight(true)
            return
        }
        // Bound the hold independently of WebView timers and page loads.
        web.postDelayed(textTimeout, duration)
        paperPort?.postMessage(android.webkit.WebMessage("light:held:$id"))
    }

    private fun clearReaderScreen() {
        stripMoving = false
        endTextLight(false)
        updateReadingScreen()
    }

    // The app's light native theme can mask the device setting in WebView.
    // Send only the system appearance to the existing origin-bound channel.
    private fun systemNight(config: android.content.res.Configuration) =
        (config.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES

    private fun sendSystemAppearance(config: android.content.res.Configuration) {
        val mode = if (systemNight(config)) "system:dark" else "system:light"
        paperPort?.postMessage(android.webkit.WebMessage(mode))
    }

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        sendSystemAppearance(newConfig)
    }

    private fun attachPaper(view: WebView, origin: Uri) {
        val channels = view.createWebMessageChannel()
        paperPort?.close()
        paperPort = channels[0]
        channels[0].setWebMessageCallback(object : android.webkit.WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: android.webkit.WebMessagePort, message: android.webkit.WebMessage) {
                if (port !== paperPort || isDestroyed) return
                val current = Uri.parse(view.url ?: return)
                if (current.scheme != origin.scheme || current.encodedAuthority != origin.encodedAuthority ||
                    current.encodedPath !in setOf("/", "/offline/")) return
                when (val command = message.data ?: return) {
                    "strip:active", "strip:idle" -> {
                        stripMoving = command == "strip:active" && readerResumed && hasWindowFocus()
                        updateReadingScreen()
                    }
                    "light:off" -> endTextLight(false)
                    else -> if (command.startsWith("light:")) requestTextLight(command) else applyPaper(command)
                }
            }
        })
        view.postWebMessage(android.webkit.WebMessage("family-paper-v1", arrayOf(channels[1])), origin)
        sendSystemAppearance(resources.configuration)
    }
    // The task owns a small navigation record, never the WebView history,
    // authorization token, file contents or an outstanding edit.
    private var filePort: android.webkit.WebMessagePort? = null
    private var filePlace: String? = null

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        filePlace?.let {
            outState.putString("filesOrigin", intent.getStringExtra("server"))
            outState.putString("filesPlace", it)
        }
    }

    private fun attachFiles(view: WebView, origin: Uri, previous: String?) {
        if (filePort != null) return
        val ports = view.createWebMessageChannel()
        val local = ports[0]
        filePort = local
        filePlace = previous
        local.setWebMessageCallback(object : android.webkit.WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: android.webkit.WebMessagePort, message: android.webkit.WebMessage) {
                if (port !== filePort || isDestroyed) return
                val current = Uri.parse(view.url ?: return)
                if (current.scheme != origin.scheme || current.encodedAuthority != origin.encodedAuthority ||
                    current.encodedPath != "/") return
                val raw = message.data ?: return
                if (raw.length > 4096) return
                if (raw.startsWith("resume:")) {
                    val expected = raw.removePrefix("resume:")
                    val point = filePlace
                    filePlace = null
                    val sameLogin = point != null && expected.length == 64 &&
                        runCatching { org.json.JSONObject(point).getString("stamp") == expected }.getOrDefault(false)
                    port.postMessage(android.webkit.WebMessage(if (sameLogin) point else ""))
                } else {
                    filePlace = raw.takeIf { it.startsWith("{") }
                }
            }
        })
        view.postWebMessage(android.webkit.WebMessage("family-files-place-v1", arrayOf(ports[1])), origin)
    }

    private var audioPort: android.webkit.WebMessagePort? = null
    private fun attachAudio(view: WebView, origin: Uri) {
        val ports = view.createWebMessageChannel()
        // Only this document can see and control the grant it opened.
        var bound: ListeningGrant? = null
        audioPort = ports[0]
        ports[0].setWebMessageCallback(object : android.webkit.WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: android.webkit.WebMessagePort, message: android.webkit.WebMessage) {
                val current = Uri.parse(view.url ?: return)
                if (port !== audioPort || current.scheme != origin.scheme || current.encodedAuthority != origin.encodedAuthority || current.encodedPath != "/") return
                val raw = message.data ?: return
                if (raw.length > 512) return
                val command = runCatching { org.json.JSONObject(raw) }.getOrNull() ?: return
                when (command.optString("type")) {
                    "stop" -> {
                        bound = null
                        ListeningRecovery.clear(this@ReadingActivity, origin.toString())
                        ListeningService.logout(origin.toString())
                    }
                    "queueChanged" -> ListeningService.refreshQueue(origin.toString())
                    "mini" -> {
                        val action = command.optString("command")
                        if (!hasWindowFocus() && action != "pause") return
                        val grant = bound ?: return
                        val artFor = if (command.has("artFor")) command.optString("artFor") else null
                        val snapshot = ListeningService.mini(grant, action, artFor)
                        if (action == "expand" && snapshot != null) {
                            startActivity(Intent(this@ReadingActivity, ListeningActivity::class.java))
                        } else if (action == "catalog" && snapshot?.optBoolean("catalog") == true) {
                            startActivity(Intent(this@ReadingActivity, ListeningActivity::class.java)
                                .putExtra("catalogItem", snapshot.getString("chapter")))
                        }
                        val reply = org.json.JSONObject().put("type", "mini")
                            .put("generation", command.optLong("generation"))
                            .put("state", snapshot ?: org.json.JSONObject.NULL)
                        port.postMessage(android.webkit.WebMessage(reply.toString()))
                    }
                    "ready" -> if (!ListeningService.hasQueue()) {
                        ListeningRecovery.read(this@ReadingActivity, origin.toString())?.let { id ->
                            port.postMessage(android.webkit.WebMessage(org.json.JSONObject()
                                .put("type", "recover").put("id", id).toString()))
                        }
                    }
                    "forget" -> if (ListeningRecovery.read(this@ReadingActivity, origin.toString()) == command.optString("id"))
                        ListeningRecovery.clear(this@ReadingActivity, origin.toString())
                    "open", "resume" -> if (hasWindowFocus()) {
                        val restored = command.optString("type") == "resume"
                        if (restored && (ListeningService.hasQueue() ||
                            ListeningRecovery.read(this@ReadingActivity, origin.toString()) != command.optString("id"))) return
                        val grant = ListeningGrant.from(origin.toString(), command, restored) ?: return
                        bound = grant
                        if (!restored) ListeningRecovery.clear(this@ReadingActivity, origin.toString())
                        val request = ListeningService.stage(grant)
                        startActivity(Intent(this@ReadingActivity, ListeningActivity::class.java).putExtra("request", request))
                    }
                }
            }
        })
        view.postWebMessage(android.webkit.WebMessage("reader-rs-audiobooks-v1", arrayOf(ports[1])), origin)
    }
    private fun attachDownloadedAudio(view:WebView,origin:Uri){
        val generation=intent.getLongExtra("loginGeneration",0L)
        if(generation<=0)return
        val channels=view.createWebMessageChannel()
        audioPort=channels[0]
        channels[0].setWebMessageCallback(object:android.webkit.WebMessagePort.WebMessageCallback(){
            override fun onMessage(port:android.webkit.WebMessagePort,message:android.webkit.WebMessage){
                val uri=Uri.parse(view.url ?: return)
                if(port!==audioPort || uri.scheme!=origin.scheme || uri.encodedAuthority!=origin.encodedAuthority || uri.encodedPath!="/offline/")return
                val raw=message.data ?: return
                if(raw.length>1024)return
                val command=runCatching{org.json.JSONObject(raw)}.getOrNull() ?: return
                when(command.optString("type")){
                    "ready"->port.postMessage(android.webkit.WebMessage("""{"type":"available","usage":true,"storage":true}"""))
                    // The channel is bound to the configured offline page above.
                    // Expose a rounded free byte count, never file paths or volume IDs.
                    "storage"->{
                        val request=command.optInt("request",0)
                        if(request<=0)return
                        val unit=1024L*1024L
                        // Count currently available blocks without assuming other caches are reclaimable.
                        val free=runCatching { android.os.StatFs(filesDir.absolutePath).availableBytes }.getOrDefault(-1L)
                        val reply=org.json.JSONObject().put("type","storage").put("request",request)
                            .put("free",if(free>=0)free/unit*unit else -1L)
                        port.postMessage(android.webkit.WebMessage(reply.toString()))
                    }
                    "usage"->{
                        val request=command.optInt("request",0)
                        if(request<=0)return
                        val anchors=ListeningService.downloadAnchors(origin.toString(),generation,
                            command.optString("owner"),command.optString("tag"))
                        val reply=org.json.JSONObject().put("type","usage").put("request",request).put("anchors",anchors)
                        port.postMessage(android.webkit.WebMessage(reply.toString()))
                    }
                    "logout"->ListeningService.logout(origin.toString())
                    "stop"->ListeningService.stopDownload(origin.toString())
                    "open"->if(hasWindowFocus()){
                        val grant=DownloadedAudio.from(origin,command,generation) ?: return
                        val request=ListeningService.stage(grant)
                        startActivity(Intent(this@ReadingActivity,ListeningActivity::class.java).putExtra("request",request))
                    }
                }
            }
        })
        view.postWebMessage(android.webkit.WebMessage("family-downloaded-audio-v1",arrayOf(channels[1])),origin)
    }
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) audioPort?.postMessage(android.webkit.WebMessage("""{"type":"foreground"}"""))
    }

    private var selection: ValueCallback<Array<Uri>>? = null
    private val pickBooks = 27
    private val readAloud = 28
    private val notebookSaver = NotebookSaver(this)
    internal fun openNarration(grant:NarrationSource) {
        val intent=Intent(this,NarrationActivity::class.java).putExtra("book",grant.book)
        intent.putExtra("request",NarrationService.stage(grant))
        startActivityForResult(intent,readAloud)
    }
    private val pdfRuntimePath = Regex("""/pdfjs/6\.5\.438/(lib|cmaps|iccs|wasm|standard_fonts)/[A-Za-z0-9][A-Za-z0-9_.-]*""")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val origin = Uri.parse(intent.getStringExtra("server") ?: run { finish(); return })
        val localOnly = intent.getBooleanExtra("storedDownloadsOnly", false)
        val prefs = getSharedPreferences("server",MODE_PRIVATE)
        val bookSource = intent.getStringExtra("bookSource")?.takeIf {
            !localOnly && prefs.getString("baseUrl",null) == origin.toString() &&
                it in AddressRecoveryActivity.oldAddresses(prefs,origin.toString())
        }
        var previousFiles = savedInstanceState?.takeIf {
            it.getString("filesOrigin") == origin.toString()
        }?.getString("filesPlace")
        speech = ReaderSpeech(this)
        web = WebView(this)
        web.settings.apply {
            userAgentString += " ReaderRSOfflinePDF/1 FamilyMusicQueue/1 FamilySpokenList/1 FamilyNoteExport/1 FamilyCopyGroups/1 FamilyGroupDownloads/1 FamilyOfflinePlaylist/1 FamilyNasAudio/1 FamilyNasOffline/1 FamilyNasStyledDownload/1 FamilyMiniPlayer/1 FamilyFilmPicker/1 FamilyStripScreen/1 FamilyTextScreen/1"
            val generation = intent.getLongExtra("loginGeneration", 0L)
            if (generation > 0) userAgentString += " ReaderRSDeviceSession/$generation FamilyNarrationGuard/1"
            javaScriptEnabled = true
            domStorageEnabled = true
            blockNetworkLoads = localOnly
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val url = request.url
                if (request.method != "GET" || url.scheme != origin.scheme || url.encodedAuthority != origin.encodedAuthority)
                    return null
                val path = url.encodedPath ?: return null
                val asset = when (path) {
                    "/offline/" -> "index.html" to "text/html"
                    "/offline/navigator.css", "/offline/comic.css", "/offline/edition.css", "/offline/pdf-reader.css" -> url.lastPathSegment!! to "text/css"
                    "/offline/appearance.css" -> "appearance.css" to "text/css"
                    "/offline/appearance.js" -> "appearance.js" to "text/javascript"
                    "/offline/style.css" -> "style.css" to "text/css"
                    "/offline/text-tools.css", "/offline/film-picker.css", "/offline/book-picker.css", "/offline/notebook.css", "/offline/downloads.css", "/offline/list-order.css", "/offline/bookplate.css", "/offline/cinema.css", "/offline/listening.css" -> url.lastPathSegment!! to "text/css"
                    "/offline/excerpt.js", "/offline/text-tools.js", "/offline/reading-presets.js", "/offline/book-picker.js", "/offline/group-cache.js", "/offline/membership.js", "/offline/visibility.js", "/offline/downloads.js", "/offline/comic-strip.js", "/offline/cinema.js", "/offline/media-time.js",
                    "/offline/film-picker.js", "/offline/media-sets.js" -> url.lastPathSegment!! to "text/javascript"
                    "/offline/bookplate.js", "/offline/series-jackets.js", "/offline/series-queue.js", "/offline/series-previews.js", "/offline/series.js", "/offline/audio-guide.js", "/offline/media.js", "/offline/media-store.js", "/offline/list-order.js", "/offline/list-edits.js", "/offline/list-management.js", "/offline/reading-run.js", "/offline/playlist.js", "/offline/download-budget.js", "/offline/group-downloads.js", "/offline/music-queue.js", "/offline/book-transfer.js", "/offline/narration.js", "/offline/text-flow.js", "/offline/navigator.js", "/offline/reading-gestures.js", "/offline/pdf.js", "/offline/pdf-reader.js", "/offline/pdf-layout.js", "/offline/comic.js", "/offline/pdf-figures.js", "/offline/edition-layout.js", "/offline/edition-text.js", "/offline/edition.js", "/offline/publication.js", "/offline/text-projection.js", "/offline/chapter-location.js", "/offline/text-finder.js", "/offline/download-search.js", "/offline/note-list.js", "/offline/note-export.js", "/offline/title-picker.js", "/offline/local-restore.js", "/offline/local-notebook.js", "/offline/reviews.js", "/offline/bookmarks.js", "/offline/mark-control.js", "/offline/activity-meter.js", "/offline/device-session.js", "/offline/store.js", "/offline/reader.js", "/offline/sync.js", "/offline/sha256.js" ->
                        url.lastPathSegment!! to "text/javascript"
                    else -> {
                        if (!pdfRuntimePath.matches(path)) return null
                        val type = when {
                            path.endsWith(".mjs") || path.endsWith(".js") -> "text/javascript"
                            path.endsWith(".wasm") -> "application/wasm"
                            else -> "application/octet-stream"
                        }
                        path.removePrefix("/") to type
                    }
                }
                val body = try { assets.open("offline/" + asset.first) } catch (_: java.io.FileNotFoundException) { return null }
                return WebResourceResponse(asset.second, if (asset.second.startsWith("text/")) "utf-8" else null, 200, "OK", mapOf(
                    "Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff",
                    "Content-Security-Policy" to "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:; frame-src blob:; media-src blob:; worker-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
                ), body)
            }
            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                closeFullscreen()
                notebookSaver.detach()
                clearReaderScreen()
                paperPort?.close()
                paperPort = null
                applyPaper(if (systemNight(resources.configuration)) "night" else "default")
                bookTransfer?.close()
                bookTransfer = null
                filePort?.close()
                filePort = null
                filePlace = null
                audioPort?.close()
                audioPort = null
                speech.detach()
            }
            override fun onPageFinished(view: WebView, url: String?) {
                val current = Uri.parse(url ?: return)
                if (url == view.url && current.scheme == origin.scheme && current.encodedAuthority == origin.encodedAuthority) {
                    if (current.encodedPath == "/" || current.encodedPath == "/offline/") {
                        attachPaper(view, origin)
                        notebookSaver.attach(view, origin)
                    }
                    speech.attach(view, origin)
                    if(current.encodedPath=="/offline/")attachDownloadedAudio(view,origin)
                    if (bookSource != null && bookTransfer == null && url == "$origin/offline/?recoverBook=1") {
                        bookTransfer = BookTransferPort(this@ReadingActivity,view,origin,bookSource,
                            intent.getStringExtra("transferBook") ?: return,intent.getStringExtra("transferGen") ?: return,
                            intent.getBooleanExtra("transferCompleted",false))
                    }
                    if (current.encodedPath == "/") {
                        attachAudio(view, origin)
                        attachFiles(view, origin, previousFiles)
                        previousFiles = null
                        val generation = intent.getLongExtra("loginGeneration", 0L)
                        if (generation > 0) view.evaluateJavascript("typeof readerDeviceSession !== 'undefined'") { supported ->
                            if (supported == "false" && view.url == url && !isDestroyed) {
                                val prefs = getSharedPreferences("server", MODE_PRIVATE)
                                val key = "loginGeneration:$origin"
                                if (prefs.getLong(key, 0L) == generation) prefs.edit().putLong(key,-generation).commit()
                                intent.putExtra("loginGeneration",0L)
                                view.settings.userAgentString = view.settings.userAgentString.replace(" ReaderRSDeviceSession/$generation","")
                            }
                        }
                    }
                }
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (localOnly && request.isForMainFrame && url.encodedPath != "/offline/") {
                    Toast.makeText(this@ReadingActivity, "从连接页进入新地址的在线书房。", Toast.LENGTH_SHORT).show()
                    return true
                }
                if (url.scheme == origin.scheme && url.encodedAuthority == origin.encodedAuthority) return false
                if (!request.isForMainFrame && url.scheme == "blob") {
                    val source = Uri.parse(url.encodedSchemeSpecificPart)
                    val page = Uri.parse(view.url ?: "")
                    if (page.scheme == origin.scheme && page.encodedAuthority == origin.encodedAuthority &&
                        page.encodedPath == "/offline/" && source.scheme == origin.scheme &&
                        source.encodedAuthority == origin.encodedAuthority) return false
                }
                if (request.isForMainFrame && request.hasGesture() && url.scheme in listOf("http", "https") && url.userInfo == null) {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
                    } catch (_: android.content.ActivityNotFoundException) {
                        Toast.makeText(this@ReadingActivity, "没有可打开原站的浏览器", Toast.LENGTH_SHORT).show()
                    }
                }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: android.view.View, callback: CustomViewCallback) {
                val current = Uri.parse(web.url ?: "")
                if (fullView != null || current.scheme != origin.scheme ||
                    current.encodedAuthority != origin.encodedAuthority || current.encodedPath !in setOf("/", "/offline/")) {
                    callback.onCustomViewHidden()
                    return
                }
                fullView = view
                fullCallback = callback
                (web.parent as FrameLayout).addView(view, FrameLayout.LayoutParams(-1, -1))
                fullscreenBars(true)
            }

            override fun onHideCustomView() = closeFullscreen()

            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                selection?.onReceiveValue(null)
                selection = callback
                val picker = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                }
                try { startActivityForResult(picker, pickBooks) }
                catch (_: android.content.ActivityNotFoundException) {
                    selection?.onReceiveValue(null)
                    selection = null
                    Toast.makeText(this@ReadingActivity, "未找到系统文件选择器", Toast.LENGTH_LONG).show()
                }
                return true
            }
        }
        // Some Android 15 taskbars keep their three buttons dark even when
        // light icons are requested. Only tint the tappable bottom inset.
        val layout = object : FrameLayout(this@ReadingActivity) {
            private val strip = android.graphics.Paint().apply { color = 0xffa7b7af.toInt() }
            override fun onApplyWindowInsets(insets: android.view.WindowInsets): android.view.WindowInsets {
                if (android.os.Build.VERSION.SDK_INT >= 35) {
                    val buttons = insets.getInsets(android.view.WindowInsets.Type.tappableElement()).bottom
                    val height = insets.getInsets(android.view.WindowInsets.Type.navigationBars()).bottom
                    val next = minOf(buttons, height)
                    if (next != buttonInset) {
                        buttonInset = next
                        updateBarIcons()
                        invalidate()
                    }
                }
                return super.onApplyWindowInsets(insets)
            }
            override fun onDraw(canvas: android.graphics.Canvas) {
                super.onDraw(canvas)
                if (nightPaper && buttonInset > 0) {
                    canvas.drawRect(0f, (height - buttonInset).toFloat(), width.toFloat(), height.toFloat(), strip)
                }
            }
        }
        layout.setWillNotDraw(false)
        layout.fitsSystemWindows = true
        layout.addView(web)
        setContentView(layout)
        val resume = intent.getStringExtra("movedDownload")
        val path = when {
            !intent.getBooleanExtra("offline", false) -> "/"
            bookSource != null -> "/offline/?recoverBook=1"
            !localOnly && resume != null && Regex("[0-9a-f]{32}").matches(resume) -> "/offline/?media=1&resume=$resume"
            else -> "/offline/"
        }
        web.loadUrl(origin.toString() + path)
    }

    @Deprecated("Framework callback for the system document picker")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == readAloud) {
            if(resultCode==RESULT_OK)data?.getStringExtra("book")?.let { speech.returned(it) }
            return
        }
        if (notebookSaver.result(requestCode, resultCode, data)) return
        if (requestCode != pickBooks) return
        val uris = mutableListOf<Uri>()
        if (resultCode == RESULT_OK && data != null) {
            data.clipData?.let { clip -> for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let(uris::add) }
            data.data?.let(uris::add)
        }
        selection?.onReceiveValue(uris.distinct().filter { it.scheme == "content" }.toTypedArray())
        selection = null
    }

    private fun readingPage(): Boolean {
        val title = web.title ?: return false
        // The downloaded reader has a fixed title. Leave volume control
        // to Android on the offline shelf and during media playback.
        if (title == "离线阅读") return web.url?.let { Uri.parse(it).encodedPath } == "/offline/"
        return title == "阅读 · Reader RS" || title.endsWith(" · 家庭书房")
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val turn = when (keyCode) {
            KeyEvent.KEYCODE_VOLUME_DOWN -> "next"
            KeyEvent.KEYCODE_VOLUME_UP -> "prev"
            else -> return super.onKeyDown(keyCode, event)
        }
        if (!readingPage()) return super.onKeyDown(keyCode, event)
        if (event.repeatCount == 0) {
            val editionTurn = if (turn == "next") "editionNext" else "editionPrev"
            web.evaluateJavascript(
                """(() => {
                    if (document.querySelector('dialog[open]:not(#strip):not(#editionDialog)')) return;
                    const strip = document.getElementById('strip');
                    if (strip?.open) {
                        if (document.getElementById('stripZoom')?.getAttribute('aria-expanded') === 'true') return;
                        const automatic = document.getElementById('stripPause');
                        if (automatic?.offsetWidth) { automatic.click(); return; }
                        const view = document.getElementById('stripView');
                        view.scrollBy(0, Math.round(view.clientHeight * ('$turn' === 'next' ? 0.9 : -0.9)));
                        return;
                    }
                    if (typeof readingGestures !== 'undefined' &&
                        readingGestures.textStep?.('$turn' === 'next' ? 1 : -1)) return;
                    const button = document.getElementById('editionDialog')?.open ? '$editionTurn' : '$turn';
                    document.getElementById(button)?.click();
                })()""".trimIndent(), null
            )
        }
        return true
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (readingPage() && keyCode in listOf(KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN)) return true
        return super.onKeyUp(keyCode, event)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        // WebView's fullscreen CustomView consumes Back before Activity receives it.
        // Let the page dismiss an open sheet first, keeping the movie fullscreen.
        if (fullView != null && event.keyCode == KeyEvent.KEYCODE_BACK) {
            if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) navigateBack()
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    @Deprecated("Activity back navigation")
    override fun onBackPressed() = navigateBack()

    private fun navigateBack() {
        web.evaluateJavascript(
            """(() => {
                // A group editor or playback controls can sit on top of My Files.
                // Use the foreground dialog and respect the web app's save guard.
                const files = document.getElementById('organizer');
                const front = files?.open && document.activeElement?.closest('dialog[open]');
                const dialog = front || document.querySelector('dialog[open]:not(#editionDialog)');
                if (dialog && (dialog.id === 'orgEdit' || dialog.id === 'organizer')) {
                    const close = document.getElementById(dialog.id === 'orgEdit' ? 'orgCancel' : 'orgClose');
                    if (close) close.click();
                    else dialog.close();
                    return true;
                }
                if (dialog) {
                    const batchBack = document.getElementById('bulkBack');
                    if (dialog.id === 'memberDialog' && batchBack?.offsetWidth) {
                        batchBack.click();
                        return true;
                    }
                    if (dialog.id === 'copyReview' && typeof copyReviews !== 'undefined') { copyReviews.close(); return true; }
                    if (dialog.id === 'issueBrowser' && typeof issueBrowser !== 'undefined' && issueBrowser.back?.()) return true;
                    if (dialog.id === 'strip' && typeof comicStrip !== 'undefined' && comicStrip.back?.()) return true;
                    // Older servers handle pause and zoom through the original buttons.
                    const pause = dialog.querySelector('#stripPause');
                    const zoom = dialog.querySelector('#stripZoom[aria-expanded=true]');
                    if (pause?.offsetWidth) pause.click();
                    else if (zoom) zoom.click();
                    else dialog.close();
                    return true;
                }
                if (typeof cinema !== 'undefined' && cinema.back()) return true;
                if (typeof offlineMedia !== 'undefined' && offlineMedia.back?.()) return true;
                if (typeof readingGestures !== 'undefined' && readingGestures.back()) return true;
                if (document.getElementById('editionDialog')?.open && typeof editionBack === 'function') {
                    action(editionBack);
                    return true;
                }
                if (typeof localNotebook !== 'undefined' && localNotebook.back?.()) return true;
                if (typeof room !== 'undefined' && room.libraryBack?.()) return true;
                const back = ['cancelVideoPrepare','cancelAudioSwitch','back','backVideo','audioClose',
                    'backFamilySearch','notesBack','backToShelf','closeShelfSearch','findBooks',
                    'pickCancel','chooseBack','resolveBack','mediaBack']
                    .map(id => document.getElementById(id)).find(button => button?.offsetWidth);
                if (!back) return false;
                back.click();
                return true;
            })()""".trimIndent()
        ) {
            if (it != "true" && !isFinishing) {
                if (fullView != null) closeFullscreen() else finish()
            }
        }
    }

    override fun onStart() {
        super.onStart()
        if (::speech.isInitialized) speech.foreground(true)
    }

    override fun onResume() {
        super.onResume()
        readerResumed = true
    }

    override fun onPause() {
        readerResumed = false
        clearReaderScreen()
        paperPort?.postMessage(android.webkit.WebMessage("light:paused"))
        super.onPause()
    }

    override fun onStop() {
        if (::speech.isInitialized) speech.foreground(false)
        super.onStop()
    }

    override fun onDestroy() {
        clearReaderScreen()
        notebookSaver.destroy()
        closeFullscreen()
        paperPort?.close()
        paperPort = null
        bookTransfer?.close()
        filePort?.close()
        filePort = null
        audioPort?.close()
        if (::speech.isInitialized) speech.destroy()
        selection?.onReceiveValue(null)
        if (::web.isInitialized) {
            (web.parent as? FrameLayout)?.removeView(web)
            web.destroy()
        }
        super.onDestroy()
    }
}
