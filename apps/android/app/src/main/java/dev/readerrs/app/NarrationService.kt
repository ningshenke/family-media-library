package dev.readerrs.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

/** The service owns playback and its book-scoped credential independently of a WebView. */
class NarrationService : Service() {
    private val main=Handler(Looper.getMainLooper())
    private val network=Executors.newSingleThreadExecutor()
    private val statistics=Executors.newSingleThreadExecutor()
    private lateinit var media:MediaSession
    private lateinit var audio:AudioManager
    private lateinit var focus:AudioFocusRequest
    private lateinit var wake:PowerManager.WakeLock
    private val attributes=AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    private var engine:TextToSpeech?=null
    private var player:MediaPlayer?=null
    private var sound:File?=null
    private val soundDir get()=File(cacheDir,"narration")
    private var ready=false
    private var hasFocus=false
    private var ending=false
    private var disposed=false
    private var grant:NarrationSource?=null
    private var cursor=JSONObject()
    private var revision=0L
    private var busy=false
    private var generation=0L
    private var utterance:String?=null
    private var part:JSONObject?=null
    private var saved=false
    private var done=false
    private var audible=false
    private var meter:ListeningMeter?=null
    val bookId get()=grant?.book
    val bookTitle get()=grant?.title ?: "后台朗读"
    var status="正在准备系统朗读…"
        private set
    var playing=false
        private set
    var canPlay=false
        private set
    private val onTimer=Runnable{pause("已到定时时间")}
    private val tick=object:Runnable{
        override fun run(){meter?.sample(audible);main.postDelayed(this,5000)}
    }
    private val noisy=object:BroadcastReceiver(){
        override fun onReceive(context:Context?,intent:Intent?){if(playing)pause("音频输出已断开")}
    }

    override fun onCreate(){
        super.onCreate()
        current=this
        soundDir.mkdirs()
        soundDir.listFiles()?.filter { it.name.startsWith("sentence-") && it.extension=="wav" }?.forEach { it.delete() }
        audio=getSystemService(AudioManager::class.java)
        focus=AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(attributes)
            .setWillPauseWhenDucked(true).setOnAudioFocusChangeListener({ change ->
                if(change<0 && playing)pause("音频焦点已转移")
            },main).build()
        wake=getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"FamilyMedia:Narration")
        wake.setReferenceCounted(false)
        media=MediaSession(this,"FamilyNarration")
        media.setCallback(object:MediaSession.Callback(){
            override fun onPause(){pause("已暂停")}
            override fun onPlay(){play()}
            override fun onStop(){finishReading()}
        },main)
        media.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS or MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS)
        media.setPlaybackToLocal(attributes)
        media.isActive=true
        val filter=IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        if(Build.VERSION.SDK_INT>=33) registerReceiver(noisy,filter,Context.RECEIVER_NOT_EXPORTED) else registerReceiver(noisy,filter)
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL,"小说朗读",NotificationManager.IMPORTANCE_LOW))
        main.post(tick)
    }
    override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int{
        when(intent?.action){
            "pause" -> {pause("已暂停");return START_NOT_STICKY}
            "play" -> {play();return START_NOT_STICKY}
            "stop" -> {finishReading();return START_NOT_STICKY}
        }
        val ticket=staged?.takeIf{it.first==intent?.getStringExtra("request")}
        if(ticket==null){if(grant==null)stopSelf();return START_NOT_STICKY}
        staged=null
        if(grant!=null){finishReading();return START_NOT_STICKY}
        val newGrant=ticket.second
        grant=newGrant;cursor=newGrant.first;revision=newGrant.revision
        meter=ListeningMeter(newGrant::time,statistics)
        media.setMetadata(MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE,bookTitle).build())
        startForeground(ID,notification())
        newGrant.open(this)
        refresh()
        engine=TextToSpeech(applicationContext){result->main.post{
            if(disposed || ending)return@post
            val tts=engine ?: return@post
            val voice=tts.voices.orEmpty().find{it.name==newGrant.voice && (newGrant !is DownloadNarration || !it.isNetworkConnectionRequired) && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty()}
            if(result!=TextToSpeech.SUCCESS || voice==null || tts.setVoice(voice)==TextToSpeech.ERROR ||
                tts.setSpeechRate(newGrant.rate)==TextToSpeech.ERROR){
                pause("所选音色不可用，请检查系统朗读引擎并返回原文");return@post
            }
            tts.setAudioAttributes(attributes)
            tts.setOnUtteranceProgressListener(object:UtteranceProgressListener(){
                override fun onStart(id:String) {}
                override fun onDone(id:String){main.post{if(valid(id))playSynthesized(id)}}
                @Deprecated("Platform callback")
                override fun onError(id:String){main.post{if(valid(id))pause("系统朗读失败，请检查音色")}}
            })
            ready=true;canPlay=true
            if(!userPaused)play() else refresh()
        }}
        return START_NOT_STICKY
    }
    private var userPaused=false
    private fun valid(id:String)=!disposed && playing && id==utterance
    fun play(){
        if(!ready || !canPlay || ending || playing)return
        hasFocus=audio.requestAudioFocus(focus)==AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        if(!hasFocus){pause("当前无法取得音频焦点");return}
        playing=true;userPaused=false
        wake.acquire(12L*3600000)
        grant?.minutes?.takeIf{it>0}?.let{main.postDelayed(onTimer,it*60000L)}
        status="正在读取下一句";refresh();advance()
    }
    fun pause(reason:String){
        generation++;playing=false;userPaused=true;utterance=null;part=null
        main.removeCallbacks(onTimer)
        audible=false;meter?.sample(false)
        engine?.stop()
        releaseSound()
        if(hasFocus){hasFocus=false;audio.abandonAudioFocusRequest(focus)}
        if(wake.isHeld)wake.release()
        status=reason
        if(!disposed)refresh()
    }
    fun finishReading(){
        if(ending)return
        ending=true;pause("正在返回原文");canPlay=false
        if(!busy) stopSelf()
    }

    private fun <T> request(operation:()->T,success:(T)->Unit){
        busy=true
        network.execute{
            val result=runCatching(operation)
            main.post{
                if(disposed)return@post
                busy=false
                result.fold(success,{error->pause(error.message ?: "无法连接书房")})
                if(ending)stopSelf() else advance()
            }
        }
    }
    private fun advance(){
        val session=grant ?: return
        if(!playing || busy || ending)return
        if(utterance!=null){
            if(!done || !saved)return
            cursor=part!!.getJSONObject("next")
            utterance=null;part=null
        }
        val turn=generation
        val at=cursor;val expected=revision
        request({session.passage(at,expected)}){response->
            if(turn!=generation || !playing)return@request
            val text=response.optString("text")
            if(text.isEmpty()){
                val next=response.optJSONObject("next")
                if(next==null){canPlay=false;pause("已读到朗读范围末尾")} else cursor=next
                return@request
            }
            val id=UUID.randomUUID().toString()
            part=response;utterance=id;saved=false;done=false
            val file=File(soundDir,"sentence-$id.wav")
            sound=file
            if(engine?.synthesizeToFile(text,null,file,id)!=TextToSpeech.SUCCESS)pause("系统朗读引擎无法合成这句话")
        }
    }
    private fun releaseSound(){
        player?.release()
        player=null
        sound?.delete()
        sound=null
    }
    private fun playSynthesized(id:String){
        val file=sound ?: return
        if(file.length() !in 1..32L*1024*1024){
            pause("系统朗读引擎没有生成可播放的声音")
            return
        }
        try {
            val output=MediaPlayer()
            player=output
            output.setAudioAttributes(attributes)
            output.setDataSource(file.absolutePath)
            output.setOnErrorListener { _,_,_ ->
                if(valid(id))pause("无法播放系统合成的声音")
                true
            }
            output.setOnCompletionListener {
                if(valid(id)){
                    audible=false;meter?.sample(false);done=true
                    releaseSound()
                    advance()
                }
            }
            output.setOnPreparedListener {
                if(valid(id)){
                    it.start()
                    checkpoint(id)
                }
            }
            output.prepareAsync()
        } catch(error:Exception){pause("无法读取系统合成的声音")}
    }
    private fun checkpoint(id:String){
        if(saved || busy)return
        val at=part?.getJSONObject("at") ?: return
        val session=grant ?: return
        val expected=revision
        audible=true;meter?.sample(true)
        status="正在朗读 · 字符位置 "+(at.getInt("offset")+1)
        request({session.save(at,expected)}){ack->
            revision=ack
            if(valid(id))saved=true
        }
    }

    private fun command(action:String):PendingIntent=PendingIntent.getService(this,action.hashCode(),
        Intent(this,NarrationService::class.java).setAction(action),PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    private fun notification():Notification{
        val open=PendingIntent.getActivity(this,0,Intent(this,NarrationActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra("book",bookId),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        media.setSessionActivity(open)
        val act=if(playing)"pause" else "play"
        val icon=if(playing)android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        return Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(bookTitle).setContentText(status).setContentIntent(open)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(true).setOngoing(playing)
            .addAction(Notification.Action.Builder(icon,if(playing)"暂停" else "继续",command(act)).build())
            .addAction(Notification.Action.Builder(android.R.drawable.ic_menu_close_clear_cancel,"结束",command("stop")).build())
            .setStyle(Notification.MediaStyle().setMediaSession(media.sessionToken).setShowActionsInCompactView(0,1)).build()
    }
    // Only the MediaStyle notification bound to this service's MediaSession
    // is exempt. Never reuse this call for downloads or general notifications.
    // https://developer.android.com/develop/ui/compose/notifications/notification-permission#exemptions
    @android.annotation.SuppressLint("NotificationPermission")
    private fun refresh(){
        media.setPlaybackState(PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP)
            .setState(if(playing)PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,PlaybackState.PLAYBACK_POSITION_UNKNOWN,if(playing)1f else 0f).build())
        getSystemService(NotificationManager::class.java).notify(ID,notification())
    }
    override fun onBind(intent:Intent?):IBinder?=null
    override fun onDestroy(){
        disposed=true;pause("已结束");main.removeCallbacks(tick)
        engine?.shutdown();media.release();unregisterReceiver(noisy)
        network.shutdown()
        val source=grant
        if(source is DownloadNarration)finishingDownloads.add(source)
        statistics.execute { main.post {
            try { source?.close() }
            finally { if(source is DownloadNarration)finishingDownloads.remove(source) }
        } }
        statistics.shutdown();current=null
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
    companion object{
        private const val ID=6701
        private const val CHANNEL="novel_narration"
        private var staged:Pair<String,NarrationSource>?=null
        internal var current:NarrationService?=null
            private set
        // Accessed on the main thread, including the final bridge shutdown.
        private val finishingDownloads=mutableSetOf<DownloadNarration>()
        internal fun downloadAnchors(origin:String,generation:Long,owner:String,tag:String):org.json.JSONArray {
            val anchors=org.json.JSONArray()
            val sources=listOfNotNull(staged?.second,current?.grant)+finishingDownloads
            for(source in sources.filterIsInstance<DownloadNarration>()){
                source.anchor(origin,generation,owner,tag)?.let { anchors.put(it) }
            }
            return anchors
        }
        internal fun cancelStaged(request:String){
            if(staged?.first==request)staged=null
        }
        internal fun stage(grant:NarrationSource):String{
            val id=UUID.randomUUID().toString()
            staged=id to grant
            return id
        }
        internal fun logout(origin:String){
            if(staged?.second?.server==origin)staged=null
            current?.takeIf{it.grant?.server==origin}?.finishReading()
        }
    }
}
