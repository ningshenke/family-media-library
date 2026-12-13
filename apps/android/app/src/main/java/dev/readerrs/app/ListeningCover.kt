package dev.readerrs.app

import android.content.Context
import android.graphics.*
import android.view.View
import android.widget.ImageView
import kotlin.math.min

/** Bounded local illustration for works without an adjacent cover file. */
internal class ListeningCover(context:Context): ImageView(context) {
    private val density=resources.displayMetrics.density
    private var current:Bitmap?=null
    private var key=""
    private var book=false

    init {
        scaleType=ScaleType.CENTER_CROP
        clipToOutline=true
        outlineProvider=object:android.view.ViewOutlineProvider(){
            override fun getOutline(view:View,outline:Outline){
                outline.setRoundRect(0,0,width,height,15*density)
            }
        }
        elevation=10*density
    }

    override fun onMeasure(widthMeasureSpec:Int,heightMeasureSpec:Int){
        val available=if(MeasureSpec.getMode(heightMeasureSpec)==MeasureSpec.UNSPECIFIED)0 else MeasureSpec.getSize(heightMeasureSpec)
        val edge=min(min(MeasureSpec.getSize(widthMeasureSpec),available),(430*density).toInt())
        val ratio=if(book)current?.let{(it.width.toFloat()/it.height).coerceIn(.65f,1f)}?:.76f else 1f
        setMeasuredDimension((edge*ratio).toInt(),edge)
    }

    fun show(album:String,music:Boolean,picture:Bitmap?){
        if(key==album && book==!music && current===picture && drawable!=null)return
        key=album
        book=!music
        current=picture
        setImageBitmap(picture ?: illustration(album,music))
        contentDescription=(if(picture==null)"默认封面" else "本地封面")+" · "+album
        requestLayout()
    }

    private fun illustration(album:String,music:Boolean):Bitmap {
        val bitmap=Bitmap.createBitmap(if(music)480 else 365,480,Bitmap.Config.ARGB_8888)
        val c=Canvas(bitmap)
        val p=Paint(Paint.ANTI_ALIAS_FLAG)
        val seed=album.hashCode().ushr(1)
        val schemes=arrayOf(
            intArrayOf(0xffb3ccc3.toInt(),0xff477773.toInt(),0xff162f38.toInt()),
            intArrayOf(0xfff2c6a4.toInt(),0xffbe7659.toInt(),0xff502e3b.toInt()),
            intArrayOf(0xffa6bfda.toInt(),0xff516d8c.toInt(),0xff1f283f.toInt()),
            intArrayOf(0xfff1ddaa.toInt(),0xffb28656.toInt(),0xff383432.toInt()))
        val (sky,hill,low)=schemes[seed%schemes.size]
        p.shader=LinearGradient(0f,0f,220f,480f,sky,hill,Shader.TileMode.CLAMP)
        c.drawPaint(p)
        if(music){
            p.shader=SweepGradient(290f,262f,intArrayOf(0xff11161b.toInt(),0xff475058.toInt(),0xff10131a.toInt(),
                0xff191926.toInt(),0xff464a51.toInt(),0xff11161b.toInt()),null)
            c.drawCircle(290f,262f,225f,p)
            p.shader=null
            p.style=Paint.Style.STROKE
            p.strokeWidth=1.3f
            p.color=0x33aabac6
            for(r in 86..222 step 4)c.drawCircle(290f,262f,r.toFloat(),p)
            p.style=Paint.Style.FILL
            p.color=hill;c.drawCircle(290f,262f,80f,p)
            p.color=sky;c.drawCircle(290f,262f,73f,p)
            p.color=hill;c.drawArc(217f,189f,363f,335f,0f,180f,false,p)
            p.color=0xfff9e6c3.toInt();c.drawCircle(290f,262f,11f,p)
            p.color=low;c.drawCircle(290f,262f,6f,p)
        }else{
            p.shader=null
            p.color=0xffffedbf.toInt()
            c.drawCircle(253f,140f,47f,p)
            val trail=Path()
            for(i in 0..4){
                trail.reset()
                trail.moveTo(0f,480f)
                for(x in 0..365){
                    val y=202+i*49+37*kotlin.math.sin(x*.014+i*2.3+seed%11)+10*kotlin.math.cos(x*.04+i)
                    trail.lineTo(x.toFloat(),y.toFloat())
                }
                trail.lineTo(365f,480f);trail.close()
                p.color=blend(hill,low,i/4f)
                c.drawPath(trail,p)
            }
            p.color=0x401e2024
            c.drawRect(0f,0f,16f,480f,p)
            p.color=0x40ffffff
            c.drawRect(18f,0f,21f,480f,p)
        }
        return bitmap
    }
}
