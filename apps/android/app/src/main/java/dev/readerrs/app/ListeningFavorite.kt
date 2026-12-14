package dev.readerrs.app

import android.view.View
import android.widget.Toast

/** Results belong to the exact grant, queue revision and visible track that requested them. */
internal class ListeningFavorite(private val button: ListeningIcon) {
    private data class Target(val grant: ListeningGrant, val revision: Long, val id: String)
    private var target: Target? = null
    private var selected: Boolean? = null
    private var generation = 0L

    init {
        button.visibility = View.GONE
        button.setOnClickListener {
            val item = target ?: return@setOnClickListener
            val op = when (selected) {
                true -> "unfavorite"
                false -> "favorite"
                null -> "inspect"
            }
            request(item, op)
        }
    }

    fun reset() {
        generation++
        target = null
        button.visibility = View.GONE
        button.isEnabled = false
        button.active = false
        selected = null
    }

    fun bind(source: ListeningSource?, id: String?) {
        val grant = (source as? ListeningGrant)?.takeIf { it.editable }
        val revision = grant?.let { ListeningService.queueVersion(it) }
        if (grant == null || id == null || revision == null) {
            if (target != null) reset()
            return
        }
        val item = Target(grant, revision, id)
        if (target == item) return
        reset()
        target = item
        button.visibility = View.VISIBLE
        request(item, "inspect")
    }

    private fun request(item: Target, op: String) {
        val serial = ++generation
        button.isEnabled = false
        button.text = if (op == "inspect") "读取收藏状态" else "正在保存收藏"
        val edit = TrackEdit(item.revision, item.id, item.id, op)
        ListeningService.edit(item.grant, edit) { result ->
            if (serial != generation) return@edit
            if (ListeningService.sourceFor(item.id) !== item.grant ||
                ListeningService.queueVersion(item.grant) != item.revision) {
                reset()
                return@edit
            }
            button.isEnabled = true
            selected = result.getOrNull()
            button.active = selected == true
            button.text = when (selected) {
                true -> "取消收藏当前歌曲"
                false -> "收藏当前歌曲"
                null -> "重试读取收藏状态"
            }
            if (op != "inspect" || result.isFailure) {
                val message = result.exceptionOrNull()?.message ?: if (button.active) "已收藏" else "已取消收藏"
                Toast.makeText(button.context, message, Toast.LENGTH_SHORT).show()
            }
        }
    }
}
