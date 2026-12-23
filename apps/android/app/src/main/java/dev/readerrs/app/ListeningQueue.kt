package dev.readerrs.app

import android.app.Activity
import android.app.AlertDialog
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.text.Editable
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.*
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import java.text.Normalizer

/** The live queue is identified by media IDs, never by filtered row numbers. */
internal class ListeningQueue(
    private val host:Activity,
    private val player:Player,
    private val grant:ListeningSource
) : Player.Listener {
    private fun dp(x:Int)=(x*host.resources.displayMetrics.density+.5f).toInt()
    private val dark=host.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK==Configuration.UI_MODE_NIGHT_YES
    private val accent=Color.parseColor(if(dark)"#9CDEC9" else "#14594D")
    private val wash=Color.parseColor(if(dark)"#26463C" else "#E1EFE8")
    private val filter=EditText(host).apply {
        hint="输入曲名或序号"
        contentDescription=hint
        setSingleLine()
    }
    private val status=TextView(host).apply {
        setTextColor(accent)
        textSize=14f
        setPadding(dp(4),dp(4),dp(4),dp(6))
        visibility=View.GONE
    }
    private val list=ListView(host).apply { divider=null }
    private val dialog=AlertDialog.Builder(host).setTitle("播放队列")
        .setNegativeButton("关闭",null).setNeutralButton("当前播放",null).create()
    private var menu:AlertDialog?=null
    private var busy=false
    private var visible=emptyList<Int>()
    private var anchor:String?=null

    private val rows=object:BaseAdapter(){
        override fun getCount()=visible.size
        override fun getItem(row:Int)=visible[row]
        override fun getItemId(row:Int)=getItem(row).toLong()
        override fun getView(row:Int,recycled:View?,parent:ViewGroup):View {
            val box=(recycled as? LinearLayout) ?: LinearLayout(host).apply {
                gravity=Gravity.CENTER_VERTICAL
                addView(LinearLayout(host).apply {
                    orientation=LinearLayout.VERTICAL
                    setPadding(dp(10),dp(9),dp(3),dp(9))
                    minimumHeight=dp(56)
                    gravity=Gravity.CENTER_VERTICAL
                    isFocusable=true
                    addView(TextView(host).apply {
                        maxLines=2
                        ellipsize=TextUtils.TruncateAt.END
                        textSize=16f
                    },-1,-2)
                    addView(TextView(host).apply {
                        maxLines=1
                        ellipsize=TextUtils.TruncateAt.END
                        textSize=13f
                        setTextColor(if(dark)Color.rgb(185,205,194) else Color.rgb(78,104,94))
                    },-1,-2)
                },LinearLayout.LayoutParams(0,-2,1f))
                addView(Button(host).apply {
                    text="•••"
                    setTextColor(accent)
                    setPadding(0,0,0,0)
                    setBackgroundColor(Color.TRANSPARENT)
                },dp(48),dp(50))
            }
            val at=getItem(row)
            val item=player.getMediaItemAt(at)
            val active=item.mediaId==player.currentMediaItem?.mediaId
            box.setBackgroundColor(if(active)wash else Color.TRANSPARENT)
            (box.getChildAt(0) as LinearLayout).apply {
                (getChildAt(0) as TextView).apply {
                    text=host.getString(R.string.queue_track_title,at+1,item.mediaMetadata.title)
                    setTextColor(if(active)accent else if(dark)Color.WHITE else Color.rgb(34,52,48))
                    setTypeface(Typeface.DEFAULT,if(active)Typeface.BOLD else Typeface.NORMAL)
                }
                (getChildAt(1) as TextView).text=listOfNotNull(item.mediaMetadata.artist,
                    item.mediaMetadata.albumTitle).filter { it.isNotBlank() }.distinct().joinToString(" · ")
                setOnClickListener {
                    val index=indexOf(item.mediaId)
                    if(index>=0 && ListeningService.queueVersion(grant)!=null && !busy){
                        if(index!=player.currentMediaItemIndex || player.playbackState==Player.STATE_ENDED)
                            player.seekToDefaultPosition(index)
                        player.play()
                        dialog.dismiss()
                    }
                }
            }
            if (grant is DownloadedAudio) {
                box.getChildAt(0).setOnLongClickListener { view ->
                    val now=player.currentMediaItem ?: return@setOnLongClickListener false
                    val rev=ListeningService.queueVersion(grant) ?: return@setOnLongClickListener false
                    !busy && view.startDragAndDrop(null,View.DragShadowBuilder(view),
                        TrackEdit(rev,now.mediaId,item.mediaId,"move"),0)
                }
                box.setOnDragListener { view,event ->
                    val edit=event.localState as? TrackEdit ?: return@setOnDragListener false
                    when(event.action) {
                        android.view.DragEvent.ACTION_DRAG_ENTERED -> view.alpha=.55f
                        android.view.DragEvent.ACTION_DRAG_EXITED, android.view.DragEvent.ACTION_DRAG_ENDED -> view.alpha=1f
                        android.view.DragEvent.ACTION_DROP -> {
                            if(edit.track==item.mediaId || busy)return@setOnDragListener false
                            busy=true
                            anchor=edit.track
                            ListeningService.edit(grant,edit.copy(target=item.mediaId)) { result ->
                                busy=false
                                message(result.exceptionOrNull()?.message ?: "已调整顺序")
                                render()
                            }
                        }
                    }
                    true
                }
            }
            box.getChildAt(1).apply {
                contentDescription="管理曲目 · "+item.mediaMetadata.title
                setOnClickListener { options(item) }
            }
            return box
        }
    }
    private fun indexOf(id:String?)=(0 until player.mediaItemCount).firstOrNull {
        player.getMediaItemAt(it).mediaId==id
    } ?: -1

    private fun message(text:String) {
        status.text=text
        status.visibility=if(text.isBlank())View.GONE else View.VISIBLE
    }

    private fun render() {
        if(!dialog.isShowing)return
        val size=player.mediaItemCount
        if(size==0 || ListeningService.queueVersion(grant)==null){
            dialog.dismiss()
            return
        }
        val query=Normalizer.normalize(filter.text.toString().trim(),Normalizer.Form.NFKC)
        val number=query.toIntOrNull()
        visible=if(number!=null && number in 1..size) listOf(number-1)
            else (0 until size).filter { player.getMediaItemAt(it).mediaMetadata.title.toString().contains(query,true) }
        list.layoutParams.height=minOf((host.resources.displayMetrics.heightPixels*.46).toInt(),
            dp(68)*visible.size.coerceIn(1,8))
        list.requestLayout()
        rows.notifyDataSetChanged()
        dialog.setTitle(if(visible.isEmpty())"没有匹配的内容" else "播放队列 · "+visible.size)
        val at=visible.indexOf(indexOf(anchor ?: player.currentMediaItem?.mediaId))
        list.setSelection((at-1).coerceAtLeast(0))
    }

    private fun options(item:MediaItem){
        if(busy)return
        val at=indexOf(item.mediaId)
        val revision=ListeningService.queueVersion(grant) ?: return
        val now=player.currentMediaItem ?: return
        val count=player.mediaItemCount
        val current=player.currentMediaItemIndex
        if(at<0)return
        val edit=TrackEdit(revision,now.mediaId,item.mediaId,"inspect")
        busy=true
        message("读取队列…")
        ListeningService.edit(grant,edit) { info->
            busy=false
            if(!dialog.isShowing)return@edit
            if(info.isFailure){ message(info.exceptionOrNull()?.message.orEmpty()); return@edit }
            message("")
            val actions=buildList {
                if(at!=current && (at!=current+1 || grant is DownloadedAudio && ListeningService.currentMode()=="one"))
                    add("next" to "下一首播放")
                if(grant is ListeningGrant)
                    add(if(info.getOrThrow()) "unfavorite" to "取消收藏" else "favorite" to "收藏歌曲")
                if(at>0)add("up" to "上移")
                if(at+1<count)add("down" to "下移")
                if(grant is DownloadedAudio)add("reset" to "恢复原顺序")
                else add("remove" to if(count==1)"移出队列并停止播放" else "移出队列")
            }
            menu=AlertDialog.Builder(host).setTitle(item.mediaMetadata.title)
                .setItems(actions.map { it.second }.toTypedArray()) { _,index->
                    val op=actions[index].first
                    busy=true
                    message("正在保存…")
                    anchor=if(op=="remove")null else item.mediaId
                    ListeningService.edit(grant,edit.copy(op=op)) completed@{ result->
                        busy=false
                        if(!dialog.isShowing)return@completed
                        message(result.exceptionOrNull()?.message ?: when(op) {
                            "reset" -> "已恢复原顺序"
                            "up" -> "已上移"
                            "down" -> "已下移"
                            "next" -> "已排到下一首"
                            "favorite" -> "已收藏"
                            "unfavorite" -> "已取消收藏"
                            else -> "已移出队列"
                        })
                        render()
                    }
                }.setNegativeButton("返回队列",null).show()
        }
    }
    override fun onTimelineChanged(timeline:Timeline,reason:Int) {
        if(reason==Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED) render()
    }
    override fun onMediaItemTransition(mediaItem:MediaItem?,reason:Int) { render() }
    fun dismiss()=dialog.dismiss()

    fun show(onDismiss:()->Unit){
        if(grant is DownloadedAudio)message("长按拖动调序，点 ••• 安排下一首。仅保存在本机。")
        dialog.setView(LinearLayout(host).apply {
            orientation=LinearLayout.VERTICAL
            setPadding(dp(15),0,dp(15),0)
            addView(filter,-1,-2)
            addView(status,-1,-2)
            addView(list,-1,(host.resources.displayMetrics.heightPixels*.46).toInt())
        })
        filter.addTextChangedListener(object:TextWatcher {
            override fun afterTextChanged(s:Editable?)=render()
            override fun onTextChanged(s:CharSequence?,start:Int,before:Int,count:Int) {}
            override fun beforeTextChanged(s:CharSequence?,start:Int,count:Int,after:Int) {}
        })
        list.adapter=rows
        player.addListener(this)
        dialog.setOnDismissListener { menu?.dismiss();player.removeListener(this);onDismiss() }
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
        dialog.show()
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener { anchor=null;filter.setText("");render() }
        render()
    }
}
