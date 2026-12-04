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
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import java.util.concurrent.Executors

class ListeningService : MediaSessionService() {
    private lateinit var player: ExoPlayer
    private lateinit var session: MediaSession
    private val main = Handler(Looper.getMainLooper())
    private val network = Executors.newSingleThreadExecutor()
    private val statisticsNetwork = Executors.newSingleThreadExecutor()
    private var meter: ListeningMeter? = null
    private var active: ListeningGrant? = null
    private var writeEnabled = false
    private var ready = false
    private var sleepDeadline = 0L
    private var afterPart = false
    private val timedPause = Runnable { checkDeadline() }
    private var writing = false
    private var pending: ListeningPoint? = null
    private val tick = object : Runnable {
        override fun run() {
            meter?.sample(player.isPlaying)
            if (player.isPlaying) checkpoint()
            main.postDelayed(this, 5000)
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        player = ExoPlayer.Builder(this).setWakeMode(C.WAKE_MODE_LOCAL).setAudioAttributes(AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(), true)
            .setHandleAudioBecomingNoisy(true).build()
        val open = PendingIntent.getActivity(this, 0, Intent(this, ListeningActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        session = MediaSession.Builder(this, player).setSessionActivity(open).build()
        player.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) { meter?.sample(isPlaying) }
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM && afterPart) {
                    afterPart = false
                    // Keep the completed item selected until the next explicit play or seek.
                    checkpoint()
                } else if (playWhenReady) {
                    if (!afterPart) player.pauseAtEndOfMediaItems = false
                    checkDeadline()
                }
            }
            override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
                if (ready && reason == Player.DISCONTINUITY_REASON_SEEK) writeEnabled = true
            }
            override fun onEvents(player: Player, events: Player.Events) {
                if (ready && player.playWhenReady) writeEnabled = true
                if (events.containsAny(Player.EVENT_IS_PLAYING_CHANGED, Player.EVENT_POSITION_DISCONTINUITY,
                        Player.EVENT_PLAYBACK_STATE_CHANGED, Player.EVENT_MEDIA_ITEM_TRANSITION)) checkpoint()
            }
            override fun onPlayerError(error: PlaybackException) {
                status = "音频无法播放，请检查网络、文件和收听授权"
            }
        })
        main.post(tick)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo) = session

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action != OPEN) return super.onStartCommand(intent, flags, startId)
        if (!isStaged(intent.getStringExtra("request"))) return START_NOT_STICKY
        val grant = staged?.second ?: return START_NOT_STICKY
        staged = null
        if (active?.control == grant.control) return START_NOT_STICKY
        finishGrant(true)
        active = grant
        status = "正在载入音频…"
        network.execute {
            val result = runCatching {
                val plan = grant.load()
                val chapters = plan.getJSONArray("chapters")
                val items = (0 until chapters.length()).map { index ->
                    val chapter = chapters.getJSONObject(index)
                    val id = chapter.getString("id")
                    MediaItem.Builder().setMediaId(id).setUri(grant.chapterUri(id))
                        .setMediaMetadata(MediaMetadata.Builder().setTitle(chapter.getString("title"))
                            .setAlbumTitle(plan.getString("title"))
                            .also { meta -> if (plan.optString("kind") == "music") {
                                meta.setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
                                meta.setArtist(chapter.optString("artist").takeIf { it.isNotBlank() })
                            } }.build()).build()
                }
                require(items.isNotEmpty())
                val progress = plan.optJSONObject("playFrom") ?: plan.getJSONObject("progress")
                val index = items.indexOfFirst { it.mediaId == progress.optString("chapter") }
                Triple(items, index.coerceAtLeast(0), if (index < 0) 0L else progress.getLong("positionMs"))
            }
            main.post {
                if (active !== grant) return@post
                result.onSuccess { (items, at, ms) ->
                    status = ""
                    val content = if (items[at].mediaMetadata.mediaType == MediaMetadata.MEDIA_TYPE_MUSIC)
                        C.AUDIO_CONTENT_TYPE_MUSIC else C.AUDIO_CONTENT_TYPE_SPEECH
                    player.setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(content).build(), true)
                    player.setPlaybackSpeed(grant.ratePercent / 100f)
                    player.setMediaItems(items, at, ms)
                    writeEnabled = grant.expectedRevision == null
                    ready = true
                    grant.recovery?.let {
                        if (!ListeningRecovery.write(this, grant.server, it)) status = "本机暂时无法保存收听恢复信息"
                    }
                    if (grant.supportsActivity) meter = ListeningMeter(grant::reportActivity,statisticsNetwork)
                    player.prepare()
                    if (grant.expectedRevision == null) player.play()
                }.onFailure { fail(it) }
            }
        }
        return START_NOT_STICKY
    }

    private fun point(): ListeningPoint? {
        if (!ready || !writeEnabled || player.duration <= 0) return null
        val id = player.currentMediaItem?.mediaId ?: return null
        return ListeningPoint(id, player.currentPosition.coerceIn(0L, player.duration), player.duration)
    }

    private fun checkpoint() {
        val grant = active ?: return
        pending = point() ?: return
        if (writing) return
        submit(grant)
    }

    private fun submit(grant: ListeningGrant) {
        val value = pending ?: return
        pending = null
        writing = true
        network.execute {
            val result = runCatching { grant.save(value) }
            main.post {
                if (active !== grant) return@post
                writing = false
                val error = result.exceptionOrNull()
                if (error is ListeningError && error.status in listOf(400,401,403,404,409)) {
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

    private fun setTimer(minutes: Int, part: Boolean) {
        main.removeCallbacks(timedPause)
        afterPart = part
        player.pauseAtEndOfMediaItems = part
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
        val grant = active
        val last = point()
        meter?.sample(false)
        meter = null
        active = null
        ready = false
        pending = null
        writing = false
        setTimer(0,false)
        if (save && grant != null && last != null) network.execute { runCatching { grant.save(last) } }
        player.pause()
        player.stop()
        player.clearMediaItems()
    }

    private fun fail(error: Throwable) {
        if (error is ListeningError && error.status in listOf(401,403,404,409))
            active?.let { ListeningRecovery.clear(this, it.server) }
        finishGrant(false)
        status = (error as? ListeningError)?.message ?: "载入听书目录失败，请重新打开"
        stopSelf()
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        finishGrant(true)
        network.shutdown()
        statisticsNetwork.shutdown()
        session.release()
        player.release()
        instance = null
        super.onDestroy()
    }

    companion object {
        const val OPEN = "dev.readerrs.app.LISTEN"
        var status: String = ""
            private set
        private var instance: ListeningService? = null
        private var staged: Pair<String, ListeningGrant>? = null
        internal fun stage(grant: ListeningGrant): String {
            val request = java.util.UUID.randomUUID().toString()
            staged = request to grant
            return request
        }
        fun isStaged(request: String?) = request != null && staged?.first == request
        fun hasQueue() = staged != null || instance?.active != null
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
