package dev.readerrs.app

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.widget.Button

/** The complete button label remains available to accessibility services. */
internal class ListeningIcon @JvmOverloads constructor(
    context: Context, name: String = "play", private val ink: Int = 0xff176354.toInt(),
    private val edge: Int = 23, fill: Int = 0
) : Button(context) {
    var symbol = name
        set(value) { if(field!=value){field=value;invalidate()} }
    var caption = ""
        set(value) { if(field!=value){field=value;invalidate()} }
    var active = false
        set(value) { if(field!=value){field=value;invalidate()} }
    private val pen = Paint(Paint.ANTI_ALIAS_FLAG)
    private val path = Path()
    private val density = resources.displayMetrics.density
    private val textPixels = android.util.TypedValue.applyDimension(
        android.util.TypedValue.COMPLEX_UNIT_SP, 12f, resources.displayMetrics)

    init {
        isAllCaps = false
        maxLines = 1
        setHorizontallyScrolling(false)
        setPadding(0,0,0,0)
        minWidth = 0
        minHeight = 0
        stateListAnimator = null
        val shape = GradientDrawable().apply {
            setColor(fill)
            cornerRadius = density * if (edge >= 32) 44 else 18
        }
        background = RippleDrawable(ColorStateList.valueOf(0x30269278), shape, null)
    }

    override fun onDraw(c: Canvas) {
        c.save()
        c.translate(scrollX.toFloat(),scrollY.toFloat())
        pen.reset()
        pen.isAntiAlias = true
        pen.color = ink
        if (!isEnabled) pen.alpha = 78
        pen.textAlign = Paint.Align.CENTER
        val x = width / 2f
        val y = height / 2f
        val icon = minOf(edge*density, width*.8f, height*.8f)
        val label = caption.isNotEmpty()
        if(label){
            pen.textSize = minOf(textPixels, 16*density)
            if (pen.measureText(caption) > width-4*density)
                pen.textSize *= (width-4*density).coerceAtLeast(1f) / pen.measureText(caption)
            c.drawText(caption,x,y+14*density-(pen.descent()+pen.ascent())/2,pen)
        }
        c.save()
        c.translate(x - icon/2, y - icon/2 - (if (label) 10*density else 0f))
        c.scale(icon/24f, icon/24f)
        pen.strokeWidth = 1.8f
        pen.strokeCap = Paint.Cap.ROUND
        pen.strokeJoin = Paint.Join.ROUND
        pen.style = Paint.Style.STROKE
        path.reset()
        fun line(a:Float,b:Float,d:Float,e:Float) = c.drawLine(a,b,d,e,pen)
        fun dot(a:Float,b:Float,r:Float){
            pen.style = Paint.Style.FILL
            c.drawCircle(a,b,r,pen)
            pen.style = Paint.Style.STROKE
        }
        fun arrow(a:Float,b:Float){
            line(a-3,b-3,a,b)
            line(a-3,b+3,a,b)
        }
        when(symbol){
            "addSong" -> {
                line(3f,6f,19f,6f);line(3f,11f,13f,11f);line(3f,16f,9f,16f)
                line(13f,17f,21f,17f);line(17f,13f,17f,21f)
            }
            "heart" -> {
                path.moveTo(12f,21f)
                path.cubicTo(10f,19f,2f,13.3f,2f,8.7f)
                path.cubicTo(2f,3.2f,8f,1f,12f,6.1f)
                path.cubicTo(16f,1f,22f,3.2f,22f,8.7f)
                path.cubicTo(22f,13.3f,14f,19f,12f,21f)
                path.close()
                if(active) {
                    pen.style=Paint.Style.FILL_AND_STROKE
                    pen.color=0xffdb554a.toInt()
                }
                c.drawPath(path,pen)
            }
            "down" -> { line(5f,9f,12f,16f);line(12f,16f,19f,9f) }
            "more" -> for (i in 0..2) dot(5f+7*i,12f,1.65f)
            "play","prev","next" -> {
                if(symbol=="prev")c.scale(-1f,1f,12f,12f)
                val a = if(symbol=="play") 7f else 5f
                val b = if(symbol=="play") 19.5f else 16f
                pen.style = Paint.Style.FILL_AND_STROKE
                path.moveTo(a,4.7f);path.lineTo(b,12f);path.lineTo(a,19.3f);path.close()
                c.drawPath(path,pen)
                if(symbol!="play")c.drawRoundRect(18.5f,4.8f,19.5f,19.2f,1f,1f,pen)
            }
            "pause" -> {
                pen.style = Paint.Style.FILL
                for(a in floatArrayOf(5.8f,14.2f))c.drawRoundRect(a,4f,a+4f,20f,1f,1f,pen)
            }
            "back","forward" -> {
                c.save()
                if(symbol=="forward")c.scale(-1f,1f,12f,12f)
                pen.strokeWidth=1.55f
                c.drawArc(3f,4f,21f,22f,-102f,320f,false,pen)
                line(12f,1.4f,8.8f,4.1f);line(8.8f,4.1f,12f,6.4f)
                c.restore()
                pen.textSize=8.2f
                pen.isFakeBoldText=true
                pen.style=Paint.Style.FILL
                c.drawText("15",12f,16.3f,pen)
            }
            "list" -> for(y0 in floatArrayOf(5f,12f,19f)){
                dot(4f,y0,1.25f);line(9f,y0,21f,y0)
            }
            "sleep" -> {
                path.moveTo(20.8f,14f)
                path.cubicTo(12.5f,17.6f,6.4f,9.6f,10.3f,3f)
                path.cubicTo(-1f,5f,1.7f,22.4f,13.4f,21f)
                path.quadTo(19f,20f,20.8f,14f);c.drawPath(path,pen)
                line(16f,4f,16f,9f);line(13.5f,6.5f,18.5f,6.5f)
            }
            "speed" -> {
                c.drawArc(2f,4f,22f,24f,150f,240f,false,pen)
                line(12f,14f,17f,9f);dot(12f,14f,2f)
                line(8f,20f,16f,20f)
            }
            "shuffle" -> {
                path.moveTo(3f,6f);path.cubicTo(12f,6f,11f,18f,20f,18f);c.drawPath(path,pen)
                line(3f,18f,6f,18f);line(6f,18f,9f,15f)
                line(14f,9f,17f,6f);line(17f,6f,20f,6f)
                arrow(21f,6f);arrow(21f,18f)
            }
            "one","all" -> {
                path.moveTo(3f,11f);path.quadTo(3f,5f,9f,5f);path.lineTo(19f,5f)
                for(i in 0..1){ c.drawPath(path,pen);arrow(19f,5f);c.rotate(180f,12f,12f) }
                if(symbol=="one"){line(10f,11f,12f,9f);line(12f,9f,12f,15f)}
            }
            else -> {line(3f,6f,20f,6f);line(3f,12f,14f,12f);line(3f,18f,20f,18f);arrow(20f,18f)}
        }
        if(active && symbol!="heart")dot(22f,1f,1.9f)
        c.restore()
        c.restore()
    }
}
