package dev.heldconn.measure

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

object Main {
    val handler = Handler(Looper.getMainLooper())
}

/** What the phone was doing at one moment. Sent with every answer to the server. */
object Device {
    private val clockFormat = DateTimeFormatter.ofPattern("HH:mm:ss")

    fun clock(epochMs: Long): String =
        Instant.ofEpochMilli(epochMs).atZone(ZoneId.systemDefault()).format(clockFormat)

    fun snapshot(context: Context): JSONObject {
        val power = context.getSystemService(PowerManager::class.java)
        val battery = context.getSystemService(BatteryManager::class.java)
        return JSONObject()
            .put("t", System.currentTimeMillis())
            // elapsedRealtime counts deep sleep and uptimeMillis does not, so the
            // gap between them is how long the CPU slept.
            .put("er", SystemClock.elapsedRealtime())
            .put("up", SystemClock.uptimeMillis())
            .put("batt", battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY))
            .put("uAh", battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER))
            .put("chg", battery.isCharging)
            .put("idle", power.isDeviceIdleMode)
            .put("light", power.isDeviceLightIdleMode)
            .put("screen", power.isInteractive)
            .put("saver", power.isPowerSaveMode)
            .put("exempt", power.isIgnoringBatteryOptimizations(context.packageName))
            .put("net", transports(context))
    }

    fun transports(context: Context): String {
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        val caps = connectivity.getNetworkCapabilities(connectivity.activeNetwork) ?: return "none"
        return describe(caps)
    }

    fun describe(caps: NetworkCapabilities): String {
        val names = ArrayList<String>()
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) names.add("vpn")
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) names.add("wifi")
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) names.add("cell")
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) names.add("ethernet")
        return if (names.isEmpty()) "other" else names.joinToString("+")
    }
}
