package dev.readerrs.app

import android.app.PendingIntent
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Timeline
import androidx.media3.common.Player
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import java.util.concurrent.Executors

// Media3 1.11.1 exposes the progressive source and pause-at-end controls as unstable.
@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
class ListeningService : MediaSessionService() {
    private lateinit var player: ExoPlayer
    private var defaultPreviousThreshold = 0L
    private lateinit var session: MediaSession
    private val main = Handler(Looper.getMainLooper())
    private val network = Executors.newSingleThreadExecutor()
    private val statisticsNetwork = Executors.newSingleThreadExecutor()
    private val artwork = ListeningArtwork()
    private var meter: ListeningMeter? = null
    private var active: ListeningSource? = null
    private var queueRevision=-1L
    private var mode="order"
    private var refreshing=false
    private var requestedMode:String?=null
    private var measuredTrack:String?=null
    private var pausedAtEndId: String? = null
    private var retryCount = 0
    private var writeEnabled = false
    private var ready = false
    private var holdStart = false
    private var sleepDeadline = 0L
    private var afterPart = false
    private val timedPause = Runnable { checkDeadline() }
    private var checking: DownloadedAudio? = null
    private var writing = false
    private var pending: ListeningPoint? = null
    private val tick = object : Runnable {
        override fun run() {
            meter?.sample(player.isPlaying)
            if (player.isPlaying) checkpoint()
            val local=active as? DownloadedAudio
            val id=player.currentMediaItem?.mediaId
            if(ready && local!=null && id!=null && checking==null){
                checking=local
                network.execute{
                    val error=runCatching{local.check(id)}.exceptionOrNull()
                    main.post{
                        if(checking===local)checking=null
                        if(active===local && error!=null)fail(error)
                    }
                }
            }
            updateQueue()
            main.postDelayed(this, 5000)
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        player = ExoPlayer.Builder(this).setWakeMode(C.WAKE_MODE_LOCAL).setAudioAttributes(AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(), true)
            .setHandleAudioBecomingNoisy(true).build()
        defaultPreviousThreshold = player.maxSeekToPreviousPosition
        val open = PendingIntent.getActivity(this, 0, Intent(this, ListeningActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        session = MediaSession.Builder(this, player).setSessionActivity(open).build()
        player.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason:Int) {
                if(ready){
                    // Consume a saved offset only on the first visit to that chapter.
                    mediaItem?.mediaId?.let { id ->
                        (active as? ListeningGrant)?.takeResume(id) ?: (active as? DownloadedAudio)?.takeResume(id)
                    }?.let {
                        player.seekTo(it)
                    }
                    measureTrack()
                    active?.let { artwork.select(player,it) }
                }
            }
            override fun onIsPlayingChanged(isPlaying: Boolean) { meter?.sample(isPlaying) }
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM && (active as? ListeningGrant)?.nas == true) {
                    pausedAtEndId = player.currentMediaItem?.mediaId
                    checkpoint()
                }
                if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM && afterPart) {
                    afterPart = false
                    // Keep the completed item selected until the next explicit play or seek.
                    checkpoint()
                } else if (playWhenReady) {
                    pausedAtEndId = null
                    updatePauseAtEnd()
                    checkDeadline()
                }
            }
            override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
                pausedAtEndId = null
                val grant = active
                val previous = oldPosition.mediaItem?.mediaId
                if (ready && writeEnabled && ((grant is ListeningGrant && (grant.nas || grant.spoken)) || (grant is DownloadedAudio && (grant.nas || grant.grouped))) && previous != null &&
                    previous != newPosition.mediaItem?.mediaId && oldPosition.mediaItemIndex in 0 until player.currentTimeline.windowCount) {
                    val duration = player.currentTimeline.getWindow(oldPosition.mediaItemIndex, Timeline.Window()).durationMs
                    if (duration > 0) {
                        val ended = reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION
                        val last = ListeningPoint(previous, if (ended) duration else oldPosition.positionMs.coerceIn(0L,duration), duration, ended)
                        // Keep the old chapter checkpoint ahead of the new chapter's first write.
                        pending = null
                        network.execute { runCatching { grant.save(last) }.onFailure { e ->
                            if (grant is DownloadedAudio || e is ListeningError && e.status in listOf(400,401,403,404,409)) {
                                main.post { if (active === grant) fail(e) }
                            }
                        } }
                    }
                }
                if (ready && reason == Player.DISCONTINUITY_REASON_SEEK) writeEnabled = true
            }
            override fun onEvents(player: Player, events: Player.Events) {
                if (ready && player.playWhenReady) writeEnabled = true
                if (events.containsAny(Player.EVENT_IS_PLAYING_CHANGED, Player.EVENT_POSITION_DISCONTINUITY,
                        Player.EVENT_PLAYBACK_STATE_CHANGED, Player.EVENT_MEDIA_ITEM_TRANSITION)) checkpoint()
            }
            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_READY) retryCount = 0
            }
            override fun onPlayerError(error: PlaybackException) {
                val grant = active as? ListeningGrant
                if (grant?.nas == true) {
                    val response = generateSequence<Throwable>(error) { it.cause }
                        .filterIsInstance<androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException>().firstOrNull()
                    if (response?.responseCode in listOf(401,403,404,409)) {
                        fail(ListeningError(response!!.responseCode, "家庭存储授权、文件或进度已变化，请重新打开"))
                        return
                    }
                    if (player.playWhenReady && retryCount < 3 && error.errorCode in 2000..2999) {
                        val delay = 2000L shl retryCount++
                        status = "正在重新连接家庭存储…"
                        main.postDelayed({ if (active === grant && player.playWhenReady && player.playbackState == Player.STATE_IDLE) player.prepare() }, delay)
                        return
                    }
                }
                if(active is DownloadedAudio)fail(java.io.IOException("设备上的音频无法播放，请重新打开离线影音"))
                else status = "音频无法播放，请检查网络、文件和收听授权"
            }
        })
        main.post(tick)
    }

    private data class Loaded(val items:List<MediaItem>,val at:Int,val ms:Long,val revision:Long,val mode:String)
    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo) = session

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action != OPEN) return super.onStartCommand(intent, flags, startId)
        if (!isStaged(intent.getStringExtra("request"))) return START_NOT_STICKY
        val grant = staged?.second ?: return START_NOT_STICKY
        staged = null
        if (grant is ListeningGrant && (active as? ListeningGrant)?.control == grant.control) return START_NOT_STICKY
        finishGrant(true)
        active = grant
        holdStart = false
        if(grant is DownloadedAudio){
            ListeningRecovery.clear(this,grant.server)
            try{grant.open(this)}catch(e:Exception){fail(e);return START_NOT_STICKY}
        }
        status = "正在载入音频…"
        network.execute {
            val result = runCatching {
                val plan = grant.load()
                val items=items(grant,plan)
                require(items.isNotEmpty())
                val progress = plan.optJSONObject("playFrom") ?: plan.getJSONObject("progress")
                val index = items.indexOfFirst { it.mediaId == progress.optString("chapter") }
                Loaded(items,index.coerceAtLeast(0),if(index<0)0L else progress.getLong("positionMs"),plan.optLong("listRevision",-1),plan.optString("mode","order"))
            }
            main.post {
                if (active !== grant) return@post
                result.onSuccess { (items, at, ms, revision, initialMode) ->
                    status = ""
                    val content = if (items[at].mediaMetadata.mediaType == MediaMetadata.MEDIA_TYPE_MUSIC)
                        C.AUDIO_CONTENT_TYPE_MUSIC else C.AUDIO_CONTENT_TYPE_SPEECH
                    player.setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(content).build(), true)
                    player.setPlaybackSpeed(grant.ratePercent / 100f)
                    player.setMaxSeekToPreviousPositionMs(if ((grant as? ListeningGrant)?.nas == true) Long.MAX_VALUE else defaultPreviousThreshold)
                    queueRevision=revision;applyMode(initialMode)
                    updatePauseAtEnd()
                    if(grant is DownloadedAudio){
                        val factory=ProgressiveMediaSource.Factory { grant.Source() }
                        player.setMediaSources(items.map(factory::createMediaSource),at,ms)
                    }else player.setMediaItems(items, at, ms)
                    writeEnabled = (grant as? ListeningGrant)?.expectedRevision == null
                    ready = true
                    (grant as? ListeningGrant)?.recovery?.let {
                        if (!ListeningRecovery.write(this, grant.server, it)) status = "本机暂时无法保存收听恢复信息"
                    }
                    measureTrack()
                    artwork.select(player,grant)
                    player.prepare()
                    if (!holdStart && (grant as? ListeningGrant)?.expectedRevision == null) player.play()
                }.onFailure { fail(it) }
            }
        }
        return START_NOT_STICKY
    }

    private fun items(grant: ListeningSource,plan:org.json.JSONObject):List<MediaItem>{
        val chapters = plan.getJSONArray("chapters")
        return (0 until chapters.length()).map { index ->
            val chapter = chapters.getJSONObject(index)
            val id = chapter.getString("id")
            MediaItem.Builder().setMediaId(id).setUri(grant.chapterUri(id))
                .setTag(chapter.optString("book", plan.optString("id")))
                .setMediaMetadata(MediaMetadata.Builder().setTitle(chapter.getString("title"))
                    .setAlbumTitle(chapter.optString("album").ifBlank { plan.getString("title") })
                    .also { meta -> if (plan.optString("kind") == "music") {
                        meta.setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                        meta.setArtist(chapter.optString("artist").takeIf { it.isNotBlank() })
                    } }.build()).build()
        }
    }
    private fun measureTrack(){
        val grant=active ?: return
        if(!grant.supportsActivity)return
        val track=player.currentMediaItem?.mediaId ?: return
        if(meter!=null && ((grant is ListeningGrant && !grant.queue && !grant.spoken) || measuredTrack==track))return
        meter?.sample(false)
        measuredTrack=track
        meter=ListeningMeter({spans->grant.reportActivity(spans,track)},if(grant is DownloadedAudio)network else statisticsNetwork)
        meter?.sample(player.isPlaying)
    }
    private fun applyMode(value:String){
        mode=value
        player.repeatMode=when(value){"one"->Player.REPEAT_MODE_ONE;"all"->Player.REPEAT_MODE_ALL;else->Player.REPEAT_MODE_OFF}
    }
    private fun updateQueue(selectedMode:String?=null){
        val grant=active as? ListeningGrant ?: return
        if(!ready || !grant.queue)return
        if(refreshing){
            if(selectedMode!=null)requestedMode=selectedMode
            return
        }
        val previous=queueRevision
        refreshing=true
        network.execute {
            val result=runCatching{
                if(selectedMode!=null)grant.changeMode(selectedMode,previous)
                grant.updates(previous)
            }
            main.post{
                if(active!==grant)return@post
                refreshing=false
                result.onSuccess { plan->
                    applyQueue(grant,plan)
                }.onFailure { e->
                    if(e is ListeningError && e.status in listOf(401,403))fail(e)
                    else if(selectedMode!=null)status="队列模式未更新，请重新选择"
                }
                requestedMode?.let { next->requestedMode=null;updateQueue(next) }
            }
        }
    }
    private fun applyQueue(grant:ListeningGrant,plan:org.json.JSONObject) {
        if(plan.optBoolean("unchanged") || plan.getLong("listRevision")<=queueRevision)return
        val fresh=items(grant,plan)
        if(fresh.isEmpty()){
            ListeningRecovery.clear(this,grant.server)
            finishGrant(false)
            status=EMPTY_QUEUE
            stopSelf()
            return
        }
        val current=player.currentMediaItem?.mediaId
        val index=fresh.indexOfFirst { it.mediaId==current }
        val order=(0 until player.mediaItemCount).map { player.getMediaItemAt(it).mediaId }
        if(order!=fresh.map { it.mediaId }){
            // Move retained items in the live timeline so the current audio keeps playing.
            if(index>=0){
                fresh.forEachIndexed { at,item->
                    val found=(at until player.mediaItemCount).firstOrNull { player.getMediaItemAt(it).mediaId==item.mediaId }
                    if(found==null)player.addMediaItem(at,item) else if(found!=at)player.moveMediaItem(found,at)
                }
                if(player.mediaItemCount>fresh.size)player.removeMediaItems(fresh.size,player.mediaItemCount)
            }else{
                val saved=plan.getJSONObject("progress").optString("chapter")
                val successor=fresh.indexOfFirst { it.mediaId==saved }
                val fallback=if (player.currentMediaItemIndex>=fresh.size && plan.optString("mode")=="all") 0
                    else player.currentMediaItemIndex.coerceIn(0,fresh.lastIndex)
                player.setMediaItems(fresh,if(successor<0)fallback else successor,0)
                player.prepare()
            }
        }
        queueRevision=plan.getLong("listRevision");applyMode(plan.getString("mode"))
    }
    // Reorder the existing Media3 sources without replacing or seeking the playing item.
    private fun applyLocalOrder(grant: DownloadedAudio, edit: TrackEdit, plan: org.json.JSONObject) {
        val before = List(player.mediaItemCount) { player.getMediaItemAt(it) }
        val byId = before.associateBy { it.mediaId }
        val ids = plan.getJSONArray("order")
        val next = List(ids.length()) { byId.getValue(ids.getString(it)) }
        require(next.size == before.size && next.toSet().size == next.size)
        if (before != next) {
            if (edit.op in setOf("up", "down", "next", "move")) {
                val from = before.indexOfFirst { it.mediaId == edit.track }
                val to = next.indexOfFirst { it.mediaId == edit.track }
                player.moveMediaItem(from, to)
            } else {
                // A shuffle can move thousands of songs. Replace the two ranges around
                // the current item in bulk instead of sending one callback per song.
                val at = player.currentMediaItemIndex
                val target = next.indexOf(before[at])
                val factory = ProgressiveMediaSource.Factory { grant.Source() }
                if (at + 1 < before.size) player.removeMediaItems(at + 1, before.size)
                if (at > 0) player.removeMediaItems(0, at)
                if (target > 0) player.addMediaSources(0, next.take(target).map(factory::createMediaSource))
                if (target + 1 < next.size) player.addMediaSources(next.drop(target + 1).map(factory::createMediaSource))
            }
        }
        queueRevision++
        applyMode(plan.getString("mode"))
    }

    private var localEdit: DownloadedAudio? = null
    private fun editLocal(grant: DownloadedAudio, edit: TrackEdit, done: (Result<Boolean>) -> Unit) {
        if (!grant.musicQueue || active !== grant || !ready || queueRevision != edit.revision ||
            player.currentMediaItem?.mediaId != edit.current || localEdit === grant) {
            done(Result.failure(ListeningError(409, "队列已变化或正在保存，请重新选择")))
            return
        }
        if (edit.op == "inspect") {
            done(Result.success(false))
            return
        }
        localEdit = grant
        network.execute {
            val result = runCatching { grant.edit(edit) }
            main.post {
                if (localEdit === grant) localEdit = null
                if (active !== grant || !ready) {
                    done(Result.failure(ListeningError(409, "播放会话已结束")))
                } else done(result.mapCatching {
                    applyLocalOrder(grant, edit, it)
                    false
                })
            }
        }
    }

    private fun editTrack(grant:ListeningGrant,edit:TrackEdit,done:(Result<Boolean>)->Unit) {
        fun invalid()=active!==grant || !ready || player.currentMediaItem?.mediaId!=edit.current ||
            queueRevision!=edit.revision
        if (invalid()) {
            done(Result.failure(ListeningError(409,"播放列表已更改，请重新选择")))
            return
        }
        val last=if(edit.op=="remove" && edit.current==edit.track) point() else null
        // Use the checkpoint executor so replacing the active item cannot race
        // an earlier save, including a pause from the system media session.
        network.execute {
            val result=runCatching {
                if(last!=null) grant.save(last)
                grant.editTrack(edit)
            }
            val plan=if(result.isSuccess && edit.op in listOf("next","up","down","remove"))
                runCatching { grant.updates(edit.revision) } else null
            main.post {
                if(active!==grant) {
                    done(Result.failure(ListeningError(409,"播放会话已更改")))
                    return@post
                }
                plan?.onSuccess { applyQueue(grant,it) }
                val error=result.exceptionOrNull() ?: plan?.exceptionOrNull()
                when {
                    error is ListeningError && error.status==409 -> {
                        updateQueue()
                        done(Result.failure(ListeningError(409,"队列或进度已在另一端更新，请重新选择")))
                    }
                    error!=null -> {
                        done(Result.failure(error))
                        if(error is ListeningError && error.status in listOf(401,403)) fail(error)
                    }
                    else -> done(result)
                }
            }
        }
    }
    private fun point(): ListeningPoint? {
        if (!ready || !writeEnabled || player.duration <= 0) return null
        val id = player.currentMediaItem?.mediaId ?: return null
        return ListeningPoint(id, player.currentPosition.coerceIn(0L, player.duration), player.duration,
            player.playbackState == Player.STATE_ENDED || id == pausedAtEndId)
    }

    private fun checkpoint() {
        val grant = active ?: return
        pending = point() ?: return
        if (writing) return
        submit(grant)
    }

    private fun submit(grant: ListeningSource) {
        val value = pending ?: return
        pending = null
        writing = true
        network.execute {
            val result = runCatching { grant.save(value) }
            main.post {
                if (active !== grant) return@post
                writing = false
                val error = result.exceptionOrNull()
                if (error!=null && (grant is DownloadedAudio || error is ListeningError && error.status in listOf(400,401,403,404,409))) {
                    fail(error)
                } else if (error != null) {
                    status = "进度尚未同步，正在等待网络"
                    // Paused playback also needs to retry the final checkpoint.
                    main.postDelayed({ if (active === grant && !writing) checkpoint() }, 5000)
                } else {
                    status = ""
                    if (pending != null) submit(grant)
                }
            }
        }
    }

    private fun changeRate(percent: Int) {
        val grant = active ?: return
        if (!ready || percent !in ListeningGrant.rates) return
        player.setPlaybackSpeed(percent / 100f)
        network.execute {
            runCatching { grant.saveRate(percent) }.onFailure {
                main.post { if (active === grant) status = "倍速已在本机生效，但未能同步到服务器" }
            }
        }
    }

    private fun updatePauseAtEnd() {
        player.pauseAtEndOfMediaItems = afterPart || (active as? ListeningGrant)?.autoNext == false
    }

    private fun setTimer(minutes: Int, part: Boolean) {
        main.removeCallbacks(timedPause)
        afterPart = part
        updatePauseAtEnd()
        sleepDeadline = if (minutes > 0) SystemClock.elapsedRealtime() + minutes * 60000L else 0
        if (minutes > 0) main.postDelayed(timedPause, minutes * 60000L)
    }

    private fun checkDeadline() {
        if (sleepDeadline == 0L) return
        val left = sleepDeadline - SystemClock.elapsedRealtime()
        main.removeCallbacks(timedPause)
        if (left > 0) { main.postDelayed(timedPause,left); return }
        sleepDeadline = 0L
        player.pause()
        checkpoint()
    }

    private fun finishGrant(save: Boolean) {
        artwork.reset()
        val grant = active
        val last = point()
        meter?.sample(false)
        meter = null;measuredTrack=null;refreshing=false;requestedMode=null;queueRevision=-1
        active = null
        ready = false
        pending = null
        writing = false
        retryCount = 0
        pausedAtEndId = null
        setTimer(0,false)
        if(grant is DownloadedAudio)finishingDownloads.add(grant)
        if(grant!=null)network.execute{
            if(save && last!=null)runCatching{grant.save(last)}
            // onDestroy clears the player's Handler while this save may still be queued.
            if(grant is DownloadedAudio)Handler(Looper.getMainLooper()).post{
                finishingDownloads.remove(grant)
                grant.close()
            }
        }
        player.pause()
        player.stop()
        player.clearMediaItems()
    }

    private fun fail(error: Throwable) {
        if (error is ListeningError && error.status in listOf(401,403,404,409))
            active?.let { ListeningRecovery.clear(this, it.server) }
        finishGrant(false)
        status = (error as? java.io.IOException)?.message ?: "载入听书目录失败，请重新打开"
        stopSelf()
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        finishGrant(true)
        network.shutdown()
        statisticsNetwork.shutdown()
        artwork.shutdown()
        session.release()
        player.release()
        instance = null
        super.onDestroy()
    }

    companion object {
        const val OPEN = "dev.readerrs.app.LISTEN"
        const val EMPTY_QUEUE = "播放队列已清空"
        var status: String = ""
            private set
        private var instance: ListeningService? = null
        private var staged: Pair<String, ListeningSource>? = null
        // Accessed on the main thread. Retain a stopping grant until the last position is stored.
        private val finishingDownloads=mutableSetOf<DownloadedAudio>()
        internal fun downloadAnchors(origin:String,generation:Long,owner:String,tag:String):org.json.JSONArray {
            val result=org.json.JSONArray()
            val sources=listOfNotNull(staged?.second,instance?.active)+finishingDownloads
            for(source in sources.filterIsInstance<DownloadedAudio>()){
                source.anchors(origin,generation,owner,tag,result)
            }
            return result
        }
        internal fun stage(grant: ListeningSource): String {
            val request = java.util.UUID.randomUUID().toString()
            staged = request to grant
            return request
        }
        fun isStaged(request: String?) = request != null && staged?.first == request
        internal fun sourceFor(id:String?):ListeningSource? =
            instance?.takeIf { id!=null && it.ready && it.player.currentMediaItem?.mediaId==id }?.active
        fun currentMode():String?=instance?.takeIf {
            it.ready && ((it.active as? ListeningGrant)?.queue==true || (it.active as? DownloadedAudio)?.musicQueue==true)
        }?.mode
        internal fun cover(id:String?)=instance?.artwork?.cover(id)
        fun mode(value:String){
            val service=instance ?: return
            val grant=service.active as? DownloadedAudio
            if (grant==null) { service.updateQueue(value); return }
            val id=service.player.currentMediaItem?.mediaId ?: return
            service.editLocal(grant,TrackEdit(service.queueRevision,id,id,"mode",value)) { result ->
                if (service.active === grant) status=result.exceptionOrNull()?.message.orEmpty()
            }
        }
        internal fun queueVersion(grant:ListeningSource):Long? =
            instance?.takeIf { it.active===grant && it.ready }?.queueRevision
        internal fun edit(grant:ListeningSource,edit:TrackEdit,done:(Result<Boolean>)->Unit) {
            val service = instance
            when {
                service == null -> done(Result.failure(ListeningError(409,"播放会话已结束")))
                grant is DownloadedAudio -> service.editLocal(grant,edit,done)
                grant is ListeningGrant -> service.editTrack(grant,edit,done)
                else -> done(Result.failure(ListeningError(409,"无法编辑此队列")))
            }
        }
        fun refreshQueue(origin:String){instance?.takeIf { it.active?.server==origin }?.updateQueue()}
        fun hasQueue() = staged != null || instance?.active != null
        internal fun mini(grant: ListeningGrant, action: String, artFor: String?): org.json.JSONObject? {
            if (staged?.second === grant) return org.json.JSONObject().put("pending", true)
            val service = instance?.takeIf { it.active === grant && staged == null } ?: return null
            val player = service.player
            if (action == "stop") {
                stopListening()
                return null
            }
            if (action == "pause") {
                service.holdStart = true
                player.pause()
            }
            if (!service.ready) return org.json.JSONObject().put("pending", true)
            when (action) {
                "toggle" -> if (player.playWhenReady && player.playbackState != Player.STATE_ENDED) {
                    player.pause()
                } else {
                    if (player.playbackState == Player.STATE_ENDED) player.seekTo(0)
                    if (player.playbackState == Player.STATE_IDLE) player.prepare()
                    player.play()
                }
                "prev" -> if (player.hasPreviousMediaItem()) player.seekToPreviousMediaItem()
                "next" -> if (player.hasNextMediaItem()) player.seekToNextMediaItem()
            }
            val meta = player.mediaMetadata
            val id = player.currentMediaItem?.mediaId
            // Only send this grant's checked JPEG when the page needs a new cover.
            val preview = if (artFor != null && artFor != id) service.artwork.previewFor(id) else null
            return org.json.JSONObject()
                .put("chapter", id)
                .put("art", preview)
                .put("part", player.currentMediaItemIndex + 1)
                .put("parts", player.mediaItemCount)
                .put("catalog", true)
                .put("queue", grant.queue)
                .put("work", player.currentMediaItem?.localConfiguration?.tag as? String)
                .put("music", meta.mediaType == MediaMetadata.MEDIA_TYPE_MUSIC)
                .put("title", meta.title?.toString().orEmpty())
                .put("album", meta.albumTitle?.toString().orEmpty())
                .put("artist", meta.artist?.toString().orEmpty())
                .put("position", player.currentPosition.coerceAtLeast(0L))
                .put("duration", player.duration.coerceAtLeast(0L))
                .put("playing", player.playWhenReady && player.playbackState != Player.STATE_ENDED)
                .put("prev", player.hasPreviousMediaItem())
                .put("next", player.hasNextMediaItem())
        }
        fun speed(percent: Int) { instance?.changeRate(percent) }
        fun sleep(minutes: Int, afterPart: Boolean = false) {
            if (minutes in 0..240) instance?.takeIf { it.ready }?.setTimer(minutes,afterPart)
        }
        fun sleepLabel(music: Boolean): String {
            val service = instance ?: return "关闭"
            if (service.afterPart) return if (music) "播完本曲" else "播完本章"
            if (service.sleepDeadline == 0L) return "关闭"
            val minutes = (service.sleepDeadline - SystemClock.elapsedRealtime() + 59999) / 60000
            return "剩余 " + minutes.coerceAtLeast(1) + " 分钟"
        }
        fun stopDownload(server:String){
            if(staged?.second is DownloadedAudio && staged?.second?.server==server)staged=null
            instance?.takeIf{it.active is DownloadedAudio && it.active?.server==server}?.apply{
                finishGrant(true);stopSelf()
            }
        }
        fun stopListening() {
            staged = null
            instance?.apply {
                active?.let { ListeningRecovery.clear(this, it.server) }
                finishGrant(true)
                stopSelf()
            }
        }
        fun logout(server: String) {
            if (staged?.second?.server == server) staged = null
            instance?.takeIf { it.active?.server == server }?.apply {
                finishGrant(false)
                status = "已退出听书账号"
                stopSelf()
            }
        }
    }
}
