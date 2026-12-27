package dev.heldconn.measure

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.util.TypedValue
import android.view.WindowInsets
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

/** One screen: the three setup steps, the link's state, and the last few log lines. */
class MainActivity : Activity() {
    private lateinit var status: TextView
    private lateinit var logTail: TextView

    private val refresh = object : Runnable {
        override fun run() {
            render()
            Main.handler.postDelayed(this, 1_000L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        EventLog.init(this)
        startForegroundService(Intent(this, HoldService::class.java))

        val pad = dp(16)
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val scroll = ScrollView(this).apply { addView(column) }
        // Target API 36 draws under the system bars, so the content is padded clear of them.
        scroll.setOnApplyWindowInsetsListener { view, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            view.setPadding(bars.left + pad, bars.top + pad, bars.right + pad, bars.bottom + pad)
            insets
        }

        column.addView(text("A two-night measurement for Quay. Do the three steps, then leave it running.", 15f))
        column.addView(button("1. Allow notifications") {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        })
        column.addView(button("2. Stop Android optimising this app's battery use") {
            startActivity(
                Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")),
            )
        })
        column.addView(button("3. Open VPN settings to set Tailscale to Always-on") {
            startActivity(Intent(Settings.ACTION_VPN_SETTINGS))
        })
        status = text("", 15f)
        column.addView(status)
        column.addView(button("Ask the PC for a test alert") { Link.askForTestAlert() })
        column.addView(text("Latest events", 17f))
        logTail = text("", 11f).apply { setTextIsSelectable(true) }
        column.addView(logTail)
        setContentView(scroll)
    }

    override fun onResume() {
        super.onResume()
        EventLog.add("app_opened", mapOf("s" to Device.snapshot(this)))
        Link.kick("app opened")
        Main.handler.post(refresh)
    }

    override fun onPause() {
        Main.handler.removeCallbacks(refresh)
        super.onPause()
    }

    private fun render() {
        val now = System.currentTimeMillis()
        val notificationsOn = getSystemService(NotificationManager::class.java).areNotificationsEnabled()
        val exempt = getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)
        val up = Link.connectedSince
        val down = Link.downSince
        val link = when {
            up != null -> "Connected to your PC since ${Device.clock(up)}"
            down != null -> "Can't reach your PC since ${Device.clock(down)}" + (Link.lastError?.let { "\n  ($it)" } ?: "")
            else -> "Starting"
        }
        val heartbeat = Link.lastHeartbeatWall?.let { "${(now - it) / 1000} s ago" } ?: "none yet"
        val snapshot = Device.snapshot(this)
        status.text = listOf(
            "",
            "Step 1, notifications allowed: ${yesNo(notificationsOn)}",
            "Step 2, battery optimisation off: ${yesNo(exempt)}",
            "Step 3, Tailscale Always-on: this app can't check",
            "",
            link,
            "Last heartbeat: $heartbeat",
            "Test alerts received: ${Link.alertsReceived}",
            "Log lines waiting to upload: ${EventLog.unsentCount()}",
            "Battery: ${snapshot.optInt("batt")}%  Network: ${snapshot.optString("net")}",
            "PC address: ${BuildConfig.HOST}:${BuildConfig.PORT}",
            "",
        ).joinToString("\n")
        logTail.text = EventLog.tail(25).reversed().joinToString("\n\n")
    }

    private fun describe(line: String): String {
        val event = runCatching { JSONObject(line) }.getOrNull() ?: return line
        val detail = listOf("why", "action", "net", "error", "id")
            .filter { event.has(it) }
            .joinToString(", ") { event.optString(it) }
        return "${Device.clock(event.optLong("t"))}  ${event.optString("ev")}  $detail"
    }

    private fun yesNo(value: Boolean) = if (value) "yes" else "NO"

    private fun dp(value: Int) =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()

    private fun text(content: String, sizeSp: Float) = TextView(this).apply {
        text = content
        textSize = sizeSp
        setPadding(0, dp(6), 0, dp(6))
    }

    private fun button(label: String, onClick: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        minHeight = dp(48)
        setOnClickListener { onClick() }
    }
}
