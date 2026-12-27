package dev.heldconn.measure

import android.content.Context
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.TlsVersion
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.random.Random

/**
 * The one held connection to the PC. Every field is read and written on the
 * main thread; OkHttp's callbacks hop onto it before they touch anything.
 */
object Link {
    // The notifications decision: the link is dead after two missed 60-second heartbeats.
    private const val STALE_AFTER_MS = 130_000L
    private const val TICK_MS = 30_000L
    private const val RETRY_FIRST_MS = 2_000L
    private const val RETRY_CEILING_MS = 120_000L
    private const val LOG_BATCH = 200

    private lateinit var app: Context
    private lateinit var wakeLock: PowerManager.WakeLock
    private var started = false
    private var client: OkHttpClient? = null
    private var keyFacts: Map<String, Any?> = emptyMap()

    private var socket: WebSocket? = null
    private var generation = 0
    private var attempt = 0
    private var awaitingLogAck = false
    private var lastHeartbeatAt = 0L // elapsedRealtime

    var connectedSince: Long? = null
        private set
    var downSince: Long? = null
        private set
    var lastHeartbeatWall: Long? = null
        private set
    var alertsReceived = 0
        private set
    var lastError: String? = null
        private set
    var watchdogFires = 0
        private set

    /** Called on the main thread when the link goes up or down, or an alert arrives. */
    var onChange: (() -> Unit)? = null
    var onAlert: ((id: Int, sentAt: Long, arrivedAt: Long) -> Boolean)? = null

    fun start(context: Context) {
        if (started) return
        started = true
        app = context.applicationContext
        wakeLock = app.getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "heldconn:receive")
            .apply { setReferenceCounted(false) }
        downSince = System.currentTimeMillis()
        EventLog.onNewLine = { flushLog() }
        Main.handler.postDelayed(tick, TICK_MS)
        // Making a Keystore key can take a moment, so it stays off the main thread.
        thread(name = "heldconn-tls") {
            try {
                val tls = PinnedTls.build(app)
                val spec = ConnectionSpec.Builder(ConnectionSpec.RESTRICTED_TLS).tlsVersions(TlsVersion.TLS_1_3).build()
                val built = OkHttpClient.Builder()
                    .connectionSpecs(listOf(spec))
                    .sslSocketFactory(tls.socketFactory, tls.trustManager)
                    // The pinned key is the server's whole identity; its name means nothing.
                    .hostnameVerifier { _, _ -> true }
                    .connectTimeout(15, TimeUnit.SECONDS)
                    .readTimeout(0, TimeUnit.SECONDS)
                    .retryOnConnectionFailure(false)
                    .build()
                Main.handler.post {
                    client = built
                    keyFacts = tls.keyFacts
                    EventLog.add("tls_ready", tls.keyFacts)
                    connect("start")
                }
            } catch (e: Exception) {
                EventLog.add("tls_setup_failed", mapOf("error" to "${e.javaClass.simpleName}: ${e.message}"))
                Main.handler.post { lastError = "TLS setup failed: ${e.message}"; onChange?.invoke() }
            }
        }
    }

    /** Try now if the link is down: the network changed, the watchdog fired, or the app was opened. */
    fun kick(why: String) {
        if (!started) return
        if (why == "watchdog") watchdogFires++
        if (socket != null && connectedSince != null && isStale()) {
            EventLog.add("stale", mapOf("why" to why, "silentMs" to SystemClock.elapsedRealtime() - lastHeartbeatAt))
            socket?.cancel()
            return
        }
        if (socket == null && client != null) connect(why)
    }

    fun askForTestAlert() = send(JSONObject().put("t", "test"))

    private fun isStale() = SystemClock.elapsedRealtime() - lastHeartbeatAt > STALE_AFTER_MS

    private val tick = object : Runnable {
        override fun run() {
            if (socket != null && connectedSince != null && isStale()) kick("tick")
            Main.handler.postDelayed(this, TICK_MS)
        }
    }

    private val retry = Runnable { connect("retry") }

    private fun connect(why: String) {
        Main.handler.removeCallbacks(retry)
        val http = client ?: return
        if (socket != null) return
        val mine = ++generation
        EventLog.add("connecting", mapOf("why" to why, "attempt" to attempt, "net" to Device.transports(app)))
        val request = Request.Builder().url("https://${BuildConfig.HOST}:${BuildConfig.PORT}/link").build()
        socket = http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                holdAwake()
                Main.handler.post { if (mine == generation) opened(response) }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                holdAwake()
                Main.handler.post { if (mine == generation) received(text) }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                holdAwake()
                Main.handler.post { if (mine == generation) down("closed by the PC ($code)") }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                holdAwake()
                Main.handler.post { if (mine == generation) down("${t.javaClass.simpleName}: ${t.message}") }
            }
        })
    }

    // A packet wakes the phone only briefly. This keeps it awake long enough to answer.
    private fun holdAwake() = wakeLock.acquire(4_000L)

    private fun opened(response: Response) {
        val now = System.currentTimeMillis()
        val wasDownMs = downSince?.let { now - it }
        connectedSince = now
        downSince = null
        lastError = null
        attempt = 0
        awaitingLogAck = false
        lastHeartbeatAt = SystemClock.elapsedRealtime()
        EventLog.add(
            "connected",
            mapOf(
                "tls" to response.handshake?.tlsVersion?.javaName,
                "cipher" to response.handshake?.cipherSuite?.javaName,
                "downMs" to wasDownMs,
                "net" to Device.transports(app),
            ),
        )
        val hello = JSONObject()
            .put("t", "hello")
            .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("android", Build.VERSION.RELEASE)
            .put("sdk", Build.VERSION.SDK_INT)
            .put("build", Build.DISPLAY)
            .put("notifications", app.getSystemService(android.app.NotificationManager::class.java).areNotificationsEnabled())
            .put("s", Device.snapshot(app))
        for ((name, value) in keyFacts) hello.put(name, value ?: JSONObject.NULL)
        send(hello)
        flushLog()
        onChange?.invoke()
    }

    private fun down(why: String) {
        socket = null
        val now = System.currentTimeMillis()
        val held = connectedSince
        if (held != null) {
            EventLog.add("drop", mapOf("why" to why, "heldMs" to now - held, "s" to Device.snapshot(app)))
        } else {
            EventLog.add("connect_failed", mapOf("why" to why, "attempt" to attempt))
        }
        connectedSince = null
        if (downSince == null) downSince = now
        lastError = why
        // At once on the first drop, then 2 seconds doubling to a 2-minute ceiling, with jitter.
        val delay = if (attempt == 0) 0L else {
            val base = (RETRY_FIRST_MS shl (attempt - 1).coerceAtMost(10)).coerceAtMost(RETRY_CEILING_MS)
            (base * Random.nextDouble(0.8, 1.2)).toLong()
        }
        attempt++
        Main.handler.postDelayed(retry, delay)
        onChange?.invoke()
    }

    private fun received(text: String) {
        val msg = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (msg.optString("t")) {
            "hb" -> {
                lastHeartbeatAt = SystemClock.elapsedRealtime()
                lastHeartbeatWall = System.currentTimeMillis()
                send(JSONObject().put("t", "hb_ack").put("seq", msg.optInt("seq")).put("s", Device.snapshot(app)))
            }
            "alert" -> {
                val id = msg.optInt("id")
                val sentAt = msg.optLong("ts")
                val arrivedAt = System.currentTimeMillis()
                alertsReceived++
                val posted = onAlert?.invoke(id, sentAt, arrivedAt) ?: false
                send(JSONObject().put("t", "alert_ack").put("id", id).put("posted", posted).put("s", Device.snapshot(app)))
                EventLog.add("alert", mapOf("id" to id, "posted" to posted, "s" to Device.snapshot(app)))
                onChange?.invoke()
            }
            "log_ack" -> {
                EventLog.acked(msg.optInt("upto", -1))
                awaitingLogAck = false
                flushLog()
            }
        }
    }

    private fun flushLog() {
        if (connectedSince == null || awaitingLogAck) return
        val lines = EventLog.unsent(LOG_BATCH)
        if (lines.isEmpty()) return
        awaitingLogAck = true
        send(JSONObject().put("t", "log").put("lines", JSONArray(lines)))
    }

    private fun send(message: JSONObject) {
        if (connectedSince == null) return
        socket?.send(message.toString())
    }
}
