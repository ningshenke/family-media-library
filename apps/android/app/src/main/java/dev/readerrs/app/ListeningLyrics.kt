package dev.readerrs.app

import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.SpannableString
import android.text.Spanned
import android.text.style.RelativeSizeSpan
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.*
import org.json.JSONArray

/** A cover-sized timeline. Media3 remains the only playback clock. */
internal class ListeningLyrics @JvmOverloads constructor(
    context:Context, private val muted:Int=0xff506b62.toInt(),
    private val teal:Int=0xff176354.toInt(), private val wash:Int=0xffe2eee7.toInt()
) : LinearLayout(context) {
    private fun dp(x:Int)=(x*resources.displayMetrics.density+.5f).toInt()
    private var current=-1
    private var following=true
    private var timed=false
    private var rows=emptyList<CharSequence>()
    private val list=ListView(context)
    private val follow=Button(context).apply {
        text="回到当前歌词"
        textSize=14f
        setTextColor(teal)
        isAllCaps=false
        visibility=GONE
        setOnClickListener { resumeFollowing() }
    }
    private val adapter=object : BaseAdapter() {
        override fun getCount()=rows.size
        override fun getItem(position:Int)=rows[position]
        override fun getItemId(position:Int)=position.toLong()
        override fun areAllItemsEnabled()=timed
        override fun isEnabled(position:Int)=timed
        override fun getView(position:Int,recycled:View?,parent:ViewGroup):View {
            val view=(recycled as? TextView) ?: TextView(context).apply {
                gravity=Gravity.CENTER_VERTICAL
                minHeight=dp(52)
                textSize=17f
                setPadding(dp(10),dp(8),dp(10),dp(8))
            }
            view.text=getItem(position)
            style(view,position)
            return view
        }
    }

    init {
        orientation=VERTICAL
        visibility=GONE
        list.divider=null
        list.adapter=adapter
        list.isVerticalScrollBarEnabled=true
        list.setOnScrollListener(object:AbsListView.OnScrollListener {
            override fun onScrollStateChanged(view:AbsListView,state:Int) {
                if (timed && state==AbsListView.OnScrollListener.SCROLL_STATE_TOUCH_SCROLL) {
                    following=false
                    follow.visibility=VISIBLE
                }
            }
            override fun onScroll(view:AbsListView,start:Int,count:Int,total:Int) {}
        })
        list.addOnLayoutChangeListener { _,_,top,_,bottom,_,oldTop,_,oldBottom ->
            if (bottom-top!=oldBottom-oldTop) list.post { center() }
        }
        addView(list,LayoutParams(-1,0,1f))
        addView(follow,-1,dp(48))
    }

    override fun onMeasure(widthSpec:Int,heightSpec:Int) {
        // The surrounding ScrollView first measures its children without a
        // height limit. Wait for the same bounded space used by the cover.
        val spec=if(MeasureSpec.getMode(heightSpec)==MeasureSpec.UNSPECIFIED)
            MeasureSpec.makeMeasureSpec(0,MeasureSpec.EXACTLY) else heightSpec
        super.onMeasure(widthSpec,spec)
    }

    override fun dispatchTouchEvent(event:MotionEvent):Boolean {
        if (event.actionMasked==MotionEvent.ACTION_DOWN) parent.requestDisallowInterceptTouchEvent(true)
        return super.dispatchTouchEvent(event)
    }

    private fun style(view:TextView,position:Int) {
        val active=timed && position==current
        view.isActivated=active
        view.setTextColor(if(active)teal else muted)
        view.setTypeface(Typeface.DEFAULT,if(active)Typeface.BOLD else Typeface.NORMAL)
        view.background=if(active) GradientDrawable().apply {
            setColor(wash)
            cornerRadius=dp(12).toFloat()
        } else null
    }

    fun bind(lines:JSONArray?,plain:String,clock:(Long)->String,seek:(Long)->Unit) {
        timed=(lines?.length() ?: 0)>0
        current=-1
        rows=if (timed) List(lines!!.length()) { index ->
            val cue=lines.getJSONObject(index)
            val time=clock(cue.getLong("ms"))
            SpannableString(time+"　"+cue.getString("text")).apply {
                setSpan(RelativeSizeSpan(.73f),0,time.length,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        } else plain.lines().filter { it.isNotBlank() }
        list.setOnItemClickListener { _,_,index,_ ->
            if (timed) {
                seek(lines!!.getJSONObject(index).getLong("ms"))
                resumeFollowing()
            }
        }
        adapter.notifyDataSetChanged()
        list.setSelection(0)
        resumeFollowing()
    }

    fun highlight(index:Int) {
        if (!timed || current==index) return
        val previous=current
        current=index
        for (position in intArrayOf(previous,current)) {
            val text=list.getChildAt(position-list.firstVisiblePosition) as? TextView ?: continue
            style(text,position)
        }
        center()
    }

    fun resumeFollowing() {
        following=true
        follow.visibility=GONE
        center()
    }

    private fun center() {
        if (timed && following && isShown && list.height>0) {
            val offset=if (current<=0) 0 else ((list.height-dp(52))/2).coerceAtLeast(0)
            list.setSelectionFromTop(current.coerceAtLeast(0),offset)
        }
    }
}
