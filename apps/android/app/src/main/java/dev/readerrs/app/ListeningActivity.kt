package dev.readerrs.app

import android.app.Activity
import android.app.AlertDialog
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.*
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import java.util.concurrent.Executor

class ListeningActivity : Activity() {
    private lateinit var future: ListenableFuture<MediaController>
    private var controller: MediaController? = null
    private lateinit var titleView: TextView
    private lateinit var closePlayer: Button
    private lateinit var chapter: TextView
    private lateinit var time: TextView
    private lateinit var message: TextView
    private lateinit var seek: SeekBar
    private lateinit var jump: Button
    private lateinit var toggle: Button
    private lateinit var rate: Button
    private lateinit var modeButton: Button
    private val modes=linkedMapOf("order" to "顺序播放","shuffle" to "随机播放","one" to "单曲循环","all" to "列表循环")
    private lateinit var sleep: Button
    private lateinit var prev: Button
    private lateinit var next: Button
    private lateinit var catalog: Button
    private val guideWorker=java.util.concurrent.Executors.newSingleThreadExecutor()
    private var guideTask:java.util.concurrent.Future<*>?=null
    private var source:ListeningSource?=null
    private var guideId:String?=null
    private var guideRetryAt = Long.MAX_VALUE
    private var guideRetryDelay = 2000L
    private var guide=org.json.JSONObject()
    private lateinit var lyricButton:Button
    private lateinit var sectionButton:Button
    private var dragging = false
    private val main = Handler(Looper.getMainLooper())
    private val render = object : Runnable {
        override fun run() { refresh(); main.postDelayed(this, 400) }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            fitsSystemWindows = true
            val pad = (20 * resources.displayMetrics.density).toInt()
            setPadding(pad,pad,pad,pad)
        }
        fun label(size: Float) = TextView(this).also { it.textSize = size; layout.addView(it) }
        fun row() = LinearLayout(this).also { layout.addView(it) }
        fun button(name: String, parent: LinearLayout = layout, click: () -> Unit) = Button(this).also {
            it.text = name
            it.setOnClickListener { click() }
            if (parent === layout) parent.addView(it)
            else parent.addView(it,LinearLayout.LayoutParams(0,LinearLayout.LayoutParams.WRAP_CONTENT,1f))
        }
        titleView = label(24f)
        chapter = label(20f)
        time = label(16f)
        seek = SeekBar(this).also { layout.addView(it); it.contentDescription = "收听位置"; it.max = 10000 }
        seek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onStartTrackingTouch(bar: SeekBar) { dragging = true }
            override fun onProgressChanged(bar: SeekBar, progress: Int, fromUser: Boolean) {
                if (fromUser) controller?.takeIf { it.duration > 0 }?.let { time.text = clock(it.duration * progress / 10000) + " / " + clock(it.duration) }
            }
            override fun onStopTrackingTouch(bar: SeekBar) {
                controller?.takeIf { it.duration > 0 }?.let { it.seekTo(it.duration * bar.progress / 10000) }
                dragging = false
            }
        })
        jump = button("跳转到时间") { chooseTime() }
        toggle = button("播放") { controller?.let { p ->
            if (p.isPlaying) p.pause() else {
                if (p.playbackState == Player.STATE_ENDED) p.seekTo(0L)
                if (p.playbackState == Player.STATE_IDLE) p.prepare()
                p.play()
            }
        } }
        val settings = row()
        rate = button("播放速度",settings) { chooseRate() }
        sleep = button("睡眠定时",settings) { chooseSleep() }
        modeButton=button("播放模式") {
            val entries=modes.entries.toList()
            AlertDialog.Builder(this).setTitle("播放模式").setSingleChoiceItems(entries.map { it.value }.toTypedArray(),
                entries.indexOfFirst { it.key==ListeningService.currentMode() }){dialog,at->
                ListeningService.mode(entries[at].key);dialog.dismiss()
            }.show()
        }
        modeButton.visibility=View.GONE
        val navigation = row()
        prev = button("上一章",navigation) { controller?.seekToPreviousMediaItem() }
        next = button("下一章",navigation) { controller?.seekToNextMediaItem() }
        catalog = button("选章") { controller?.let { p ->
            val titles = Array(p.mediaItemCount) { p.getMediaItemAt(it).mediaMetadata.title.toString() }
            AlertDialog.Builder(this).setTitle(if (p.mediaMetadata.mediaType == MediaMetadata.MEDIA_TYPE_MUSIC) "曲目" else "章节").setSingleChoiceItems(titles,p.currentMediaItemIndex) { d, at ->
                p.seekToDefaultPosition(at); p.play(); d.dismiss()
            }.show()
        } }
        sectionButton=button("文件内章节") { chooseCue("chapters","文件内章节") }
        lyricButton=button("歌词") { chooseCue("lines","歌词") }
        for(control in listOf(sectionButton,lyricButton)){
            control.maxLines=2
            control.ellipsize=android.text.TextUtils.TruncateAt.END
        }
        sectionButton.visibility=View.GONE
        lyricButton.visibility=View.GONE
        message = label(16f)
        closePlayer = button("返回书目") { finish() }
        button("停止并关闭") {
            ListeningService.stopListening()
            finish()
        }
        setContentView(ScrollView(this).apply { fitsSystemWindows = true; addView(layout) })
        future = MediaController.Builder(this, SessionToken(this, ComponentName(this, ListeningService::class.java))).buildAsync()
        future.addListener({
            if (isDestroyed || isFinishing) return@addListener
            runCatching { future.get() }.onSuccess {
                controller = it
                // Rotation or activity recreation must not restart a live queue.
                if (state == null || it.mediaItemCount == 0) open(intent)
                refresh()
            }.onFailure { message.text = "无法连接系统播放服务" }
        }, Executor { main.post(it) })
    }

    private fun open(source: Intent) {
        val request = source.getStringExtra("request")
        if (ListeningService.isStaged(request)) {
            startService(Intent(this, ListeningService::class.java).setAction(ListeningService.OPEN)
                .putExtra("request", request))
        } else if (!ListeningService.hasQueue()) {
            // Return to the authenticated room when Android recreates a dead player's activity.
            if (isTaskRoot) startActivity(Intent(this, MainActivity::class.java))
            finish()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (controller != null) open(intent)
    }
    private fun clock(ms: Long): String {
        val seconds = ms.coerceAtLeast(0L) / 1000
        return if (seconds >= 3600) "%d:%02d:%02d".format(seconds / 3600, seconds / 60 % 60, seconds % 60)
            else "%d:%02d".format(seconds / 60, seconds % 60)
    }

    private fun TextView.display(value:CharSequence) {
        if (!android.text.TextUtils.equals(text, value)) text=value
    }

    private fun refresh() {
        val p = controller ?: return
        titleView.display(p.mediaMetadata.albumTitle ?: "有声书")
        val music = p.mediaMetadata.mediaType == MediaMetadata.MEDIA_TYPE_MUSIC
        prev.display(if (music) "上一首" else "上一章")
        next.display(if (music) "下一首" else "下一章")
        val mode=ListeningService.currentMode()
        modeButton.visibility=if(mode==null)View.GONE else View.VISIBLE
        modeButton.display("播放模式 · "+(modes[mode] ?: ""))
        val percent = Math.round(p.playbackParameters.speed * 100)
        rate.display("播放速度 · " + rateLabel(percent))
        sleep.display("睡眠定时 · " + ListeningService.sleepLabel(music))
        rate.isEnabled = p.mediaItemCount > 0
        sleep.isEnabled = rate.isEnabled
        catalog.display(if (music) "选曲" else "选章")
        closePlayer.display(if (music) "返回音乐库" else "返回书目")
        chapter.display(if (music) listOfNotNull(p.mediaMetadata.title, p.mediaMetadata.artist).joinToString(" · ") else p.mediaMetadata.title ?: "")
        updateGuide(p)
        message.display(ListeningService.status)
        message.visibility = if (message.text.isEmpty()) View.GONE else View.VISIBLE
        toggle.display(if (p.isPlaying) "暂停" else "播放")
        toggle.isEnabled = p.mediaItemCount > 0
        catalog.isEnabled = toggle.isEnabled
        prev.isEnabled = p.hasPreviousMediaItem()
        next.isEnabled = p.hasNextMediaItem()
        jump.isEnabled = p.duration > 0 && p.isCurrentMediaItemSeekable
        seek.isEnabled = p.duration > 0
        if (!dragging) {
            seek.progress = if (p.duration > 0) (10000L * p.currentPosition / p.duration).toInt() else 0
            time.display(clock(p.currentPosition) + " / " + clock(p.duration))
        }
    }
    private fun cueAt(cues:org.json.JSONArray?,ms:Long):Int {
        var low=0
        var high=cues?.length() ?: 0
        while(low<high){
            val mid=(low+high)/2
            if(cues!!.getJSONObject(mid).getLong("ms")<=ms)low=mid+1 else high=mid
        }
        return low-1
    }

    private fun updateGuide(p:Player){
        val id=p.currentMediaItem?.mediaId
        val active=ListeningService.sourceFor(id)
        val changed = guideId != id || source !== active
        if (changed || android.os.SystemClock.elapsedRealtime() >= guideRetryAt) {
            guideTask?.cancel(false)
            if (changed) {
                guideId = id
                source = active
                guide = org.json.JSONObject()
                guideRetryDelay = 2000L
            }
            guideRetryAt = Long.MAX_VALUE
            if (active != null && id != null) {
                guideTask = guideWorker.submit {
                    val result = runCatching { active.guide(id) }
                    main.post {
                        if (isDestroyed || guideId != id || source !== active) return@post
                        result.onSuccess { guide = it }.onFailure { error ->
                            val transient = error is java.io.IOException && (error !is ListeningError ||
                                error.status == 429 || error.status >= 500)
                            if ((active as? ListeningGrant)?.nas == true && transient) {
                                guideRetryAt = android.os.SystemClock.elapsedRealtime() + guideRetryDelay
                                guideRetryDelay = (guideRetryDelay * 2).coerceAtMost(30000L)
                            }
                        }
                    }
                }
            }
        }
        fun show(button:Button,key:String,title:String,plain:Boolean=false){
            val cues=guide.optJSONArray(key)
            button.visibility=if((cues?.length() ?: 0)>0 || plain)View.VISIBLE else View.GONE
            val at=cueAt(cues,p.currentPosition)
            val current=cues?.optJSONObject(at)?.optString("text").orEmpty()
            button.display(if(current.isBlank())title else "$title · $current")
        }
        show(sectionButton,"chapters","文件内章节")
        show(lyricButton,"lines","歌词",guide.optString("text").isNotBlank())
    }

    private fun chooseCue(key:String,title:String){
        val p=controller ?: return
        val id=guideId
        val original=source
        val cues=guide.optJSONArray(key)
        if(cues==null || cues.length()==0){
            AlertDialog.Builder(this).setTitle(title).setMessage(guide.optString("text")).setPositiveButton("关闭",null).show()
            return
        }
        val labels=Array(cues.length()){i->
            val cue=cues.getJSONObject(i)
            clock(cue.getLong("ms"))+"　"+cue.getString("text")
        }
        AlertDialog.Builder(this).setTitle(title).setSingleChoiceItems(labels,cueAt(cues,p.currentPosition)){dialog,at->
            if(p.currentMediaItem?.mediaId==id && ListeningService.sourceFor(id)===original && p.isCurrentMediaItemSeekable)
                p.seekTo(cues.getJSONObject(at).getLong("ms").coerceAtMost(p.duration.coerceAtLeast(0L)))
            dialog.dismiss()
        }.show()
    }
    private fun rateLabel(percent: Int) = java.math.BigDecimal.valueOf(percent.toLong(),2).stripTrailingZeros().toPlainString() + "×"

    private fun chooseRate() {
        val p = controller ?: return
        val choices = ListeningGrant.rates
        AlertDialog.Builder(this).setTitle("播放速度")
            .setSingleChoiceItems(choices.map(::rateLabel).toTypedArray(),choices.indexOf(Math.round(p.playbackParameters.speed * 100))) { dialog, at ->
                ListeningService.speed(choices[at])
                dialog.dismiss()
            }.show()
    }

    private fun chooseSleep() {
        val music = controller?.mediaMetadata?.mediaType == MediaMetadata.MEDIA_TYPE_MUSIC
        val presets = listOf(15,30,45,60,90,120)
        val options = listOf("关闭定时", if (music) "播完本曲" else "播完本章") + presets.map { "$it 分钟" } + "自定义分钟"
        AlertDialog.Builder(this).setTitle("睡眠定时").setItems(options.toTypedArray()) { _, at ->
            when (at) {
                0 -> ListeningService.sleep(0)
                1 -> ListeningService.sleep(0,true)
                options.lastIndex -> customSleep()
                else -> ListeningService.sleep(presets[at - 2])
            }
        }.show()
    }

    private fun customSleep() {
        val input = EditText(this).apply {
            hint = "1 至 240 分钟"
            contentDescription = "分钟数"
            inputType = android.text.InputType.TYPE_CLASS_NUMBER
            setSingleLine()
        }
        val dialog = AlertDialog.Builder(this).setTitle("自定义睡眠定时").setView(input)
            .setNegativeButton("取消",null).setPositiveButton("应用定时",null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val minutes = input.text.toString().toIntOrNull()
                if (minutes == null || minutes !in 1..240) input.error = input.hint
                else { ListeningService.sleep(minutes); dialog.dismiss() }
            }
        }
        dialog.show()
    }

    private fun chooseTime() {
        val player = controller ?: return
        val chapterId = player.currentMediaItem?.mediaId ?: return
        val input = EditText(this).apply {
            hint = "时:分:秒、分:秒或总秒数"
            contentDescription = "指定播放时间"
            setSingleLine()
            inputType = android.text.InputType.TYPE_CLASS_DATETIME or android.text.InputType.TYPE_DATETIME_VARIATION_TIME
        }
        val dialog = AlertDialog.Builder(this).setTitle("跳转到时间").setView(input)
            .setNegativeButton("取消", null).setPositiveButton("跳转", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val parts = input.text.toString().trim().replace('：', ':').split(':')
                val valid = parts.size in 1..3 && parts.all { it.matches(Regex("[0-9]{1,8}")) } &&
                    parts.drop(1).all { it.length <= 2 && it.toInt() < 60 }
                val ms = if (valid) parts.fold(0L) { t, n -> t * 60 + n.toLong() } * 1000 else -1L
                if (player.currentMediaItem?.mediaId != chapterId) { dialog.dismiss(); return@setOnClickListener }
                if (ms < 0 || ms > player.duration) {
                    input.error = "请输入有效时间，最长为 " + clock(player.duration.coerceAtLeast(0))
                } else {
                    player.seekTo(ms)
                    dialog.dismiss()
                }
            }
        }
        dialog.show()
    }
    override fun onStart() { super.onStart(); main.post(render) }
    override fun onStop() { main.removeCallbacks(render); super.onStop() }
    override fun onDestroy() {
        guideWorker.shutdownNow()
        MediaController.releaseFuture(future)
        super.onDestroy()
    }
}
