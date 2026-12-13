package dev.readerrs.app

import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject

internal interface ListeningSource {
    val server:String
    val ratePercent:Int
    val supportsActivity:Boolean
    fun load():JSONObject
    fun guide(id:String):JSONObject
    fun artwork(id:String):String?
    fun chapterUri(id:String):Uri
    fun save(point:ListeningPoint)
    fun saveRate(percent:Int)
    fun reportActivity(spans:JSONArray,chapter:String?)
}
