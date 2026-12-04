package dev.readerrs.app

import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.util.ArrayDeque
import java.util.concurrent.Executor

/** One clock belongs to one playback grant. Seeking or changing playback speed never adds media time. */
internal class ListeningMeter(private val grant: ListeningGrant, private val network: Executor) {
    private data class Span(val start: Long, val end: Long)
    private val pending = ArrayDeque<Span>()
    private var writing = false
    private var playing = false
    private var elapsed = SystemClock.elapsedRealtime()
    private var wall = System.currentTimeMillis()

    @Synchronized
    fun sample(nextPlaying: Boolean) {
        val now = SystemClock.elapsedRealtime()
        val utc = System.currentTimeMillis()
        val duration = now - elapsed
        if (playing && duration in 1..30000 && kotlin.math.abs(utc - wall - duration) < 2000) {
            pending.addLast(Span(wall, wall + duration))
        }
        playing = nextPlaying
        elapsed = now
        wall = utc
        if (!writing && pending.isNotEmpty()) {
            writing = true
            network.execute { drain() }
        }
    }

    private fun drain() {
        try {
            while (true) {
                val batch = synchronized(this) {
                    if (pending.isEmpty()) { writing = false; return }
                    pending.take(64)
                }
                val spans = JSONArray()
                batch.forEach { spans.put(JSONObject().put("start",it.start).put("end",it.end)) }
                grant.reportActivity(spans)
                synchronized(this) { repeat(batch.size) { pending.removeFirst() } }
            }
        } catch (error: java.io.IOException) {
            // Retain the original intervals for a retry while this grant remains active.
            synchronized(this) { writing = false }
        }
    }
}
