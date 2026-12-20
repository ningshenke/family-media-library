package dev.readerrs.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject

/** Each top-level Reader document receives its own port, addressed to its selected server origin. */
internal class ReaderSpeech(private val activity: ReadingActivity) {
    private val app = activity.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val audio = app.getSystemService(AudioManager::class.java)
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(attributes).setWillPauseWhenDucked(true)
        .setOnAudioFocusChangeListener({ change -> if (change < 0) pause("其他音频已取得焦点") }, main).build()
    private var hasFocus = false
    private var port: WebMessagePort? = null
    private var engine: TextToSpeech? = null
    private var ready = false
    private var destroyed = false
    private var active: String? = null
    private var visible = false

    fun attach(web: WebView, origin: Uri) {
        detach()
        val ports = web.createWebMessageChannel()
        port = ports[0]
        ports[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(sender: WebMessagePort, message: WebMessage) {
                if (sender !== port || destroyed) return
                val raw = message.data ?: return
                if (raw.length > 12000) return
                val command = runCatching { JSONObject(raw) }.getOrNull() ?: return
                when (command.optString("type")) {
                    "background" -> {
                        val current=Uri.parse(web.url ?: return)
                        if(current.scheme==origin.scheme && current.encodedAuthority==origin.encodedAuthority &&
                            current.encodedPath=="/" && visible && activity.hasWindowFocus()){
                            NarrationGrant.from(origin,command)?.let { activity.openNarration(it) }
                        }
                    }
                    "downloadUsage" -> {
                        val current=Uri.parse(web.url ?: return)
                        val generation=activity.intent.getLongExtra("loginGeneration",0L)
                        val request=command.optInt("request",0)
                        if(current.scheme!=origin.scheme || current.encodedAuthority!=origin.encodedAuthority ||
                            current.encodedPath!="/offline/" || generation<=0 || request<=0)return
                        val books=NarrationService.downloadAnchors(origin.toString(),generation,
                            command.optString("owner"),command.optString("tag"))
                        val reply=JSONObject().put("type","downloadUsage").put("request",request).put("books",books)
                        sender.postMessage(WebMessage(reply.toString()))
                    }
                    "download" -> {
                        val current=Uri.parse(web.url ?: return)
                        val generation=activity.intent.getLongExtra("loginGeneration",0)
                        if(current.scheme==origin.scheme && current.encodedAuthority==origin.encodedAuthority &&
                            current.encodedPath=="/offline/" && visible && activity.hasWindowFocus() && generation>0){
                            DownloadNarration.from(origin,command,generation)?.let { activity.openNarration(it) }
                        }
                    }
                    "logout" -> NarrationService.logout(origin.toString())
                    "voices" -> requestVoices()
                    "speak" -> speak(command)
                    "stop" -> stop()
                }
            }
        }, main)
        web.postWebMessage(WebMessage("reader-rs-speech-v1", arrayOf(ports[1])), origin)
    }

    private fun emit(type: String, id: String? = null, message: String? = null, voices: JSONArray? = null) {
        val event = JSONObject().put("type", type)
        if (id != null) event.put("id", id)
        if (message != null) event.put("message", message)
        if (voices != null) event.put("voices", voices).put("background",true)
        if (voices != null || type=="unavailable") event.put("downloads",activity.intent.getLongExtra("loginGeneration",0)>0)
        port?.postMessage(WebMessage(event.toString()))
    }

    fun returned(book:String) {
        port?.postMessage(WebMessage(JSONObject().put("type","returned").put("book",book).toString()))
    }

    private fun requestVoices() {
        if (ready) { sendVoices(); return }
        if (engine != null) return
        engine = TextToSpeech(app) { status -> main.post {
            if (destroyed) return@post
            if (status != TextToSpeech.SUCCESS) {
                engine?.shutdown()
                engine = null
                emit("unavailable", message = "系统未提供可用的朗读引擎，请检查 Android 的文字转语音设置")
                return@post
            }
            ready = true
            engine?.setAudioAttributes(attributes)
            engine?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String) = report("start", id)
                override fun onDone(id: String) = report("done", id)
                @Deprecated("Platform callback")
                override fun onError(id: String) = report("error", id)
                override fun onError(id: String, errorCode: Int) = report("error", id)
            })
            sendVoices()
        } }
    }

    private fun report(type: String, id: String) {
        main.post {
            if (active == id && !destroyed) {
                if (type != "start") active = null
                emit(type, id, if (type == "error") "系统朗读失败，请检查音色与语言数据" else null)
            }
        }
    }

    private fun installed(): List<Voice> = engine?.voices.orEmpty()
        .filter { TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty() }
        .sortedWith(compareBy<Voice>({ it.isNetworkConnectionRequired }, { it.locale.language !in setOf("zh","cmn") }, { it.name }))

    private fun sendVoices() {
        val voices = JSONArray()
        for (voice in installed()) {
            voices.put(JSONObject().put("id", voice.name).put("name", voice.name)
                .put("lang", voice.locale.toLanguageTag()).put("remote", voice.isNetworkConnectionRequired))
        }
        val hint = if (voices.length() == 0) "请先在系统朗读引擎中安装语音数据，再重新打开朗读面板" else null
        emit("voices", message = hint, voices = voices)
    }

    private fun speak(command: JSONObject) {
        val id = command.optString("id")
        val text = command.optString("text")
        val rate = command.optDouble("rate", 1.0)
        val selected = command.optString("voice")
        if (id.isEmpty() || id.length > 96) return
        val voice = installed().firstOrNull { it.name == selected }
        if (!ready || !visible || voice == null || text.isBlank() || text.length > 480 || rate !in 0.5..2.0) {
            emit("error", id, "设备或所选音色不可用")
            return
        }
        if (!hasFocus) hasFocus = audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        if (!hasFocus) { emit("error", id, "无法取得音频焦点"); return }
        active = id
        val tts = engine ?: return
        if (tts.setVoice(voice) == TextToSpeech.ERROR || tts.setSpeechRate(rate.toFloat()) == TextToSpeech.ERROR ||
            tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.ERROR) {
            stop()
            emit("error", id, "系统朗读引擎拒绝合成这句话")
        }
    }

    private fun stop() {
        active = null
        engine?.stop()
        if (hasFocus) { audio.abandonAudioFocusRequest(focus); hasFocus = false }
    }

    private fun pause(reason: String) {
        val id = active
        stop()
        emit("interrupted", id, reason)
    }

    fun foreground(value: Boolean) {
        visible = value
        if (!visible) pause("已暂停，返回书房可继续")
    }

    fun detach() {
        stop()
        port?.close()
        port = null
    }

    fun destroy() {
        destroyed = true
        detach()
        engine?.shutdown()
        engine = null
    }
}
