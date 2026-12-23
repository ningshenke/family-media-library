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
    private lateinit var ui: ListeningPanel
    private lateinit var favorite: ListeningFavorite
    private var dragItem: String? = null
    private var dragSource: ListeningSource? = null
    private val modes=linkedMapOf("order" to "顺序播放","shuffle" to "随机播放","one" to "单曲循环","all" to "列表循环")
    private val guideWorker=java.util.concurrent.Executors.newSingleThreadExecutor()
    private var guideTask:java.util.concurrent.Future<*>?=null
    private var source:ListeningSource?=null
    private var guideId:String?=null
    private var guideRetryAt = Long.MAX_VALUE
    private var guideRetryDelay = 2000L
    private var guide=org.json.JSONObject()
    private var preferLyrics=false
    private var boundGuide:org.json.JSONObject?=null
    private var dragging = false
    private val main = Handler(Looper.getMainLooper())
    private val render = object : Runnable {
        override fun run() { refresh(); main.postDelayed(this, 400) }
    }

    override fun onCreate(state: Bundle?) {
        if(resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES) setTheme(android.R.style.Theme_Material_NoActionBar)
        super.onCreate(state)
        preferLyrics=state?.getBoolean("lyrics")==true
        ui = ListeningPanel(this)
        favorite = ListeningFavorite(ui.star)
        setContentView(ui.root)
        ui.collapse.setOnClickListener { finish() }
        ui.more.setOnClickListener {
            val player=controller ?: return@setOnClickListener
            AlertDialog.Builder(this)
                .setTitle(player.mediaMetadata.title ?: "播放器")
                .setMessage(listOfNotNull(player.mediaMetadata.artist, player.mediaMetadata.albumTitle).joinToString(" · "))
                .setNegativeButton("返回",null)
                .setPositiveButton("停止并关闭"){_,_ -> ListeningService.stopListening();finish()}
                .show()
        }
        ui.seek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onStartTrackingTouch(bar: SeekBar) {
                dragging = true
                dragItem = controller?.currentMediaItem?.mediaId
                dragSource = ListeningService.sourceFor(dragItem)
            }
            override fun onProgressChanged(bar: SeekBar, progress: Int, fromUser: Boolean) {
                if (fromUser) controller?.takeIf { it.duration > 0 }?.let {
                    val position = it.duration * progress / 10000
                    showTime(position,it.duration)
                    if (!dragging && it.isCurrentMediaItemSeekable) it.seekTo(position)
                }
            }
            override fun onStopTrackingTouch(bar: SeekBar) {
                controller?.takeIf { it.duration > 0 && it.isCurrentMediaItemSeekable &&
                    it.currentMediaItem?.mediaId==dragItem && ListeningService.sourceFor(dragItem)===dragSource
                }?.let { it.seekTo(it.duration * bar.progress / 10000) }
                dragging = false
                dragSource = null
            }
        })
        ui.previous.setOnClickListener { controller?.seekToPreviousMediaItem() }
        ui.next.setOnClickListener { controller?.seekToNextMediaItem() }
        ui.back.setOnClickListener { skip(-15000) }
        ui.forward.setOnClickListener { skip(15000) }
        ui.toggle.setOnClickListener {
            controller?.let { p ->
                if (p.playWhenReady && p.playbackState != Player.STATE_ENDED) p.pause() else {
                    if (p.playbackState == Player.STATE_ENDED) p.seekTo(0L)
                    if (p.playbackState == Player.STATE_IDLE) p.prepare()
                    p.play()
                }
                refresh()
            }
        }
        ui.playlist.setOnClickListener {
            val p=controller ?: return@setOnClickListener
            val item=p.currentMediaItem ?: return@setOnClickListener
            val grant=ListeningService.sourceFor(item.mediaId) as? ListeningGrant ?: return@setOnClickListener
            val revision=ListeningService.queueVersion(grant) ?: return@setOnClickListener
            if(grant.canSaveToList) {
                playlistDialog?.dismiss()
                playlistDialog=ListeningPlaylist(this,grant,revision,item.mediaId,
                    item.mediaMetadata.title?.toString().orEmpty()).also { it.show() }
            }
        }
        ui.jump.setOnClickListener { chooseTime() }
        ui.rate.setOnClickListener { chooseRate() }
        ui.sleep.setOnClickListener { chooseSleep() }
        ui.mode.setOnClickListener {
            val entries=modes.entries.toList()
            AlertDialog.Builder(this).setTitle("播放模式").setSingleChoiceItems(entries.map { it.value }.toTypedArray(),
                entries.indexOfFirst { it.key==ListeningService.currentMode() }){dialog,at->
                ListeningService.mode(entries[at].key);dialog.dismiss()
            }.show()
        }
        ui.catalog.setOnClickListener { chooseItem() }
        ui.section.setOnClickListener { chooseSection() }
        ui.selectLyrics={visible ->
            preferLyrics=visible
            refresh()
        }
        ui.lyric.setOnClickListener { ui.selectLyrics(!preferLyrics) }
        future = MediaController.Builder(this, SessionToken(this, ComponentName(this, ListeningService::class.java))).buildAsync()
        future.addListener({
            if (isDestroyed || isFinishing) return@addListener
            runCatching { future.get() }.onSuccess {
                controller = it
                // Rotation or activity recreation must not restart a live queue.
                if (state == null || it.mediaItemCount == 0) open(intent)
                refresh()
            }.onFailure { ui.message.visibility=View.VISIBLE;ui.message.text="无法连接系统播放服务" }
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
        } else {
            // Only open the list for the live item that the mini player saw.
            // Rotation and a later ordinary expand must not reopen the dialog.
            val item = source.getStringExtra("catalogItem") ?: return
            source.removeExtra("catalogItem")
            if (controller?.currentMediaItem?.mediaId == item) chooseItem()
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

    private fun skip(delta:Long) {
        val p=controller ?: return
        if(p.isCurrentMediaItemSeekable && p.duration>0) p.seekTo((p.currentPosition+delta).coerceIn(0,p.duration))
    }

    private fun showTime(position:Long,duration:Long){
        ui.elapsed.display(clock(position))
        ui.remaining.display(if(duration>0)"−"+clock(duration-position) else "–:––")
    }

    private fun refresh() {
        val p = controller ?: return
        if(p.mediaItemCount==0 && !ListeningService.hasQueue() && ListeningService.status==ListeningService.EMPTY_QUEUE){
            if(!isFinishing) {
                Toast.makeText(this,ListeningService.EMPTY_QUEUE,Toast.LENGTH_SHORT).show()
                finish()
            }
            return
        }
        val info=p.mediaMetadata
        val music=info.mediaType==MediaMetadata.MEDIA_TYPE_MUSIC
        val album=info.albumTitle?.toString().orEmpty()
        val id=p.currentMediaItem?.mediaId
        val active=ListeningService.sourceFor(id)
        favorite.bind(active,id)
        ui.playlist.visibility=if(active is ListeningGrant && active.canSaveToList) View.VISIBLE else View.GONE
        ui.artwork(ListeningService.cover(id),album,music,active is DownloadedAudio,p.currentMediaItemIndex,p.mediaItemCount)
        ui.previous.display(if(music)"上一首" else "上一章")
        ui.next.display(if(music)"下一首" else "下一章")
        val mode=ListeningService.currentMode()
        ui.mode.visibility=if(mode==null)View.GONE else View.VISIBLE
        if(mode!=null){
            ui.mode.display("播放模式 · "+modes[mode])
            ui.mode.symbol=mode
            ui.mode.caption=modes[mode].orEmpty()
        }
        val speed=rateLabel(Math.round(p.playbackParameters.speed*100))
        ui.rate.display("播放速度 · "+speed)
        ui.rate.caption=speed+" 倍速"
        val timer=ListeningService.sleepLabel(music)
        ui.sleep.display("睡眠定时 · "+timer)
        ui.sleep.caption=if(timer=="关闭")"定时" else timer.removePrefix("剩余 ")
        ui.sleep.active=timer!="关闭"
        ui.rate.isEnabled=p.mediaItemCount>0
        ui.sleep.isEnabled=ui.rate.isEnabled
        ui.catalog.display(if(music)"选曲" else "选章")
        ui.catalog.caption=if(music)"曲目" else "章节"
        ui.title.display(info.title ?: "")
        ui.byline.display(listOf(info.artist?.toString().orEmpty(),album).filter { it.isNotBlank() }.distinct().joinToString(" · "))
        updateGuide(p)
        ui.message.display(ListeningService.status)
        ui.message.visibility=if(ui.message.text.isEmpty())View.GONE else View.VISIBLE
        val playing=p.playWhenReady && p.playbackState!=Player.STATE_ENDED
        ui.toggle.display(if(playing)"暂停" else "播放")
        ui.toggle.symbol=if(playing)"pause" else "play"
        ui.toggle.isEnabled=p.mediaItemCount>0
        ui.catalog.isEnabled=ui.toggle.isEnabled
        ui.previous.isEnabled=p.hasPreviousMediaItem()
        ui.next.isEnabled=p.hasNextMediaItem()
        val seekable=p.duration>0 && p.isCurrentMediaItemSeekable
        ui.jump.isEnabled=seekable
        ui.back.isEnabled=seekable
        ui.forward.isEnabled=seekable
        ui.seek.isEnabled=seekable
        if (!dragging) {
            ui.seek.progress = if (p.duration>0) (10000L*p.currentPosition/p.duration).toInt() else 0
            showTime(p.currentPosition,p.duration)
        }
    }

    private var playlistDialog:ListeningPlaylist?=null
    private var queueDialog:ListeningQueue?=null
    private fun chooseItem() {
        val player=controller ?: return
        val current=player.currentMediaItem?.mediaId ?: return
        val grant=ListeningService.sourceFor(current) ?: return
        if((grant is ListeningGrant && grant.editable) || (grant is DownloadedAudio && grant.musicQueue)) {
            queueDialog=ListeningQueue(this,player,grant).also { it.show { favorite.reset() } }
            return
        }
        val music=player.mediaMetadata.mediaType==MediaMetadata.MEDIA_TYPE_MUSIC
        val ids=List(player.mediaItemCount){player.getMediaItemAt(it).mediaId}
        val titles=ids.indices.map { i -> player.getMediaItemAt(i).mediaMetadata.title.toString() }
        val filter=EditText(this).apply{
            hint=if(music)"输入曲名或序号" else "输入章名或序号"
            contentDescription=hint
            setSingleLine()
        }
        val items=ListView(this).apply{ choiceMode=ListView.CHOICE_MODE_SINGLE }
        val content=LinearLayout(this).apply{
            orientation=LinearLayout.VERTICAL
            val margin=(16*resources.displayMetrics.density).toInt()
            setPadding(margin,0,margin,0)
            addView(filter,-1,-2)
            addView(items,-1,(resources.displayMetrics.heightPixels*.46).toInt())
        }
        val dialog=AlertDialog.Builder(this).setTitle(if(music)"曲目" else "章节")
            .setView(content).setNegativeButton("关闭",null).setNeutralButton("当前播放",null).create()
        var visible=ids.indices.toList()
        fun search(){
            val q=java.text.Normalizer.normalize(filter.text.toString().trim(),java.text.Normalizer.Form.NFKC)
            val number=q.toIntOrNull()
            visible=if(number!=null && number in 1..ids.size)listOf(number-1)
                else ids.indices.filter { titles[it].contains(q,true) }
            val labels=visible.map { (it+1).toString()+"　"+titles[it] }
            items.adapter=ArrayAdapter(this,android.R.layout.simple_list_item_single_choice,labels)
            val at=visible.indexOf(ids.indexOf(player.currentMediaItem?.mediaId))
            if(at>=0)items.setItemChecked(at,true)
            items.setSelection(if(q.isEmpty())(at-1).coerceAtLeast(0) else 0)
            dialog.setTitle(if(visible.isEmpty())"没有匹配的内容" else (if(music)"曲目" else "章节")+" · "+visible.size)
        }
        filter.addTextChangedListener(object:android.text.TextWatcher{
            override fun afterTextChanged(s:android.text.Editable?)=search()
            override fun onTextChanged(s:CharSequence?,start:Int,before:Int,count:Int){}
            override fun beforeTextChanged(s:CharSequence?,start:Int,count:Int,after:Int){}
        })
        items.setOnItemClickListener { _,_,row,_ ->
            val picked=visible.getOrNull(row)?.let{ids[it]}
            val at=(0 until player.mediaItemCount).firstOrNull{player.getMediaItemAt(it).mediaId==picked}
            if(at!=null && ListeningService.sourceFor(player.currentMediaItem?.mediaId)===grant){
                if(at!=player.currentMediaItemIndex || player.playbackState==Player.STATE_ENDED)player.seekToDefaultPosition(at)
                player.play()
            }else Toast.makeText(this,"播放列表已更改，请重新选择",Toast.LENGTH_SHORT).show()
            dialog.dismiss()
        }
        dialog.window?.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN or
            android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        dialog.show()
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener { filter.setText("") }
        search()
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
                if (boundGuide!=null) {
                    boundGuide=null
                    ui.lyrics.bind(null,"",::clock) {}
                }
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
        show(ui.section,"chapters","文件内章节")
        val lines=guide.optJSONArray("lines")
        val plain=guide.optString("text")
        val available=(lines?.length() ?: 0)>0 || plain.isNotBlank()
        ui.showLyrics(available && preferLyrics)
        if (available && preferLyrics) {
            if (boundGuide !== guide) {
                boundGuide=guide
                ui.lyrics.bind(lines,plain,::clock) { ms ->
                    if (p.currentMediaItem?.mediaId==id && ListeningService.sourceFor(id)===active &&
                        p.duration>0 && p.isCurrentMediaItemSeekable) {
                        p.seekTo(ms.coerceIn(0L,p.duration))
                        refresh()
                    }
                }
            }
            ui.lyrics.highlight(cueAt(lines,p.currentPosition))
            ui.lyric.display("返回封面")
            ui.lyric.visibility=View.VISIBLE
        } else {
            show(ui.lyric,"lines","歌词",plain.isNotBlank())
        }
    }

    private fun chooseSection(){
        val p=controller ?: return
        val id=guideId
        val original=source
        val cues=guide.optJSONArray("chapters") ?: return
        val labels=Array(cues.length()){i->
            val cue=cues.getJSONObject(i)
            clock(cue.getLong("ms"))+"　"+cue.getString("text")
        }
        AlertDialog.Builder(this).setTitle("文件内章节").setSingleChoiceItems(labels,cueAt(cues,p.currentPosition)){dialog,at->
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
            input.requestFocus()
            dialog.window?.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE)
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
    override fun onSaveInstanceState(outState:Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean("lyrics",preferLyrics)
    }
    override fun onStart() { super.onStart(); main.post(render) }
    override fun onStop() { main.removeCallbacks(render); favorite.reset(); super.onStop() }
    override fun onDestroy() {
        queueDialog?.dismiss()
        playlistDialog?.dismiss()
        guideWorker.shutdownNow()
        MediaController.releaseFuture(future)
        super.onDestroy()
    }
}
