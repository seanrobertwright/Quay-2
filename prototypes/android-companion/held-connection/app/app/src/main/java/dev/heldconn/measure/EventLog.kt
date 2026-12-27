package dev.heldconn.measure

import android.content.Context
import android.content.SharedPreferences
import android.os.SystemClock
import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * The phone's own record of what happened to it: one JSON line for each event,
 * kept in a file until the server says it has it.
 */
object EventLog {
    private const val KEY_ACKED = "acked"
    private const val KEY_EPOCH = "epoch"

    private lateinit var file: File
    private lateinit var prefs: SharedPreferences
    private lateinit var epoch: String
    private var ready = false
    private var next = 0

    /** Called on the main thread after every new line. */
    @Volatile
    var onNewLine: (() -> Unit)? = null

    @Synchronized
    fun init(context: Context) {
        if (ready) return
        val app = context.applicationContext
        file = File(app.filesDir, "events.jsonl")
        prefs = app.getSharedPreferences("event-log", Context.MODE_PRIVATE)
        // A reinstall starts the line numbers again, so each install names itself.
        epoch = prefs.getString(KEY_EPOCH, null)
            ?: UUID.randomUUID().toString().take(8).also { prefs.edit().putString(KEY_EPOCH, it).commit() }
        // The file is the record. A number saved beside it can fall behind when the
        // phone restarts abruptly, and a reused line number would hide a line.
        next = lastIndexInFile() + 1
        if (prefs.getInt(KEY_ACKED, -1) >= next) prefs.edit().putInt(KEY_ACKED, next - 1).commit()
        ready = true
    }

    private fun lastIndexInFile(): Int {
        if (!file.exists()) return -1
        var last = -1
        file.useLines { lines ->
            for (text in lines) {
                val line = runCatching { JSONObject(text) }.getOrNull() ?: continue
                if (line.optString("e") == epoch) last = maxOf(last, line.optInt("i", -1))
            }
        }
        return last
    }

    fun add(event: String, fields: Map<String, Any?> = emptyMap()) {
        val line = JSONObject()
        synchronized(this) {
            line.put("i", next++)
                .put("e", epoch)
                .put("t", System.currentTimeMillis())
                .put("er", SystemClock.elapsedRealtime())
                .put("ev", event)
            for ((name, value) in fields) line.put(name, value ?: JSONObject.NULL)
            file.appendText(line.toString() + "\n")
        }
        android.util.Log.i("heldconn", line.toString())
        onNewLine?.let { Main.handler.post(it) }
    }

    /** Lines the server has not confirmed, oldest first, at most [max]. */
    @Synchronized
    fun unsent(max: Int): List<JSONObject> {
        if (!file.exists()) return emptyList()
        val acked = prefs.getInt(KEY_ACKED, -1)
        val out = ArrayList<JSONObject>()
        file.useLines { lines ->
            for (text in lines) {
                if (out.size >= max) break
                val line = runCatching { JSONObject(text) }.getOrNull() ?: continue
                if (line.optString("e") == epoch && line.optInt("i", -1) > acked) out.add(line)
            }
        }
        return out
    }

    @Synchronized
    fun unsentCount(): Int = next - 1 - prefs.getInt(KEY_ACKED, -1)

    @Synchronized
    fun acked(upto: Int) {
        if (upto > prefs.getInt(KEY_ACKED, -1)) prefs.edit().putInt(KEY_ACKED, upto).commit()
    }

    /** The last [count] lines, for the screen. */
    @Synchronized
    fun tail(count: Int): List<String> {
        if (!file.exists()) return emptyList()
        return file.readLines().takeLast(count)
    }
}
