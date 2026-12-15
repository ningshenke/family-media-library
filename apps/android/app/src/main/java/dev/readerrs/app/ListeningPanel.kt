package dev.readerrs.app

import android.app.Activity
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsetsController
import android.widget.*

internal fun blend(a:Int,b:Int,t:Float):Int {
    fun channel(left:Int,right:Int)=(left+(right-left)*t).toInt()
    return Color.rgb(channel(Color.red(a),Color.red(b)),channel(Color.green(a),Color.green(b)),
        channel(Color.blue(a),Color.blue(b)))
}

/** Layout and presentation only. All playback and timing remain in Media3. */
internal class ListeningPanel(private val host:Activity) {
    private val config=host.resources.configuration
    private val landscape=config.orientation==Configuration.ORIENTATION_LANDSCAPE && config.screenWidthDp>=555
    private val compact=config.screenHeightDp<630
    private val dark=config.uiMode and Configuration.UI_MODE_NIGHT_MASK==Configuration.UI_MODE_NIGHT_YES
    private fun shade(light:String,night:String)=Color.parseColor(if(dark)night else light)
    private val paper=shade("#FBFAF5","#12211F")
    private val ink=shade("#172E29","#F1F7F4")
    private val muted=shade("#506B62","#B2C9BF")
    private val teal=shade("#176354","#99DEC7")
    private val wash=shade("#E2EEE7","#28433C")
    private val density=host.resources.displayMetrics.density
    private fun dp(x:Int)=(x*density+.5f).toInt()
    private fun column()=LinearLayout(host).apply{orientation=LinearLayout.VERTICAL;gravity=Gravity.CENTER}
    private fun row()=LinearLayout(host).apply{gravity=Gravity.CENTER_VERTICAL}
    private fun label(size:Float,tint:Int)=TextView(host).apply {
        textSize=size
        gravity=Gravity.CENTER
        setTextColor(tint)
        maxLines=1
        ellipsize=TextUtils.TruncateAt.END
        includeFontPadding=false
    }
    private fun icon(name:String,symbol:String,edge:Int=23,tint:Int=teal,fill:Int=0)=
        ListeningIcon(host,symbol,tint,edge,fill).apply{text=name}
    private fun textButton(name:String)=Button(host).apply {
        text=name
        textSize=14f
        isAllCaps=false
        setTextColor(teal)
        background=host.obtainStyledAttributes(intArrayOf(android.R.attr.selectableItemBackground)).let{
            try{it.getDrawable(0)}finally{it.recycle()}
        }
        stateListAnimator=null
        setPadding(0,0,0,0)
        maxLines=2
        ellipsize=TextUtils.TruncateAt.END
        minHeight=dp(44)
        minWidth=0
    }
    private fun LinearLayout.slot(v:View,height:Int,weight:Float=1f){
        addView(v,LinearLayout.LayoutParams(0,dp(height),weight))
    }

    val root=ScrollView(host).apply{
        fitsSystemWindows=true
        isFillViewport=true
        isVerticalScrollBarEnabled=false
        overScrollMode=View.OVER_SCROLL_IF_CONTENT_SCROLLS
    }
    private val cover=ListeningCover(host)
    var selectLyrics: (Boolean) -> Unit = {}
    // Observe the cover and its scrolling lyric list together. Cancel the
    // underlying line tap only for an intentional horizontal page change.
    private val imageBox=object:FrameLayout(host) {
        private var startX=0f
        private var startY=0f
        private var startedOnLyrics=false
        private var tracking=false
        override fun dispatchTouchEvent(event:MotionEvent):Boolean {
            when(event.actionMasked){
                MotionEvent.ACTION_DOWN -> {
                    startX=event.x
                    startY=event.y
                    tracking=lyric.visibility==VISIBLE
                    startedOnLyrics=lyrics.visibility==VISIBLE
                }
                MotionEvent.ACTION_CANCEL,MotionEvent.ACTION_POINTER_DOWN -> tracking=false
                MotionEvent.ACTION_MOVE -> if(kotlin.math.abs(event.y-startY)>dp(24) &&
                    kotlin.math.abs(event.y-startY)>kotlin.math.abs(event.x-startX))tracking=false
                MotionEvent.ACTION_UP -> {
                    val dx=if(startedOnLyrics)event.x-startX else startX-event.x
                    if(tracking && lyric.visibility==VISIBLE && startedOnLyrics==(lyrics.visibility==VISIBLE) &&
                        dx>dp(50) && dx>kotlin.math.abs(event.y-startY)*1.6f) {
                        tracking=false
                        val cancel=MotionEvent.obtain(event)
                        cancel.action=MotionEvent.ACTION_CANCEL
                        super.dispatchTouchEvent(cancel)
                        cancel.recycle()
                        selectLyrics(!startedOnLyrics)
                        return true
                    }
                    tracking=false
                }
            }
            return super.dispatchTouchEvent(event) || tracking
        }
    }
    private val heading=label(14f,muted)
    val collapse=icon("收起播放器","down",24,ink)
    val more=icon("更多播放操作","more",24,ink)
    val playlist=icon("加入歌单","addSong",25,teal).apply{visibility=View.GONE}
    val star=icon("收藏当前歌曲","heart",26,teal)
    val title=label(if(compact)21f else 25f,ink)
    val byline=label(15f,muted)
    val message=label(14f,teal)
    val elapsed=label(13f,muted)
    val remaining=label(13f,muted)
    val section=textButton("文件内章节")
    val lyric=textButton("歌词")
    val lyrics=ListeningLyrics(host,muted,teal,wash)
    fun showLyrics(visible:Boolean) {
        val show=if (visible) View.VISIBLE else View.GONE
        if (lyrics.visibility==show) return
        cover.visibility=if (visible) View.GONE else View.VISIBLE
        lyrics.visibility=show
        if (visible) lyrics.post { lyrics.resumeFollowing() }
    }
    val seek=SeekBar(host)
    val jump=textButton("跳转到时间")
    val previous=icon("上一章","prev",26,ink)
    val toggle=icon("播放","play",33,paper,teal)
    val next=icon("下一章","next",26,ink)
    val back=icon("后退 15 秒","back",26,muted)
    val forward=icon("前进 15 秒","forward",26,muted)
    val mode=icon("播放模式","order")
    val rate=icon("播放速度","speed")
    val sleep=icon("睡眠定时","sleep")
    val catalog=icon("选章","list")
    private var last:Bitmap?=null
    private var accent=0

    init {
        if(android.os.Build.VERSION.SDK_INT>=29)host.window.isNavigationBarContrastEnforced=false
        if(android.os.Build.VERSION.SDK_INT>=30){
            val mask=WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            root.post { root.windowInsetsController?.setSystemBarsAppearance(if(dark)0 else mask,mask) }
        }
        val layout=column()
        val header=row()
        val body=if(landscape)row() else column()
        val panel=column()
        val transport=row()
        val times=row()
        val tools=row()
        val gutter=dp(if(landscape)18 else 22)
        val side=dp(((config.screenWidthDp-(if(landscape)980 else 500))/2).coerceAtLeast(0))
        layout.setPadding(side,dp(if(compact)0 else 6),side,dp(if(compact)4 else 17))
        header.setPadding(dp(10),0,dp(10),0)
        header.addView(collapse,dp(48),dp(48))
        header.slot(heading,48)
        header.addView(more,dp(48),dp(48))
        layout.addView(header,-1,dp(if(compact)48 else 50))
        imageBox.addView(cover,FrameLayout.LayoutParams(-1,-1,Gravity.CENTER))
        imageBox.addView(lyrics,FrameLayout.LayoutParams(-1,-1,Gravity.CENTER))
        if(landscape){
            imageBox.setPadding(dp(24),dp(10),dp(8),dp(12))
            body.addView(imageBox,LinearLayout.LayoutParams(0,-1,.94f))
            body.addView(panel,LinearLayout.LayoutParams(0,-2,1.12f))
        }else{
            val gap=dp(if(compact)9 else 22)
            imageBox.setPadding(gutter+dp(14),gap,gutter+dp(14),gap+dp(6))
            imageBox.minimumHeight=dp(if(compact)158 else 200)
            body.addView(imageBox,LinearLayout.LayoutParams(-1,-2,1f))
            body.addView(panel,-1,-2)
        }
        layout.addView(body,LinearLayout.LayoutParams(-1,-2,1f))
        panel.setPadding(gutter,0,gutter,0)
        title.setTypeface(Typeface.DEFAULT,Typeface.BOLD)
        title.maxLines=2
        title.setPadding(0,0,0,dp(5))
        val identity=row()
        val names=column()
        names.addView(title,-1,-2)
        names.addView(byline,-1,-2)
        identity.addView(names,LinearLayout.LayoutParams(0,-2,1f))
        identity.addView(star,dp(48),dp(48))
        identity.addView(playlist,dp(48),dp(48))
        panel.addView(identity,-1,-2)
        message.maxLines=3
        for(control in listOf(message,section,lyric)){
            control.visibility=View.GONE
            panel.addView(control,-1,-2)
        }
        seek.apply{
            max=10000
            contentDescription="收听位置"
            thumbTintList=ColorStateList.valueOf(teal)
            progressTintList=ColorStateList.valueOf(teal)
            progressBackgroundTintList=ColorStateList.valueOf(blend(paper,muted,.3f))
        }
        panel.addView(seek,LinearLayout.LayoutParams(-1,dp(if(landscape && compact)38 else 44)).apply{
            setMargins(-dp(9),dp(if(compact)2 else 12),-dp(9),0)
        })
        elapsed.gravity=Gravity.CENTER_VERTICAL or Gravity.START
        remaining.gravity=Gravity.CENTER_VERTICAL or Gravity.END
        jump.textSize=13f
        times.setPadding(dp(6),0,dp(6),0)
        times.slot(elapsed,42)
        times.slot(jump,44,1.5f)
        times.slot(remaining,42)
        panel.addView(times,LinearLayout.LayoutParams(-1,-2).apply{topMargin=-dp(9)})
        val big=if(landscape && compact)58 else if(compact || config.screenWidthDp<355)64 else 74
        transport.slot(back,50)
        transport.slot(previous,54,1.1f)
        transport.addView(toggle,dp(big),dp(big))
        transport.slot(next,54,1.1f)
        transport.slot(forward,50)
        panel.addView(transport,LinearLayout.LayoutParams(-1,-2).apply{
            topMargin=dp(if(compact)2 else 10)
            bottomMargin=dp(if(compact)6 else 19)
        })
        for(control in listOf(mode,rate,sleep,catalog))tools.slot(control,if(compact)56 else 62)
        tools.background=GradientDrawable().apply{
            cornerRadius=dp(21).toFloat()
            setColor(blend(wash,paper,.38f))
        }
        panel.addView(tools,-1,-2)
        root.addView(layout,-1,-2)
        root.setBackgroundColor(paper)
        mode.visibility=View.GONE
    }

    fun artwork(bitmap:Bitmap?,album:String,music:Boolean,offline:Boolean,index:Int,count:Int){
        val alignment=if(music)Gravity.START or Gravity.CENTER_VERTICAL else Gravity.CENTER
        if(title.gravity!=alignment){title.gravity=alignment;byline.gravity=alignment}
        val text=if(count>0) (if(offline)"离线" else "")+(if(music)"音乐" else "有声书")+"    "+(index+1)+" / "+count else "播放器"
        if(heading.text!=text)heading.text=text
        cover.show(album,music,bitmap)
        val tone=if(music)0xff83b8a8.toInt() else 0xffd5aa72.toInt()
        if(last===bitmap && tone==accent)return
        last=bitmap
        accent=tone
        val seed=if(bitmap==null)tone else {
            val sample=Bitmap.createScaledBitmap(bitmap,1,1,true)
            val rgb=sample.getPixel(0,0)
            if(sample!==bitmap)sample.recycle()
            blend(rgb,tone,.22f)
        }
        val top=blend(paper,seed,if(dark).27f else .31f)
        val middle=blend(paper,seed,if(music).15f else 0f)
        root.background=GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,intArrayOf(top,middle,paper))
    }
}
