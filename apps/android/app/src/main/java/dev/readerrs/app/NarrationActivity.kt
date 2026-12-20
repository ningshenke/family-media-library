package dev.readerrs.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

class NarrationActivity : Activity() {
    private val main=Handler(Looper.getMainLooper())
    private lateinit var title:TextView
    private lateinit var state:TextView
    private lateinit var toggle:Button
    private var returning=false
    private var book:String?=null
    private var pendingRequest:String?=null
    private val update=object:Runnable {
        override fun run() {
            val service=NarrationService.current
            val request=pendingRequest
            if(request!=null){
                if(service==null){
                    pendingRequest=null
                    startForegroundService(Intent(this@NarrationActivity,NarrationService::class.java)
                        .putExtra("request",request))
                }
            } else if(service!=null){
                title.text=service.bookTitle
                book=service.bookId ?: book
                state.text=service.status
                toggle.text=if(service.playing) "暂停朗读" else "继续朗读"
                toggle.isEnabled=service.canPlay && !returning
            }
            if(returning && service==null){finishReturn();return}
            main.postDelayed(this,250)
        }
    }

    override fun onCreate(saved:Bundle?){
        super.onCreate(saved)
        book=saved?.getString("book") ?: intent.getStringExtra("book")
        val layout=LinearLayout(this).apply {
            orientation=LinearLayout.VERTICAL
            gravity=Gravity.CENTER_VERTICAL
            val pad=(resources.displayMetrics.density*24).toInt()
            setPadding(pad,pad,pad,pad)
        }
        title=TextView(this).apply { text="后台朗读";textSize=24f }
        state=TextView(this).apply { text="正在准备系统音色…";textSize=18f }
        toggle=Button(this).apply { text="暂停朗读";isEnabled=false;setOnClickListener {
            NarrationService.current?.let { if(it.playing) it.pause("已暂停") else it.play() }
        } }
        layout.addView(title);layout.addView(state);layout.addView(toggle)
        layout.addView(Button(this).apply {text="返回原文";setOnClickListener { leave() }})
        setContentView(layout)
        pendingRequest=if(saved==null) intent.getStringExtra("request") else saved.getString("pending")
        if(pendingRequest!=null) NarrationService.current?.finishReading()
        else if(NarrationService.current==null) state.text="上次朗读已结束，返回书房可从已保存的位置继续"
    }
    override fun onSaveInstanceState(out:Bundle){super.onSaveInstanceState(out);out.putString("book",book);out.putString("pending",pendingRequest)}
    override fun onStart(){super.onStart();main.post(update)}
    override fun onStop(){main.removeCallbacks(update);super.onStop()}
    @Deprecated("Framework back navigation")
    override fun onBackPressed(){leave()}
    private fun leave(){
        pendingRequest?.let { NarrationService.cancelStaged(it) }
        pendingRequest=null
        returning=true
        toggle.isEnabled=false
        val service=NarrationService.current
        if(service==null)finishReturn() else service.finishReading()
    }
    private fun finishReturn(){
        setResult(RESULT_OK,Intent().putExtra("book",book))
        finish()
    }
}
